import { randomUUID } from "node:crypto";
import { referenceHint } from "@super-media/core";
import {
  CanvasError,
  applyOps,
  composeNode,
  CANVAS_BACKGROUNDS,
  emptyCanvas,
  exportCanvas,
  importOps,
  pasteOps,
  isRunnable,
  normalizeOps,
  storyboardMembers,
  type CanvasDoc,
  type CanvasNode,
  type CanvasOp,
  type Task,
} from "@super-media/core";
import type { Store } from "./store";
import { RequestError, type TaskManager } from "./tasks";

const UNDO_DEPTH = 50;

/**
 * 画布的服务端：保存文档、应用改动、发起节点的生成。
 *
 * 界面和助手都只通过 apply 改画布。操作按节点编号寻址，所以不要求调用方手里的修订号是最新的：
 * 只要这批操作放在最新文档上仍然合法就应用，不合法就整批拒绝并说明原因。
 */
export class CanvasManager {
  /** 撤销用的旧版本。只放在内存里，重启后清空。 */
  private history = new Map<string, Array<Pick<CanvasDoc, "nodes" | "edges">>>();
  /** 正在整组执行的分镜组。 */
  private groupRuns = new Map<string, AbortController>();

  constructor(
    private store: Store,
    private tasks: TaskManager,
  ) {
    // 任务一建出来就把节点指过去，这样“再试一次”产生的新任务也会显示在原来的节点上。
    tasks.on("created", (task: Task) => {
      if (!task.canvasId || !task.nodeId) return;
      const doc = this.store.data.canvases.find((c) => c.id === task.canvasId);
      const node = doc?.nodes.find((n) => n.id === task.nodeId);
      if (!doc || !node) return;
      node.taskId = task.id;
      node.pick = undefined;
      node.src = undefined;
      doc.revision += 1;
      doc.updatedAt = new Date().toISOString();
    });
  }

  get runningGroups(): string[] {
    return [...this.groupRuns.keys()];
  }

  find(id: string): CanvasDoc {
    const doc = this.store.data.canvases.find((c) => c.id === id);
    if (!doc) throw new RequestError("找不到这张画布。");
    return doc;
  }

  create(projectId: string, title: string): CanvasDoc {
    if (!this.store.data.projects.some((p) => p.id === projectId)) throw new RequestError("找不到这个项目。");
    const count = this.store.data.canvases.filter((c) => c.projectId === projectId).length;
    const doc = emptyCanvas(randomUUID().slice(0, 8), projectId, title.trim().slice(0, 80) || `画布 ${count + 1}`, new Date().toISOString());
    this.store.data.canvases.unshift(doc);
    this.changed();
    return doc;
  }

  rename(id: string, title: string): CanvasDoc {
    const doc = this.find(id);
    if (!title.trim()) throw new RequestError("名字不能是空的。");
    doc.title = title.trim().slice(0, 80);
    this.changed();
    return doc;
  }

  setBackground(id: string, background: string): CanvasDoc {
    const doc = this.find(id);
    const found = CANVAS_BACKGROUNDS.find((b) => b.value === background);
    if (!found) throw new RequestError("画布的底只能是点阵、网格或者空白。");
    doc.background = found.value;
    this.changed();
    return doc;
  }

  /** 把复制的节点贴到这张画布上。可以是从别的画布复制来的。 */
  paste(id: string, clip: unknown, at: { x: number; y: number }): CanvasDoc {
    try {
      return this.apply(id, pasteOps(clip, at, () => randomUUID().slice(0, 6)));
    } catch (error) {
      throw error instanceof CanvasError ? new RequestError(error.message) : error;
    }
  }

  /** 导出：结构和文字，加上每个节点结果文件的地址。文件本身不在里面。 */
  export(id: string): ReturnType<typeof exportCanvas> {
    const doc = this.find(id);
    return exportCanvas(doc, (node) => this.imageOf(node));
  }

  /** 导入：新建一张画布，按文件里的内容重建。文件里指向本机没有的素材的地址会被去掉，节点还在。 */
  import(projectId: string, data: unknown): CanvasDoc {
    let parsed: ReturnType<typeof importOps>;
    try {
      parsed = importOps(data, () => randomUUID().slice(0, 6));
    } catch (error) {
      throw error instanceof CanvasError ? new RequestError(error.message) : error;
    }
    // 素材文件不在这台机器上的，去掉地址，免得节点显示一张破图。
    const ops = parsed.ops.map((op) => {
      const o = op as { src?: unknown };
      if (typeof o.src !== "string") return op;
      try {
        this.tasks.mediaFile(o.src);
        return op;
      } catch {
        const { src: _missing, ...rest } = o;
        return rest;
      }
    });
    const doc = this.create(projectId, parsed.title);
    doc.background = parsed.background;
    try {
      const next = applyOps(doc, normalizeOps(doc, ops, () => randomUUID().slice(0, 6)), new Date().toISOString());
      Object.assign(doc, next, { revision: 0 });
    } catch (error) {
      this.store.data.canvases = this.store.data.canvases.filter((c) => c.id !== doc.id);
      this.changed();
      throw error instanceof CanvasError ? new RequestError(`这个画布文件读不进来：${error.message}`) : error;
    }
    this.changed();
    return doc;
  }

