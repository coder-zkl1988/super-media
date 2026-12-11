import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import {
  CATEGORY_LABEL,
  MODE_LABEL,
  assembleSystemPrompt,
  assetBrief,
  lookOf,
  buildRewriteMessages,
  checkImage,
  estimateCost,
  gate,
  imageTool,
  parseRatio,
  parseRewrite,
  promptGuideFor,
  readImageInfo,
  readMediaInfo,
  selectModel,
  sizeForRatio,
  spentInMonth,
  videoMode,
  videoTool,
  videoToolBlocked,
  videoToolPrompt,
  withCamera,
  directionText,
  speechText,
  type Category,
  type ImageRequest,
  type JobImage,
  type JobInput,
  type MediaData,
  type Mode,
  type ModelRecord,
  type Skill,
  type Task,
  type TaskDecision,
  type TaskKind,
  type TaskOutput,
} from "@super-media/core";
import { ApiError, chat, editImages, generateImages, type Endpoint } from "./openai";
import { runJob } from "./jobs";
import type { Store } from "./store";

/** 请求本身有问题（不是模型服务的错）。message 直接给用户看。 */
export class RequestError extends Error {}

const MAX_RUNNING = 2;

export interface TaskOptions {
  projectId?: string;
  chatId?: string;
  canvasId?: string;
  nodeId?: string;
  /** 不管花多少都先停下来等确认（放手程度设为“每步都问”时用）。 */
  holdReason?: string;
}

/**
 * 所有生成任务的队列：图片、视频、配音、音乐、克隆声音。
 *
 * 不管哪一种，走的都是同一条路：选模型并记下理由 → 估价过闸门 → 排队 → 调模型 → 检查结果 → 记花费。
 */
export class TaskManager extends EventEmitter {
  private running = new Map<string, AbortController>();
  private disposed = false;

  constructor(
    private store: Store,
    private skills: () => Skill[],
    /** 多久去问一次模型服务做完了没有。 */
    private pollMs = 5000,
  ) {
    super();
    this.setMaxListeners(100);
    for (const task of store.data.tasks) {
      if (task.status !== "running") continue;
      if (task.jobs?.length) {
        // 模型服务那边的任务还在，钱已经花了：接着查，不重新提交。
        task.status = "queued";
        task.step = "程序重启了，接着等上次提交的任务";
      } else {
        task.status = "failed";
        task.finishedAt = new Date().toISOString();
        task.error = { message: "上次运行到一半时程序被关掉了。没有扣这次的花费记录，可以再试一次。" };
      }
    }
    store.save();
    queueMicrotask(() => this.pump());
  }

  /** 调音高（升降几个半音，原地改文件）。有 ffmpeg 时由程序接上；没有就是 undefined。 */
  pitchShift?: (file: string, semitones: number) => Promise<boolean>;

  get tasks(): Task[] {
    return this.store.data.tasks;
  }

  spent(): number {
    return spentInMonth(this.tasks, new Date());
  }

  createImage(input: ImageRequest, options: TaskOptions = {}): Task {
    const prompt = input.prompt.trim();
    if (!prompt) throw new RequestError("先写一句你想要的画面。");
    if (parseRatio(input.ratio) === null) throw new RequestError(`比例“${input.ratio}”不认识，写成 16:9 这样。`);
    this.checkCount(input.count);
    if (input.skillId && !this.skills().some((s) => s.id === input.skillId)) throw new RequestError("找不到选的这份做法。");
    if (input.edit) {
      this.mediaFile(input.edit.source);
      if (input.edit.mask) this.mediaFile(input.edit.mask);
    }
    // 图片工具各有各要的用法：大多数是“改图”，放大、抠图这些要专门的模型。
    const mode: Mode = input.edit ? (imageTool(input.edit.tool)?.mode ?? "image-edit") : "text-to-image";
    const decision = this.decide(input.modelId, "image", mode);
    return this.enqueue("image", { ...input, prompt }, decision, input.count, options);
  }

