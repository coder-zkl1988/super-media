import type { Readable } from "node:stream";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { writeZip } from "./zip";
import { join } from "node:path";
import {
  DEFAULT_BRAND,
  gainToTarget,
  readCuts,
  referenceShots,
  type Clip,
  DENOISE_FILTER,
  SEPARATE_FILTERS,
  pitchFilter,
  TimelineError,
  applyTimelineOps,
  diffItems,
  emptyTimeline,
  findBeats,
  localAt,
  maskCenterAt,
  maskSizeAt,
  sourceAt,
  sourceUsed,
  trackPoint,
  simplifyPath,
  normalizeTimelineOps,
  readImageInfo,
  readMediaInfo,
  presetList,
  type AnyPreset,
  deliveryFrame,
  deliveryName,
  reframeFilters,
  renderPlan,
  verifyDelivery,
  readDetectors,
  type FinalReview,
  type Check,
  type DeliveryPreset,
  type Reframe,
  type RenderOptions,
  type RenderPlan,
  renderSize,
  timelineDuration,
  trackEnd,
  type ClipKind,
  type Script,
  type Timeline,
  type TimelineOp,
  type TimelineVersion,
} from "@super-media/core";
import type { Proxy, Store } from "./store";
import { RequestError, type TaskManager } from "./tasks";

const id = () => randomUUID().slice(0, 8);
const UNDO_DEPTH = 50;
const MAX_VERSIONS = 30;
/** 改动时，离上一版超过这么久就先自动留一版（设计稿：每 10 分钟自动存一版）。 */
const AUTO_VERSION_MS = 10 * 60 * 1000;

export interface ExportRecord {
  id: string;
  timelineId: string;
  title: string;
  status: "queued" | "running" | "succeeded" | "failed" | "cancelled";
  /** 交付时同一批导出的编号、规格的名字和下载时用的文件名。 */
  batch?: string;
  preset?: string;
  filename?: string;
  /** 0 到 100。 */
  progress: number;
  /** 正式开始前在干什么（比如先更新嵌套片段）。 */
  step?: string;
  width: number;
  height: number;
  fps: number;
  /** 时间线有多长（秒）。 */
  duration: number;
  url?: string;
  bytes?: number;
  /** 导出时没法照做的地方，比如某个转场被改成了淡入。 */
  notes: string[];
  /** 导出完用 ffprobe 核对的结果。 */
  check?: { seconds: number; width: number; height: number; hasAudio: boolean; problems: string[]; /** 一项一项核对的结果。 */ checks?: Check[]; /** 实测的整体响度（LUFS）和峰值（dBFS）。量不出来就没有。 */ loudness?: number; peak?: number };
  error?: { message: string; raw?: string };
  createdAt: string;
  finishedAt?: string;
}

export interface Probe {
  kind: ClipKind;
  /** 图片没有时长。 */
  seconds: number | null;
  hasAudio: boolean;
  width: number | null;
  height: number | null;
  fps?: number | null;
  videoCodec?: string | null;
  audioCodec?: string | null;
  /** 声音有几个声道。 */
  channels?: number | null;
}

/** 一次要跑的导出。 */
/** 发布包的上限，和项目包一样。 */
const PACK_LIMIT = 1024 * 1024 * 1024;

interface Job {
  record: ExportRecord;
  timeline: Timeline;
  render: RenderOptions;
  out: { width: number; height: number };
  /** 响度目标；null 是不处理。 */
  loudness: number | null;
}

/**
 * 时间线的服务端：保存、改动、撤销、版本，以及用 ffmpeg 导出。
 *
 * ffmpeg 是外面的程序，机器上可能没装。没装时剪辑照常能用，只是读不出部分素材的时长、不能导出，
 * 界面上会直接说明要装什么。
 */
export class TimelineManager {
  private history = new Map<string, Array<Pick<Timeline, "tracks" | "clips"> & Partial<Pick<Timeline, "range" | "markers" | "buses">>>>();
  private jobs = new Map<string, ChildProcess>();
  ffmpeg: { available: boolean; version?: string; h265?: boolean } = { available: false };

  constructor(
    private store: Store,
    private tasks: TaskManager,
    /** ffmpeg 和 ffprobe 的命令名或路径。测试里用不存在的名字来模拟没装。 */
    private bin = { ffmpeg: process.env.SUPER_MEDIA_FFMPEG ?? "ffmpeg", ffprobe: process.env.SUPER_MEDIA_FFPROBE ?? "ffprobe" },
  ) {
    for (const record of store.data.exports) {
      if (record.status === "running" || record.status === "queued") {
        record.status = "failed";
        record.finishedAt = new Date().toISOString();
        record.error = { message: "导出到一半时程序被关掉了。再导一次。" };
      }
    }
  }

  /** 看看机器上有没有 ffmpeg。启动时查一次。 */
  detect(): Promise<void> {
    return new Promise((resolve) => {
      execFile(this.bin.ffmpeg, ["-version"], { timeout: 10_000 }, (error, stdout) => {
        this.ffmpeg = error ? { available: false } : { available: true, version: /ffmpeg version (\S+)/.exec(stdout)?.[1] };
        if (error) {
          this.tasks.emit("change");
          return resolve();
        }
        // 有的 ffmpeg 没带 H.265 编码器，自定预设选了 H.265 时要先说。
        execFile(this.bin.ffmpeg, ["-hide_banner", "-encoders"], { timeout: 10_000 }, (_, list) => {
          this.ffmpeg.h265 = /\blibx265\b/.test(String(list ?? ""));
          this.tasks.emit("change");
          resolve();
        });
      });
    });
  }

  find(timelineId: string): Timeline {
    const timeline = this.store.data.timelines.find((t) => t.id === timelineId);
    if (!timeline) throw new RequestError("找不到这条时间线。");
    return timeline;
  }

  create(projectId: string, title: string, ratio = "16:9"): Timeline {
    if (!this.store.data.projects.some((p) => p.id === projectId)) throw new RequestError("找不到这个项目。");
    const count = this.store.data.timelines.filter((t) => t.projectId === projectId).length;
    const [w, h] = ratio.split(":").map(Number);
    const size = w && h ? renderSize({ width: w, height: h }, 1080) : { width: 1920, height: 1080 };
    const timeline = emptyTimeline(id(), projectId, title.trim().slice(0, 80) || `时间线 ${count + 1}`, new Date().toISOString(), size);
    this.store.data.timelines.unshift(timeline);
    this.changed();
    return timeline;
  }

  update(timelineId: string, input: { title?: string; ratio?: string; fps?: number }): Timeline {
    const timeline = this.find(timelineId);
    if (input.title?.trim()) timeline.title = input.title.trim().slice(0, 80);
    const [w, h] = (input.ratio ?? "").split(":").map(Number);
    if (w && h) Object.assign(timeline, renderSize({ width: w, height: h }, 1080));
    if (input.fps && [24, 25, 30, 50, 60].includes(input.fps)) timeline.fps = input.fps;
    this.changed();
    return timeline;
  }

  remove(timelineId: string): void {
    this.find(timelineId);
    for (const record of this.store.data.exports) if (record.timelineId === timelineId) this.jobs.get(record.id)?.kill();
    this.store.data.timelines = this.store.data.timelines.filter((t) => t.id !== timelineId);
    this.history.delete(timelineId);
    this.changed();
  }

  /** 整理并检查一批操作，但不应用。助手先给计划时用。 */
  prepare(timelineId: string, input: unknown): TimelineOp[] {
    const timeline = this.find(timelineId);
    try {
      const ops = normalizeTimelineOps(timeline, input, id);
      for (const op of ops) if (op.type === "add_clip" && op.clip.kind !== "adjust") this.tasks.mediaFile(op.clip.src);
      applyTimelineOps(timeline, ops, timeline.updatedAt);
      return ops;
    } catch (error) {
      throw error instanceof TimelineError ? new RequestError(error.message) : error;
    }
  }

  apply(timelineId: string, input: unknown): Timeline {
    const timeline = this.find(timelineId);
    const ops = this.prepare(timelineId, input);
    this.autoVersion(timeline);
    const next = applyTimelineOps(timeline, ops, new Date().toISOString());
    const past = this.history.get(timelineId) ?? [];
    past.push({ tracks: timeline.tracks, clips: timeline.clips, range: timeline.range ?? null, markers: timeline.markers ?? [], buses: timeline.buses ?? [] });
    this.history.set(timelineId, past.slice(-UNDO_DEPTH));
    Object.assign(timeline, next);
    this.changed();
    return timeline;
  }

  /** 程序替人新建好的时间线：把建它的那几步从撤销里拿掉，免得一撤销就空了。 */
  forget(timelineId: string): void {
    this.history.delete(timelineId);
  }

  canUndo(timelineId: string): boolean {
    return (this.history.get(timelineId)?.length ?? 0) > 0;
  }