  remove(id: string): void {
    this.find(id);
    for (const key of this.groupRuns.keys()) if (key.startsWith(`${id}:`)) this.groupRuns.get(key)?.abort();
    this.store.data.canvases = this.store.data.canvases.filter((c) => c.id !== id);
    this.history.delete(id);
    this.changed();
  }

  /** 整理并检查一批操作，但不应用。助手先给计划时用。 */
  prepare(id: string, input: unknown): CanvasOp[] {
    const doc = this.find(id);
    try {
      const ops = normalizeOps(doc, input, () => randomUUID().slice(0, 6));
      applyOps(doc, ops, doc.updatedAt);
      return ops;
    } catch (error) {
      throw error instanceof CanvasError ? new RequestError(error.message) : error;
    }
  }

  apply(id: string, input: unknown): CanvasDoc {
    const doc = this.find(id);
    let next: CanvasDoc;
    try {
      next = applyOps(doc, normalizeOps(doc, input, () => randomUUID().slice(0, 6)), new Date().toISOString());
    } catch (error) {
      throw error instanceof CanvasError ? new RequestError(error.message) : error;
    }
    const past = this.history.get(id) ?? [];
    past.push({ nodes: doc.nodes, edges: doc.edges });
    this.history.set(id, past.slice(-UNDO_DEPTH));
    Object.assign(doc, next);
    this.changed();
    return doc;
  }

  canUndo(id: string): boolean {
    return (this.history.get(id)?.length ?? 0) > 0;
  }

  undo(id: string): CanvasDoc {
    const doc = this.find(id);
    const previous = this.history.get(id)?.pop();
    if (!previous) throw new RequestError("没有可以撤销的改动了。");
    // 撤销只退回画布的结构和文字；这期间跑出来的生成结果仍然留在任务里。
    doc.nodes = previous.nodes;
    doc.edges = previous.edges;
    doc.revision += 1;
    doc.updatedAt = new Date().toISOString();
    this.changed();
    return doc;
  }

  /** 节点现在显示的那张图（主图）的地址。没有就是 undefined。 */
  imageOf(node: CanvasNode): string | undefined {
    if (node.src) return node.src;
    const task = node.taskId ? this.tasks.tasks.find((t) => t.id === node.taskId) : undefined;
    return task?.outputs[(node.pick ?? 1) - 1]?.url ?? task?.outputs[0]?.url;
  }

  statusOf(node: CanvasNode): string {
    if (node.src) return "有图（直接放上来的）";
    const task = node.taskId ? this.tasks.tasks.find((t) => t.id === node.taskId) : undefined;
    if (!task) return "还没生成";
    const label = { awaiting_approval: "等用户批准", queued: "排队中", running: "生成中", succeeded: `已生成 ${task.outputs.length} 个结果`, failed: `没成功：${task.error?.message ?? ""}`, cancelled: "已取消" }[task.status];
    return `${label}（任务 ${task.id}）`;
  }