  createVideo(input: ImageRequest, options: TaskOptions = {}): Task {
    const spec = input.video;
    if (spec?.tool) return this.createVideoEdit(input, options);
    const mode = spec && videoMode(spec.mode);
    if (!spec || !mode) throw new RequestError("没有选生成方式。");
    const prompt = input.prompt.trim();
    if (!prompt) throw new RequestError("先写一句画面里发生什么。");
    this.checkCount(input.count, 4, "个候选");
    if (!Number.isFinite(spec.seconds) || spec.seconds < 1 || spec.seconds > 120) throw new RequestError("时长写 1 到 120 秒。");
    for (const url of [spec.first, spec.last, spec.audio, ...(spec.references ?? [])]) if (url) this.mediaFile(url);
    if (mode.inputs.includes("first") && !spec.first) throw new RequestError(`“${mode.label}”需要一张开头的图。`);
    if (mode.inputs.includes("last") && !spec.last) throw new RequestError(`“${mode.label}”需要一张结尾的图。`);
    if (mode.inputs.includes("audio") && !spec.audio) throw new RequestError(`“${mode.label}”需要一段声音。`);
    if (mode.id === "reference" && !spec.references?.length && !input.assetIds?.length) throw new RequestError("“全能参考”至少要一张参考图，或者引用一个带图的资产。");
    if (mode.id === "keyframes" && (spec.references?.length ?? 0) < 3) throw new RequestError("“关键帧”至少要三张图。");
    const decision = this.decide(input.modelId, "video", mode.needs);
    const model = this.model(decision.modelId)!;
    if (model.limits.maxSeconds && spec.seconds > model.limits.maxSeconds) throw new RequestError(`${model.name} 一段最长 ${model.limits.maxSeconds} 秒。`);
    return this.enqueue("video", { ...input, prompt }, decision, spec.seconds * input.count, options);
  }

  /** 改已有的视频。发给模型的那句话在这里就定好（不再让对话模型改写），用户写的原话留在 said 里。 */
  private createVideoEdit(input: ImageRequest, options: TaskOptions): Task {
    const spec = input.video!;
    const tool = videoTool(spec.tool) ?? (() => { throw new RequestError("没有这个视频工具。"); })();
    if (!spec.source) throw new RequestError(`“${tool.label}”要先选一段视频。`);
    this.mediaFile(spec.source);
    if (tool.required.includes("image") && !spec.first) throw new RequestError(`“${tool.label}”还需要一张图。`);
    if (spec.first) this.mediaFile(spec.first);
    this.checkCount(input.count, 4, "个候选");
    let range = spec.range;
    if (range) {
      if (!tool.inputs.includes("range")) range = undefined;
      else if (!Number.isFinite(range.from) || !Number.isFinite(range.to) || range.from < 0 || range.to - range.from < 0.2) throw new RequestError("要改的那一段，结束要比开始晚至少 0.2 秒。");
    }
    let prompt: string;
    try {
      prompt = videoToolPrompt(tool, { prompt: spec.said ?? input.prompt, range });
    } catch (error) {
      throw new RequestError((error as Error).message);
    }
    if (!Number.isFinite(spec.seconds) || spec.seconds < 1 || spec.seconds > 120) throw new RequestError("时长写 1 到 120 秒。");
    const blocked = videoToolBlocked(tool, this.store.data.models);
    if (blocked) throw new RequestError(blocked);
    const decision = this.decide(input.modelId, "video", tool.needs);
    return this.enqueue("video", { ...input, prompt, rewrite: false, video: { ...spec, range, said: spec.said ?? input.prompt.trim() } }, decision, spec.seconds * input.count, options);
  }

  createSpeech(input: ImageRequest, options: TaskOptions = {}): Task {
    const text = input.prompt.trim();
    if (!text) throw new RequestError("先写要念的稿子。");
    if (text.length > 4000) throw new RequestError("一次最多 4000 字。长稿子分几段生成。");
    if (!input.speech?.voice) throw new RequestError("先选一个音色。");
    const speed = input.speech.speed;
    if (!Number.isFinite(speed) || speed < 0.25 || speed > 4) throw new RequestError("语速在 0.25 到 4 之间。");
    const decision = this.decide(input.modelId, "speech", "tts");
    return this.enqueue("speech", { ...input, prompt: text, count: 1, ratio: "1:1", rewrite: false }, decision, text.length / 1000, options);
  }

  createMusic(input: ImageRequest, options: TaskOptions = {}): Task {
    const prompt = input.prompt.trim();
    if (!prompt) throw new RequestError("先描述一下想要什么样的声音。");
    const spec = input.music;
    if (!spec || !Number.isFinite(spec.seconds) || spec.seconds < 1 || spec.seconds > 600) throw new RequestError("时长写 1 到 600 秒。");
    const decision = this.decide(input.modelId, "music", spec.kind === "sfx" ? "sfx" : "music");
    return this.enqueue("music", { ...input, prompt, count: 1, ratio: "1:1", rewrite: false }, decision, spec.seconds, options);
  }

