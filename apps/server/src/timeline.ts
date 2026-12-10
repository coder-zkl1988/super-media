import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  TimelineError,
  applyTimelineOps,
  emptyTimeline,
  normalizeTimelineOps,
  readImageInfo,
  readMediaInfo,
  renderPlan,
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
import type { Store } from "./store";
import { RequestError, type TaskManager } from "./tasks";

const id = () => randomUUID().slice(0, 8);
const UNDO_DEPTH = 50;
const MAX_VERSIONS = 30;

export interface ExportRecord {
  id: string;
  timelineId: string;
  title: string;
  status: "running" | "succeeded" | "failed" | "cancelled";
  /** 0 到 100。 */
  progress: number;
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
  check?: { seconds: number; width: number; height: number; hasAudio: boolean; problems: string[]; /** 实测的整体响度（LUFS）和峰值（dBFS）。量不出来就没有。 */ loudness?: number; peak?: number };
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
}

/**
 * 时间线的服务端：保存、改动、撤销、版本，以及用 ffmpeg 导出。
 *
 * ffmpeg 是外面的程序，机器上可能没装。没装时剪辑照常能用，只是读不出部分素材的时长、不能导出，
 * 界面上会直接说明要装什么。
 */
export class TimelineManager {
  private history = new Map<string, Array<Pick<Timeline, "tracks" | "clips">>>();
  private jobs = new Map<string, ChildProcess>();
  ffmpeg: { available: boolean; version?: string } = { available: false };

