import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  STAGES,
  STYLE_PRESETS,
  budgetCheck,
  directionLines,
  filmTypeOf,
  seriesNote,
  frameLookMessage,
  readFrameLooks,
  StoryError,
  assembleSystemPrompt,
  estimateCost,
  extractJson,
  citedSources,
  narrationOf,
  pipelineOf,
  proposalMessage,
  readUrls,
  slideshowRisk,
  type Source,
  readConcepts,
  readResearch,
  readScriptText,
  referenceBrief,
  researchMessage,
  scriptMessage,
  selectModel,
  type Concept,
  type LogEntry,
  type ModelRecord,
  type Production,
  type Script,
  type Skill,
  type StageId,
} from "@super-media/core";
import { ApiError, chat } from "./openai";
import type { Store } from "./store";
import type { StoryManager } from "./story";
import { RequestError, type TaskManager } from "./tasks";
import type { TimelineManager } from "./timeline";
import { PageError, readPage, search } from "./web";

const id = () => randomUUID().slice(0, 8);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const yuan = (n: number | null) => (n === null ? "算不出来" : `¥${n.toFixed(2)}`);

/** 用户让停下了。用来从一长串步骤的中间退出来。 */
class Stopped extends Error {}

/**
 * 导演模式：把一次制作按 研究 → 提案 → 脚本 → 素材 → 剪辑 → 合成 往前推。
 *
 * 三处一定停下来等人：选方案、过脚本、认花费。其余的自己往下走。
 * 脚本、镜头表、时间线、导出用的都是前面几个阶段已经有的那一套，导演只是替人按顺序点了一遍，
 * 所以中途随时可以去“分镜”“剪辑”里手动改，改完回来接着走。
 */
export class DirectorManager {
  private abort = new AbortController();

  constructor(
    private store: Store,
    private tasks: TaskManager,
    private story: StoryManager,
    private timelines: TimelineManager,
    private skills: () => Skill[],
    private allowLocalPages = false,
  ) {
    // 上次没走完就被关掉的：停在原地，让用户点“接着做”。出过的图和配音都还在，不会重新花钱。
    for (const p of store.data.productions) {
      if (p.status === "working") {
        p.status = "failed";
        p.step = undefined;
        p.error = { message: "程序在这一步中途被关掉了。点“接着做”从这一步继续，已经出好的素材不会重新出。" };
      }
    }
  }

  dispose(): void {
    this.abort.abort();
  }

  find(productionId: string): Production {
    const production = this.store.data.productions.find((p) => p.id === productionId);
    if (!production) throw new RequestError("找不到这次制作。");
    return production;
  }

  create(input: { projectId: string; brief: string; seconds: number; ratio: string; voice: string; reference?: { id: string; approach: string }; pipeline?: unknown; sources?: string; filmType?: unknown; look?: unknown; budget?: unknown; series?: { id?: string; episode?: number; total?: unknown } }): Production {
    const brief = input.brief.trim().slice(0, 1000);
    if (!this.store.data.projects.some((p) => p.id === input.projectId)) throw new RequestError("找不到这个项目。");
    if (brief.length < 4) throw new RequestError("用一句话说说想做什么片子。");
    if (!Number.isFinite(input.seconds) || input.seconds < 10 || input.seconds > 300) throw new RequestError("成片长度在 10 秒到 5 分钟之间。");
    if (!/^\d+:\d+$/.test(input.ratio)) throw new RequestError("画幅写成 16:9 这样。");
    if (!this.chatModel()) throw new RequestError("导演模式需要一个对话模型。去“设置 · 模型与接口”接一个。");
    if (input.reference && !this.store.data.references.find((r) => r.id === input.reference!.id)?.report?.approaches.some((a) => a.id === input.reference!.approach)) throw new RequestError("找不到选的那个参考做法。");
    // 片型：在这里做的那几种决定按哪条流程走；在别处做的不收，告诉用户去哪。
    const type = input.filmType === undefined || input.filmType === "" ? undefined : filmTypeOf(input.filmType);
    if (input.filmType && !type) throw new RequestError("没有这种片型。");
    if (type?.how.kind === "elsewhere") throw new RequestError(`“${type.label}”不在这里做：${type.how.where}。`);
    if (type?.how.kind === "production") input.pipeline = type.how.pipeline;
    const look = this.readLook(input.look);
    const budget = input.budget === undefined || input.budget === null || input.budget === "" ? undefined : Number(input.budget);
    if (budget !== undefined && (!Number.isFinite(budget) || budget < 0 || budget > 100_000)) throw new RequestError("预算上限写一个 0 到 100000 之间的数（元）。");
    const total = input.series?.total === undefined ? undefined : Math.round(Number(input.series.total));
    if (total !== undefined && (!Number.isFinite(total) || total < 2 || total > 50)) throw new RequestError("分集的话，一共 2 到 50 集。");
    const series = input.series?.id && input.series.episode ? { id: input.series.id, episode: input.series.episode, total: total ?? input.series.episode } : total ? { id: id(), episode: 1, total } : undefined;
    const now = new Date().toISOString();
    const pipeline = pipelineOf(input.pipeline);
    // 资料：里面的网址拿去读，剩下的字当成用户贴进来的一段资料。
    const given = (input.sources ?? "").slice(0, 20_000);
    const sourceUrls = readUrls(given);
    const sourceText = sourceUrls.reduce((text, url) => text.split(url).join(" "), given).trim().slice(0, 8000);
    // 这种流程不带旁白，就算选了音色也不配。
    if (!pipeline.narration) input.voice = "";
    const production: Production = { id: id(), projectId: input.projectId, brief, seconds: Math.round(input.seconds), ratio: input.ratio, voice: input.voice.trim().slice(0, 80), reference: input.reference, pipeline: pipeline.id, ...(type ? { filmType: type.id } : {}), ...(look ? { look } : {}), ...(budget !== undefined ? { budget: Math.round(budget * 100) / 100 } : {}), ...(series ? { series } : {}), ...(sourceUrls.length ? { sourceUrls } : {}), ...(sourceText.length >= 20 ? { sourceText } : {}), stage: "research", status: "working", taskIds: [], log: [], createdAt: now, updatedAt: now };
    this.store.data.productions.unshift(production);
    const extras = [type ? `片型“${type.label}”` : "", look ? `风格“${look.id === "custom" ? look.text.slice(0, 20) : STYLE_PRESETS.find((x) => x.id === look.id)!.label}”` : "", budget !== undefined ? `预算上限 ${yuan(production.budget!)}` : "", series ? `第 ${series.episode} 集 / 共 ${series.total} 集` : ""].filter(Boolean);
    this.note(production, "decision", `开始制作：${brief}（${production.seconds} 秒，${production.ratio}，按“${pipeline.label}”做${production.voice ? "，带旁白" : "，不要旁白"}${extras.length ? `；${extras.join("，")}` : ""}）`);
    this.go(production);
    return production;
  }