  /**
   * 跑一个节点。提示词 = 节点自己的 + 上游文本。
   * 图片节点：上游有图片时拿第一张当参考去改图；没有能改图的模型时不拦着，退回成只按文字生成，并把这件事写在任务上。
   * 视频节点：上游一张图是首帧，两张是首尾帧。声音节点：配音或音乐。
   */
  runNode(canvasId: string, nodeId: string, options: { chatId?: string; holdReason?: string } = {}): Task {
    const doc = this.find(canvasId);
    const node = doc.nodes.find((n) => n.id === nodeId);
    if (!node) throw new RequestError("找不到这个节点。");
    if (!isRunnable(node)) throw new RequestError("只有图片、视频、声音节点可以生成。");
    const { prompt, images: all, frames, shot, models: cards } = composeNode(doc, node);
    const images = node.type === "video" ? frames : all;
    // 连着模型卡时用模型卡选的模型，但它得是干这个活的：图片模型接不到视频节点上。
    // 直接连在节点上的卡种类不对就报错；经镜头卡转过来的，种类不对的跳过（那张卡是给别的节点用的）。
    const wants = node.type === "audio" ? (node.audioKind === "music" ? "music" : "speech") : node.type;
    const known = cards.map((c) => ({ ...c, model: this.store.data.models.find((m) => m.id === c.modelId) }));
    if (known.some((c) => c.direct && !c.model)) throw new RequestError("模型卡选的模型已经不在了。在模型卡上重新选一个。");
    const card = known.find((c) => c.direct && c.model!.category !== wants)?.model;
    const carded = known.find((c) => c.model?.category === wants)?.modelId;
    if (card) throw new RequestError(`模型卡选的“${card.name}”不是${{ image: "图片", video: "视频", speech: "配音", music: "音乐" }[wants as "image"]}模型，用不到“${node.title}”上。断开它，或者换一张模型卡。`);
    if (!prompt) throw new RequestError(`“${node.title}”还没有${node.type === "audio" && node.audioKind !== "music" ? "要念的稿子" : "提示词"}。在节点里写一句，或者连一个文本节点给它。`);

    const ready = images.map((n) => ({ node: n, url: this.imageOf(n) }));
    const waiting = ready.find((r) => !r.url);
    if (waiting) throw new RequestError(`上游的“${waiting.node.title}”还没有图。先把它生成出来。`);
    const reference = ready[0];
    const where = { projectId: doc.projectId, canvasId, nodeId, chatId: options.chatId, holdReason: options.holdReason };
    const base = { prompt, ratio: node.ratio || (node.type === "video" ? "16:9" : "1:1"), count: node.count ?? 1, modelId: carded || node.modelId || "auto", rewrite: true };

    if (node.type === "video") {
      const mode = ready.length >= 2 ? "first-last" : ready.length === 1 ? "image" : "text";
      const task = this.tasks.createVideo({ ...base, video: { mode, seconds: shot?.seconds ?? node.seconds ?? 5, resolution: "720p", withAudio: false, camera: shot?.camera, first: ready[0]?.url, last: ready.length >= 2 ? ready[1]!.url : undefined } }, where);
      if (ready.length > 2) this.note(task, `上游连了 ${ready.length} 张图，只用了前两张当首帧和尾帧`);
      return task;
    }
    if (node.type === "audio") {
      if (node.audioKind === "music") return this.tasks.createMusic({ ...base, music: { seconds: node.seconds ?? 30, kind: "music" } }, where);
      // 音色可以是模型自带的名字，也可以是一个音色资产。
      const asset = this.store.data.assets.find((a) => a.id === node.voice && a.voice && !a.deletedAt);
      return this.tasks.createSpeech({ ...base, modelId: asset?.voice!.modelId ?? base.modelId, speech: { voice: asset?.voice!.voiceId ?? node.voice ?? "", speed: 1 } }, where);
    }

    const canEdit = this.store.data.models.some((m) => m.category === "image" && m.enabled && m.modes.includes("image-edit"));
    if (reference && canEdit) {
      // 指定的模型不会改图时让程序另挑一个会的，而不是直接失败。
      const chosen = this.store.data.models.find((m) => m.id === base.modelId);
      const modelId = chosen?.modes.includes("image-edit") ? chosen.id : "auto";
      // 参考强度只能写成一句话（接口没有这个参数），节点设了才加。
      const hint = referenceHint(node.strength);
      const task = this.tasks.createImage({ ...base, prompt: hint ? `${base.prompt}\n\n${hint}` : base.prompt, modelId, rewrite: false, edit: { tool: "reference", source: reference.url! } }, where);
      if (images.length > 1) this.note(task, `上游连了 ${images.length} 张图，只用了“${reference.node.title}”这一张当参考`);
      return task;
    }
    const task = this.tasks.createImage(base, where);
    if (reference) this.note(task, "上游的图片没有用上：没有接能改图的模型，这次只按文字生成");
    return task;
  }

  private note(task: Task, text: string): void {
    task.notes = [...(task.notes ?? []), text];
    this.changed();
  }

  /** 按序号把分镜组里的图片节点一个个跑完。某一个没成功不影响后面的，可以单独再试。 */
  runGroup(canvasId: string, groupId: string): { started: number } {
    const doc = this.find(canvasId);
    const group = doc.nodes.find((n) => n.id === groupId);
    if (!group || group.type !== "group") throw new RequestError("找不到这个分组。");
    const key = `${canvasId}:${groupId}`;
    if (this.groupRuns.has(key)) throw new RequestError("这一组正在执行。");
    const members = storyboardMembers(doc, groupId);
    if (members.length === 0) throw new RequestError("这一组里没有能生成的节点。");
    const controller = new AbortController();
    this.groupRuns.set(key, controller);
    this.changed();
    void (async () => {
      for (const member of members) {
        if (controller.signal.aborted) break;
        try {
          const task = this.runNode(canvasId, member.id);
          await this.tasks.wait(task.id, controller.signal);
        } catch {
          // 这个节点跑不了（比如没写提示词，或者画布被删了）。跳过它，接着跑后面的。
          if (!this.store.data.canvases.some((c) => c.id === canvasId)) break;
        }
      }
    })().finally(() => {
      this.groupRuns.delete(key);
      this.changed();
    });
    return { started: members.length };
  }

  stopGroup(canvasId: string, groupId: string): void {
    this.groupRuns.get(`${canvasId}:${groupId}`)?.abort();
  }

  private changed(): void {
    this.store.save();
    this.tasks.emit("change");
  }
}
