import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import {
  AGENT_TOOLS,
  ASSET_KIND_LABEL,
  assembleSystemPrompt,
  catalogText,
  chatTaskText,
  readPlan,
  selectModel,
  type Asset,
  type AssetKind,
  type ChatItem,
  type ChatSession,
  type ModelRecord,
  type PlanStep,
  type Skill,
  type Task,
} from "@super-media/core";
import { ApiError, chat, type ChatContent, type WireMessage } from "./openai";
import type { Store } from "./store";
import { RequestError, type TaskManager } from "./tasks";

/** 一条还没有编号和时间的对话记录。 */
type NewItem = ChatItem extends infer I ? (I extends ChatItem ? Omit<I, "id" | "at"> : never) : never;

/** 一轮对话里最多让模型说几次话。防止工具调用绕圈子把钱烧光。 */
const STEP_LIMIT = { ask: 8, balanced: 10, free: 16 } as const;

/**
 * 创作对话里的助手。
 *
 * 用户说一句话，助手在服务端跑一个循环：问模型 → 模型要调工具就执行 → 把结果给回模型，
 * 直到模型只说话不再调工具，或者到了步数上限。每一步都写进对话记录，
 * 界面靠事件推送实时看到计划、工具调用和生成结果。
 */
export class ChatManager {
  private running = new Map<string, AbortController>();

  constructor(
    private store: Store,
    private tasks: TaskManager,
    private skills: () => Skill[],
  ) {
    // 上次退出时还在跑的对话，如实收尾。
    for (const session of store.data.chats) {
      if (session.running) {
        session.running = false;
        this.push(session, { role: "error", text: "上次助手干到一半时程序被关掉了。可以接着说。" });
      }
    }
  }

  create(projectId: string): ChatSession {
    if (!this.store.data.projects.some((p) => p.id === projectId)) throw new RequestError("找不到这个项目。");
    const session: ChatSession = { id: randomUUID(), projectId, title: "新对话", createdAt: new Date().toISOString(), items: [], running: false };
    this.store.data.chats.unshift(session);
    this.changed();
    return session;
  }

  remove(id: string): void {
    this.stop(id);
    this.store.data.chats = this.store.data.chats.filter((c) => c.id !== id);
    this.changed();
  }

  stop(id: string): void {
    this.running.get(id)?.abort();
  }

  send(id: string, text: string): ChatSession {
    const session = this.find(id);
    const said = text.trim();
    if (!said) throw new RequestError("先说点什么。");
    if (session.running) throw new RequestError("助手还在干上一件事，等它做完或者先点停止。");
    const model = this.pickModel();
    if (!model) throw new RequestError("创作对话需要一个能调用工具的对话模型。去“设置 · 模型与接口”接一个，并点“测一下”确认它能调工具。");

    if (session.items.length === 0) session.title = said.slice(0, 20);
    this.push(session, { role: "user", text: said });
    session.running = true;
    const controller = new AbortController();
    this.running.set(id, controller);
    this.changed();
    void this.loop(session, model, controller.signal).finally(() => {
      session.running = false;
      this.running.delete(id);
      this.changed();
    });
    return session;
  }

  /** 助手用的模型：必须能调工具；能看图的优先，因为它能检查生成结果。 */
  pickModel(): ModelRecord | undefined {
    const { models, settings } = this.store.data;
    const capable = models.filter((m) => m.modes.includes("tools"));
    const seeing = capable.filter((m) => m.modes.includes("vision"));
    return selectModel(seeing.length ? seeing : capable, { category: "chat", mode: "tools", preference: settings.preference.chat }).chosen?.model;
  }

  private find(id: string): ChatSession {
    const session = this.store.data.chats.find((c) => c.id === id);
    if (!session) throw new RequestError("找不到这段对话。");
    return session;
  }

  private async loop(session: ChatSession, model: ModelRecord, signal: AbortSignal): Promise<void> {
    const { settings, providers } = this.store.data;
    const provider = providers.find((p) => p.id === model.providerId);
    const apiKey = this.store.key(model.providerId);
    if (!provider || !apiKey) {
      this.push(session, { role: "error", text: `模型 ${model.name} 所在的接口没有配好密钥。` });
      return;
    }
    const endpoint = { baseUrl: provider.baseUrl, apiKey };
    const canSee = model.modes.includes("vision");
    const limit = STEP_LIMIT[settings.autonomy];

    try {
      for (let step = 0; step < limit; step += 1) {
        const project = this.store.data.projects.find((p) => p.id === session.projectId);
        const system = assembleSystemPrompt({
          models: this.store.data.models,
          skills: this.skills(),
          task: chatTaskText(project?.name ?? "未命名项目", settings.autonomy, canSee),
        });
        const reply = await chat(endpoint, model.name, [{ role: "system", content: system }, ...this.wire(session, canSee)], { tools: AGENT_TOOLS, signal, timeoutMs: 120_000 });
        this.push(session, { role: "assistant", text: reply.text, toolCalls: reply.toolCalls.length ? reply.toolCalls : undefined });
        if (reply.toolCalls.length === 0) return;
        for (const call of reply.toolCalls) {
          await this.runTool(session, call, canSee, signal);
          if (signal.aborted) throw new RequestError("已停止");
        }
      }
      this.push(session, { role: "error", text: `这一轮已经走了 ${limit} 步还没做完，先停在这里。看看上面的进展，再告诉我接着做什么。` });
    } catch (error) {
      if (signal.aborted) this.push(session, { role: "error", text: "已停止。" });
      else if (error instanceof ApiError) this.push(session, { role: "error", text: `对话模型出错：${error.message}`, raw: error.raw });
      else this.push(session, { role: "error", text: error instanceof Error ? error.message : String(error) });
    }
  }