  private readLook(input: unknown): Production["look"] {
    if (input === undefined || input === null || input === "") return undefined;
    const o = (typeof input === "object" ? input : {}) as Record<string, unknown>;
    const preset = STYLE_PRESETS.find((x) => x.id === o.id);
    if (preset) return { id: preset.id, text: preset.look };
    const text = typeof o.text === "string" ? o.text.replace(/\s+/g, " ").trim().slice(0, 200) : "";
    if (o.id === "custom" && text.length >= 2) return { id: "custom", text };
    throw new RequestError("风格选一个预设，或者选“自定义”写一句。");
  }

  /** 系列的下一集：设置照这一集的来（长度、画幅、旁白、片型、风格、预算），只换要讲的内容。 */
  next(productionId: string, brief: string): Production {
    const p = this.find(productionId);
    if (!p.series) throw new RequestError("这次制作不是分集的。");
    if (p.series.episode >= p.series.total) throw new RequestError(`已经是最后一集（第 ${p.series.total} 集）了。`);
    const taken = this.store.data.productions.filter((x) => x.series?.id === p.series!.id).map((x) => x.series!.episode);
    const episode = Math.max(...taken) + 1;
    if (episode > p.series.total) throw new RequestError(`这个系列的 ${p.series.total} 集都开过了。`);
    return this.create({ projectId: p.projectId, brief, seconds: p.seconds, ratio: p.ratio, voice: p.voice, pipeline: p.pipeline, filmType: p.filmType, look: p.look, budget: p.budget, series: { id: p.series.id, episode, total: p.series.total } });
  }

  /** 同一个系列里比它早的几集，给模型看。 */
  private seriesLines(p: Production): string[] {
    if (!p.series) return [];
    const before = this.store.data.productions
      .filter((x) => x.series?.id === p.series!.id && x.series.episode < p.series!.episode)
      .sort((a, b) => a.series!.episode - b.series!.episode)
      .map((x) => ({ episode: x.series!.episode, brief: x.brief, title: x.scriptId ? this.store.data.scripts.find((s) => s.id === x.scriptId)?.title : undefined }));
    return [seriesNote(p.series, before)];
  }

  /** 用户在停下来的地方拍板。 */
  decide(productionId: string, input: Record<string, unknown>): Production {
    const p = this.find(productionId);
    if (p.status !== "waiting" || !p.waiting) throw new RequestError("现在没有在等你定的事。");
    const redo = typeof input.redo === "string" ? input.redo.trim().slice(0, 500) : "";
    if (p.waiting.kind === "concept") {
      if (redo) {
        this.note(p, "decision", `三个方案都不要，重新出。理由：${redo}`);
        p.concepts = undefined;
        this.go(p, redo);
        return p;
      }
      const concept = p.concepts?.find((c) => c.id === input.conceptId);
      if (!concept) throw new RequestError("选一个方案，或者说说哪里不满意让它重出。");
      p.conceptId = concept.id;
      p.stage = "script";
      this.note(p, "decision", `选了方案“${concept.title}”（估价 ${yuan(concept.estimate)}）`);
      this.go(p);
    } else if (p.waiting.kind === "script") {
      if (redo) {
        this.note(p, "decision", `脚本重写。理由：${redo}`);
        if (p.scriptId) this.story.remove(p.scriptId);
        p.scriptId = undefined;
        this.go(p, redo);
        return p;
      }
      if (input.approve !== true) throw new RequestError("点通过，或者说说哪里不满意让它重写。");
      const script = this.story.find(p.scriptId!);
      p.stage = "assets";
      this.note(p, "decision", `脚本通过：${script.scenes.length} 场，${script.shots.length} 个镜头`);
      this.go(p);
    } else {
      if (input.approve !== true) throw new RequestError("点同意才会开始花钱。不想做了就点停下。");
      if ((p.waiting.over || p.waiting.unknown) && input.overBudget !== true) throw new RequestError(p.waiting.over ? `估价超过了这次的预算上限 ${yuan(p.budget ?? null)}。要做就勾上“这次超过上限也做”，或者去分镜里删几个镜头再回来。` : `估价算不出来（有模型没填单价），预算上限 ${yuan(p.budget ?? null)} 管不住。要做就勾上“这次超过上限也做”。`);
      this.note(p, "decision", `同意花费：估价 ${yuan(p.waiting.estimate)}${p.waiting.over ? `，超过了上限 ${yuan(p.budget ?? null)}，你说这次也做` : p.waiting.unknown ? `，估价算不出来，上限管不住，你说照样做` : ""}`);
      this.go(p, p.waiting.over || p.waiting.unknown ? "over-approved" : "approved");
    }
    return p;
  }