  createClone(input: ImageRequest, options: TaskOptions = {}): Task {
    if (!input.clone?.name.trim()) throw new RequestError("给这个声音起个名字。");
    this.mediaFile(input.clone.sample);
    const decision = this.decide(input.modelId, "speech", "voice-clone");
    return this.enqueue("voice", { ...input, prompt: input.clone.name.trim(), count: 1, ratio: "1:1", rewrite: false }, decision, 1, options);
  }

  /** 设计音色：写一句描述，让模型造一个音色出来。没有通用接口，要模型标了“设计音色”并且自己写了调用格式。 */
  createDesign(input: ImageRequest, options: TaskOptions = {}): Task {
    const name = input.design?.name.trim();
    const description = input.design?.description.trim();
    if (!name) throw new RequestError("给这个声音起个名字。");
    if (!description) throw new RequestError("写一句话描述想要的声音，比如：四十岁男性，低沉，语速慢，带一点沙哑。");
    if (!this.store.data.models.some((m) => m.category === "speech" && m.enabled && m.modes.includes("voice-design"))) {
      throw new RequestError("“设计音色”没有通用的接口格式。要用的话：在“设置 · 模型与接口”里找一个支持它的配音模型，勾上“设计音色”，接口格式选“自己写格式”，描述用 {prompt} 带上，返回里的音色编号写在 result。");
    }
    const decision = this.decide(input.modelId, "speech", "voice-design");
    return this.enqueue("voice", { ...input, prompt: description, design: { name, description }, count: 1, ratio: "1:1", rewrite: false }, decision, 1, options);
  }

  private checkCount(count: number, max = 8, unit = "张"): void {
    if (!Number.isInteger(count) || count < 1 || count > max) throw new RequestError(`一次出 1 到 ${max} ${unit}。`);
  }

  private enqueue(kind: TaskKind, request: ImageRequest, decision: TaskDecision, units: number, options: TaskOptions): Task {
    const model = this.model(decision.modelId)!;
    // 项目设了“全项目固定随机种子”，这个项目里的生成都带上它（自己给了种子的不改）。
    const seed = this.store.data.projects.find((p) => p.id === options.projectId)?.defaults?.seed;
    if (request.seed === undefined && seed !== undefined) request = { ...request, seed };
    // 项目的影视指导：这一次没单独给的，用项目的。
    const direction = this.store.data.projects.find((p) => p.id === options.projectId)?.direction;
    if (!request.direction && direction && (kind === "image" || kind === "video") && !request.edit) request = { ...request, direction };
    const estimate = estimateCost(model, Math.round(units * 10000) / 10000);
    const verdict = gate(estimate, this.store.data.settings, this.spent());
    const hold = verdict.action === "ask" ? verdict.reason : options.holdReason;
    const task: Task = {
      id: randomUUID(),
      kind,
      projectId: options.projectId,
      chatId: options.chatId,
      canvasId: options.canvasId,
      nodeId: options.nodeId,
      status: hold ? "awaiting_approval" : "queued",
      createdAt: new Date().toISOString(),
      request,
      decision,
      estimate,
      cost: null,
      gateReason: hold,
      outputs: [],
    };
    this.tasks.unshift(task);
    // 画布靠这个事件把节点指到新任务上（包括“再试一次”生出来的新任务）。
    this.emit("created", task);
    this.changed();
    this.pump();
    return task;
  }

  /** 把 /media/ 下的地址换成磁盘上的文件。只认文件名，不让地址带着路径往外走。 */
  mediaFile(url: string): string {
    const name = basename(url);
    const file = join(this.store.mediaDir, name);
    if (!url.startsWith("/media/") || url !== `/media/${name}` || !existsSync(file)) throw new RequestError("找不到要处理的那张图或那个文件，它可能已经被清理了。");
    return file;
  }

  private media(url: string): MediaData {
    const bytes = readFileSync(this.mediaFile(url));
    const image = readImageInfo(bytes);
    return { base64: bytes.toString("base64"), type: image ? `image/${image.format}` : (readMediaInfo(bytes)?.mime ?? "application/octet-stream") };
  }