  undo(timelineId: string): Timeline {
    const timeline = this.find(timelineId);
    const previous = this.history.get(timelineId)?.pop();
    if (!previous) throw new RequestError("没有可以撤销的改动了。");
    this.restore(timeline, previous);
    return timeline;
  }

  /** 撤销时入出点和标记也一起回去；恢复到存下的版本时没有这两样，就保持现在的。 */
  private restore(timeline: Timeline, state: Pick<Timeline, "tracks" | "clips"> & Partial<Pick<Timeline, "range" | "markers" | "buses">>): void {
    timeline.tracks = structuredClone(state.tracks);
    timeline.clips = structuredClone(state.clips);
    if (state.range !== undefined) timeline.range = state.range;
    if (state.markers !== undefined) timeline.markers = structuredClone(state.markers);
    if (state.buses !== undefined) timeline.buses = structuredClone(state.buses);
    timeline.revision += 1;
    timeline.updatedAt = new Date().toISOString();
    this.changed();
  }

  // ---- 版本 ----

  /**
   * 每 10 分钟自动留一版：要改的时候，离最近一版（没有版本就是建好的时候）超过 10 分钟，先把改之前的样子存下来。
   * 空时间线不留；和最近一版一模一样也不留。存满了先挤掉最旧的自动留底（见 saveVersion）。
   */
  private autoVersion(timeline: Timeline): void {
    const last = timeline.versions[0];
    if (Date.now() - Date.parse(last?.at ?? timeline.createdAt) < AUTO_VERSION_MS) return;
    if (!timeline.clips.length) return;
    if (last && JSON.stringify([last.tracks, last.clips]) === JSON.stringify([timeline.tracks, timeline.clips])) return;
    const now = new Date();
    this.saveVersion(timeline.id, `${now.getHours()}:${String(now.getMinutes()).padStart(2, "0")} 自动存的`, "auto");
  }

  saveVersion(timelineId: string, name: string, kind: TimelineVersion["kind"] = "manual"): Timeline {
    const timeline = this.find(timelineId);
    const now = new Date();
    const version: TimelineVersion = { id: id(), name: name.trim().slice(0, 60) || `${now.getHours()}:${String(now.getMinutes()).padStart(2, "0")} 存的`, at: now.toISOString(), kind, tracks: structuredClone(timeline.tracks), clips: structuredClone(timeline.clips) };
    // 满了以后先挤掉最旧的自动留底，手动存的尽量留着。
    const versions = [version, ...timeline.versions];
    while (versions.length > MAX_VERSIONS) {
      const drop = versions.findLastIndex((v) => v.kind === "auto");
      versions.splice(drop >= 0 ? drop : versions.length - 1, 1);
    }
    timeline.versions = versions;
    this.changed();
    return timeline;
  }

  restoreVersion(timelineId: string, versionId: string): Timeline {
    const timeline = this.find(timelineId);
    const version = timeline.versions.find((v) => v.id === versionId);
    if (!version) throw new RequestError("找不到这个版本。");
    // 恢复之前先把现在这版存下来，不会丢。
    this.saveVersion(timelineId, `恢复到“${version.name}”之前`, "auto");
    const past = this.history.get(timelineId) ?? [];
    past.push({ tracks: timeline.tracks, clips: timeline.clips, range: timeline.range ?? null, markers: timeline.markers ?? [], buses: timeline.buses ?? [] });
    this.history.set(timelineId, past.slice(-UNDO_DEPTH));
    this.restore(timeline, version);
    return timeline;
  }

  /** 只把一处差异撤回成那一版的样子，别的改动不动。撤回本身可以用“撤销”退回来。 */
  revertItem(timelineId: string, versionId: string, key: string): Timeline {
    const timeline = this.find(timelineId);
    const version = timeline.versions.find((v) => v.id === versionId);
    if (!version) throw new RequestError("找不到这个版本。");
    const item = diffItems(version, timeline).find((d) => d.key === key);
    if (!item) throw new RequestError("这一处现在已经和那一版一样了，或者时间线刚又改过。刷新一下再看。");
    if (item.revert.length === 0) throw new RequestError("这一处没法单独撤回。");
    return this.apply(timelineId, item.revert);
  }

  removeVersion(timelineId: string, versionId: string): Timeline {
    const timeline = this.find(timelineId);
    timeline.versions = timeline.versions.filter((v) => v.id !== versionId);
    this.changed();
    return timeline;
  }

  // ---- 素材 ----

  /** 看一个文件是什么、多长、有没有声音。有 ffprobe 就用它；没有就只认得图片和 MP4。 */
  async probe(url: string): Promise<Probe> {
    const file = this.tasks.mediaFile(url);
    const head = readFileSync(file);
    const image = readImageInfo(head);
    if (image) return { kind: "image", seconds: null, hasAudio: false, width: image.width, height: image.height };
    const probed = await this.ffprobe(file);
    if (probed) return probed;
    const info = readMediaInfo(head);
    if (!info) throw new RequestError("这个文件认不出来，不能放上时间线。");
    // 没有 ffprobe 时不知道视频里有没有声音，按有算：真没有的话导出时那一路会被跳过。
    return { kind: info.kind, seconds: info.seconds, hasAudio: true, width: null, height: null };
  }

  private ffprobe(file: string): Promise<Probe | null> {
    return new Promise((resolve) => {
      execFile(this.bin.ffprobe, ["-v", "error", "-show_entries", "format=duration:stream=codec_type,codec_name,width,height,avg_frame_rate,channels", "-of", "json", file], { timeout: 20_000 }, (error, stdout) => {
        if (error) return resolve(null);
        try {
          const data = JSON.parse(stdout) as { format?: { duration?: string }; streams?: Array<{ codec_type?: string; codec_name?: string; width?: number; height?: number; avg_frame_rate?: string; channels?: number }> };
          const video = data.streams?.find((s) => s.codec_type === "video");
          const sound = data.streams?.find((s) => s.codec_type === "audio");
          const audio = !!sound;
          const [num, den] = (video?.avg_frame_rate ?? "").split("/").map(Number);
          const fps = num && den ? Math.round((num / den) * 1000) / 1000 : null;
          const seconds = Number(data.format?.duration);
          if (!video && !audio) return resolve(null);
          resolve({ kind: video ? "video" : "audio", seconds: Number.isFinite(seconds) ? Math.round(seconds * 1000) / 1000 : null, hasAudio: audio, width: video?.width ?? null, height: video?.height ?? null, fps, videoCodec: video?.codec_name ?? null, audioCodec: sound?.codec_name ?? null, channels: sound?.channels ?? null });
        } catch {
          resolve(null);
        }
      });
    });
  }

  /** 把一个文件放上时间线。不说放哪条轨就按类型挑第一条没锁的，接在末尾。 */
  /** 放一段素材上时间线。offset 是从素材的第几秒开始用（源素材监视器里设的入点），duration 是用多长。 */
  async addMedia(timelineId: string, input: { src: string; name?: string; trackId?: string; start?: number; duration?: number; offset?: number }): Promise<Timeline> {
    const info = await this.probe(input.src);
    if (info.kind !== "image" && !info.seconds) throw new RequestError("读不出这个文件有多长。装上 ffmpeg 后再试，或者换成 MP4。");
    const offset = info.kind !== "image" && typeof input.offset === "number" && input.offset > 0 ? Math.min(input.offset, Math.max(0, info.seconds! - 0.1)) : undefined;
    return this.apply(timelineId, [{ type: "add_clip", kind: info.kind, src: input.src, name: input.name, trackId: input.trackId, start: input.start, duration: input.duration, offset, sourceDuration: info.seconds ?? undefined, hasAudio: info.hasAudio }]);
  }