  stop(productionId: string): Production {
    const p = this.find(productionId);
    if (p.status === "done" || p.status === "stopped") throw new RequestError("这次制作已经停了。");
    p.status = "stopped";
    p.step = undefined;
    p.waiting = undefined;
    this.note(p, "decision", "停下了。已经做出来的脚本、素材和时间线都留着。");
    return p;
  }

  /** 出错或者停下之后，从当前这一步接着做。 */
  resume(productionId: string): Production {
    const p = this.find(productionId);
    if (p.status !== "failed" && p.status !== "stopped") throw new RequestError("只有出错或者停下的制作才需要接着做。");
    this.note(p, "decision", `从“${STAGES.find((s) => s.id === p.stage)!.label}”接着做`);
    this.go(p);
    return p;
  }

  remove(productionId: string): void {
    const p = this.find(productionId);
    if (p.status === "working") throw new RequestError("还在做，先停下。");
    this.store.data.productions = this.store.data.productions.filter((x) => x !== p);
    this.changed(p);
  }

  /** 这次制作到现在实际花了多少。 */
  spent(p: Production): number {
    return Math.round(this.tasks.tasks.filter((t) => p.taskIds.includes(t.id)).reduce((sum, t) => sum + (t.cost ?? 0), 0) * 100) / 100;
  }

  // ---- 内部 ----

  private changed(p: Production): void {
    p.updatedAt = new Date().toISOString();
    this.store.save();
    this.tasks.emit("change");
  }

  private note(p: Production, kind: LogEntry["kind"], text: string): void {
    p.log.push({ at: new Date().toISOString(), stage: p.stage, kind, text });
    if (p.log.length > 300) p.log.splice(0, p.log.length - 300);
    this.changed(p);
  }

  private step(p: Production, text: string): void {
    this.alive(p);
    p.step = text;
    this.changed(p);
  }

  /** 用户点了停下，或者这次制作被删了，就从正在做的事里退出来。 */
  private alive(p: Production): void {
    if (p.status !== "working" || !this.store.data.productions.includes(p) || this.abort.signal.aborted) throw new Stopped();
  }

  private chatModel(vision = false): { model: ModelRecord; endpoint: { baseUrl: string; apiKey: string } } | null {
    const { models, settings, providers } = this.store.data;
    const pool = vision ? models.filter((m) => m.modes.includes("vision")) : models;
    const model = selectModel(pool, { category: "chat", mode: vision ? "vision" : "text", preference: settings.preference.chat, prefer: settings.defaultModels?.chat }).chosen?.model;
    const provider = model && providers.find((x) => x.id === model.providerId);
    const apiKey = model && this.store.key(model.providerId);
    return model && provider && apiKey ? { model, endpoint: { baseUrl: provider.baseUrl, apiKey } } : null;
  }

  private async ask(task: string, message: string): Promise<unknown> {
    const picked = this.chatModel();
    if (!picked) throw new RequestError("导演模式需要一个对话模型。去“设置 · 模型与接口”接一个。");
    const system = assembleSystemPrompt({ models: this.store.data.models, skills: this.skills(), task });
    const answer = (await chat(picked.endpoint, picked.model.name, [{ role: "system", content: system }, { role: "user", content: message }], { timeoutMs: 180_000 })).text;
    try {
      return extractJson(answer);
    } catch (error) {
      throw error instanceof StoryError ? new StoryError(error.message, answer.slice(0, 2000)) : error;
    }
  }

  /**
   * 研究用的资料：用户给的网址、用户贴的文字，加上配了搜索服务时搜出来的前几个网页。
   * 读不到的记下原因，不给模型；一个都没有就是没联网。
   */
  private async gather(p: Production): Promise<Array<Source & { text: string }>> {
    const out: Array<Source & { text: string }> = [];
    const add = (source: Omit<Source, "n">, text = "") => out.push({ ...source, n: out.length + 1, text });
    if (p.sourceText) add({ title: "你贴的资料", from: "pasted", ok: true, note: `${p.sourceText.length} 个字` }, p.sourceText);
    const targets: Array<{ url: string; from: "given" | "search"; title?: string }> = (p.sourceUrls ?? []).map((url) => ({ url, from: "given" }));
    const template = this.store.data.settings.searchUrl;
    if (template) {
      this.step(p, "正在搜资料");
      try {
        const found = await search(template, p.brief.slice(0, 80), 3);
        if (found.length === 0) this.note(p, "problem", "搜索服务没有返回结果，这次没搜到资料。");
        for (const hit of found) if (!targets.some((t) => t.url === hit.url)) targets.push({ url: hit.url, from: "search", title: hit.title });
      } catch (error) {
        if (!(error instanceof PageError)) throw error;
        this.note(p, "problem", `没搜成：${error.message}`);
      }
      this.alive(p);
    }
    for (const [i, target] of targets.entries()) {
      this.step(p, `正在读资料 ${i + 1} / ${targets.length}`);
      try {
        // 搜出来的网址不是用户自己给的，一律不读本机和内网；用户自己给的也不读，除了测试。
        const page = await readPage(target.url, { allowPrivate: this.allowLocalPages });
        add({ url: target.url, title: page.title || target.title || target.url, from: target.from, ok: true, note: `读到 ${page.text.length} 个字` }, page.text);
      } catch (error) {
        if (!(error instanceof PageError)) throw error;
        add({ url: target.url, title: target.title || target.url, from: target.from, ok: false, note: error.message });
      }
      this.alive(p);
    }
    return out;
  }