  constructor(
    private store: Store,
    private tasks: TaskManager,
    /** ffmpeg 和 ffprobe 的命令名或路径。测试里用不存在的名字来模拟没装。 */
    private bin = { ffmpeg: process.env.SUPER_MEDIA_FFMPEG ?? "ffmpeg", ffprobe: process.env.SUPER_MEDIA_FFPROBE ?? "ffprobe" },
  ) {
    for (const record of store.data.exports) {
      if (record.status === "running") {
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
        this.tasks.emit("change");
        resolve();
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
      for (const op of ops) if (op.type === "add_clip") this.tasks.mediaFile(op.clip.src);
      applyTimelineOps(timeline, ops, timeline.updatedAt);
      return ops;
    } catch (error) {
      throw error instanceof TimelineError ? new RequestError(error.message) : error;
    }
  }

  apply(timelineId: string, input: unknown): Timeline {
    const timeline = this.find(timelineId);
    const ops = this.prepare(timelineId, input);
    const next = applyTimelineOps(timeline, ops, new Date().toISOString());
    const past = this.history.get(timelineId) ?? [];
    past.push({ tracks: timeline.tracks, clips: timeline.clips });
    this.history.set(timelineId, past.slice(-UNDO_DEPTH));
    Object.assign(timeline, next);
    this.changed();
    return timeline;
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

  private restore(timeline: Timeline, state: Pick<Timeline, "tracks" | "clips">): void {
    timeline.tracks = structuredClone(state.tracks);
    timeline.clips = structuredClone(state.clips);
    timeline.revision += 1;
    timeline.updatedAt = new Date().toISOString();
    this.changed();
  }

  // ---- 版本 ----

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
    past.push({ tracks: timeline.tracks, clips: timeline.clips });
    this.history.set(timelineId, past.slice(-UNDO_DEPTH));
    this.restore(timeline, version);
    return timeline;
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
      execFile(this.bin.ffprobe, ["-v", "error", "-show_entries", "format=duration:stream=codec_type,width,height", "-of", "json", file], { timeout: 20_000 }, (error, stdout) => {
        if (error) return resolve(null);
        try {
          const data = JSON.parse(stdout) as { format?: { duration?: string }; streams?: Array<{ codec_type?: string; width?: number; height?: number }> };
          const video = data.streams?.find((s) => s.codec_type === "video");
          const audio = data.streams?.some((s) => s.codec_type === "audio") ?? false;
          const seconds = Number(data.format?.duration);
          if (!video && !audio) return resolve(null);
          resolve({ kind: video ? "video" : "audio", seconds: Number.isFinite(seconds) ? Math.round(seconds * 1000) / 1000 : null, hasAudio: audio, width: video?.width ?? null, height: video?.height ?? null });
        } catch {
          resolve(null);
        }
      });
    });
  }

  /** 把一个文件放上时间线。不说放哪条轨就按类型挑第一条没锁的，接在末尾。 */
  async addMedia(timelineId: string, input: { src: string; name?: string; trackId?: string; start?: number; duration?: number }): Promise<Timeline> {
    const info = await this.probe(input.src);
    if (info.kind !== "image" && !info.seconds) throw new RequestError("读不出这个文件有多长。装上 ffmpeg 后再试，或者换成 MP4。");
    return this.apply(timelineId, [{ type: "add_clip", kind: info.kind, src: input.src, name: input.name, trackId: input.trackId, start: input.start, duration: input.duration, sourceDuration: info.seconds ?? undefined, hasAudio: info.hasAudio }]);
  }

  /**
   * 镜头表“送去剪辑”：按镜头顺序排上主轨。有视频的用视频，没有的用关键帧撑满这个镜头的时长，
   * 两样都没有的镜头跳过并告诉用户。
   */
  async fromScript(script: Script): Promise<{ timeline: Timeline; skipped: number }> {
    const timeline = this.create(script.projectId, script.title, script.ratio);
    const ops: unknown[] = [];
    let skipped = 0;
    for (const [i, shot] of script.shots.entries()) {
      const name = `${String(i + 1).padStart(2, "0")} ${shot.description.slice(0, 12)}`;
      const video = this.tasks.tasks.find((t) => t.id === shot.videoTaskId && t.status === "succeeded");
      const keyframe = this.tasks.tasks.find((t) => t.id === shot.keyframeTaskId && t.status === "succeeded");
      const clip = video?.outputs[(video.pick ?? 1) - 1] ?? video?.outputs[0];
      const still = keyframe?.outputs[(keyframe.pick ?? 1) - 1] ?? keyframe?.outputs[0];
      if (clip) {
        const info = await this.probe(clip.url);
        ops.push({ type: "add_clip", kind: "video", src: clip.url, name, trackId: "v1", sourceDuration: info.seconds ?? shot.seconds, hasAudio: info.hasAudio });
      } else if (still) {
        ops.push({ type: "add_clip", kind: "image", src: still.url, name, trackId: "v1", duration: shot.seconds });
      } else skipped += 1;
    }
    if (ops.length) this.apply(timeline.id, ops);
    this.history.delete(timeline.id);
    return { timeline, skipped };
  }

  // ---- 导出 ----

  startExport(timelineId: string, short: number): ExportRecord {
    const timeline = this.find(timelineId);
    if (!this.ffmpeg.available) throw new RequestError("这台电脑上没有找到 ffmpeg，导不出视频。装好 ffmpeg（并确认在命令行里能直接运行 ffmpeg）后重启本程序。");
    if (timelineDuration(timeline) <= 0) throw new RequestError("时间线是空的，没有可以导出的东西。");
    if (![480, 720, 1080, 1440, 2160].includes(short)) throw new RequestError("清晰度只能是 480、720、1080、1440 或 2160。");
    const size = renderSize(timeline, short);
    const record: ExportRecord = { id: id(), timelineId, title: timeline.title, status: "running", progress: 0, ...size, fps: timeline.fps, duration: timelineDuration(timeline), notes: [], createdAt: new Date().toISOString() };
    const name = `export-${record.id}.mp4`;
    const output = join(this.store.mediaDir, name);
    let plan;
    const resolve = (src: string) => this.tasks.mediaFile(src);
    try {
      plan = renderPlan(timeline, resolve, output, { ...size, fps: timeline.fps });
    } catch (error) {
      throw error instanceof RequestError ? new RequestError(`有一个片段的素材文件找不到了，导不出来。把它删掉或者换一个素材。`) : new RequestError((error as Error).message);
    }
    record.notes = plan.notes;
    this.store.data.exports.unshift(record);
    this.changed();

    const render = (plan: RenderPlan) => {
      const child = spawn(this.bin.ffmpeg, plan.args, { stdio: ["ignore", "pipe", "pipe"] });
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
          const progress = Math.min(99, Math.round((Number(match[1]) / 1e6 / plan.duration) * 100));
          if (progress !== record.progress) {
            record.progress = progress;
            this.tasks.emit("change");
          }
        }
      });
      const finish = (status: ExportRecord["status"], error?: ExportRecord["error"]) => {
        if (record.status !== "running") return;
        this.jobs.delete(record.id);
        record.status = status;
        record.error = error;
        record.finishedAt = new Date().toISOString();
        if (status !== "succeeded") rmSync(output, { force: true });
        this.changed();
      };
      child.on("error", (error) => finish("failed", { message: `ffmpeg 启动不了：${error.message}` }));
      child.on("close", (code, signal) => {
        if (signal) return finish(signal === "SIGTERM" ? "cancelled" : "failed", { message: `ffmpeg 被系统中断了（${signal}）。可能是内存不够，试试降低清晰度。`, raw: log.slice(-2000) });
        if (code !== 0 || !existsSync(output)) return finish("failed", { message: "ffmpeg 导出时出错了。下面是它最后说的话。", raw: log.slice(-2000) });
        void this.ffprobe(output).then((probe) => {
          record.url = `/media/${name}`;
          record.bytes = statSync(output).size;
          record.progress = 100;
          // 导出完看一眼文件本身：长度、尺寸、有没有声音，和要的对不对。
          if (probe) {
            const problems: string[] = [];
            if (probe.seconds === null || Math.abs(probe.seconds - plan.duration) > 0.3) problems.push(`时间线是 ${plan.duration} 秒，导出的文件是 ${probe.seconds ?? "读不出"} 秒`);
            if (probe.width !== size.width || probe.height !== size.height) problems.push(`要的是 ${size.width}×${size.height}，文件是 ${probe.width}×${probe.height}`);
            if (!probe.hasAudio) problems.push("文件里没有声音轨");
            record.check = { seconds: probe.seconds ?? 0, width: probe.width ?? 0, height: probe.height ?? 0, hasAudio: probe.hasAudio, problems };
          }
          // 再实测一遍响度。设了响度目标的，差得多就说出来。
          void this.measureLoudness(output).then((measured) => {
            if (record.check && measured) {
              Object.assign(record.check, measured);
              const target = timeline.loudness;
              if (typeof target === "number" && Math.abs(measured.loudness - target) > 2) record.check.problems.push(`响度目标是 ${target} LUFS，实测是 ${measured.loudness} LUFS。内容太短或者太安静时拉不准。`);
            }
            finish("succeeded");
          });
        });
      });
    };

    // 设了响度目标：先只把声音混一遍量出现在多响，再按差多少整体加减。
    const target = timeline.loudness;
    if (typeof target === "number") {
      void this.run(renderPlan(timeline, resolve, output, { ...size, fps: timeline.fps, measure: true }).args).then((log) => {
        if (record.status !== "running") return;
        const measured = readLoudness(log);
        if (!measured) record.notes = [...record.notes, "量不出这条片子的响度（可能全程没有声音），响度目标没有生效。"];
        render(measured ? renderPlan(timeline, resolve, output, { ...size, fps: timeline.fps, gain: target - measured.loudness }) : plan);
      });
    } else render(plan);
    return record;
  }

  /** 用 ffmpeg 的 ebur128 量一个文件的整体响度和峰值。 */
  measureLoudness(file: string): Promise<{ loudness: number; peak: number } | null> {
    return this.run(["-hide_banner", "-nostats", "-i", file, "-af", "ebur128=peak=true", "-f", "null", "-"]).then(readLoudness);
  }

  /** 跑一次 ffmpeg，拿它说的话。失败了返回空字符串。 */
  private run(args: string[]): Promise<string> {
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

  cancelExport(exportId: string): void {
    const child = this.jobs.get(exportId);
    const record = this.store.data.exports.find((e) => e.id === exportId);
    if (child) return void child.kill("SIGTERM");
    // 还在量响度、没开始出画面的时候取消：直接记成取消，量完之后不会再往下走。
    if (record?.status !== "running") throw new RequestError("这次导出已经结束了。");
    record.status = "cancelled";
    record.finishedAt = new Date().toISOString();
    this.changed();
  }

  removeExport(exportId: string): void {
    const record = this.store.data.exports.find((e) => e.id === exportId);
    if (!record) throw new RequestError("找不到这次导出。");
    if (record.status === "running") throw new RequestError("还在导出，先取消。");
    if (record.url) rmSync(join(this.store.mediaDir, record.url.slice("/media/".length)), { force: true });
    this.store.data.exports = this.store.data.exports.filter((e) => e.id !== exportId);
    this.changed();
  }

  /** 新片段默认接在哪：这条轨的末尾。给界面和助手用。 */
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