  /**
   * 镜头表“送去剪辑”：按镜头顺序排上主轨。有视频的用视频，没有的用关键帧撑满这个镜头的时长，
   * 两样都没有的镜头跳过并告诉用户。
   */
  async fromScript(script: Script): Promise<{ timeline: Timeline; skipped: number }> {
    const timeline = this.create(script.projectId, script.title, script.ratio);
    const ops: unknown[] = [];
    let skipped = 0;
    let at = 0;
    for (const [i, shot] of script.shots.entries()) {
      const name = `${String(i + 1).padStart(2, "0")} ${shot.description.slice(0, 12)}`;
      // 台词配好了的，放在配音轨上、对齐这个镜头的开头。
      const spoken = this.tasks.tasks.find((t) => t.id === shot.lineTaskId && t.status === "succeeded")?.outputs[0];
      const video = this.tasks.tasks.find((t) => t.id === shot.videoTaskId && t.status === "succeeded");
      const keyframe = this.tasks.tasks.find((t) => t.id === shot.keyframeTaskId && t.status === "succeeded");
      const clip = video?.outputs[(video.pick ?? 1) - 1] ?? video?.outputs[0];
      const still = keyframe?.outputs[(keyframe.pick ?? 1) - 1] ?? keyframe?.outputs[0];
      let length = 0;
      if (shot.kind === "motion") {
        // 动效块镜头：用渲染好的那段带透明通道的视频，记着是哪个块、什么参数，之后在“动效”里还能改。
        if (shot.motion?.url && shot.motion.seconds) {
          length = shot.motion.seconds;
          const brand = this.store.data.projects.find((p) => p.id === script.projectId)?.brand ?? DEFAULT_BRAND;
          ops.push({ type: "add_clip", kind: "video", src: shot.motion.url, name, trackId: "v1", sourceDuration: length, hasAudio: false, motion: { block: shot.motion.block, params: shot.motion.params, brand } });
        } else skipped += 1;
      } else if (clip) {
        const info = await this.probe(clip.url);
        length = info.seconds ?? shot.seconds;
        ops.push({ type: "add_clip", kind: "video", src: clip.url, name, trackId: "v1", sourceDuration: length, hasAudio: info.hasAudio });
      } else if (still) {
        length = shot.seconds;
        ops.push({ type: "add_clip", kind: "image", src: still.url, name, trackId: "v1", duration: shot.seconds });
      } else skipped += 1;
      if (spoken && length) {
        const seconds = spoken.seconds ?? (await this.probe(spoken.url).catch(() => null))?.seconds ?? null;
        if (seconds) ops.push({ type: "add_clip", kind: "audio", src: spoken.url, name: `台词 ${i + 1}`, trackId: "a1", start: Math.round((at + 0.2) * 1000) / 1000, sourceDuration: seconds });
      }
      at += length;
    }
    if (ops.length) this.apply(timeline.id, ops);
    this.history.delete(timeline.id);
    return { timeline, skipped };
  }

  // ---- 导出 ----

  startExport(timelineId: string, short: number): ExportRecord {
    const timeline = this.ready(timelineId);
    if (![480, 720, 1080, 1440, 2160].includes(short)) throw new RequestError("清晰度只能是 480、720、1080、1440 或 2160。");
    const size = renderSize(timeline, short);
    const record = this.record(timeline, size, "running");
    this.check(timeline, size);
    this.store.data.exports.unshift(record);
    this.changed();
    const go = () => this.launch({ record, timeline: structuredClone(this.find(timelineId)), render: { ...size, fps: timeline.fps }, out: size, loudness: timeline.loudness ?? null });
    if (!this.hasStale(timelineId)) void go();
    else void this.beforeExport(timelineId, [record]).then(async () => {
      if (record.status === "running") await go();
    });
    return record;
  }

  /** 这条时间线里（一层层往里看）有没有嵌套进来、那边又改过的片段。 */
  private hasStale(timelineId: string, seen = new Set<string>()): boolean {
    if (seen.has(timelineId)) return false;
    seen.add(timelineId);
    return this.find(timelineId).clips.some((c) => {
      if (!c.nest) return false;
      const child = this.store.data.timelines.find((t) => t.id === c.nest!.timelineId);
      return !!child && (child.revision !== c.nest.revision || this.hasStale(child.id, seen));
    });
  }

  /**
   * 导出前把过时的嵌套片段先更新：那边改过的重新渲染换上，那边自己又嵌套了别的也先更新。
   * 更新不了的（做了变速曲线、轨锁着、那条时间线删了）照旧用原来的内容，在导出记录里写明。
   */
  async refreshStale(timelineId: string, seen = new Set<string>()): Promise<{ done: number; skipped: string[] }> {
    const out = { done: 0, skipped: [] as string[] };
    if (seen.has(timelineId)) return out;
    seen.add(timelineId);
    for (const clip of this.find(timelineId).clips.filter((c) => c.nest)) {
      const child = this.store.data.timelines.find((t) => t.id === clip.nest!.timelineId);
      if (!child) {
        out.skipped.push(`“${clip.name}”对应的时间线已经删了，用的是原来渲染好的内容`);
        continue;
      }
      const inner = await this.refreshStale(child.id, seen);
      out.done += inner.done;
      out.skipped.push(...inner.skipped);
      // 那边的嵌套更新过，那边的修订号也变了，所以这里要重新看。
      const now = this.find(timelineId).clips.find((c) => c.id === clip.id);
      if (!now?.nest || child.revision === now.nest.revision) continue;
      if (now.ramp || this.find(timelineId).tracks.find((t) => t.id === now.trackId)?.locked) {
        out.skipped.push(`“${now.name}”那边改过了，但这个片段${now.ramp ? "做了变速曲线" : "所在的轨锁着"}，没有自动更新，用的还是原来的内容`);
        continue;
      }
      await this.refreshNest(timelineId, now.id);
      out.done += 1;
    }
    return out;
  }

  /** 导出前更新嵌套，结果写进这几条导出记录；出错就把它们记成失败。 */
  private async beforeExport(timelineId: string, records: ExportRecord[]): Promise<void> {
    for (const r of records) r.step = "先更新嵌套进来的时间线";
    this.changed();
    try {
      const result = await this.refreshStale(timelineId);
      const fresh = this.find(timelineId);
      for (const r of records) {
        r.step = undefined;
        r.duration = timelineDuration(fresh);
        if (result.done) r.notes.push(`导出前先更新了 ${result.done} 个嵌套片段（那边改过了）。`);
        r.notes.push(...result.skipped);
      }
    } catch (error) {
      for (const r of records) {
        if (r.status !== "running" && r.status !== "queued") continue;
        r.status = "failed";
        r.step = undefined;
        r.error = { message: `导出前更新嵌套片段没成：${error instanceof Error ? error.message : String(error)}` };
        r.finishedAt = new Date().toISOString();
      }
    }
    this.changed();
  }

  /**
   * 交付：按几个规格各导一份，排成一队一个一个来（同时跑几个 ffmpeg 会把电脑拖死）。
   * 排队时就把时间线拍一张快照，排队期间再改时间线不影响这一批。
   */
  deliver(timelineId: string, input: { presets: string[]; reframe: Reframe; platformLoudness: boolean }): ExportRecord[] {
    const timeline = this.ready(timelineId);
    const all = presetList(this.store.data.settings.deliveryPresets);
    const presets = [...new Set(input.presets)].map((presetId) => all.find((p) => p.id === presetId) ?? null);
    if (presets.length === 0 || presets.includes(null)) throw new RequestError("至少选一个规格，而且只能选列出来的那些。");
    const h265 = (presets as AnyPreset[]).filter((p) => p.codec === "h265");
    if (h265.length && this.ffmpeg.h265 === false) throw new RequestError(`这台电脑上的 ffmpeg 没带 H.265 编码器（libx265），导不了“${h265.map((p) => p.label).join("”“")}”。换成 H.264，或者装一个带 libx265 的 ffmpeg。`);
    const snapshot = structuredClone(timeline);
    const batch = id();
    const jobs = (presets as AnyPreset[]).map((preset): Job => {
      const frame = deliveryFrame(timeline, preset, input.reframe);
      const record = this.record(timeline, frame.out, "queued");
      record.batch = batch;
      record.preset = preset.label;
      record.filename = deliveryName(timeline.title, preset, frame.out);
      if (frame.note) record.notes.push(frame.note);
      if (preset.custom) record.notes.push(`自定预设：${preset.note}`);
      const fps = preset.fps ?? timeline.fps;
      if (fps !== timeline.fps) record.fps = fps;
      return {
        record,
        timeline: snapshot,
        render: { ...frame.canvas, fps, finish: reframeFilters(frame, input.reframe), crf: preset.crf, audioKbps: preset.audioKbps, ...(preset.codec ? { codec: preset.codec } : {}), ...(preset.videoKbps ? { videoKbps: preset.videoKbps } : {}) },
        out: frame.out,
        // 自己存的预设里写了响度，就按它来；内置的要勾“按平台响度”才用。
        loudness: input.platformLoudness || preset.custom ? preset.loudness : (timeline.loudness ?? null),
      };
    });
    this.check(timeline, jobs[0]!.render);
    // 新的排在最上面，同一批里保持选的顺序。
    this.store.data.exports.unshift(...jobs.map((j) => j.record));
    this.changed();
    const stale = this.hasStale(timelineId);
    this.queue = this.queue.then(async () => {
      if (stale) {
        await this.beforeExport(timelineId, jobs.map((j) => j.record));
        const fresh = structuredClone(this.find(timelineId));
        for (const job of jobs) job.timeline = fresh;
      }
      for (const job of jobs) {
        if (job.record.status !== "queued") continue;
        job.record.status = "running";
        this.changed();
        await this.launch(job);
      }
    });
    return jobs.map((j) => j.record);
  }

  private queue: Promise<void> = Promise.resolve();