  /** 按镜头数估一下要花多少：每个镜头一张图，加上旁白的字数；要动态镜头就再加视频的秒数，要配乐就再加配乐的秒数。用的是用户在模型上填的单价。 */
  estimate(shots: number, narrationChars: number, voice: string, extra: { videoSeconds?: number; musicSeconds?: number } = {}): { amount: number | null; lines: string[] } {
    const { models, settings } = this.store.data;
    const image = selectModel(models, { category: "image", mode: "text-to-image", preference: settings.preference.image, prefer: settings.defaultModels?.image }).chosen?.model;
    const speech = voice ? selectModel(models, { category: "speech", mode: "tts", preference: settings.preference.speech, prefer: settings.defaultModels?.speech }).chosen?.model : undefined;
    const lines: string[] = [];
    let amount: number | null = 0;
    if (!image) {
      lines.push("没有能出图的模型，画面出不了。");
      amount = null;
    } else {
      const cost = estimateCost(image, shots);
      lines.push(`${shots} 张画面，用 ${image.name}：${cost.amount === null ? "这个模型没填单价，算不出来" : yuan(cost.amount)}`);
      amount = cost.amount === null ? null : amount + cost.amount;
    }
    if (voice) {
      if (!speech) lines.push("没有能配音的模型，这条片子不会有旁白。");
      else {
        const cost = estimateCost(speech, narrationChars / 1000);
        lines.push(`大约 ${narrationChars} 个字的旁白，用 ${speech.name}：${cost.amount === null ? "这个模型没填单价，算不出来" : yuan(cost.amount)}`);
        amount = amount === null || cost.amount === null ? null : amount + cost.amount;
      }
    }
    if (extra.videoSeconds) {
      const video = selectModel(models, { category: "video", mode: "first-frame", preference: settings.preference.video, prefer: settings.defaultModels?.video }).chosen?.model;
      if (!video) lines.push("没有能“图生视频”的模型，镜头会退回成静态图加推拉。");
      else {
        const cost = estimateCost(video, extra.videoSeconds);
        lines.push(`${extra.videoSeconds} 秒的动态镜头，用 ${video.name}：${cost.amount === null ? "这个模型没填单价，算不出来" : yuan(cost.amount)}`);
        amount = amount === null || cost.amount === null ? null : amount + cost.amount;
      }
    }
    if (extra.musicSeconds) {
      const music = selectModel(models, { category: "music", mode: "music", preference: settings.preference.music, prefer: settings.defaultModels?.music }).chosen?.model;
      if (!music) lines.push("没有能生成音乐的模型，这条片子不会有配乐。");
      else {
        const cost = estimateCost(music, extra.musicSeconds);
        lines.push(`${extra.musicSeconds} 秒的配乐，用 ${music.name}：${cost.amount === null ? "这个模型没填单价，算不出来" : yuan(cost.amount)}`);
        amount = amount === null || cost.amount === null ? null : amount + cost.amount;
      }
    }
    return { amount: amount === null ? null : Math.round(amount * 100) / 100, lines };
  }

  private go(p: Production, hint?: string): void {
    p.status = "working";
    p.waiting = undefined;
    p.error = undefined;
    this.changed(p);
    void this.run(p, hint)
      .catch((error: unknown) => {
        if (error instanceof Stopped) return;
        p.status = "failed";
        p.error = error instanceof StoryError || error instanceof ApiError ? { message: error.message, raw: error.raw } : { message: error instanceof Error ? error.message : String(error) };
        this.note(p, "problem", p.error.message);
      })
      .finally(() => {
        p.step = undefined;
        if (this.store.data.productions.includes(p) && !this.abort.signal.aborted) this.changed(p);
      });
  }

  private wait(p: Production, waiting: NonNullable<Production["waiting"]>): void {
    p.status = "waiting";
    p.waiting = waiting;
    p.step = undefined;
    this.changed(p);
  }

