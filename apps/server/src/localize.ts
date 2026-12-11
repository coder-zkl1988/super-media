import { StoryError, assembleSystemPrompt, extractJson, footageCredit, readTranslation, selectModel, translateMessage, type Clip, type Skill, type Timeline } from "@super-media/core";
import { ApiError, chat } from "./openai";
import type { Store } from "./store";
import { RequestError, type TaskManager } from "./tasks";
import type { TimelineManager } from "./timeline";

export interface DubStatus {
  timelineId: string;
  done: number;
  total: number;
  running: boolean;
  /** 需要用户知道的事：哪几句念不完被截短了、哪几句没生成出来。 */
  notes: string[];
  error?: string;
}

/**
 * 交付前的本地化：翻译字幕、按字幕配音、列出这条片子用了哪些模型。
 *
 * 字幕就是时间线上“文字”片段，一条轨是一种语言。
 */
export class LocalizeManager {
  private dubs = new Map<string, DubStatus>();
  private abort = new AbortController();

  constructor(
    private store: Store,
    private tasks: TaskManager,
    private timelines: TimelineManager,
    private skills: () => Skill[],
  ) {}

  get status(): DubStatus[] {
    return [...this.dubs.values()];
  }

  dispose(): void {
    this.abort.abort();
  }

  /** 一条轨上的字幕，按时间排好。 */
  private lines(timeline: Timeline, trackId: string): Clip[] {
    const track = timeline.tracks.find((t) => t.id === trackId);
    if (!track) throw new RequestError("找不到这条轨。");
    const lines = timeline.clips.filter((c) => c.trackId === trackId && c.kind === "text" && c.text?.content.trim()).sort((a, b) => a.start - b.start);
    if (lines.length === 0) throw new RequestError(`“${track.name}”这条轨上没有文字。先在“文字剪辑”里把字幕加到时间线。`);
    if (lines.length > 300) throw new RequestError("这条轨上的字幕超过 300 行了，分成几条时间线再做。");
    return lines;
  }

  /**
   * 翻译一条字幕轨。只返回译文，不改时间线：文字要在界面上画成图，所以由界面拿到译文后自己加一条新轨。
   * 行数对不上就整个失败，不会出现“字幕和画面错开一行”。
   */
  async translate(timelineId: string, trackId: string, language: string): Promise<Array<{ clipId: string; start: number; duration: number; text: string }>> {
    const lang = language.trim().slice(0, 20);
    if (!lang) throw new RequestError("要说翻译成什么语言。");
    const lines = this.lines(this.timelines.find(timelineId), trackId);
    const { models, settings, providers } = this.store.data;
    const model = selectModel(models, { category: "chat", mode: "text", preference: settings.preference.chat, prefer: settings.defaultModels?.chat }).chosen?.model;
    const provider = model && providers.find((p) => p.id === model.providerId);
    const apiKey = model && this.store.key(model.providerId);
    if (!model || !provider || !apiKey) throw new RequestError("翻译需要一个对话模型。去“设置 · 模型与接口”接一个。");
    const system = assembleSystemPrompt({ models, skills: this.skills(), task: `把视频字幕翻译成${lang}` });
    const answer = (await chat({ baseUrl: provider.baseUrl, apiKey }, model.name, [{ role: "system", content: system }, { role: "user", content: translateMessage(lines.map((l) => l.text!.content.replace(/\n/g, " ")), lang) }], { timeoutMs: 180_000 })).text;
    let texts: string[];
    try {
      texts = readTranslation(extractJson(answer), lines.length);
    } catch (error) {
      throw new ApiError((error as Error).message, null, error instanceof StoryError ? error.raw : answer.slice(0, 2000));
    }
    return lines.map((line, i) => ({ clipId: line.id, start: line.start, duration: line.duration, text: texts[i]! }));
  }