  /** 发布包用哪一批：给了批次就用那一批，没给就用这条时间线最近一批导成功的。 */
  packBatch(timelineId: string, batch?: string): ExportRecord[] {
    const done = this.store.data.exports.filter((e) => e.timelineId === timelineId && e.status === "succeeded" && e.url && e.batch);
    const pick = batch || done[0]?.batch;
    const records = done.filter((e) => e.batch === pick);
    if (!records.length) throw new RequestError(batch ? "这一批里没有导成功的文件。" : "先在上面按平台导出一批，导成功了才能打发布包。");
    return records;
  }

  /**
   * 发布包：这一批的成片、每个成片按它自己的尺寸截一张封面、几版标题简介和署名，打成一个 zip。
   * 封面取片子三分之一处那一帧，不是挑出来的“最好看的一帧”，作者觉得不合适要自己换。
   */
  async pack(records: ExportRecord[], text: string): Promise<{ url: string; name: string; files: string[]; size: number }> {
    if (!this.ffmpeg.available) throw new RequestError("这台电脑上没有 ffmpeg，截不了封面。装好后重启本程序。");
    const entries: Array<{ name: string; data: Uint8Array }> = [];
    const files: string[] = [];
    let total = 0;
    for (const record of records) {
      const file = join(this.store.mediaDir, record.url!.slice("/media/".length));
      if (!existsSync(file)) throw new RequestError(`“${record.filename ?? record.preset}”这个文件找不到了，重新导一次再打包。`);
      total += statSync(file).size;
      if (total > PACK_LIMIT) throw new RequestError("这一批成片加起来超过 1GB，打不成一个包。分开下载，或者少选几个平台。");
      const base = (record.filename ?? `${record.title}_${record.width}x${record.height}.mp4`).replace(/\.mp4$/i, "");
      entries.push({ name: `成片/${base}.mp4`, data: readFileSync(file) });
      const cover = await new Promise<Buffer>((resolve, reject) =>
        execFile(this.bin.ffmpeg, ["-v", "error", "-ss", String(Math.max(0, record.duration / 3)), "-i", file, "-frames:v", "1", "-q:v", "3", "-f", "image2", "-c:v", "mjpeg", "-"], { encoding: "buffer", maxBuffer: 64 << 20, timeout: 60_000 }, (error, stdout) => (error || !stdout.length ? reject(new RequestError(`“${base}”截不出封面。`)) : resolve(stdout))),
      );
      entries.push({ name: `封面/${base}_${record.width}x${record.height}.jpg`, data: cover });
      files.push(`${base}.mp4`, `${base}_${record.width}x${record.height}.jpg`);
    }
    entries.push({ name: "标题简介和署名.txt", data: new TextEncoder().encode(text) });
    const name = `pack-${id()}.zip`;
    const bytes = writeZip(entries);
    writeFileSync(join(this.store.mediaDir, name), bytes);
    const title = records[0]!.title.replace(/[^\p{L}\p{N} _-]+/gu, "").trim().slice(0, 40) || "成片";
    return { url: `/media/${name}`, name: `${title}_发布包.zip`, files, size: bytes.length };
  }

  private ready(timelineId: string): Timeline {
    const timeline = this.find(timelineId);
    if (!this.ffmpeg.available) throw new RequestError("这台电脑上没有找到 ffmpeg，导不出视频。装好 ffmpeg（并确认在命令行里能直接运行 ffmpeg）后重启本程序。");
    if (timelineDuration(timeline) <= 0) throw new RequestError("时间线是空的，没有可以导出的东西。");
    return timeline;
  }

  private record(timeline: Timeline, size: { width: number; height: number }, status: "running" | "queued"): ExportRecord {
    return { id: id(), timelineId: timeline.id, title: timeline.title, status, progress: 0, ...size, fps: timeline.fps, duration: timelineDuration(timeline), notes: [], createdAt: new Date().toISOString() };
  }

  /** 开始之前先试着排一遍命令：素材文件丢了的话，现在就说，不要等排到了才失败。 */
  private check(timeline: Timeline, size: { width: number; height: number }): void {
    try {
      renderPlan(timeline, (src) => this.tasks.mediaFile(src), "x.mp4", { ...size, fps: timeline.fps });
    } catch (error) {
      throw error instanceof RequestError ? new RequestError(`有一个片段的素材文件找不到了，导不出来。把它删掉或者换一个素材。`) : new RequestError((error as Error).message);
    }
  }

  /** 真的导出一个文件：需要的话先量响度，跑 ffmpeg，导完读回来核对。不管成不成都会结束，不往外抛。 */
  private launch(job: Job): Promise<void> {
    const { record, timeline } = job;
    const name = `export-${record.id}.mp4`;
    const output = join(this.store.mediaDir, name);
    const resolve = (src: string) => this.tasks.mediaFile(src);
    const target = job.loudness;
    return new Promise<void>((done) => {
      const finish = (status: ExportRecord["status"], error?: ExportRecord["error"]) => {
        if (record.status === "running") {
          this.jobs.delete(record.id);
          record.status = status;
          record.error = error;
          record.finishedAt = new Date().toISOString();
          if (status !== "succeeded") rmSync(output, { force: true });
          this.changed();
        }
        done();
      };
      const plan = (extra: { measure?: boolean; gain?: number }) => renderPlan(timeline, resolve, output, { ...job.render, loudness: target, ...extra });

      const render = (planned: RenderPlan) => {
        record.notes = [...record.notes, ...planned.notes.filter((n) => !record.notes.includes(n))];
        const child = spawn(this.bin.ffmpeg, planned.args, { stdio: ["ignore", "pipe", "pipe"] });
        this.jobs.set(record.id, child);
        let log = "";
        let buffered = "";
        child.stderr.on("data", (chunk: Buffer) => {
          log = (log + chunk.toString()).slice(-4000);
        });
        child.stdout.on("data", (chunk: Buffer) => {
          buffered += chunk.toString();
          const lines = buffered.split("\n");
          buffered = lines.pop() ?? "";
          for (const line of lines) {
            // ffmpeg 报的进度单位是微秒。
            const match = /^out_time_(?:us|ms)=(\d+)/.exec(line);
            if (!match) continue;
            const progress = Math.min(99, Math.round((Number(match[1]) / 1e6 / planned.duration) * 100));
            if (progress !== record.progress) {
              record.progress = progress;
              this.tasks.emit("change");
            }
          }
        });
        child.on("error", (error) => finish("failed", { message: `ffmpeg 启动不了：${error.message}` }));
        child.on("close", (code, signal) => {
          if (signal) return finish(signal === "SIGTERM" ? "cancelled" : "failed", { message: `ffmpeg 被系统中断了（${signal}）。可能是内存不够，试试降低清晰度。`, raw: log.slice(-2000) });
          if (code !== 0 || !existsSync(output)) return finish("failed", { message: "ffmpeg 导出时出错了。下面是它最后说的话。", raw: log.slice(-2000) });
          // 导出完把文件读回来：尺寸、帧率、长度、编码、响度，和要的一项一项对。
          void Promise.all([this.ffprobe(output), this.measureLoudness(output)]).then(([probe, measured]) => {
            record.url = `/media/${name}`;
            record.bytes = statSync(output).size;
            record.progress = 100;
            if (probe) {
              const silent = !timeline.clips.some((c) => (c.kind === "audio" || (c.kind === "video" && c.hasAudio)) && c.volume > 0);
              const { checks } = verifyDelivery({ ...job.out, fps: job.render.fps, seconds: planned.duration, loudness: target, silent, ...(job.render.codec ? { codec: job.render.codec } : {}) }, { width: probe.width, height: probe.height, seconds: probe.seconds, fps: probe.fps ?? null, videoCodec: probe.videoCodec ?? null, audioCodec: probe.audioCodec ?? null, loudness: measured?.loudness ?? null, peak: measured?.peak ?? null });
              record.check = { seconds: probe.seconds ?? 0, width: probe.width ?? 0, height: probe.height ?? 0, hasAudio: probe.hasAudio, problems: checks.filter((c) => !c.ok).map((c) => c.text), checks, ...(measured ?? {}) };
            }
            finish("succeeded");
          });
        });
      };

      let first: RenderPlan;
      try {
        first = plan({});
      } catch (error) {
        return finish("failed", { message: error instanceof RequestError ? "有一个片段的素材文件找不到了，导不出来。" : (error as Error).message });
      }
      // 设了响度目标：先只把声音混一遍量出现在多响，再按差多少整体加减。
      if (typeof target === "number") {
        void this.run(plan({ measure: true }).args).then((log) => {
          if (record.status !== "running") return done();
          const measured = readLoudness(log);
          if (!measured) record.notes = [...record.notes, "量不出这条片子的响度（可能全程没有声音），响度目标没有生效。"];
          render(measured ? plan({ gain: target - measured.loudness }) : first);
        });
      } else render(first);
    });
  }