  approve(id: string): Task {
    const task = this.find(id);
    if (task.status !== "awaiting_approval") throw new RequestError("这个任务不在等确认。");
    task.status = "queued";
    task.gateReason = undefined;
    this.changed();
    this.pump();
    return task;
  }

  cancel(id: string): Task {
    const task = this.find(id);
    if (task.status === "running") {
      this.running.get(id)?.abort();
    } else if (task.status === "queued" || task.status === "awaiting_approval") {
      task.status = "cancelled";
      task.finishedAt = new Date().toISOString();
      this.changed();
    } else {
      throw new RequestError("这个任务已经结束了。");
    }
    return task;
  }

  retry(id: string): Task {
    const task = this.find(id);
    if (task.status !== "failed" && task.status !== "cancelled") throw new RequestError("只有没成功或已取消的任务可以再试。");
    const options = { projectId: task.projectId, chatId: task.chatId, canvasId: task.canvasId, nodeId: task.nodeId };
    if (task.kind === "video") return this.createVideo(task.request, options);
    if (task.kind === "speech") return this.createSpeech(task.request, options);
    if (task.kind === "music") return this.createMusic(task.request, options);
    if (task.kind === "voice") return task.request.design ? this.createDesign(task.request, options) : this.createClone(task.request, options);
    return this.createImage(task.request, options);
  }

  /** 照一份存下来的请求再做一遍。种类决定走哪一种生成。 */
  again(kind: Task["kind"], request: ImageRequest, options: TaskOptions): Task {
    if (kind === "video") return this.createVideo(request, options);
    if (kind === "speech") return this.createSpeech(request, options);
    if (kind === "music") return this.createMusic(request, options);
    if (kind === "image") return this.createImage(request, options);
    throw new RequestError("这种任务不能照着再做。");
  }

  /** 从几个候选里选定一个。 */
  pick(id: string, index: number): Task {
    const task = this.find(id);
    if (!Number.isInteger(index) || !task.outputs[index - 1]) throw new RequestError("没有这个候选。");
    task.pick = index;
    this.changed();
    return task;
  }

  /** 等一个任务结束（成功、失败或取消）。等确认的任务会一直等到用户表态。 */
  wait(id: string, signal: AbortSignal, timeoutMs = 20 * 60_000): Promise<Task> {
    return new Promise((resolve, reject) => {
      const done = () => {
        const task = this.find(id);
        if (task.status === "succeeded" || task.status === "failed" || task.status === "cancelled") finish(() => resolve(task));
      };
      const finish = (settle: () => void) => {
        this.off("change", done);
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
        settle();
      };
      const abort = () => finish(() => reject(new RequestError("已停止")));
      const timer = setTimeout(() => finish(() => resolve(this.find(id))), timeoutMs);
      signal.addEventListener("abort", abort);
      this.on("change", done);
      done();
    });
  }

  private find(id: string): Task {
    const task = this.tasks.find((t) => t.id === id);
    if (!task) throw new RequestError("找不到这个任务。");
    return task;
  }

  private model(id: string): ModelRecord | undefined {
    return this.store.data.models.find((m) => m.id === id);
  }

  /** 定下用哪个模型，并把理由记下来。 */
  private decide(modelId: string, category: Category, mode: Mode): TaskDecision {
    const { models, settings } = this.store.data;
    const kind = CATEGORY_LABEL[category];
    if (modelId !== "auto") {
      const model = this.model(modelId);
      if (!model || model.category !== category || !model.enabled) throw new RequestError(`选的${kind}模型不可用，换一个或者选“自动”。`);
      if (!model.modes.includes(mode)) throw new RequestError(`${model.name} 没有标“${MODE_LABEL[mode]}”这个用法。换一个模型，或者在“设置 · 模型与接口”里确认它支持后勾上。`);
      return { modelId, reasons: ["你指定的"], alternatives: [], rejected: [] };
    }
    const preference = category === "chat" || category === "other" ? "balanced" : settings.preference[category];
    const selection = selectModel(models, { category, mode, preference, ...(category !== "other" && settings.defaultModels?.[category] ? { prefer: settings.defaultModels[category] } : {}) });
    if (!selection.chosen) {
      const why = selection.rejected.length
        ? `接了 ${selection.rejected.length} 个${kind}模型，但都用不了：${selection.rejected.map((r) => `${r.model.name}（${r.reason}）`).join("，")}。`
        : `还没有接入${kind}模型。`;
      const fix = mode === "text-to-image" ? "去“设置 · 模型与接口”里处理一下。" : `这件事需要模型支持“${MODE_LABEL[mode]}”。如果你接的模型支持，去“设置 · 模型与接口”里给它勾上。`;
      throw new RequestError(`${why}${fix}`);
    }
    return {
      modelId: selection.chosen.model.id,
      reasons: selection.chosen.reasons,
      alternatives: selection.alternatives.map((c) => ({ modelId: c.model.id, score: c.score })),
      rejected: selection.rejected.map((r) => ({ modelId: r.model.id, reason: r.reason })),
      preference,
    };
  }