  private async runTool(session: ChatSession, call: { id: string; name: string; arguments: string }, canSee: boolean, signal: AbortSignal): Promise<void> {
    let args: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(call.arguments || "{}");
      if (typeof parsed === "object" && parsed !== null) args = parsed as Record<string, unknown>;
    } catch {
      this.pushTool(session, call, {}, "参数不是合法的 JSON，没有执行。请重新调用。");
      return;
    }
    const str = (key: string) => (typeof args[key] === "string" ? (args[key] as string).trim() : "");

    try {
      switch (call.name) {
        case "update_plan": {
          const plan = readPlan(args);
          this.pushTool(session, call, args, plan.length ? `计划已更新，共 ${plan.length} 步。` : "没有读到有效的步骤。", { plan });
          return;
        }
        case "list_models":
          this.pushTool(session, call, args, catalogText(this.store.data.models));
          return;
        case "read_skill": {
          const skill = this.skills().find((s) => s.id === str("id"));
          this.pushTool(session, call, args, skill ? skill.body : `没有 id 为 ${str("id")} 的技能。可用的在系统提示的技能目录里。`);
          return;
        }
        case "search_assets": {
          const found = this.searchAssets(session.projectId, str("query"), str("kind"));
          this.pushTool(session, call, args, found.length ? found.map(describeAsset).join("\n") : "没有找到符合的资产。");
          return;
        }
        case "generate_image": {
          const assetIds = Array.isArray(args.asset_ids) ? this.resolveAssets(args.asset_ids) : [];
          const task = this.tasks.createImage(
            { prompt: str("prompt"), ratio: str("ratio") || "1:1", count: typeof args.count === "number" ? args.count : 1, modelId: "auto", rewrite: false, assetIds },
            { projectId: session.projectId, chatId: session.id, holdReason: this.store.data.settings.autonomy === "ask" ? "你设了每一步都先问" : undefined },
          );
          // 先把卡片放进对话，用户马上能看到进度，需要批准时也有地方点。
          const item = this.pushTool(session, call, args, "正在生成…", { taskId: task.id });
          const done = await this.tasks.wait(task.id, signal);
          item.result = describeTask(done);
          this.changed();
          return;
        }
        case "look_at_result": {
          const task = this.tasks.tasks.find((t) => t.id === str("task_id"));
          if (!task) return void this.pushTool(session, call, args, "没有这个任务。");
          if (task.outputs.length === 0) return void this.pushTool(session, call, args, `这个任务没有图片可看：${describeTask(task)}`);
          if (!canSee) {
            return void this.pushTool(session, call, args, `你用的对话模型不能看图，没法检查画面内容。技术检查的结果：${describeTask(task)}。请如实告诉用户画面内容没有检查。`);
          }
          this.pushTool(session, call, args, `共 ${task.outputs.length} 张，图片附在下一条消息里，按顺序是第 1 张到第 ${task.outputs.length} 张。`);
          this.push(session, { role: "look", taskId: task.id });
          return;
        }
        case "save_asset": {
          const asset = this.saveFromTask(session.projectId, str("task_id"), typeof args.index === "number" ? args.index : 1, str("kind") as AssetKind, str("name"), str("description"));
          this.pushTool(session, call, args, `已存为资产 ${asset.code}（id: ${asset.id}）。之后生成时把这个 id 放进 asset_ids 就能引用。`, { assetId: asset.id });
          return;
        }
        default:
          this.pushTool(session, call, args, `没有叫 ${call.name} 的工具。`);
      }
    } catch (error) {
      if (signal.aborted) throw error;
      // 工具出错不结束对话：把原因交还给模型，让它告诉用户或者换个做法。
      this.pushTool(session, call, args, `没有成功：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  searchAssets(projectId: string, query: string, kind: string): Asset[] {
    const q = query.toLowerCase();
    return this.store.data.assets
      .filter((a) => !a.deletedAt && (a.projectId === null || a.projectId === projectId))
      .filter((a) => !kind || a.kind === kind)
      .filter((a) => !q || `${a.name} ${a.description} ${a.tags.join(" ")} ${a.code}`.toLowerCase().includes(q))
      .slice(0, 30);
  }

  /** 模型给的可能是 id，也可能是 A-0007 这样的编号，两种都认。认不出的丢掉。 */
  private resolveAssets(ids: unknown[]): string[] {
    return ids.flatMap((raw) => {
      const found = this.store.data.assets.find((a) => !a.deletedAt && (a.id === raw || a.code === raw));
      return found ? [found.id] : [];
    });
  }

  saveFromTask(projectId: string, taskId: string, index: number, kind: AssetKind, name: string, description: string): Asset {
    const task = this.tasks.tasks.find((t) => t.id === taskId);
    const output = task?.outputs[index - 1];
    if (!task || !output) throw new RequestError("找不到这张图。");
    if (!(kind in ASSET_KIND_LABEL)) throw new RequestError("资产类别不认识。");
    const asset: Asset = {
      id: randomUUID().slice(0, 8),
      code: this.store.nextAssetCode(),
      projectId,
      kind,
      name: name || task.request.prompt.slice(0, 16),
      description,
      tags: [],
      images: [output.url],
      rating: 0,
      source: { taskId, index },
      createdAt: new Date().toISOString(),
    };
    this.store.data.assets.unshift(asset);
    this.changed();
    return asset;
  }

  /** 把对话记录还原成发给模型的消息。 */
  private wire(session: ChatSession, canSee: boolean): WireMessage[] {
    const messages: WireMessage[] = [];
    for (const item of session.items) {
      if (item.role === "user") messages.push({ role: "user", content: item.text });
      else if (item.role === "assistant") {
        messages.push({
          role: "assistant",
          content: item.text || null,
          tool_calls: item.toolCalls?.map((c) => ({ id: c.id, type: "function" as const, function: { name: c.name, arguments: c.arguments } })),
        });
      } else if (item.role === "tool") messages.push({ role: "tool", tool_call_id: item.callId, content: item.result });
      else if (item.role === "look" && canSee) messages.push({ role: "user", content: this.imagesOf(item.taskId) });
    }
    return messages;
  }

  private imagesOf(taskId: string): ChatContent {
    const task = this.tasks.tasks.find((t) => t.id === taskId);
    const parts: Exclude<ChatContent, string> = [{ type: "text", text: "这是刚才那次生成的图片，请检查。" }];
    for (const output of (task?.outputs ?? []).slice(0, 4)) {
      try {
        const file = basename(output.url);
        const type = file.endsWith(".jpg") ? "image/jpeg" : file.endsWith(".webp") ? "image/webp" : "image/png";
        parts.push({ type: "image_url", image_url: { url: `data:${type};base64,${readFileSync(join(this.store.mediaDir, file)).toString("base64")}` } });
      } catch {
        parts.push({ type: "text", text: "（有一张图片的文件读不到了）" });
      }
    }
    return parts;
  }

  private push(session: ChatSession, item: NewItem): ChatItem {
    const full = { ...item, id: randomUUID().slice(0, 8), at: new Date().toISOString() } as ChatItem;
    session.items.push(full);
    this.changed();
    return full;
  }

  private pushTool(session: ChatSession, call: { id: string; name: string }, args: Record<string, unknown>, result: string, extra: { taskId?: string; assetId?: string; plan?: PlanStep[] } = {}) {
    return this.push(session, { role: "tool", callId: call.id, name: call.name, args, result, ...extra }) as Extract<ChatItem, { role: "tool" }>;
  }

  private changed(): void {
    this.store.save();
    this.tasks.emit("change");
  }
}

function describeAsset(a: Asset): string {
  return `- id ${a.id}（${a.code}）｜${ASSET_KIND_LABEL[a.kind]}｜${a.name}｜${a.description || "没写设定"}${a.images.length ? "｜有图" : ""}`;
}

/** 给模型看的任务结果：状态、每张图的尺寸和技术检查发现的问题。 */
function describeTask(task: Task): string {
  if (task.status === "succeeded") {
    const images = task.outputs.map((o, i) => `第 ${i + 1} 张 ${o.width ?? "?"}×${o.height ?? "?"}${o.issues.length ? `，问题：${o.issues.join("；")}` : ""}`).join("；");
    return `任务 ${task.id} 已完成。${images}。花费 ${task.cost === null ? "未知" : `¥${task.cost}`}。`;
  }
  if (task.status === "failed") return `任务 ${task.id} 没成功：${task.error?.message ?? "原因未知"}${task.error?.raw ? `（${task.error.raw.slice(0, 300)}）` : ""}。没有计费。`;
  if (task.status === "cancelled") return `任务 ${task.id} 被用户取消了。`;
  if (task.status === "awaiting_approval") return `任务 ${task.id} 还在等用户批准（${task.gateReason ?? ""}）。告诉用户去批准，不要重复发起。`;
  return `任务 ${task.id} 还在进行中，等了很久没结束。告诉用户可以在任务中心看进度。`;
}