  /**
   * 把选中的片段各自拉平到目标响度：量每个片段用到的那一段素材（变速前的）有多响，算出音量要乘多少，
   * 改成片段的音量。轨道音量、效果链、总输出的响度处理都还在后面，所以这里只是让几段话彼此一样响。
   * 太安静（量不出来，比如没声音）的跳过。整批算一步，撤销一下全回来。
   */
  async normalizeClips(timelineId: string, clipIds: string[], target: number): Promise<{ timeline: Timeline; results: Array<{ clipId: string; name: string; measured: number | null; volume?: number }> }> {
    const timeline = this.find(timelineId);
    if (!this.ffmpeg.available) throw new RequestError("这台电脑上没有找到 ffmpeg，量不了响度。");
    if (!Number.isFinite(target) || target < -30 || target > -8) throw new RequestError("目标响度在 −30 到 −8 LUFS 之间。");
    const clips = clipIds.map((id) => timeline.clips.find((c) => c.id === id)).filter((c): c is Clip => !!c && (c.kind === "audio" || (c.kind === "video" && !!c.hasAudio)) && !!c.sourceDuration);
    if (!clips.length) throw new RequestError("先选几个有声音的片段。");
    if (clips.length > 50) throw new RequestError("一次最多 50 个片段。");
    const results: Array<{ clipId: string; name: string; measured: number | null; volume?: number }> = [];
    const ops: unknown[] = [];
    for (const clip of clips) {
      const out = await this.run(["-hide_banner", "-nostats", "-ss", String(clip.offset), "-t", String(sourceUsed(clip)), "-i", this.tasks.mediaFile(clip.src), "-vn", "-af", "ebur128=peak=true", "-f", "null", "-"]);
      const measured = readLoudness(out)?.loudness ?? null;
      if (measured === null || !Number.isFinite(measured) || measured < -70) {
        results.push({ clipId: clip.id, name: clip.name, measured: null });
        continue;
      }
      const volume = gainToTarget(measured, target);
      results.push({ clipId: clip.id, name: clip.name, measured: Math.round(measured * 10) / 10, volume });
      ops.push({ type: "update_clip", id: clip.id, volume });
    }
    return { timeline: ops.length ? this.apply(timelineId, ops) : timeline, results };
  }

  /**
   * 把参考片还原成能改的时间线：按切点拆成一个个镜头（每个片段就是参考片里的那一段），声音单独放一条，每一刀打一个标记。
   * 之后把镜头一个个换成自己的素材，节奏就照着参考片。没给切点就自己量（ffmpeg 看画面变化，不用模型）。
   * 只还原切点和声音；参考片里的字幕、特效、调色不会变成能改的东西。
   */
  async fromReference(input: { projectId: string; src: string; name: string; cuts?: number[] }): Promise<{ timeline: Timeline; shots: number; measured: boolean }> {
    if (!this.ffmpeg.available) throw new RequestError("要用 ffmpeg 读参考片。这台电脑上没有找到，装好后重启本程序。");
    const info = await this.probe(input.src);
    if (info.kind !== "video" || !info.seconds) throw new RequestError("这不是一个能读出长度的视频文件。");
    if (info.seconds > 600) throw new RequestError("参考片最长 10 分钟。太长的先自己截一段。");
    const measured = !input.cuts;
    const cuts = input.cuts ?? readCuts(await this.run(["-hide_banner", "-i", this.tasks.mediaFile(input.src), "-an", "-vf", "setpts=PTS-STARTPTS,select='gt(scene,0.3)',showinfo", "-f", "null", "-"]), info.seconds);
    const shots = referenceShots(cuts, info.seconds);
    if (shots.length > 300) throw new RequestError(`切出来 ${shots.length} 个镜头，太多了（最多 300）。先截短一点。`);
    const round = (n: number) => Math.round(n * 1000) / 1000;
    const timeline = this.create(input.projectId, `${input.name.trim().slice(0, 40) || "参考片"} · 还原`, info.width && info.height ? `${info.width}:${info.height}` : "16:9");
    const ops: unknown[] = shots.map((shot, i) => ({ type: "add_clip", kind: "video", src: input.src, trackId: "v1", start: round(shot.start), duration: round(shot.end - shot.start), offset: round(shot.start), sourceDuration: info.seconds, hasAudio: false, name: `镜头 ${String(i + 1).padStart(2, "0")}` }));
    if (info.hasAudio) ops.push({ type: "add_clip", kind: "audio", src: input.src, trackId: "a1", start: 0, sourceDuration: info.seconds, name: "参考片的声音" });
    shots.slice(1).forEach((shot, i) => ops.push({ type: "add_marker", marker: { t: round(shot.start), label: `第 ${i + 1} 刀` } }));
    this.apply(timeline.id, ops);
    this.history.delete(timeline.id);
    return { timeline: this.find(timeline.id), shots: shots.length, measured };
  }

  /** 用 ffmpeg 的 ebur128 量一个文件的整体响度和峰值。 */
  measureLoudness(file: string): Promise<{ loudness: number; peak: number } | null> {
    return this.run(["-hide_banner", "-nostats", "-i", file, "-af", "ebur128=peak=true", "-f", "null", "-"]).then(readLoudness);
  }

  /**
   * 成片导出后的自检：跑一遍黑屏、卡住、静音三个检测器，再在 10%、35%、65%、90% 的地方各抽一帧存下来给人看。
   * 只说查到了什么，不判断画面好不好看。
   */
  async finalReview(url: string, seconds: number, expectAudio: boolean, expectMotion = true): Promise<FinalReview> {
    if (!this.ffmpeg.available) return { frames: [], checks: [], skipped: "这台电脑上没有 ffmpeg，没法自检。" };
    const file = this.tasks.mediaFile(url);
    const log = await this.run(["-hide_banner", "-nostats", "-i", file, "-vf", `blackdetect=d=0.5:pix_th=0.10${expectMotion ? ",freezedetect=n=0.001:d=3" : ""}`, ...(expectAudio ? ["-af", "silencedetect=n=-50dB:d=4"] : ["-an"]), "-f", "null", "-"]);
    const frames: FinalReview["frames"] = [];
    const tag = id();
    for (const [i, share] of [0.1, 0.35, 0.65, 0.9].entries()) {
      const at = Math.round(seconds * share * 100) / 100;
      const jpeg = await this.grabFrame(file, at, 640);
      if (!jpeg) continue;
      const name = `review-${tag}-${i + 1}.jpg`;
      writeFileSync(join(this.store.mediaDir, name), jpeg);
      frames.push({ url: `/media/${name}`, at });
    }
    if (!log) return { frames, checks: [], skipped: "检测没有跑成（ffmpeg 报错了），只抽了几帧。" };
    return { frames, checks: readDetectors(log, seconds, expectAudio, expectMotion) };
  }

  /** 从视频里取一帧存成 PNG（最宽 1920，不放大），给改图用。取不出来返回 null。 */
  grabStill(file: string, at: number): Promise<Buffer | null> {
    return new Promise((resolve) => {
      execFile(this.bin.ffmpeg, ["-hide_banner", "-loglevel", "error", "-ss", String(at), "-i", file, "-frames:v", "1", "-vf", "scale='min(1920,iw)':-2", "-f", "image2pipe", "-c:v", "png", "-"], { timeout: 30_000, encoding: "buffer", maxBuffer: 64 * 1024 * 1024 }, (error, stdout) => resolve(error || stdout.length === 0 ? null : stdout));
    });
  }

  /** 从视频里取一帧，缩小成 JPEG。取不出来返回 null。 */
  grabFrame(file: string, at: number, width = 512): Promise<Buffer | null> {
    return new Promise((resolve) => {
      execFile(this.bin.ffmpeg, ["-hide_banner", "-loglevel", "error", "-ss", String(at), "-i", file, "-frames:v", "1", "-vf", `scale=${width}:-2`, "-q:v", "6", "-f", "image2pipe", "-c:v", "mjpeg", "-"], { timeout: 30_000, encoding: "buffer", maxBuffer: 8 * 1024 * 1024 }, (error, stdout) => resolve(error || stdout.length === 0 ? null : stdout));
    });
  }

  /** 跑一次 ffmpeg，拿它说的话。失败了返回空字符串。 */
  run(args: string[]): Promise<string> {
    return new Promise((resolve) => {
      execFile(this.bin.ffmpeg, args, { timeout: 600_000, maxBuffer: 256 * 1024 * 1024 }, (error, _stdout, stderr) => resolve(error ? "" : String(stderr)));
    });
  }