  private endpoint(model: ModelRecord): Endpoint {
    const provider = this.store.data.providers.find((p) => p.id === model.providerId);
    const apiKey = this.store.key(model.providerId);
    if (!provider || !apiKey) throw new RequestError(`模型 ${model.name} 所在的接口没有配好密钥。`);
    return { baseUrl: provider.baseUrl, apiKey };
  }

  private pump(): void {
    while (this.running.size < MAX_RUNNING) {
      // 列表是新的在前，所以从后往前找，先来的先跑。
      const next = [...this.tasks].reverse().find((t) => t.status === "queued");
      if (!next) return;
      const controller = new AbortController();
      this.running.set(next.id, controller);
      next.status = "running";
      next.startedAt ??= new Date().toISOString();
      this.changed();
      void this.run(next, controller.signal).finally(() => {
        this.running.delete(next.id);
        this.changed();
        this.pump();
      });
    }
  }

  private async run(task: Task, signal: AbortSignal): Promise<void> {
    try {
      const model = this.model(task.decision.modelId);
      if (!model) throw new RequestError("这个任务要用的模型已经被删掉了。");
      const endpoint = this.endpoint(model);
      const units = task.kind === "image" ? await this.runImage(task, model, endpoint, signal) : await this.runMedia(task, model, endpoint, signal);
      // 按实际拿到的算钱，没拿到的不算。
      task.cost = estimateCost(model, Math.round(units * 10000) / 10000).amount;
      task.status = "succeeded";
      // 真正跑通过一次，比任何探测都可靠。
      const check = task.request.edit ? "edit" : task.kind === "image" ? "generate" : task.kind;
      model.verify = { state: "verified", at: new Date().toISOString(), checks: { ...model.verify.checks, [check]: "ok" } };
    } catch (error) {
      if (signal.aborted) {
        task.status = "cancelled";
      } else {
        task.status = "failed";
        task.error =
          error instanceof ApiError
            ? { message: error.message, raw: error.raw }
            : { message: error instanceof Error ? error.message : String(error) };
      }
    } finally {
      task.step = undefined;
      task.progress = undefined;
      task.finishedAt = new Date().toISOString();
    }
  }

  private note(task: Task, text: string): void {
    task.notes = [...(task.notes ?? []), text];
  }

  /**
   * 引用的资产里带的参考图（主图和设定图），最多 max 张。
   * 选了造型的角色，用那套造型的图，不带设定图（设定图上是原来那身衣服，会把模型带偏）。
   */
  private assetImages(task: Task, max: number): string[] {
    const assets = this.store.data.assets.filter((a) => !a.deletedAt && task.request.assetIds?.includes(a.id));
    return assets.flatMap((a) => {
      const look = lookOf(a, task.request.looks);
      return (look ? [look.image] : [a.images[0], a.sheet]).filter((u): u is string => !!u);
    }).slice(0, max);
  }

  private async prompt(task: Task, model: ModelRecord, signal: AbortSignal): Promise<string> {
    const rewritten = await this.rewrite(task, model, signal);
    // 引用的资产由程序附上设定，不指望改写时模型自己记得带。
    const brief = assetBrief(this.store.data.assets.filter((a) => task.request.assetIds?.includes(a.id)), task.request.looks);
    task.rewriteNote = rewritten.note;
    // 改写时影视指导已经交给对话模型写进去了；没改写的，照原样接在后面，不丢。
    const direction = rewritten.prompt === task.request.prompt ? directionText(task.request.direction) : "";
    const body = direction ? `${rewritten.prompt}\n\n影视指导：${direction}` : rewritten.prompt;
    return brief ? `${body}\n\nKeep these consistent:\n${brief}` : body;
  }

