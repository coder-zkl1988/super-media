import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import {
  assembleSystemPrompt,
  assetBrief,
  buildRewriteMessages,
  checkImage,
  estimateCost,
  gate,
  parseRatio,
  parseRewrite,
  promptGuideFor,
  selectModel,
  sizeForRatio,
  spentInMonth,
  type ImageRequest,
  type ModelRecord,
  type Skill,
  type Task,
  type TaskDecision,
} from "@super-media/core";
import { ApiError, chat, editImages, generateImages, type Endpoint } from "./openai";
import type { Store } from "./store";

/** 请求本身有问题（不是模型服务的错）。message 直接给用户看。 */
export class RequestError extends Error {}

const MAX_RUNNING = 2;

export class TaskManager extends EventEmitter {
  private running = new Map<string, AbortController>();

  constructor(
    private store: Store,
    private skills: () => Skill[],
  ) {
    super();
    // 上次退出时没跑完的：排队的接着排，正在跑的结果已经丢了，如实标成没成功。
    this.setMaxListeners(100);
    for (const task of store.data.tasks) {
      if (task.status === "running") {
        task.status = "failed";
        task.finishedAt = new Date().toISOString();
        task.error = { message: "上次运行到一半时程序被关掉了。没有扣这次的花费记录，可以再试一次。" };
      }
    }
    store.save();
    queueMicrotask(() => this.pump());
  }

  get tasks(): Task[] {
    return this.store.data.tasks;
  }

  spent(): number {
    return spentInMonth(this.tasks, new Date());
  }

