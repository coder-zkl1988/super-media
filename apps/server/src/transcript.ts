import { randomUUID } from "node:crypto";
import { readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { StoryError, applyTimelineOps, assembleSystemPrompt, cutOps, extractJson, highlightsMessage, normalizeTimelineOps, readHighlights, readMediaInfo, readTranscription, sourceUsed, selectModel, speedOf, subtitleLines, wordsInClip, type Highlight, type Range, type Skill, type Timeline, type Transcript } from "@super-media/core";
import { ApiError, chat } from "./openai";
import type { Store } from "./store";
import { RequestError, type TaskManager } from "./tasks";
import type { TimelineManager } from "./timeline";

const LIMIT = 24 * 1024 * 1024;

/**
 * 语音识别和文字剪辑。
 *
 * 识别不在本机做，发给用户接的语音识别模型（通用的 /audio/transcriptions），要它带回每个词的时间。
 * 结果按素材文件存，同一段素材不管剪成几段、放在哪都能复用，不用重新识别、重新花钱。
 */
/** 切条时能换成的画幅。same 是和原来一样。 */
const SHORT_RATIOS = ["same", "9:16", "3:4", "1:1", "16:9"];

export class TranscriptManager {
  private running = new Set<string>();

  constructor(
    private store: Store,
    private tasks: TaskManager,
    private timelines: TimelineManager,
    private skills: () => Skill[],
  ) {}

  get busy(): string[] {
    return [...this.running];
  }

  async transcribe(src: string, modelId?: string): Promise<Transcript> {
    const file = this.tasks.mediaFile(src);
    if (this.running.has(src)) throw new RequestError("这段素材正在识别。");
    const { models, settings, providers } = this.store.data;
    const picked = modelId ? models.find((m) => m.id === modelId && m.enabled && m.modes.includes("transcribe")) : selectModel(models, { category: "speech", mode: "transcribe", preference: settings.preference.speech, prefer: settings.defaultModels?.speech }).chosen?.model;
    if (modelId && !picked) throw new RequestError("选的这个模型不能做语音识别。");
    const model = picked;
    if (!model) throw new RequestError("还没有能做语音识别的模型。接一个（名字里通常带 whisper 或 transcribe），类别会自动认成配音，用法是“语音识别”。");
    const provider = providers.find((p) => p.id === model.providerId);
    const apiKey = this.store.key(model.providerId);
    if (!provider || !apiKey) throw new RequestError(`模型 ${model.name} 所在的接口没有配好密钥。`);

    this.running.add(src);
    this.tasks.emit("change");
    const audio = join(tmpdir(), `sm-audio-${randomUUID()}.mp3`);
    try {
      // 先把声音抽成一个小文件：视频文件动辄几百兆，接口收不了，也没必要把画面发出去。
      const extracted = this.timelines.ffmpeg.available && (await this.timelines.extractAudio(file, audio));
      const upload = extracted ? audio : file;
      if (statSync(upload).size > LIMIT) {
        throw new RequestError(extracted ? "这段声音太长了，抽出来还是超过 24MB。先把素材切短再识别。" : "这个文件超过 24MB，又没有 ffmpeg 可以把声音单独抽出来。装上 ffmpeg 再试。");
      }
      const bytes = readFileSync(upload);
      const form = new FormData();
      form.set("model", model.name);
      form.set("response_format", "verbose_json");
      form.append("timestamp_granularities[]", "word");
      form.set("file", new Blob([bytes], { type: extracted ? "audio/mpeg" : (readMediaInfo(bytes)?.mime ?? "application/octet-stream") }), extracted ? "audio.mp3" : basename(file));
      let response: Response;
      try {
        response = await fetch(`${provider.baseUrl.replace(/\/+$/, "")}/audio/transcriptions`, { method: "POST", headers: { Authorization: `Bearer ${apiKey}` }, body: form, signal: AbortSignal.timeout(600_000) });
      } catch (error) {
        throw new ApiError(`连不上语音识别服务：${(error as Error).message}`, null);
      }
      const text = await response.text();
      if (!response.ok) throw new ApiError(`语音识别服务返回 ${response.status}`, response.status, text.slice(0, 2000));
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        throw new ApiError("语音识别服务返回的不是 JSON", response.status, text.slice(0, 2000));
      }
      let words;
      try {
        words = readTranscription(body);
      } catch (error) {
        throw new ApiError((error as Error).message, response.status, text.slice(0, 2000));
      }
      // 接口分了说话人的，先叫“说话人 A”“说话人 B”，用户再改名字。
      const heard = [...new Set(words.flatMap((w) => (w.speaker ? [w.speaker] : [])))];
      const transcript: Transcript = { id: randomUUID().slice(0, 8), src, words, language: typeof (body as { language?: unknown }).language === "string" ? (body as { language: string }).language : undefined, modelId: model.id, at: new Date().toISOString(), ...(heard.length ? { speakers: Object.fromEntries(heard.map((k) => [k, `说话人 ${k}`])) } : {}) };
      this.store.data.transcripts = [transcript, ...this.store.data.transcripts.filter((t) => t.src !== src)];
      model.verify = { state: "verified", at: transcript.at, checks: { ...model.verify.checks, transcribe: "ok" } };
      this.store.save();
      return transcript;
    } finally {
      rmSync(audio, { force: true });
      this.running.delete(src);
      this.tasks.emit("change");
    }
  }

  /**
   * 删词：把素材里的这几段从片段里剪掉，后面的往前合拢。
   * 一次可以剪好几个片段（同一段素材被剪开后就是好几个片段），合成一步，撤销一下全回来。
   */
  cut(timelineId: string, cuts: Array<{ clipId: string; ranges: Range[] }>): Timeline {
    const makeId = () => randomUUID().slice(0, 8);
    let work = this.timelines.find(timelineId);
    const all: unknown[] = [];
    try {
      // 每剪一个片段，后面片段的位置就变了，所以下一个要在剪完的结果上接着算。
      for (const cut of cuts) {
        const ops = cutOps(work, cut.clipId, cut.ranges, makeId);
        if (ops.length === 0) continue;
        work = applyTimelineOps(work, normalizeTimelineOps(work, ops, makeId), new Date().toISOString());
        all.push(...ops);
      }
    } catch (error) {
      throw new RequestError((error as Error).message);
    }
    if (all.length === 0) throw new RequestError("选中的词不在这个片段用到的那段素材里。");
    return this.timelines.apply(timelineId, all);
  }

  /** 长内容切短片：让对话模型从识别出的句子里挑几段。它只回行号，我们核对后自己取时间和文字。 */
  async highlights(timelineId: string, clipId: string): Promise<Highlight[]> {
    const timeline = this.timelines.find(timelineId);
    const clip = timeline.clips.find((c) => c.id === clipId);
    if (!clip) throw new RequestError("找不到这个片段。");
    const transcript = this.store.data.transcripts.find((t) => t.src === clip.src);
    if (!transcript) throw new RequestError("这段素材还没有识别过，先识别。");
    const lines = subtitleLines(wordsInClip(clip, transcript.words), 24);
    if (lines.length < 4) throw new RequestError("这个片段里的话太少了，没什么可挑的。");
    const { models, settings, providers } = this.store.data;
    const model = selectModel(models, { category: "chat", mode: "text", preference: settings.preference.chat, prefer: settings.defaultModels?.chat }).chosen?.model;
    const provider = model && providers.find((p) => p.id === model.providerId);
    const apiKey = model && this.store.key(model.providerId);
    if (!model || !provider || !apiKey) throw new RequestError("挑片段需要一个对话模型。去“设置 · 模型与接口”接一个。");
    const system = assembleSystemPrompt({ models, skills: this.skills(), task: "从一段口播里挑出适合单独剪成短视频的段落" });
    const answer = (await chat({ baseUrl: provider.baseUrl, apiKey }, model.name, [{ role: "system", content: system }, { role: "user", content: highlightsMessage(lines, 5) }], { timeoutMs: 180_000 })).text;
    let picks: Highlight[];
    try {
      picks = readHighlights(extractJson(answer), lines);
    } catch (error) {
      throw error instanceof StoryError ? new ApiError(error.message, null, error.raw) : error;
    }
    if (picks.length === 0) throw new ApiError("模型没有挑出能用的段落（行号不对，或者太短太长）。可以再试一次。", null, answer.slice(0, 2000));
    return picks;
  }

  /**
   * 长视频切条：挑中的几段各自另存成一条新的时间线，画幅可以换（比如竖屏 9:16）。
   * 换画幅时画面取中间放大到铺满，不留黑边；放大多少按素材本身的宽高算。
   */
  async shorts(timelineId: string, clipId: string, picks: Array<Range & { title: string }>, ratio: string): Promise<Timeline[]> {
    if (picks.length === 0) throw new RequestError("先挑出要做成短片的段落。");
    if (picks.length > 8) throw new RequestError("一次最多做 8 条。");
    const timeline = this.timelines.find(timelineId);
    const clip = timeline.clips.find((c) => c.id === clipId);
    if (!clip || !clip.sourceDuration) throw new RequestError("找不到这个片段。");
    const target = SHORT_RATIOS.includes(ratio) ? ratio : "same";
    let cover = 1;
    if (target !== "same") {
      const info = await this.timelines.probe(clip.src).catch(() => null);
      const [w, h] = target.split(":").map(Number) as [number, number];
      const have = info?.width && info.height ? info.width / info.height : timeline.width / timeline.height;
      const want = w / h;
      cover = Math.round((have > want ? have / want : want / have) * 1000) / 1000;
    }
    for (const p of picks) if (!(Number.isFinite(p.from) && Number.isFinite(p.to) && p.to > p.from)) throw new RequestError("有一段的起止时间不对。");
    return picks.map((p) => this.short(timelineId, clipId, p, p.title, target === "same" ? undefined : { ratio: target, cover }));
  }

  /**
   * 只要高光的混剪：挑出来的几段（素材里的时间）按先后接在一条新时间线的主轨上，每段前后留一点气口，
   * 段和段之间硬切。原来的时间线不动。
   */
  async montage(timelineId: string, clipId: string, picks: Range[], ratio: string, title: string): Promise<Timeline> {
    const timeline = this.timelines.find(timelineId);
    const clip = timeline.clips.find((c) => c.id === clipId);
    if (!clip || !clip.sourceDuration) throw new RequestError("找不到这个片段。");
    const valid = picks.filter((p) => Number.isFinite(p.from) && Number.isFinite(p.to) && p.to > p.from);
    if (valid.length < 2) throw new RequestError("混剪至少要两段。");
    if (valid.length > 20) throw new RequestError("一次最多混 20 段。");
    const target = SHORT_RATIOS.includes(ratio) ? ratio : "same";
    let cover = 1;
    if (target !== "same") {
      const info = await this.timelines.probe(clip.src).catch(() => null);
      const [w, h] = target.split(":").map(Number) as [number, number];
      const have = info?.width && info.height ? info.width / info.height : timeline.width / timeline.height;
      cover = Math.round((have > w / h ? have / (w / h) : w / h / have) * 1000) / 1000;
    }
    const speed = speedOf(clip);
    const round = (n: number) => Math.round(n * 1000) / 1000;
    const lo = clip.offset;
    const hi = clip.offset + sourceUsed(clip);
    const pieces = [...valid]
      .sort((a, b) => a.from - b.from)
      .map((p) => ({ from: Math.max(lo, p.from - 0.15), to: Math.min(hi, p.to + 0.3) }))
      .filter((p) => p.to - p.from > 0.5);
    if (pieces.length < 2) throw new RequestError("挑出来的段落不在这个片段用到的素材里。");
    // 前后留的气口可能让相邻两段重叠，重叠的地方并成一段。
    const merged: Range[] = [];
    for (const p of pieces) {
      const last = merged[merged.length - 1];
      if (last && p.from <= last.to) last.to = Math.max(last.to, p.to);
      else merged.push({ ...p });
    }
    const made = this.timelines.create(timeline.projectId, title.slice(0, 40) || `${clip.name.slice(0, 20)} 高光混剪`, target === "same" ? `${timeline.width}:${timeline.height}` : target);
    const keys = cover > 1.001 && clip.kind !== "audio" ? { scale: [{ t: 0, v: Math.min(8, cover) }] } : {};
    let at = 0;
    const ops = merged.map((p) => {
      const duration = round((p.to - p.from) / speed);
      const op = { type: "add_clip", clip: { ...clip, id: `clip-${randomUUID().slice(0, 8)}`, trackId: clip.kind === "audio" ? "a1" : "v1", start: round(at), offset: round(p.from), duration, keys, fadeIn: 0, fadeOut: 0, transition: { type: "none", duration: clip.transition.duration } } };
      at += duration;
      return op;
    });
    return this.timelines.apply(made.id, ops);
  }

  /** 说话人：改名字（编号到名字），或者把素材里 from 到 to 秒之间的词标成 speaker 说的。 */
  speakers(id: string, input: { names?: Record<string, unknown>; assign?: { from: number; to: number; speaker: string } }): Transcript {
    const transcript = this.store.data.transcripts.find((t) => t.id === id);
    if (!transcript) throw new RequestError("找不到这份识别结果。");
    if (input.assign) {
      const { from, to, speaker } = input.assign;
      if (!/^[A-Z]$/.test(speaker)) throw new RequestError("说话人的编号是一个大写字母（A 到 Z）。");
      if (!(Number.isFinite(from) && Number.isFinite(to) && to > from)) throw new RequestError("要说清楚是哪一段。");
      let hit = 0;
      transcript.words = transcript.words.map((w) => (w.start >= from - 0.01 && w.end <= to + 0.01 ? (hit++, { ...w, speaker }) : w));
      if (!hit) throw new RequestError("这一段里没有识别出的词。");
      transcript.speakers = { ...transcript.speakers, [speaker]: transcript.speakers?.[speaker] ?? `说话人 ${speaker}` };
    }
    if (input.names) {
      const names = { ...transcript.speakers };
      for (const [key, value] of Object.entries(input.names)) {
        if (!/^[A-Z]$/.test(key)) continue;
        const name = typeof value === "string" ? value.trim().slice(0, 20) : "";
        if (name) names[key] = name;
      }
      transcript.speakers = names;
    }
    this.store.save();
    this.tasks.emit("change");
    return transcript;
  }

  /** 把片段里的一段素材另存成一条新的时间线。原来的时间线不动。frame 给了就换成那个画幅，画面放大 cover 倍铺满。 */
  short(timelineId: string, clipId: string, range: Range, title: string, frame?: { ratio: string; cover: number }): Timeline {
    const timeline = this.timelines.find(timelineId);
    const clip = timeline.clips.find((c) => c.id === clipId);
    if (!clip || !clip.sourceDuration) throw new RequestError("找不到这个片段。");
    const speed = speedOf(clip);
    // 前后各留一点气口，但不超出这个片段用到的那段素材。
    const from = Math.max(clip.offset, range.from - 0.15);
    const to = Math.min(clip.offset + sourceUsed(clip), range.to + 0.3);
    if (!(to - from > 0.5)) throw new RequestError("这一段不在这个片段用到的素材里。");
    const made = this.timelines.create(timeline.projectId, title, frame?.ratio ?? `${timeline.width}:${timeline.height}`);
    const round = (n: number) => Math.round(n * 1000) / 1000;
    const keys = frame && frame.cover > 1.001 && clip.kind !== "audio" ? { scale: [{ t: 0, v: Math.min(8, frame.cover) }] } : {};
    return this.timelines.apply(made.id, [{ type: "add_clip", clip: { ...clip, id: `clip-${randomUUID().slice(0, 8)}`, trackId: clip.kind === "audio" ? "a1" : "v1", start: 0, offset: round(from), duration: round((to - from) / speed), keys, fadeIn: 0, fadeOut: 0, transition: { type: "none", duration: clip.transition.duration } } }]);
  }
}