  /** 出图或改图。返回实际拿到几张。 */
  private async runImage(task: Task, model: ModelRecord, endpoint: Endpoint, signal: AbortSignal): Promise<number> {
    const prompt = await this.prompt(task, model, signal);
    task.finalPrompt = prompt;
    const edit = task.request.edit;
    const count = task.request.count;
    task.step = edit ? `正在改图，共 ${count} 张` : `正在出图，共 ${count} 张`;
    this.changed();
    const size = sizeForRatio(task.request.ratio, model.limits.sizes);
    const typeOf = (file: string) => (/\.jpe?g$/i.test(file) ? "image/jpeg" : "image/png");
    let images: Array<{ bytes: Uint8Array }>;

    if (edit && model.protocol === "custom") {
      // 放大、抠图这类专门的模型，按用户写的格式调，一次处理一张。
      const result = await runJob({
        protocol: "custom",
        custom: model.custom,
        endpoint,
        signal,
        pollMs: this.pollMs,
        input: { model: model.name, prompt, images: [{ data: this.media(edit.source), role: "first" }], ratio: task.request.ratio, seed: task.request.seed ?? undefined },
        onJob: (id) => this.jobCreated(task, id),
      });
      if (!result.bytes) throw new ApiError("模型服务没有返回图片", null);
      task.jobs = undefined;
      images = [{ bytes: result.bytes }];
    } else if (edit) {
      const source = this.mediaFile(edit.source);
      const extra = (edit.extra ?? []).map((url) => this.mediaFile(url));
      images = await editImages(endpoint, { model: model.name, prompt, count, size, image: readFileSync(source), imageType: typeOf(source), mask: edit.mask ? readFileSync(this.mediaFile(edit.mask)) : undefined, more: extra.length ? extra.map((f) => ({ bytes: readFileSync(f), type: typeOf(f) })) : undefined }, signal);
    } else {
      // 引用的资产有图时，把图真的发给模型当参考。这需要模型能改图；不能的话只附文字设定，并如实说明。
      const refs = this.assetImages(task, model.limits.maxReferenceImages ?? 4);
      if (refs.length && model.modes.includes("image-edit")) {
        const files = refs.map((url) => this.mediaFile(url));
        const [head, ...rest] = files;
        const guided = `${prompt}\n\nThe attached image${files.length > 1 ? "s are" : " is"} reference for identity and appearance. Keep the same face, body, clothing and colours; create a new image, do not copy the reference composition.`;
        task.finalPrompt = guided;
        images = await editImages(endpoint, { model: model.name, prompt: guided, count, size, image: readFileSync(head!), imageType: typeOf(head!), more: rest.map((f) => ({ bytes: readFileSync(f), type: typeOf(f) })) }, signal);
        this.note(task, `带了 ${files.length} 张参考图给模型`);
      } else {
        if (refs.length) this.note(task, "引用的资产有参考图，但这个模型不能收图，这次只附了文字设定");
        images = await generateImages(endpoint, { model: model.name, prompt, count, size, quality: task.request.quality }, signal);
      }
    }

    task.step = "正在检查结果";
    task.outputs = images.map((image, i) => {
      // 抠图、放大出来的图不要求和原来的比例一致以外的东西，照常检查。
      const { info, issues } = checkImage(image.bytes, task.request.ratio);
      const file = `${task.id}-${i + 1}.${info?.format === "jpeg" ? "jpg" : (info?.format ?? "bin")}`;
      writeFileSync(join(this.store.mediaDir, file), image.bytes);
      return { url: `/media/${file}`, width: info?.width ?? null, height: info?.height ?? null, bytes: image.bytes.length, issues };
    });
    if (images.length < count) task.outputs[0]?.issues.push(`要了 ${count} 张，模型只给了 ${images.length} 张`);
    return images.length;
  }

  private jobCreated(task: Task, jobId: string): void {
    task.jobs = [...(task.jobs ?? []), jobId];
    this.changed();
  }