  /**
   * options.holdReason：不管花多少都先停下来等确认（放手程度设为“每步都问”时用）。
   */
  createImage(input: ImageRequest, options: { projectId?: string; chatId?: string; canvasId?: string; nodeId?: string; holdReason?: string } = {}): Task {
    const prompt = input.prompt.trim();
    if (!prompt) throw new RequestError("先写一句你想要的画面。");
    if (parseRatio(input.ratio) === null) throw new RequestError(`比例“${input.ratio}”不认识，写成 16:9 这样。`);
    if (!Number.isInteger(input.count) || input.count < 1 || input.count > 8) throw new RequestError("一次出 1 到 8 张。");

    if (input.skillId && !this.skills().some((s) => s.id === input.skillId)) throw new RequestError("找不到选的这份做法。");

    if (input.edit) {
      this.mediaFile(input.edit.source);
      if (input.edit.mask) this.mediaFile(input.edit.mask);
    }

    const decision = this.decide(input.modelId, input.edit ? "image-edit" : "text-to-image");
    const model = this.model(decision.modelId)!;
    const estimate = estimateCost(model, input.count);
    const verdict = gate(estimate, this.store.data.settings, this.spent());
    const hold = verdict.action === "ask" ? verdict.reason : options.holdReason;
    const task: Task = {
      id: randomUUID(),
      kind: "image",
      projectId: options.projectId,
      chatId: options.chatId,
      canvasId: options.canvasId,
      nodeId: options.nodeId,
      status: hold ? "awaiting_approval" : "queued",
      createdAt: new Date().toISOString(),
      request: { ...input, prompt },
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
    if (!url.startsWith("/media/") || url !== `/media/${name}` || !existsSync(file)) throw new RequestError("找不到要处理的那张图，它可能已经被清理了。");
    return file;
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
    return this.createImage(task.request, { projectId: task.projectId, chatId: task.chatId, canvasId: task.canvasId, nodeId: task.nodeId });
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
  private decide(modelId: string, mode: "text-to-image" | "image-edit"): TaskDecision {
    const { models, settings } = this.store.data;
    if (modelId !== "auto") {
      const model = this.model(modelId);
      if (!model || model.category !== "image" || !model.enabled) throw new RequestError("选的图片模型不可用，换一个或者选“自动”。");
      if (!model.modes.includes(mode)) throw new RequestError(`${model.name} 没有标“改图”这个用法。换一个模型，或者在“设置 · 模型与接口”里确认它支持后勾上。`);
      return { modelId, reasons: ["你指定的"], alternatives: [], rejected: [] };
    }
    const selection = selectModel(models, { category: "image", mode, preference: settings.preference.image });
    if (!selection.chosen) {
      const why = selection.rejected.length
        ? `接了 ${selection.rejected.length} 个图片模型，但都用不了：${selection.rejected.map((r) => `${r.model.name}（${r.reason}）`).join("，")}。`
        : "还没有接入图片模型。";
      const fix = mode === "image-edit" ? "改图需要模型支持“改图”这个用法。如果你接的模型支持，去“设置 · 模型与接口”里给它勾上。" : "去“设置 · 模型与接口”里处理一下。";
      throw new RequestError(`${why}${fix}`);
    }
    return {
      modelId: selection.chosen.model.id,
      reasons: selection.chosen.reasons,
      alternatives: selection.alternatives.map((c) => ({ modelId: c.model.id, score: c.score })),
      rejected: selection.rejected.map((r) => ({ modelId: r.model.id, reason: r.reason })),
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
      next.startedAt = new Date().toISOString();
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

      const rewritten = await this.rewrite(task, model, signal);
      const note = rewritten.note;
      // 引用的资产由程序附上设定，不指望改写时模型自己记得带。
      const brief = assetBrief(this.store.data.assets.filter((a) => task.request.assetIds?.includes(a.id)));
      const prompt = brief ? `${rewritten.prompt}\n\nKeep these consistent:\n${brief}` : rewritten.prompt;
      task.finalPrompt = prompt;
      task.rewriteNote = note;

      const edit = task.request.edit;
      task.step = edit ? `正在改图，共 ${task.request.count} 张` : `正在出图，共 ${task.request.count} 张`;
      this.changed();
      const size = sizeForRatio(task.request.ratio, model.limits.sizes);
      let images;
      if (edit) {
        const source = this.mediaFile(edit.source);
        images = await editImages(
          endpoint,
          {
            model: model.name,
            prompt,
            count: task.request.count,
            size,
            image: readFileSync(source),
            imageType: /\.jpe?g$/i.test(source) ? "image/jpeg" : "image/png",
            mask: edit.mask ? readFileSync(this.mediaFile(edit.mask)) : undefined,
          },
          signal,
        );
      } else {
        images = await generateImages(endpoint, { model: model.name, prompt, count: task.request.count, size }, signal);
      }

      task.step = "正在检查结果";
      task.outputs = images.map((image, i) => {
        const { info, issues } = checkImage(image.bytes, task.request.ratio);
        const file = `${task.id}-${i + 1}.${info?.format === "jpeg" ? "jpg" : (info?.format ?? "bin")}`;
        writeFileSync(join(this.store.mediaDir, file), image.bytes);
        return { url: `/media/${file}`, width: info?.width ?? null, height: info?.height ?? null, bytes: image.bytes.length, issues };
      });
      if (images.length < task.request.count) {
        task.outputs[0]?.issues.push(`要了 ${task.request.count} 张，模型只给了 ${images.length} 张`);
      }
      // 按实际拿到的张数算钱，没拿到的不算。
      task.cost = estimateCost(model, images.length).amount;
      task.status = "succeeded";
      // 真正跑通过一次，比任何探测都可靠。
      model.verify = { state: "verified", at: new Date().toISOString(), checks: { ...model.verify.checks, [edit ? "edit" : "generate"]: "ok" } };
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
      task.finishedAt = new Date().toISOString();
    }
  }

  /**
   * 生成前把用户的原话改写成目标模型吃的提示词。
   * 改写是为了质量，不是必需步骤：没接对话模型、对话模型出错、回的格式不对，
   * 都退回用原话继续出图，并把原因写在任务上，不让一次改写失败毁掉整个任务。
   */
  private async rewrite(task: Task, target: ModelRecord, signal: AbortSignal): Promise<{ prompt: string; note: string }> {
    const original = task.request.prompt;
    const { models, settings } = this.store.data;
    if (!task.request.rewrite || !settings.rewritePrompts) return { prompt: original, note: "按原话生成，没有改写" };
    const chatModel = selectModel(models, { category: "chat", mode: "text", preference: settings.preference.chat }).chosen?.model;
    if (!chatModel) return { prompt: original, note: "没有接对话模型，按原话生成" };

    task.step = "正在把提示词写细";
    this.changed();
    try {
      const system = assembleSystemPrompt({ models, skills: this.skills(), task: "为一次图片生成改写提示词。" });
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

  private changed(): void {
    this.store.save();
    this.emit("change");
  }
}