  private async run(p: Production, hint?: string): Promise<void> {
    if (p.stage === "research") {
      this.step(p, "正在做前期研究");
      const ref = p.reference && this.store.data.references.find((r) => r.id === p.reference!.id);
      const approach = ref?.report?.approaches.find((a) => a.id === p.reference!.approach);
      const sources = await this.gather(p);
      const readable = sources.filter((s) => s.ok);
      this.step(p, "正在做前期研究");
      p.research = readResearch(await this.ask("给一条视频做前期研究", researchMessage(p.brief, p.seconds, ref && approach ? referenceBrief(ref, approach) : undefined, readable, directionLines(p, this.seriesLines(p)[0]))));
      this.alive(p);
      if (sources.length) {
        const cited = citedSources(p.research.points);
        p.research.sources = sources.map(({ text: _text, ...s }) => ({ ...s, ...(s.ok ? { cited: cited.has(s.n) } : {}) }));
      }
      const web = readable.filter((s) => s.url).length;
      const failed = sources.length - readable.length;
      const how = readable.length === 0 ? `没有联网，只用了模型自己知道的${failed ? `（给的 ${failed} 个网址都没读到）` : ""}` : `读了 ${readable.length} 份资料${web ? `（其中 ${web} 个网页）` : ""}${failed ? `，另有 ${failed} 个网址没读到` : ""}，要点里引用了 ${p.research.sources!.filter((s) => s.cited).length} 份`;
      this.note(p, "auto", `研究完了：给${p.research.audience}看，${p.research.points.length} 个要点，${p.research.angles.length} 个角度。${how}${p.research.unsure.length ? `；有 ${p.research.unsure.length} 处它拿不准，需要你核实` : ""}。`);
      p.stage = "proposal";
    }

    const line = pipelineOf(p.pipeline);
    if (p.stage === "proposal") {
      this.step(p, "正在出方案");
      const concepts = readConcepts(await this.ask("给一条视频出三个方案", proposalMessage(p.brief, p.seconds, p.research!, hint, directionLines(p, this.seriesLines(p)[0]))), id);
      this.alive(p);
      // 估价是程序按镜头数和单价算的，不听模型报的数。旁白按每秒 4 个字估。
      p.concepts = concepts.map((c): Concept => {
        const e = this.estimate(c.shots, p.voice ? p.seconds * 4 : 0, p.voice, { videoSeconds: line.video ? p.seconds : 0, musicSeconds: line.music ? p.seconds : 0 });
        return { ...c, estimate: e.amount, estimateBasis: e.lines.join("；") };
      });
      this.note(p, "auto", `出了 ${p.concepts.length} 个方案：${p.concepts.map((c) => `“${c.title}”${yuan(c.estimate)}`).join("、")}。等你选。`);
      return this.wait(p, { kind: "concept" });
    }

    if (p.stage === "script") {
      const concept = p.concepts!.find((c) => c.id === p.conceptId)!;
      if (!p.scriptId) {
        this.step(p, "正在写稿子");
        const written = readScriptText(await this.ask(line.narration ? "给一条视频写旁白稿" : "给一条没有旁白的视频写画面稿", scriptMessage(p.brief, p.seconds, p.research!, concept, hint, line.narration, directionLines(p, this.seriesLines(p)[0]))), line.narration);
        this.alive(p);
        const script = this.story.create(p.projectId, written.title, written.text);
        this.story.update(script.id, { ratio: p.ratio });
        // 定了风格的话，每个镜头出图时都带上这句。
        if (p.look) script.look = p.look.text;
        if (p.series) script.episode = p.series.episode;
        p.scriptId = script.id;
        this.changed(p);
      }
      const script = this.story.find(p.scriptId);
      if (script.scenes.length === 0) {
        this.step(p, "正在划场");
        this.story.divide(script.id);
        await this.idle(p, script);
        if (script.scenes.length === 0) throw new StoryError(script.error?.message ?? "划场没有成功。", script.error?.raw);
      }
      for (const scene of script.scenes) {
        if (script.shots.some((s) => s.sceneId === scene.id)) continue;
        this.step(p, `正在给“${scene.title}”拆镜头`);
        this.story.planShots(script.id, scene.id);
        await this.idle(p, script);
        if (!script.shots.some((s) => s.sceneId === scene.id)) throw new StoryError(script.error?.message ?? `“${scene.title}”没有拆出镜头。`, script.error?.raw);
      }
      const total = script.shots.reduce((sum, s) => sum + s.seconds, 0);
      p.risk = slideshowRisk(script.shots, line.id);
      this.note(p, "auto", `脚本好了：“${script.title}”，${script.scenes.length} 场，${script.shots.length} 个镜头，镜头加起来 ${total} 秒（要的是 ${p.seconds} 秒）。等你过目，可以去“分镜”里直接改。`);
      this.note(p, p.risk.average >= 2.5 ? "problem" : "auto", `按镜头表估了一下像不像幻灯片：${p.risk.average} 分（0 最好，5 最差），${p.risk.verdict}。${p.risk.dimensions.filter((d) => d.score >= 2).map((d) => `${d.label}：${d.reason}`).join("。")}`);
      return this.wait(p, { kind: "script" });
    }

    if (p.stage === "assets") {
      const script = this.story.find(p.scriptId!);
      if (script.shots.length === 0) throw new RequestError("镜头表是空的。去“分镜”里把镜头加回来，再接着做。");
      const lines = new Map(script.shots.map((s) => [s.id, narrationOf(s.line)] as const));
      const pending = script.shots.filter((s) => !this.output(s.keyframeTaskId));
      const toSpeak = p.voice ? script.shots.filter((s) => lines.get(s.id) && !this.output(p.narration?.[s.id])) : [];
      const toMove = line.video ? script.shots.filter((s) => !this.output(s.videoTaskId)) : [];
      const length = script.shots.reduce((sum, s) => sum + s.seconds, 0);
      const needMusic = line.music && !this.output(p.musicTaskId);
      if (hint !== "approved" && hint !== "over-approved" && (pending.length > 0 || toSpeak.length > 0 || toMove.length > 0 || needMusic)) {
        // 报价按现在的镜头表算：用户过脚本的时候可能加过、删过镜头。
        const e = this.estimate(pending.length, toSpeak.reduce((n, s) => n + lines.get(s.id)!.length, 0), toSpeak.length ? p.voice : "", { videoSeconds: toMove.reduce((n, s) => n + s.seconds, 0), musicSeconds: needMusic ? Math.min(600, length) : 0 });
        const done = script.shots.length - pending.length;
        const check = budgetCheck(p.budget, this.spent(p), e.amount);
        const budgetLine = p.budget === undefined ? [] : check.over ? [`超过了这次的预算上限 ${yuan(p.budget)}（已经花了 ${yuan(this.spent(p))}）。`] : check.unknown ? [`有模型没填单价，估价算不出来，预算上限 ${yuan(p.budget)} 管不住。`] : [`在预算上限 ${yuan(p.budget)} 以内（已经花了 ${yuan(this.spent(p))}，还剩 ${yuan(check.left)}）。`];
        return this.wait(p, { kind: "spend", estimate: e.amount, lines: [...e.lines, ...(done ? [`另有 ${done} 个镜头已经有画面了，不重新出。`] : []), ...budgetLine, "这是估价。实际花费以任务中心里每个任务的记录为准。"], ...(check.over ? { over: true } : {}), ...(check.unknown ? { unknown: true } : {}) });
      }
      this.step(p, `正在出 ${pending.length} 张画面${toSpeak.length ? `和 ${toSpeak.length} 段旁白` : ""}`);
      const started: string[] = [];
      if (pending.length) {
        const result = this.story.keyframes(script.id, pending.map((s) => s.id));
        for (const skip of result.skipped) this.note(p, "problem", `镜头“${script.shots.find((s) => s.id === skip.shotId)?.description.slice(0, 16)}”没发出去：${skip.reason}`);
        started.push(...pending.flatMap((s) => this.story.find(script.id).shots.find((x) => x.id === s.id)?.keyframeTaskId ?? []));
      }
      p.narration ??= {};
      let speechProblem = "";
      for (const shot of toSpeak) {
        try {
          // 台词开头写了角色的名字、那个角色绑了音色：用角色的声音念，不用旁白的。
          const who = this.story.voiceFor(script, shot.line);
          const task = this.tasks.createSpeech({ prompt: who?.words ?? lines.get(shot.id)!, ratio: "1:1", count: 1, modelId: who?.modelId ?? "auto", rewrite: false, speech: { voice: who?.voice ?? p.voice, speed: 1 } }, { projectId: p.projectId });
          p.narration[shot.id] = task.id;
          started.push(task.id);
        } catch (error) {
          if (!(error instanceof RequestError)) throw error;
          speechProblem = error.message;
          break;
        }
      }
      if (speechProblem) this.note(p, "problem", `旁白没配成，这条片子先不带旁白：${speechProblem}`);
      if (needMusic) {
        try {
          const concept = p.concepts?.find((c) => c.id === p.conceptId);
          const task = this.tasks.createMusic({ prompt: `给一条视频做配乐，纯音乐，没有人声。片子讲的是：${p.brief.slice(0, 200)}。${concept ? `画面风格：${concept.look}。` : ""}${line.narration ? "要垫在旁白下面，不抢话。" : ""}`, ratio: "1:1", count: 1, modelId: "auto", rewrite: false, music: { seconds: Math.min(600, Math.max(5, length)), kind: "music" } }, { projectId: p.projectId });
          p.musicTaskId = task.id;
          started.push(task.id);
        } catch (error) {
          if (!(error instanceof RequestError)) throw error;
          this.note(p, "problem", `配乐没做成，这条片子先不带配乐：${error.message}`);
        }
      }
      p.taskIds = [...new Set([...p.taskIds, ...started])];
      this.changed(p);
      const before = this.spent(p);
      // 有的任务可能因为超过单次上限停在“等你确认”，那就得等用户去任务中心点。
      const held = () => started.filter((t) => this.tasks.tasks.find((x) => x.id === t)?.status === "awaiting_approval").length;
      const watch = setInterval(() => {
        const n = held();
        const text = n ? `有 ${n} 个任务超过了单次花费上限，在任务中心等你确认` : `正在出 ${pending.length} 张画面${toSpeak.length ? `和 ${toSpeak.length} 段旁白` : ""}`;
        if (p.status === "working" && p.step !== text) {
          p.step = text;
          this.changed(p);
        }
      }, 500);
      try {
        await Promise.all(started.map((t) => this.tasks.wait(t, this.abort.signal, 60 * 60_000).catch(() => null)));
      } finally {
        clearInterval(watch);
      }
      this.alive(p);
      // 动态镜头：画面出来以后，再拿每张图当首帧出一段视频。出不了的镜头退回成静态图。
      // 出视频之前再看一眼预算：画面和旁白实际花的加上视频的估价超过上限，就不出了（用户点过“超过也做”的除外）。
      const videoGuard = line.video && p.budget !== undefined && hint !== "over-approved" ? budgetCheck(p.budget, this.spent(p), this.estimate(0, 0, "", { videoSeconds: script.shots.filter((s) => this.output(s.keyframeTaskId) && !this.output(s.videoTaskId)).reduce((n, s) => n + s.seconds, 0) }).amount) : null;
      if (videoGuard?.over) this.note(p, "problem", `已经花了 ${yuan(this.spent(p))}，再出动态镜头会超过预算上限 ${yuan(p.budget!)}，所以不出了，镜头用静态图加推拉。`);
      if (line.video && !videoGuard?.over) {
        const ready = script.shots.filter((s) => this.output(s.keyframeTaskId) && !this.output(s.videoTaskId));
        this.step(p, `正在出 ${ready.length} 段动态镜头`);
        const moving: string[] = [];
        let videoProblem = "";
        for (const shot of ready) {
          try {
            moving.push(this.story.video(script.id, shot.id).id);
          } catch (error) {
            if (!(error instanceof RequestError)) throw error;
            videoProblem = error.message;
            break;
          }
        }
        if (videoProblem) this.note(p, "problem", `动态镜头没出成，没出的镜头用静态图加推拉代替：${videoProblem}`);
        started.push(...moving);
        p.taskIds = [...new Set([...p.taskIds, ...moving])];
        this.changed(p);
        await Promise.all(moving.map((t) => this.tasks.wait(t, this.abort.signal, 60 * 60_000).catch(() => null)));
        this.alive(p);
      }
      const made = script.shots.filter((s) => this.output(s.keyframeTaskId)).length;
      const failed = started.filter((t) => this.tasks.tasks.find((x) => x.id === t)?.status !== "succeeded").length;
      this.note(p, "cost", `素材出完了：${made} / ${script.shots.length} 个镜头有画面${failed ? `，${failed} 个任务没成功（原因在任务中心）` : ""}。这一步花了 ${yuan(Math.round((this.spent(p) - before) * 100) / 100)}，这次制作累计 ${yuan(this.spent(p))}。`);
      if (made === 0) throw new RequestError("一张画面都没出来。去任务中心看看失败的原因，处理好了再接着做。");
      p.stage = "edit";
    }

    if (p.stage === "edit") {
      this.step(p, "正在排时间线");
      const script = this.story.find(p.scriptId!);
      const timeline = this.timelines.create(p.projectId, script.title, script.ratio);
      const ops: unknown[] = [];
      let at = 0;
      let skipped = 0;
      let moved = 0;
      for (const [i, shot] of script.shots.entries()) {
        const still = this.output(shot.keyframeTaskId);
        if (!still) {
          skipped += 1;
          continue;
        }
        const voice = this.output(p.narration?.[shot.id]);
        const moving = line.video ? this.output(shot.videoTaskId) : undefined;
        const spoken = voice ? (voice.seconds ?? (await this.timelines.probe(voice.url).catch(() => null))?.seconds ?? null) : null;
        // 画面至少撑到旁白念完，后面留一口气。
        const duration = Math.round(Math.max(shot.seconds, spoken ? spoken + 0.4 : 0) * 100) / 100;
        const clipId = `clip-${id()}`;
        const name = `${String(i + 1).padStart(2, "0")} ${shot.description.slice(0, 12)}`;
        const clipLength = moving ? moving.seconds || ((await this.timelines.probe(moving.url).catch(() => null))?.seconds ?? null) : null;
        if (moving && clipLength) {
          // 动态镜头：视频有多长就用多长，旁白比它长时最后一帧不会自己停住，所以不往后撑。
          const length = Math.round(clipLength * 100) / 100;
          ops.push({ type: "add_clip", kind: "video", id: clipId, src: moving.url, name, trackId: "v1", start: at, sourceDuration: length });
          moved += 1;
          if (voice && spoken) ops.push({ type: "add_clip", kind: "audio", src: voice.url, name: `旁白 ${i + 1}`, trackId: "a1", start: Math.round((at + 0.2) * 100) / 100, sourceDuration: spoken });
          at = Math.round((at + length) * 100) / 100;
          continue;
        }
        ops.push({ type: "add_clip", kind: "image", id: clipId, src: still.url, name, trackId: "v1", start: at, duration });
        // 静态的图加一点缓慢的推近，不然像幻灯片。单数镜头推近，双数拉远，免得一个节奏走到底。
        const [from, to] = i % 2 === 0 ? [1, 1.08] : [1.08, 1];
        ops.push({ type: "set_key", id: clipId, prop: "scale", t: 0, v: from }, { type: "set_key", id: clipId, prop: "scale", t: duration, v: to });
        if (voice && spoken) ops.push({ type: "add_clip", kind: "audio", src: voice.url, name: `旁白 ${i + 1}`, trackId: "a1", start: Math.round((at + 0.2) * 100) / 100, sourceDuration: spoken });
        at = Math.round((at + duration) * 100) / 100;
      }
      // 配乐：从头垫到尾，比片子长就截掉。有旁白时压低，别抢话。
      const music = line.music ? this.output(p.musicTaskId) : undefined;
      const musicLength = music ? (music.seconds ?? (await this.timelines.probe(music.url).catch(() => null))?.seconds ?? null) : null;
      if (music && musicLength && at > 0) ops.push({ type: "add_clip", kind: "audio", id: `clip-${id()}`, src: music.url, name: "配乐", trackId: "a2", start: 0, sourceDuration: musicLength, duration: Math.min(musicLength, at), volume: p.voice ? 0.25 : 0.8, fadeOut: Math.min(1.5, at / 4) });
      this.timelines.apply(timeline.id, ops);
      p.timelineId = timeline.id;
      this.note(p, "auto", `时间线排好了：${script.shots.length - skipped} 个镜头，一共 ${at} 秒${skipped ? `；有 ${skipped} 个镜头没有画面，跳过了` : ""}。${line.video ? `${moved} 个镜头是动态的，其余是静态图加缓慢的推拉` : "画面带缓慢的推拉"}${p.voice ? "，旁白对齐每个镜头的开头" : ""}${music && musicLength ? `，配乐垫了 ${Math.min(musicLength, at)} 秒${musicLength < at ? "（比片子短，后面没有配乐）" : ""}` : line.music ? "，没有配乐（没做成）" : ""}。`);
      p.stage = "compose";
    }

    if (p.stage === "compose") {
      if (!this.timelines.ffmpeg.available) {
        this.note(p, "problem", "这台电脑上没有 ffmpeg，没法导出成片。时间线已经排好了，装上 ffmpeg 后去“剪辑”里导出。");
        p.status = "done";
        return;
      }
      this.step(p, "正在导出成片");
      const record = this.timelines.startExport(p.timelineId!, 1080);
      p.exportId = record.id;
      this.changed(p);
      while (record.status === "running" || record.status === "queued") {
        await sleep(200);
        if (p.status !== "working") {
          this.timelines.cancelExport(record.id);
          throw new Stopped();
        }
      }
      if (record.status !== "succeeded") throw new ApiError(record.error?.message ?? "导出被取消了。", null, record.error?.raw);
      const problems = record.check?.problems ?? [];
      this.note(p, problems.length ? "problem" : "auto", `成片导出来了：${record.width}×${record.height}，${record.check?.seconds ?? record.duration} 秒。${problems.length ? `读回文件核对时有 ${problems.length} 处对不上：${problems.join("；")}` : "读回文件核对过，都对得上。"}这次制作一共花了 ${yuan(this.spent(p))}。`);
      // 自检：把成片读回来查黑屏、卡住、没声音，再抽几帧给人看。查不成不算失败。
      this.step(p, "正在自检成片");
      const length = record.check?.seconds ?? record.duration;
      const clips = this.timelines.find(p.timelineId!).clips;
      const audible = clips.some((c) => c.kind === "audio" || c.hasAudio);
      // 全是静态图的片子不查“画面卡住”：图本来就不动，只有很慢的推拉。
      const moves = clips.some((c) => c.kind === "video");
      p.review = await this.timelines.finalReview(record.url!, length, audible, moves).catch((): Production["review"] => ({ frames: [], checks: [], skipped: "自检的时候出了错，没查成。" }));
      this.alive(p);
      await this.lookAtFrames(p, this.story.find(p.scriptId!));
      this.alive(p);
      const bad = p.review!.checks.filter((c) => !c.ok);
      this.note(p, bad.length || p.review!.skipped ? "problem" : "auto", p.review!.skipped ? `成片自检：${p.review!.skipped}` : bad.length ? `成片自检查出 ${bad.length} 处：${bad.map((c) => `${c.label}——${c.note}`).join("；")}。抽了 ${p.review!.frames.length} 帧放在下面，自己再看一眼。` : `成片自检：没有黑屏${moves ? "、没有卡住的画面" : ""}${audible ? "、没有长时间没声音" : ""}。抽了 ${p.review!.frames.length} 帧放在下面。${p.review!.lookedBy ? (p.review!.frames.some((f) => f.look?.ok === false) ? `${p.review!.lookedBy} 看了这几帧，觉得有不对的，见上一条。` : `${p.review!.lookedBy} 看了这几帧，没看出问题；它只看了这几帧，也会看错。`) : "画面对不对还得你自己看。"}`);
      p.status = "done";
    }
  }