  /** 视频、配音、音乐、克隆声音：按模型的协议跑。返回实际该计费的量。 */
  private async runMedia(task: Task, model: ModelRecord, endpoint: Endpoint, signal: AbortSignal): Promise<number> {
    const protocol = model.protocol;
    if (!protocol) throw new RequestError(`${model.name} 还没有选接口格式。去“设置 · 模型与接口”里给它选一个。`);
    const request = task.request;
    const input: JobInput = { model: model.name, prompt: request.prompt, images: [], ratio: request.ratio, seed: request.seed ?? undefined };
    let want: "video" | "audio" | "text" = "audio";
    let units = 1;

    if (task.kind === "video") {
      const spec = request.video!;
      const images: JobImage[] = [];
      if (spec.first) images.push({ data: this.media(spec.first), role: "first" });
      if (spec.last) images.push({ data: this.media(spec.last), role: "last" });
      const refs = [...(spec.references ?? []), ...(spec.mode === "reference" ? this.assetImages(task, 4) : [])];
      for (const url of refs.slice(0, model.limits.maxReferenceImages ?? 9)) images.push({ data: this.media(url), role: "reference" });
      // 续跑时不再改写，提示词用上次的。
      const prompt = task.finalPrompt ?? withCamera(await this.prompt(task, model, signal), spec.camera, spec.effect);
      task.finalPrompt = prompt;
      const tool = videoTool(spec.tool);
      Object.assign(input, { prompt, images, seconds: spec.seconds, resolution: spec.resolution, withAudio: spec.withAudio, mode: tool ? tool.needs : videoMode(spec.mode)!.needs, audio: spec.audio ? this.media(spec.audio) : undefined, ...(tool && spec.source ? { video: this.media(spec.source), tool: tool.id, range: spec.range } : {}) });
      want = "video";
      units = spec.seconds;
    } else if (task.kind === "speech") {
      Object.assign(input, request.speech);
      // 稿子里的停顿和语气标记，按这个模型认不认换成它的写法；认不了的去掉并说一声。
      const spoken = speechText(request.prompt, model.modes.includes("voice-tags"));
      if (spoken.dropped.length) this.note(task, `${model.name} 没标“认语气标记”，${[...new Set(spoken.dropped)].join("、")}念不出来，已经去掉`);
      input.prompt = spoken.text;
      task.finalPrompt = spoken.text;
      units = request.prompt.length / 1000;
    } else if (task.kind === "music") {
      input.seconds = request.music!.seconds;
      input.mode = request.music!.kind;
      if (request.music!.lyrics) {
        // 歌词只能通过自己写的格式里的 {lyrics} 带过去；格式里没写就别花这个钱。
        if (model.protocol !== "custom" || !JSON.stringify(model.custom ?? {}).includes("{lyrics}")) throw new RequestError(`${model.name} 的调用格式里没有 {lyrics}，歌词发不过去。去“设置 · 模型与接口”里，在它的调用格式里把歌词用 {lyrics} 写上。`);
        input.lyrics = request.music!.lyrics;
      }
      task.finalPrompt = request.prompt;
      units = request.music!.seconds;
    } else {
      if (request.design) {
        input.mode = "voice-design";
        input.voice = request.design.name;
      } else input.audio = this.media(request.clone!.sample);
      want = "text";
    }

    const count = task.kind === "video" ? request.count : 1;
    const label = { video: "视频", speech: "配音", music: "声音", voice: "音色", image: "" }[task.kind];
    task.step = task.jobs?.length ? "接着等上次提交的任务" : `正在生成${label}${count > 1 ? `，共 ${count} 个候选` : ""}`;
    this.changed();
    const resume = [...(task.jobs ?? [])];
    const progress: number[] = [];
    // 几个候选一起跑。其中一个没成功不拖累别的，只要有一个成了这次任务就算成。
    const settled = await Promise.allSettled(
      Array.from({ length: count }, (_, i) =>
        runJob({
          protocol,
          custom: model.custom,
          endpoint,
          input,
          signal,
          pollMs: this.pollMs,
          resume: resume[i],
          onJob: (id) => this.jobCreated(task, id),
          onProgress: (percent) => {
            progress[i] = percent;
            task.progress = Math.round(progress.reduce((a, b) => a + (b ?? 0), 0) / count);
            this.changed();
          },
        }),
      ),
    );
    if (signal.aborted) throw new ApiError("已取消", null);
    const ok = settled.flatMap((s) => (s.status === "fulfilled" ? [s.value] : []));
    const failed = settled.flatMap((s) => (s.status === "rejected" ? [s.reason as Error] : []));
    if (ok.length === 0) throw failed[0]!;
    if (failed.length) this.note(task, `${count} 个候选里有 ${failed.length} 个没成功：${failed[0]!.message}`);
    task.jobs = undefined;

    if (want === "text") {
      const voiceId = ok[0]!.text;
      if (!voiceId) throw new ApiError("模型服务没有返回音色编号", null);
      task.text = voiceId;
      return 1;
    }
    task.step = "正在检查结果";
    task.outputs = ok.map((result, i): TaskOutput => {
      const bytes = result.bytes;
      if (!bytes) throw new ApiError("模型服务没有返回文件", null);
      const info = readMediaInfo(bytes);
      const issues: string[] = [];
      const name = want === "video" ? "视频" : "音频";
      if (!info) issues.push(`文件不是能识别的${name}格式，可能没生成完整`);
      else if (info.kind !== want) issues.push(`要的是${name}，拿到的是${info.kind === "video" ? "视频" : "音频"}`);
      const asked = request.video?.seconds ?? request.music?.seconds;
      if (asked && info?.seconds && Math.abs(info.seconds - asked) > Math.max(1, asked * 0.2)) issues.push(`要的是 ${asked} 秒，实际是 ${info.seconds} 秒`);
      const file = `${task.id}-${i + 1}.${info?.ext ?? "bin"}`;
      writeFileSync(join(this.store.mediaDir, file), bytes);
      return { kind: want, url: `/media/${file}`, width: null, height: null, bytes: bytes.length, seconds: info?.seconds ?? undefined, issues };
    });
    // 角色绑的音色要调音高的：配出来以后在本机用 ffmpeg 调（模型的接口里没有通用的音高参数）。
    const pitch = task.kind === "speech" ? request.speech?.pitch : undefined;
    if (pitch) {
      task.step = "正在调音高";
      this.changed();
      for (const output of task.outputs) {
        const done = this.pitchShift ? await this.pitchShift(this.mediaFile(output.url), pitch) : false;
        if (done) output.bytes = statSync(this.mediaFile(output.url)).size;
        else this.note(task, `要调 ${pitch > 0 ? "+" : ""}${pitch} 个半音，但没调成（没有 ffmpeg，或者 ffmpeg 出错了），用的是原来的声音`);
      }
    }
    // 视频按实际拿到的秒数算，读不出时长就按要的秒数算。
    if (task.kind === "video") return task.outputs.reduce((sum, o) => sum + (o.seconds ?? units), 0);
    return units;
  }