  /**
   * 按一条字幕轨配音：每行生成一段语音，放到一条新的声音轨上、对齐那一行的开始。
   * 念不完的先加快（最多 1.5 倍），还念不完就截到下一行开始，并且告诉用户是哪几行。
   */
  dub(timelineId: string, trackId: string, voice: string, modelId = "auto"): DubStatus {
    if (this.dubs.get(timelineId)?.running) throw new RequestError("这条时间线正在配音，等它做完。");
    const timeline = this.timelines.find(timelineId);
    const lines = this.lines(timeline, trackId);
    if (!voice.trim()) throw new RequestError("先选一个音色。");
    const trackName = timeline.tracks.find((t) => t.id === trackId)!.name;
    const status: DubStatus = { timelineId, done: 0, total: lines.length, running: true, notes: [] };
    this.dubs.set(timelineId, status);
    // 先发一个试试：没接配音模型、音色不对这类问题现在就报，不留到后台。
    const create = (line: Clip) => this.tasks.createSpeech({ prompt: line.text!.content.replace(/\n/g, " "), ratio: "1:1", count: 1, modelId, rewrite: false, speech: { voice, speed: 1 } }, { projectId: timeline.projectId });
    let first;
    try {
      first = create(lines[0]!);
    } catch (error) {
      this.dubs.delete(timelineId);
      throw error;
    }
    this.tasks.emit("change");

    void (async () => {
      const audioTrack = `a-dub-${Math.random().toString(36).slice(2, 8)}`;
      const ops: unknown[] = [{ type: "add_track", kind: "audio", id: audioTrack, name: `配音（${trackName}）`.slice(0, 40) }];
      for (const [i, line] of lines.entries()) {
        const task = await this.tasks.wait((i === 0 ? first : create(line)).id, this.abort.signal);
        const output = task.outputs[0];
        if (task.status !== "succeeded" || !output) {
          status.notes.push(`第 ${i + 1} 行“${line.text!.content.slice(0, 12)}”没生成出来。`);
        } else {
          const seconds = output.seconds ?? (await this.timelines.probe(output.url).catch(() => null))?.seconds ?? null;
          if (!seconds) status.notes.push(`第 ${i + 1} 行的配音读不出长度，没有放上时间线。`);
          else {
            // 这一行能占的时间：到下一行开始为止。
            const slot = (lines[i + 1]?.start ?? Infinity) - line.start;
            const speed = Math.min(1.5, Math.max(1, Math.ceil((seconds / slot) * 100) / 100));
            const fits = seconds / speed <= slot + 0.01;
            if (!fits) status.notes.push(`第 ${i + 1} 行“${line.text!.content.slice(0, 12)}”加快到 1.5 倍还是念不完，结尾被截掉了。把这一行的字幕改短，或者把下一行往后挪。`);
            ops.push({ type: "add_clip", kind: "audio", src: output.url, trackId: audioTrack, start: line.start, sourceDuration: seconds, speed, duration: Math.round(Math.min(seconds / speed, slot) * 1000) / 1000, name: line.text!.content.slice(0, 12) });
          }
        }
        status.done = i + 1;
        this.tasks.emit("change");
      }
      if (ops.length > 1) this.timelines.apply(timelineId, ops);
      else status.error = "一句都没配出来。看看任务中心里失败的原因。";
    })()
      .catch((error: unknown) => {
        status.error = error instanceof Error ? error.message : String(error);
      })
      .finally(() => {
        status.running = false;
        this.tasks.emit("change");
      });
    return status;
  }

  /** 这条片子里用到的生成内容各是哪个模型做的。发布时要标注“含 AI 生成内容”或者列署名时用。 */
  credits(timelineId: string): string {
    const timeline = this.timelines.find(timelineId);
    const { models, transcripts } = this.store.data;
    const name = (modelId: string) => models.find((m) => m.id === modelId)?.name ?? modelId.split(":").slice(1).join(":") ?? modelId;
    const KIND = { image: "图片", video: "视频", speech: "配音", music: "音乐和音效", voice: "克隆的声音" } as const;
    const rows = new Map<string, Set<string>>();
    const footage = new Set<string>();
    let own = 0;
    for (const clip of timeline.clips) {
      if (clip.kind === "text" || clip.kind === "adjust") continue;
      if (clip.motion) continue;
      const task = this.tasks.tasks.find((t) => t.outputs.some((o) => o.url === clip.src));
      const stock = this.store.data.footage.find((f) => f.url === clip.src);
      if (stock) {
        // 自己传的、录的算自己拍的；从参考片里提的音乐、网址导入的照样列出来。
        if (stock.provider === "mine" && !stock.credit) own += 1;
        else footage.add(footageCredit(stock));
        continue;
      }
      if (!task) {
        own += 1;
        continue;
      }
      const key = `${KIND[task.kind as keyof typeof KIND] ?? task.kind}｜${name(task.decision.modelId)}`;
      rows.set(key, new Set([...(rows.get(key) ?? []), clip.name]));
    }
    const lines = [`# ${timeline.title}：生成内容清单`, ""];
    if (rows.size === 0) lines.push("这条片子里没有用到本工具生成的内容。");
    for (const [key, clips] of [...rows.entries()].sort()) {
      const [kind, model] = key.split("｜");
      lines.push(`- ${kind}，模型 ${model}：${[...clips].slice(0, 8).join("、")}${clips.size > 8 ? ` 等 ${clips.size} 个片段` : ""}`);
    }
    const heard = new Set(timeline.clips.map((c) => c.src));
    const asr = [...new Set(transcripts.filter((t) => heard.has(t.src)).map((t) => name(t.modelId)))];
    if (asr.length) lines.push(`- 语音识别（字幕），模型 ${asr.join("、")}`);
    if (footage.size) lines.push("", "用到的免费素材（要不要署名、能不能商用，以素材站当时的许可条款为准）：", ...[...footage].map((line) => `- ${line}`));
    if (own) lines.push("", `另有 ${own} 个片段是导入的文件，来源和授权需要你自己确认。`);
    lines.push("", "这份清单只列了模型，不代表素材的版权归属。各平台对 AI 生成内容的标注要求不一样，发布前看一下平台的规定。");
    return lines.join("\n");
  }
}