  /**
   * 让能看图的模型看自检抽出来的几帧：每帧按它在时间线上落在哪个镜头，告诉模型这里应该是什么。
   * 没有能看图的模型、或者问的时候出了错，都只记下原因，不算这次制作失败。
   */
  private async lookAtFrames(p: Production, script: Script): Promise<void> {
    const review = p.review;
    if (!review || review.frames.length === 0) return;
    const pictures = this.timelines.find(p.timelineId!).clips.filter((c) => c.trackId === "v1");
    for (const frame of review.frames) {
      const clip = pictures.find((c) => frame.at >= c.start && frame.at < c.start + c.duration);
      const shot = clip ? script.shots[Number.parseInt(clip.name, 10) - 1] : undefined;
      frame.expect = shot ? `${shot.description}${shot.size ? `（${shot.size}）` : ""}` : "";
    }
    const picked = this.chatModel(true);
    if (!picked) {
      review.lookSkipped = "没有能看图的对话模型，抽出来的帧没让模型看。接一个能看图的模型并点“测一下”，下次会让它看。";
      return;
    }
    this.step(p, "正在让模型看抽出来的帧");
    try {
      const images = review.frames.map((f) => ({ type: "image_url" as const, image_url: { url: `data:image/jpeg;base64,${readFileSync(this.tasks.mediaFile(f.url)).toString("base64")}` } }));
      const system = assembleSystemPrompt({ models: this.store.data.models, skills: this.skills(), task: "看成片里抽出来的几帧，逐张说有没有看得见的毛病" });
      const answer = (await chat(picked.endpoint, picked.model.name, [{ role: "system", content: system }, { role: "user", content: [{ type: "text", text: frameLookMessage(review.frames.map((f) => ({ at: f.at, expect: f.expect ?? "" }))) }, ...images] }], { timeoutMs: 180_000 })).text;
      const looks = readFrameLooks(extractJson(answer), review.frames.length);
      review.frames.forEach((f, i) => (f.look = looks[i]));
      review.lookedBy = picked.model.name;
      const bad = review.frames.filter((f) => f.look?.ok === false);
      if (bad.length) this.note(p, "problem", `${picked.model.name} 看了抽出来的 ${review.frames.length} 帧，觉得有 ${bad.length} 帧不对：${bad.map((f) => `第 ${f.at} 秒——${f.look!.note}`).join("；")}。模型也会看错，自己再看一眼。`);
    } catch (error) {
      review.lookSkipped = `让模型看抽出来的帧时出了错，没看成：${error instanceof Error ? error.message : String(error)}`;
    }
    this.changed(p);
  }

  /** 等剧本那边后台的活干完。 */
  private async idle(p: Production, script: Script): Promise<void> {
    while (script.working) {
      await sleep(40);
      this.alive(p);
    }
  }

  /** 一个任务选定的那个结果。任务没成功就没有。 */
  private output(taskId: string | undefined) {
    const task = taskId ? this.tasks.tasks.find((t) => t.id === taskId && t.status === "succeeded") : undefined;
    return task?.outputs[(task.pick ?? 1) - 1] ?? task?.outputs[0];
  }
}