  /**
   * 生成前把用户的原话改写成目标模型吃的提示词。
   * 改写是为了质量，不是必需步骤：没接对话模型、对话模型出错、回的格式不对，
   * 都退回用原话继续，并把原因写在任务上，不让一次改写失败毁掉整个任务。
   */
  private async rewrite(task: Task, target: ModelRecord, signal: AbortSignal): Promise<{ prompt: string; note: string }> {
    const original = task.request.prompt;
    const { models, settings } = this.store.data;
    if (!task.request.rewrite || !settings.rewritePrompts) return { prompt: original, note: "按原话生成，没有改写" };
    const chatModel = selectModel(models, { category: "chat", mode: "text", preference: settings.preference.chat, prefer: settings.defaultModels?.chat }).chosen?.model;
    if (!chatModel) return { prompt: original, note: "没有接对话模型，按原话生成" };

    task.step = "正在把提示词写细";
    this.changed();
    try {
      const system = assembleSystemPrompt({ models, skills: this.skills(), task: `为一次${task.kind === "video" ? "视频" : "图片"}生成改写提示词。` });
      const messages = buildRewriteMessages(system, {
        userText: original,
        target,
        ratio: task.request.ratio,
        direction: task.request.direction,
        guide: promptGuideFor(target),
        skill: this.skills().find((s) => s.id === task.request.skillId),
      });
      const result = await chat(this.endpoint(chatModel), chatModel.name, messages, { signal });
      const parsed = parseRewrite(result.text);
      if (!parsed) return { prompt: original, note: "对话模型回的格式不对，按原话生成" };
      return { prompt: parsed.prompt, note: parsed.note || "已改写" };
    } catch (error) {
      if (signal.aborted) throw error;
      return { prompt: original, note: `改写没成功（${error instanceof Error ? error.message : "未知原因"}），按原话生成` };
    }
  }

  /** 停下所有在跑的任务，并且不再往磁盘上写。相当于程序被直接关掉，磁盘上留着关掉那一刻的状态。 */
  dispose(): void {
    this.disposed = true;
    this.emit("dispose");
    for (const controller of this.running.values()) controller.abort();
  }

  private changed(): void {
    if (this.disposed) return;
    this.store.save();
    this.emit("change");
  }
}