  /** 把素材里的声音抽成一个小的 MP3，给语音识别用。没有 ffmpeg 就返回 null，由调用方直接发原文件。 */
  extractAudio(file: string, output: string): Promise<boolean> {
    return new Promise((resolve) => {
      execFile(this.bin.ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", "-i", file, "-vn", "-ac", "1", "-ar", "16000", "-b:a", "48k", output], { timeout: 300_000 }, (error) => resolve(!error && existsSync(output)));
    });
  }

  /**
   * 人声粗分：用左右声道相减、相加的老办法，从一段视频或声音里分出“偏人声”和“伴奏”两轨（做法见 core 的 SEPARATE_FILTERS）。
   * 不是真正的人声分离：单声道的没法分；伴奏里正中间的鼓和贝斯会被减弱；人声那一轨还带着伴奏。
   */
  async separate(src: string): Promise<{ vocals: string; backing: string; seconds: number | null }> {
    if (!this.ffmpeg.available) throw new RequestError("这台电脑上没有 ffmpeg，没法分。装好 ffmpeg 后重启本程序。");
    const file = this.tasks.mediaFile(src);
    const info = await this.ffprobe(file);
    if (!info?.hasAudio) throw new RequestError("这段素材里没有声音。");
    if ((info.channels ?? 0) < 2) throw new RequestError("这段声音是单声道的。用左右声道相减的办法分不了人声和伴奏，要专门的人声分离模型。");
    const id = randomUUID();
    const out = { vocals: `sep-vocals-${id}.wav`, backing: `sep-backing-${id}.wav` };
    for (const [part, filter] of [["vocals", SEPARATE_FILTERS.vocals], ["backing", SEPARATE_FILTERS.backing]] as const) {
      const target = join(this.store.mediaDir, out[part]);
      await this.run(["-hide_banner", "-loglevel", "error", "-y", "-i", file, "-vn", "-af", filter, "-ac", "1", "-ar", "44100", target]);
      if (!existsSync(target) || statSync(target).size < 100) throw new RequestError("ffmpeg 没能分出来。");
    }
    return { vocals: `/media/${out.vocals}`, backing: `/media/${out.backing}`, seconds: info.seconds };
  }

  /** 调音高：升降几个半音、快慢不变，原地换掉文件。成了返回 true。 */
  async shiftPitch(file: string, semitones: number): Promise<boolean> {
    if (!this.ffmpeg.available) return false;
    const info = await this.ffprobe(file);
    if (!info?.hasAudio) return false;
    const temp = join(this.store.mediaDir, `pitch-${randomUUID()}.wav`);
    // 采样率按 44100 算：配音模型出来的多是 24000、44100 或 48000，先重采样到 44100 再变调。
    await this.run(["-hide_banner", "-loglevel", "error", "-y", "-i", file, "-af", `aresample=44100,${pitchFilter(semitones, 44100)}`, temp]);
    if (!existsSync(temp) || statSync(temp).size < 100) return false;
    // 原文件可能是 mp3：按原来的扩展名再写一遍，格式和文件名都不变。
    await this.run(["-hide_banner", "-loglevel", "error", "-y", "-i", temp, file]);
    rmSync(temp, { force: true });
    return existsSync(file) && statSync(file).size > 100;
  }

  /** 降噪（克隆声音前用）：做法见 core 的 DENOISE_FILTER。存成一个新的 WAV，原文件不动。 */
  async denoise(src: string): Promise<{ url: string; seconds: number | null }> {
    if (!this.ffmpeg.available) throw new RequestError("这台电脑上没有 ffmpeg，没法降噪。");
    const file = this.tasks.mediaFile(src);
    const info = await this.ffprobe(file);
    if (!info?.hasAudio) throw new RequestError("这段素材里没有声音。");
    const name = `den-${randomUUID()}.wav`;
    const target = join(this.store.mediaDir, name);
    await this.run(["-hide_banner", "-loglevel", "error", "-y", "-i", file, "-vn", "-af", DENOISE_FILTER, "-ar", "44100", target]);
    if (!existsSync(target) || statSync(target).size < 100) throw new RequestError("ffmpeg 没能降噪。");
    return { url: `/media/${name}`, seconds: info.seconds };
  }

  /**
   * 把界面一帧一帧画好的动效存成一段带透明通道的视频。
   * 进来的是一串首尾相接的 PNG，直接喂给 ffmpeg，不落盘。
   */
  renderMotion(frames: Readable, fps: number, format = "webm"): Promise<{ url: string; seconds: number; frames: number }> {
    if (!this.ffmpeg.available) throw new RequestError("这台电脑上没有找到 ffmpeg，动效存不成视频。装好 ffmpeg 后重启本程序。");
    if (!Number.isFinite(fps) || fps < 1 || fps > 60) throw new RequestError("帧率要在 1 到 60 之间。");
    // 动图：最多每秒 15 帧、最宽 960，先算一张调色板再上色，透明的地方还是透明。
    const gif = format === "gif";
    const name = `motion-${randomUUID()}.${gif ? "gif" : "webm"}`;
    const output = join(this.store.mediaDir, name);
    const encode = gif
      ? // 每一帧都整张存：动效里画面会从有变到透明，省掉“没变的地方”那种压缩，透明的地方才能真的变回透明（浏览器里看过）。
        ["-filter_complex", `[0:v]fps=${Math.min(fps, 15)},scale='min(960,iw)':-2:flags=lanczos,split[a][b];[a]palettegen=reserve_transparent=1:stats_mode=diff[p];[b][p]paletteuse=alpha_threshold=128`, "-gifflags", "-offsetting-transdiff", "-loop", "0"]
      : ["-c:v", "libvpx-vp9", "-pix_fmt", "yuva420p", "-b:v", "0", "-crf", "24", "-auto-alt-ref", "0", "-deadline", "good", "-cpu-used", "5", "-row-mt", "1"];
    return new Promise((resolve, reject) => {
      const child = spawn(this.bin.ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", "-f", "image2pipe", "-framerate", String(fps), "-c:v", "png", "-i", "-", ...encode, output], { stdio: ["pipe", "ignore", "pipe"] });
      let log = "";
      let size = 0;
      let first = true;
      let refused: RequestError | null = null;
      const refuse = (message: string) => {
        refused = new RequestError(message);
        frames.unpipe(child.stdin);
        child.kill("SIGKILL");
      };
      child.stderr.on("data", (chunk: Buffer) => (log = (log + chunk.toString()).slice(-2000)));
      child.stdin.on("error", () => {});
      frames.on("data", (chunk: Buffer) => {
        // 只收 PNG：看开头的几个字节，不看请求头怎么说。
        if (first && !(chunk.length >= 8 && chunk.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])))) refuse("送来的不是 PNG 帧。");
        first = false;
        size += chunk.length;
        if (size > 1_500_000_000) refuse("这段动效太大了。缩短一点，或者降低时间线的清晰度。");
      });
      frames.pipe(child.stdin);
      child.on("error", (error) => reject(new RequestError(`ffmpeg 启动不了：${error.message}`)));
      child.on("close", (code) => {
        if (refused || code !== 0 || !existsSync(output)) {
          rmSync(output, { force: true });
          return reject(refused ?? new RequestError(`动效没能存成视频。ffmpeg 说：${log.trim().slice(-300) || "（没有说明）"}`));
        }
        void this.ffprobe(output).then((probe) => {
          if (!probe?.seconds) {
            rmSync(output, { force: true });
            return reject(new RequestError("动效存出来的文件读不出长度。"));
          }
          resolve({ url: `/media/${name}`, seconds: probe.seconds, frames: Math.round(probe.seconds * fps) });
        });
      });
    });
  }

  /** 复制成一条新的时间线，用来试另一种剪法。版本和审片意见不带过去。 */
  duplicate(timelineId: string): Timeline {
    const source = this.find(timelineId);
    const now = new Date().toISOString();
    const copy: Timeline = { ...structuredClone(source), id: id(), title: `${source.title} 副本`.slice(0, 80), revision: 0, versions: [], comments: [], createdAt: now, updatedAt: now };
    this.store.data.timelines.unshift(copy);
    this.changed();
    return copy;
  }

  // ---- 审片意见 ----

  addComment(timelineId: string, t: number, text: string): Timeline {
    const timeline = this.find(timelineId);
    const body = text.trim().slice(0, 500);
    if (!body) throw new RequestError("意见是空的。");
    if (!Number.isFinite(t) || t < 0) throw new RequestError("要说清楚是第几秒。");
    timeline.comments = [...(timeline.comments ?? []), { id: id(), t: Math.round(t * 100) / 100, text: body, done: false, at: new Date().toISOString() }].sort((a, b) => a.t - b.t).slice(0, 500);
    this.changed();
    return timeline;
  }

  updateComment(timelineId: string, commentId: string, patch: { done?: unknown; text?: unknown }): Timeline {
    const timeline = this.find(timelineId);
    const comment = timeline.comments?.find((c) => c.id === commentId);
    if (!comment) throw new RequestError("找不到这条意见。");
    if (typeof patch.done === "boolean") comment.done = patch.done;
    if (typeof patch.text === "string" && patch.text.trim()) comment.text = patch.text.trim().slice(0, 500);
    this.changed();
    return timeline;
  }

  removeComment(timelineId: string, commentId: string): Timeline {
    const timeline = this.find(timelineId);
    timeline.comments = (timeline.comments ?? []).filter((c) => c.id !== commentId);
    this.changed();
    return timeline;
  }

  cancelExport(exportId: string): void {
    const child = this.jobs.get(exportId);
    const record = this.store.data.exports.find((e) => e.id === exportId);
    if (child) return void child.kill("SIGTERM");
    // 还在量响度、没开始出画面的时候取消：直接记成取消，量完之后不会再往下走。
    if (record?.status !== "running" && record?.status !== "queued") throw new RequestError("这次导出已经结束了。");
    record.status = "cancelled";
    record.finishedAt = new Date().toISOString();
    this.changed();
  }

  removeExport(exportId: string): void {
    const record = this.store.data.exports.find((e) => e.id === exportId);
    if (!record) throw new RequestError("找不到这次导出。");
    if (record.status === "running" || record.status === "queued") throw new RequestError("还在导出，先取消。");
    if (record.url) rmSync(join(this.store.mediaDir, record.url.slice("/media/".length)), { force: true });
    this.store.data.exports = this.store.data.exports.filter((e) => e.id !== exportId);
    this.changed();
  }

  /** 新片段默认接在哪：这条轨的末尾。给界面和助手用。 */
  /**
   * 找节拍：把这个片段的素材转成一串单声道的采样，交给 findBeats 算，结果记在时间线上。
   * 把握太低（没有明显的节奏）就不记，直接告诉用户。
   */
  async detectBeats(timelineId: string, clipId: string): Promise<Timeline> {
    const timeline = this.find(timelineId);
    const clip = timeline.clips.find((c) => c.id === clipId);
    if (!clip || !clip.sourceDuration || (clip.kind !== "audio" && !clip.hasAudio)) throw new RequestError("要选一个有声音的片段。");
    if (!this.ffmpeg.available) throw new RequestError("这台电脑上没有找到 ffmpeg，没法分析声音。装好 ffmpeg 后重启本程序。");
    const found = await this.tempo(clip.src);
    if (!found || found.confidence < 0.15) throw new RequestError("这段声音里没找到明显的节拍。鼓点清楚的音乐才找得准；说话声、氛围音乐找不出来。");
    return this.apply(timelineId, [{ type: "set_beats", clipId, bpm: found.bpm, first: found.first }]);
  }

  /** 量一个文件的节拍（前 5 分钟）。找不到返回 null。 */
  async tempo(src: string): Promise<ReturnType<typeof findBeats>> {
    const raw = join(tmpdir(), `sm-beats-${id()}.raw`);
    const rate = 8000;
    try {
      await this.run(["-hide_banner", "-loglevel", "error", "-y", "-t", "300", "-i", this.tasks.mediaFile(src), "-vn", "-ac", "1", "-ar", String(rate), "-f", "s16le", raw]);
      if (!existsSync(raw)) throw new RequestError("读不出这个文件里的声音。");
      const bytes = readFileSync(raw);
      return findBeats(new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 2)), rate);
    } finally {
      rmSync(raw, { force: true });
    }
  }

  /**
   * 蒙版跟踪：从片段的第 from 秒开始，让蒙版的中心跟着那一块画面走，一直到片段结尾或者跟丢。
   * 把素材缩成 160 宽的灰度小图、每秒 12 帧，交给 trackPoint 去找；找到的位置精简以后记成关键帧。
   * from 之后原来的蒙版位置关键帧会被换掉，之前的不动。
   */
  async trackMask(timelineId: string, clipId: string, from = 0): Promise<{ timeline: Timeline; seconds: number; lostAt?: number; flat?: boolean }> {
    const timeline = this.find(timelineId);
    const clip = timeline.clips.find((c) => c.id === clipId);
    if (!clip) throw new RequestError("找不到这个片段。");
    if (clip.mask.shape === "none") throw new RequestError("先给这个片段加一个蒙版，把它放到要跟的东西上，再跟踪。");
    // 调整层自己没有画面：跟的是它下面、在开始跟踪那一刻露着的那段视频。
    if (clip.kind === "adjust") return this.trackUnder(timelineId, clip, from);
    if (clip.kind !== "video" || !clip.sourceDuration) throw new RequestError("只有视频片段能跟踪。图片不会动，直接挪蒙版就行。");
    if (!this.ffmpeg.available) throw new RequestError("这台电脑上没有找到 ffmpeg，没法逐帧看画面。装好 ffmpeg 后重启本程序。");
    const start = Math.max(0, Math.min(clip.duration - 0.1, from));
    const info = await this.probe(clip.src);
    if (!info.width || !info.height) throw new RequestError("读不出这个视频的画面大小。");
    const fps = 12;
    const w = 160;
    const h = Math.max(16, Math.round((w * info.height) / info.width / 2) * 2);
    const u0 = sourceAt(clip, start);
    const span = sourceUsed(clip) - u0;
    const raw = join(tmpdir(), `sm-track-${id()}.raw`);
    try {
      await this.run(["-hide_banner", "-loglevel", "error", "-y", "-ss", String(clip.offset + u0), "-t", String(span), "-i", this.tasks.mediaFile(clip.src), "-an", "-vf", `fps=${fps},scale=${w}:${h},format=gray`, "-f", "rawvideo", raw]);
      if (!existsSync(raw)) throw new RequestError("读不出这个视频的画面。");
      const bytes = readFileSync(raw);
      const frames: Uint8Array[] = [];
      for (let at = 0; at + w * h <= bytes.length && frames.length < fps * 120; at += w * h) frames.push(new Uint8Array(bytes.buffer, bytes.byteOffset + at, w * h));
      const result = trackPoint(frames, w, h, maskCenterAt(clip, start), maskSizeAt(clip, start));
      if (result.flat) return { timeline, seconds: 0, flat: true };
      const round = (v: number) => Math.round(v * 1000) / 1000;
      // 第 k 帧在素材的 u0 + k/fps 秒，换回片段里的时间（变速了也对）。
      const keys = result.points.map((p, k) => ({ t: round(Math.min(clip.duration, localAt(clip, u0 + k / fps))), x: round(p.x), y: round(p.y) }));
      // 走直线的地方不用每帧都记，偏差不到画面 0.4% 的点都省掉。
      const thin = simplifyPath(keys).slice(0, 300);
      const gone = (["maskX", "maskY"] as const).flatMap((prop) => (clip.keys[prop] ?? []).filter((k) => k.t >= start - 1e-6).map((k) => ({ type: "set_key", id: clipId, prop, t: k.t, v: null })));
      const ops = [...gone, ...thin.flatMap((k) => [{ type: "set_key", id: clipId, prop: "maskX", t: k.t, v: k.x }, { type: "set_key", id: clipId, prop: "maskY", t: k.t, v: k.y }])];
      const next = this.apply(timelineId, ops);
      const seconds = round((thin.at(-1)?.t ?? start) - start);
      return { timeline: next, seconds, ...(result.lostAt !== undefined ? { lostAt: round(localAt(clip, u0 + result.lostAt / fps)) } : {}) };
    } finally {
      rmSync(raw, { force: true });
    }
  }

  /** 调整层的蒙版跟踪：在下面那段视频里逐帧找蒙版框住的那块去了哪，位置记到调整层的蒙版关键帧上。 */
  private async trackUnder(timelineId: string, clip: Clip, from: number): Promise<{ timeline: Timeline; seconds: number; lostAt?: number; flat?: boolean }> {
    const timeline = this.find(timelineId);
    if (!this.ffmpeg.available) throw new RequestError("这台电脑上没有找到 ffmpeg，没法逐帧看画面。装好 ffmpeg 后重启本程序。");
    const start = Math.max(0, Math.min(clip.duration - 0.1, from));
    const at = clip.start + start;
    const order = timeline.tracks.filter((t) => t.kind === "video" && !t.off).map((t) => t.id);
    const level = order.indexOf(clip.trackId);
    const under = timeline.clips
      .filter((c) => c.kind === "video" && c.sourceDuration && order.indexOf(c.trackId) > level && at >= c.start && at < c.start + c.duration)
      .sort((a, b) => order.indexOf(a.trackId) - order.indexOf(b.trackId))[0];
    if (!under) throw new RequestError("调整层下面这一刻没有视频，没东西可跟。图片不会动，直接挪蒙版就行。");
    const info = await this.probe(under.src);
    if (!info.width || !info.height) throw new RequestError("读不出下面那段视频的画面大小。");
    const fps = 12;
    const w = 160;
    const h = Math.max(16, Math.round((w * info.height) / info.width / 2) * 2);
    const u0 = sourceAt(under, at - under.start);
    // 跟到调整层结束或者下面那段视频结束，哪个先到算哪个。
    const until = Math.min(clip.start + clip.duration, under.start + under.duration);
    const span = Math.max(0.1, sourceAt(under, until - under.start) - u0);
    const raw = join(tmpdir(), `sm-track-${id()}.raw`);
    try {
      await this.run(["-hide_banner", "-loglevel", "error", "-y", "-ss", String(under.offset + u0), "-t", String(span), "-i", this.tasks.mediaFile(under.src), "-an", "-vf", `fps=${fps},scale=${w}:${h},format=gray`, "-f", "rawvideo", raw]);
      if (!existsSync(raw)) throw new RequestError("读不出下面那段视频的画面。");
      const bytes = readFileSync(raw);
      const frames: Uint8Array[] = [];
      for (let p = 0; p + w * h <= bytes.length && frames.length < fps * 120; p += w * h) frames.push(new Uint8Array(bytes.buffer, bytes.byteOffset + p, w * h));
      const result = trackPoint(frames, w, h, maskCenterAt(clip, start), maskSizeAt(clip, start));
      if (result.flat) return { timeline, seconds: 0, flat: true };
      const round = (v: number) => Math.round(v * 1000) / 1000;
      // 下面那段素材的第 u0 + k/fps 秒，换成时间线上的时间，再换成调整层里的第几秒。
      const local = (k: number) => round(Math.min(clip.duration, under.start + localAt(under, u0 + k / fps) - clip.start));
      const keys = result.points.map((p, k) => ({ t: local(k), x: round(p.x), y: round(p.y) }));
      const thin = simplifyPath(keys).slice(0, 300);
      const gone = (["maskX", "maskY"] as const).flatMap((prop) => (clip.keys[prop] ?? []).filter((k) => k.t >= start - 1e-6).map((k) => ({ type: "set_key", id: clip.id, prop, t: k.t, v: null })));
      const ops = [...gone, ...thin.flatMap((k) => [{ type: "set_key", id: clip.id, prop: "maskX", t: k.t, v: k.x }, { type: "set_key", id: clip.id, prop: "maskY", t: k.t, v: k.y }])];
      const next = this.apply(timelineId, ops);
      const seconds = round((thin.at(-1)?.t ?? start) - start);
      return { timeline: next, seconds, ...(result.lostAt !== undefined ? { lostAt: local(result.lostAt) } : {}) };
    } finally {
      rmSync(raw, { force: true });
    }
  }

  /**
   * 轻量副本：给这条时间线里的视频各转一份 360 高的小文件，后台一个一个做。
   * 预览用小的，拖动和播放不卡；导出永远用原片。动效片段（带透明通道）不做。
   */
  makeProxies(timelineId: string): Proxy[] {
    const timeline = this.find(timelineId);
    if (!this.ffmpeg.available) throw new RequestError("这台电脑上没有找到 ffmpeg，做不了轻量副本。装好 ffmpeg 后重启本程序。");
    const wanted = [...new Set(timeline.clips.filter((c) => c.kind === "video" && !c.motion).map((c) => c.src))].filter((src) => !this.store.data.proxies.some((p) => p.src === src && p.status !== "failed"));
    for (const src of wanted) {
      this.store.data.proxies = this.store.data.proxies.filter((p) => p.src !== src);
      this.store.data.proxies.push({ src, status: "running" });
    }
    if (wanted.length) {
      this.changed();
      this.proxyQueue = this.proxyQueue.then(async () => {
        for (const src of wanted) await this.makeProxy(src);
      });
    }
    return this.store.data.proxies;
  }
  /** 等后台的副本都做完。测试里用。 */
  proxiesDone(): Promise<void> {
    return this.proxyQueue;
  }
  private proxyQueue: Promise<void> = Promise.resolve();

  private async makeProxy(src: string): Promise<void> {
    const record = this.store.data.proxies.find((p) => p.src === src);
    if (!record) return;
    const name = `proxy-${id()}.mp4`;
    const output = join(this.store.mediaDir, name);
    try {
      // 关键帧放密一点（每半秒一个），拖动时跳得快。
      await this.run(["-hide_banner", "-loglevel", "error", "-y", "-i", this.tasks.mediaFile(src), "-vf", "scale=-2:360", "-c:v", "libx264", "-preset", "veryfast", "-crf", "30", "-g", "12", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart", output]);
      if (!existsSync(output)) throw new Error("ffmpeg 没有写出文件。");
      record.status = "ready";
      record.url = `/media/${name}`;
    } catch (error) {
      record.status = "failed";
      record.error = error instanceof Error ? error.message : String(error);
      rmSync(output, { force: true });
    }
    this.changed();
  }

  removeProxies(): void {
    for (const p of this.store.data.proxies) if (p.url) rmSync(join(this.store.mediaDir, p.url.slice(7)), { force: true });
    this.store.data.proxies = [];
    this.changed();
  }

  /**
   * 嵌套：把另一条时间线渲染成一个文件，当成一个视频片段放进这条时间线。
   * 放进来的是那一刻的样子；那边之后再改，这边不会自己变，要点“更新”重新渲染。
   */
  async nest(timelineId: string, childId: string, input: { trackId?: string; start?: number } = {}): Promise<Timeline> {
    if (timelineId === childId) throw new RequestError("不能把一条时间线嵌套进它自己。");
    this.find(timelineId);
    const rendered = await this.renderNest(childId);
    return this.apply(timelineId, [{ type: "add_clip", kind: "video", src: rendered.url, name: `嵌套：${rendered.title}`, trackId: input.trackId, start: input.start, sourceDuration: rendered.seconds, hasAudio: true, nest: { timelineId: childId, revision: rendered.revision } }]);
  }

  /** 那条时间线改过以后，重新渲染一遍，换掉这个片段的内容。片段在这边的位置不动；新的比原来短的话，片段跟着缩短。 */
  async refreshNest(timelineId: string, clipId: string): Promise<Timeline> {
    const timeline = this.find(timelineId);
    const clip = timeline.clips.find((c) => c.id === clipId);
    if (!clip?.nest) throw new RequestError("这个片段不是嵌套进来的。");
    if (clip.ramp) throw new RequestError("这个片段做了变速曲线，先把曲线去掉再更新。");
    if (timeline.tracks.find((t) => t.id === clip.trackId)?.locked) throw new RequestError("这个片段所在的轨锁住了。");
    const rendered = await this.renderNest(clip.nest.timelineId);
    const past = this.history.get(timelineId) ?? [];
    past.push({ tracks: timeline.tracks, clips: timeline.clips, range: timeline.range ?? null, markers: timeline.markers ?? [], buses: timeline.buses ?? [] });
    this.history.set(timelineId, past.slice(-UNDO_DEPTH));
    const speed = clip.speed && clip.speed > 0 ? clip.speed : 1;
    const offset = Math.min(clip.offset, Math.max(0, rendered.seconds - 0.1));
    timeline.clips = timeline.clips.map((c) => (c.id === clipId ? { ...c, src: rendered.url, sourceDuration: rendered.seconds, offset, duration: Math.round(Math.min(c.duration, (rendered.seconds - offset) / speed) * 1000) / 1000, nest: { timelineId: clip.nest!.timelineId, revision: rendered.revision } } : c));
    timeline.revision += 1;
    timeline.updatedAt = new Date().toISOString();
    this.changed();
    return timeline;
  }

  private async renderNest(childId: string): Promise<{ url: string; seconds: number; revision: number; title: string }> {
    const child = structuredClone(this.ready(childId));
    const size = renderSize(child, Math.min(1080, Math.min(child.width, child.height)));
    this.check(child, size);
    const name = `nest-${id()}.mp4`;
    const output = join(this.store.mediaDir, name);
    const plan = renderPlan(child, (src) => this.tasks.mediaFile(src), output, { ...size, fps: child.fps, crf: 16 });
    await this.run(plan.args);
    const probe = existsSync(output) ? await this.ffprobe(output) : null;
    if (!probe?.seconds) {
      rmSync(output, { force: true });
      throw new RequestError(`“${child.title}”渲染不出来，嵌套不了。先去那条时间线试着导出一次，看它报什么错。`);
    }
    return { url: `/media/${name}`, seconds: probe.seconds, revision: child.revision, title: child.title };
  }

  endOf(timelineId: string, trackId: string): number {
    return trackEnd(this.find(timelineId), trackId);
  }

  private changed(): void {
    this.store.save();
    this.tasks.emit("change");
  }
}

/** 从 ebur128 的总结里读整体响度和峰值。 */
function readLoudness(log: string): { loudness: number; peak: number } | null {
  const at = log.lastIndexOf("Summary:");
  if (at < 0) return null;
  const summary = log.slice(at);
  const loudness = Number(/I:\s+(-?[\d.]+) LUFS/.exec(summary)?.[1]);
  const peak = Number(/Peak:\s+(-?[\d.]+) dBFS/.exec(summary)?.[1]);
  // 全程没声音时量出来是 -70，那不是一个有意义的响度。
  return Number.isFinite(loudness) && loudness > -69 ? { loudness, peak: Number.isFinite(peak) ? peak : 0 } : null;
}
