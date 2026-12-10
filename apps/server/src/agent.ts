import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { opsOutsideScope, upstreamIds } from "@super-media/core";
import {
  AGENT_TOOLS,
  SAVE_SKILL_TOOL,
  agentPermissions,
  ASSET_KIND_LABEL,
  CANVAS_TOOLS,
  TASK_KIND_LABEL,
  TIMELINE_TOOLS,
  describeTimeline,
  describeTimelineOps,
  timelineTaskText,
  canvasTaskText,
  describeCanvas,
  describeOps,
  assembleSystemPrompt,
  catalogText,
  chatTaskText,
  readPlan,
  selectModel,
  type Asset,
  type AssetKind,
  type CanvasProposal,
  type ChatItem,
  type ChatSession,
  type ModelRecord,
  type PlanStep,
  type Skill,
  type Task,
  type VideoModeId,
} from "@super-media/core";
import { ApiError, chat, type ChatContent, type WireMessage } from "./openai";
import type { CanvasManager } from "./canvas";
import type { TimelineManager } from "./timeline";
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
  /** 把对话里做顺手的流程存成用户自己的技能。服务启动时接上。 */
  saveSkill?: (input: Record<string, unknown>) => Skill;

  constructor(
    private store: Store,
    private tasks: TaskManager,
    private skills: () => Skill[],
    private canvases: CanvasManager,
    private timelines: TimelineManager,
  ) {
    // 上次退出时还在跑的对话，如实收尾。
    for (const session of store.data.chats) {
      if (session.running) {
        session.running = false;
        this.push(session, { role: "error", text: "上次助手干到一半时程序被关掉了。可以接着说。" });
      }
    }
  }

  create(projectId: string, canvasId?: string, timelineId?: string): ChatSession {
    if (!this.store.data.projects.some((p) => p.id === projectId)) throw new RequestError("找不到这个项目。");
    if (canvasId && this.canvases.find(canvasId).projectId !== projectId) throw new RequestError("这张画布不在这个项目里。");
    const session: ChatSession = { id: randomUUID(), projectId, title: "新对话", createdAt: new Date().toISOString(), items: [], running: false, canvasId, timelineId };
    if (timelineId && this.timelines.find(timelineId).projectId !== projectId) throw new RequestError("这条时间线不在这个项目里。");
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

  /**
   * 这一轮的参考（设计稿里输入框上面的“首帧、尾帧、主体”）：用户指定的就写进这句话后面，
   * 助手调用生成时照着用（first_task_id、last_task_id、asset_ids）。只认这个项目里生成成功的图和没删的资产。
   */
  private refsLine(session: ChatSession, refs: { first?: string; last?: string; assetIds?: string[] }): string {
    const { tasks, assets } = this.store.data;
    const image = (id: string | undefined, label: string) => {
      if (!id) return null;
      const task = tasks.find((t) => t.id === id && t.kind === "image" && t.status === "succeeded" && t.projectId === session.projectId);
      if (!task) throw new RequestError(`${label}选的那张图找不到了，或者还没生成成功。`);
      return `${label}用任务 ${task.id} 的图（${task.request.prompt.slice(0, 30)}）`;
    };
    const subjects = (refs.assetIds ?? []).map((id) => {
      const asset = assets.find((a) => a.id === id && !a.deletedAt && (a.projectId === null || a.projectId === session.projectId));
      if (!asset) throw new RequestError("选的主体有一个找不到了。");
      return `${asset.id}「${asset.name}」`;
    });
    const parts = [image(refs.first, "首帧"), image(refs.last, "尾帧"), subjects.length ? `主体是 ${subjects.join("、")}` : null].filter(Boolean);
    return parts.length ? `\n（这一轮的参考：${parts.join("；")}。生成时照这个用。）` : "";
  }

  send(id: string, text: string, selected: string[] = [], refs: { first?: string; last?: string; assetIds?: string[] } = {}, nodeId?: string): ChatSession {
    const session = this.find(id);
    // “对这个节点说”：只许改它和它的上游。话里说清楚，提交计划时再查一遍。
    let scope: string[] | undefined;
    let scoped = "";
    if (nodeId) {
      const doc = session.canvasId ? this.store.data.canvases.find((c) => c.id === session.canvasId) : undefined;
      const node = doc?.nodes.find((n) => n.id === nodeId);
      if (!doc || !node) throw new RequestError("找不到这个节点。");
      scope = [node.id, ...upstreamIds(doc, node.id)];
      selected = scope;
      scoped = `\n（这句话是对“${node.title}”说的：只改它和它的上游节点（${scope.length - 1} 个），别的节点不要动，可以加新节点。）`;
    }
    const said = text.trim() ? text.trim() + this.refsLine(this.find(id), refs) + scoped : "";
    if (!said) throw new RequestError("先说点什么。");
    if (session.running) throw new RequestError("助手还在干上一件事，等它做完或者先点停止。");
    const model = this.requireModel();

    if (session.items.length === 0) session.title = said.slice(0, 20);
    // 用户没点同意就接着说了别的，等于没采纳上一份计划。
    for (const item of session.items) {
      if (item.role === "tool" && item.proposal?.status === "pending") {
        item.proposal.status = "rejected";
        item.result = "用户没有采纳这份改动，接着说了别的。";
      }
    }
    session.selected = selected;
    session.scope = scope;
    this.push(session, { role: "user", text: said });
    this.start(session, model);
    return session;
  }

  private requireModel(): ModelRecord {
    const model = this.pickModel();
    if (!model) throw new RequestError("助手需要一个能调用工具的对话模型。去“设置 · 模型与接口”接一个，并点“测一下”确认它能调工具。");
    return model;
  }

  private start(session: ChatSession, model: ModelRecord): void {
    const id = session.id;
    session.running = true;
    const controller = new AbortController();
    this.running.set(id, controller);
    this.changed();
    void this.loop(session, model, controller.signal).finally(() => {
      session.running = false;
      this.running.delete(id);
      this.changed();
    });
  }

  /**
   * 外面连进来的智能体提一份改动。它没有“放手去做”这一档：不管设置怎么样，都先交给用户看。
   * 改动落在这张画布或这条时间线的助手对话里，用户在那里点同意或不同意。
   */
  proposeExternal(target: "canvas" | "timeline", targetId: string, summary: string, rawOps: unknown, who: string): { sessionId: string; itemId: string; lines: string[] } {
    const text = summary.trim().slice(0, 300);
    if (!text) throw new RequestError("要用一句话说明打算怎么改、为什么。");
    const name = who.trim().slice(0, 40) || "外部智能体";
    const allowed = agentPermissions(this.store.data.settings);
    if (target === "timeline" ? !allowed.timeline : !allowed.canvas) throw new RequestError(`用户在设置里关掉了“${target === "timeline" ? "可以改时间线" : "可以改画布和分镜"}”，现在不接受改动。把建议告诉用户，让他自己改。`);
    const projectId = target === "timeline" ? this.timelines.find(targetId).projectId : this.canvases.find(targetId).projectId;
    const session = this.store.data.chats.find((c) => (target === "timeline" ? c.timelineId === targetId : c.canvasId === targetId)) ?? (target === "timeline" ? this.create(projectId, undefined, targetId) : this.create(projectId, targetId));
    if (session.running) throw new RequestError("内置的助手正在改这里，等它停下来再提。");
    if (session.items.some((i) => i.role === "tool" && i.proposal?.status === "pending")) throw new RequestError("已经有一份改动在等用户决定。等他处理完再提下一份。");
    let proposal: CanvasProposal;
    if (target === "timeline") {
      const ops = this.timelines.prepare(targetId, rawOps);
      proposal = { target: "timeline", summary: text, lines: describeTimelineOps(this.timelines.find(targetId), ops), ops, run: [], status: "pending", external: name };
    } else {
      const ops = this.canvases.prepare(targetId, rawOps);
      // 外面来的改动不带“改完接着生成”：生成要花钱，得用户自己点。
      proposal = { summary: text, lines: describeOps(this.canvases.find(targetId), ops), ops, run: [], status: "pending", external: name };
    }
    const item = this.pushTool(session, { id: randomUUID().slice(0, 8), name: target === "timeline" ? "timeline_apply" : "canvas_apply" }, { summary: text }, `这是“${name}”从外面提的改动，等你决定。`, { proposal });
    return { sessionId: session.id, itemId: item.id, lines: proposal.lines };
  }

  /**
   * 用户对一份画布改动表态。同意就执行（包括计划里要生成的节点），然后让助手接着说；
   * 不同意只记下来，等用户说怎么改。
   */
  decide(id: string, itemId: string, accept: boolean): ChatSession {
    const session = this.find(id);
    const item = session.items.find((i) => i.id === itemId);
    if (!item || item.role !== "tool" || !item.proposal || !(session.canvasId || session.timelineId)) throw new RequestError("找不到这份改动。");
    if (item.proposal.status !== "pending") throw new RequestError("这份改动已经处理过了。");
    if (session.running) throw new RequestError("助手还在干活，等它停下来再处理。");
    if (!accept) {
      item.proposal.status = "rejected";
      item.result = "用户没有同意这份改动。等他说想怎么改。";
      this.changed();
      return session;
    }
    const proposal = item.proposal;
    // 外面的智能体提的改动：同意了就执行，不用内置助手接着说话，所以也不要求接了对话模型。
    const model = proposal.external ? null : this.requireModel();
    const canvasId = session.canvasId ?? "";
    session.running = true;
    const controller = new AbortController();
    this.running.set(id, controller);
    this.changed();
    void (async () => {
      item.result = await this.execute(session, canvasId, proposal, controller.signal);
      this.changed();
      if (model && proposal.status === "applied" && !controller.signal.aborted) await this.loop(session, model, controller.signal);
    })()
      .catch((error: unknown) => {
        this.push(session, { role: "error", text: controller.signal.aborted ? "已停止。" : error instanceof Error ? error.message : String(error) });
      })
      .finally(() => {
        session.running = false;
        this.running.delete(id);
        this.changed();
      });
    return session;
  }

  /** 执行一份画布改动：先改画布，再把要生成的节点一个个跑完。返回给模型看的结果。 */
  private async execute(session: ChatSession, canvasId: string, proposal: CanvasProposal, signal: AbortSignal): Promise<string> {
    if (proposal.target === "timeline") {
      const timelineId = session.timelineId!;
      try {
        // 助手动手之前先留一个版本，改坏了可以恢复。
        this.timelines.saveVersion(timelineId, "助手改动之前", "auto");
        this.timelines.apply(timelineId, proposal.ops);
      } catch (error) {
        proposal.status = "failed";
        return `改动没有执行，时间线没有变。原因：${error instanceof Error ? error.message : String(error)}`;
      }
      proposal.status = "applied";
      this.changed();
      return `时间线已按计划改好（${proposal.ops.length} 个操作）。改之前自动留了一个版本。`;
    }
    try {
      this.canvases.apply(canvasId, proposal.ops);
    } catch (error) {
      proposal.status = "failed";
      return `改动没有执行，画布没有变。原因：${error instanceof Error ? error.message : String(error)}`;
    }
    proposal.status = "applied";
    proposal.taskIds = [];
    this.changed();
    const lines = [`画布已按计划改好（${proposal.ops.length} 个操作）。`];
    const hold = this.hold();
    for (const nodeId of proposal.run) {
      try {
        const task = this.canvases.runNode(canvasId, nodeId, { chatId: session.id, holdReason: hold });
        proposal.taskIds.push(task.id);
        this.changed();
        lines.push(`节点 ${nodeId}：${describeTask(await this.tasks.wait(task.id, signal))}`);
      } catch (error) {
        if (signal.aborted) throw error;
        lines.push(`节点 ${nodeId} 没有生成：${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return lines.join("\n");
  }

  /** 助手用的模型：必须能调工具；能看图的优先，因为它能检查生成结果。 */
  /**
   * 拿一次出图的结果直接做视频：那张图当首帧。从对话里出的图，视频也回到那段对话里。
   * 助手正在干活时不往对话里插东西（会打乱它和工具之间的一问一答），视频照做，只是不进对话。
   */
  followVideo(taskId: string, input: { index?: number; prompt?: string; seconds?: number }): Task {
    const source = this.tasks.tasks.find((t) => t.id === taskId);
    if (!source || source.kind !== "image") throw new RequestError("找不到这次出图。");
    const output = source.outputs[(input.index ?? source.pick ?? 1) - 1] ?? source.outputs[0];
    if (!output) throw new RequestError("这次出图还没有结果。");
    const prompt = input.prompt?.trim() || source.request.prompt;
    const seconds = Math.min(60, Math.max(1, Math.round(input.seconds ?? 5)));
    const session = this.store.data.chats.find((c) => c.id === source.chatId);
    const task = this.tasks.createVideo(
      { prompt, ratio: source.request.ratio, count: 1, modelId: "auto", rewrite: true, assetIds: source.request.assetIds, video: { mode: "image", seconds, resolution: "720p", withAudio: false, first: output.url } },
      { projectId: source.projectId, chatId: session?.id },
    );
    if (session && !session.running) this.push(session, { role: "made", taskId: task.id, text: `拿上面那张图当首帧，直接做一段 ${seconds} 秒的视频：${prompt.slice(0, 200)}` });
    return task;
  }

  pickModel(): ModelRecord | undefined {
    const { models, settings } = this.store.data;
    const capable = models.filter((m) => m.modes.includes("tools"));
    const seeing = capable.filter((m) => m.modes.includes("vision"));
    return selectModel(seeing.length ? seeing : capable, { category: "chat", mode: "tools", preference: settings.preference.chat, prefer: settings.defaultModels?.chat }).chosen?.model;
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
          task: [chatTaskText(project?.name ?? "未命名项目", settings.autonomy, canSee), this.canvasText(session), this.limitsText(session)].filter(Boolean).join("\n\n"),
        });
        const allowed = agentPermissions(settings);
        const general = [...AGENT_TOOLS, ...(this.saveSkill ? [SAVE_SKILL_TOOL] : [])];
        const tools = session.canvasId
          ? [...general, ...CANVAS_TOOLS.filter((t) => allowed.canvas || t.function.name !== "canvas_apply")]
          : session.timelineId
            ? [...general, ...TIMELINE_TOOLS.filter((t) => allowed.timeline || t.function.name !== "timeline_apply")]
            : general;
        const reply = await chat(endpoint, model.name, [{ role: "system", content: system }, ...this.wire(session, canSee)], { tools, signal, timeoutMs: 120_000 });
        this.push(session, { role: "assistant", text: reply.text, toolCalls: reply.toolCalls.length ? reply.toolCalls : undefined });
        if (reply.toolCalls.length === 0) return;
        for (const call of reply.toolCalls) {
          await this.runTool(session, call, canSee, signal);
          if (signal.aborted) throw new RequestError("已停止");
        }
        // 有一份改动在等用户点头：这一轮到此为止，不再问模型。
        if (session.items.some((i) => i.role === "tool" && i.proposal?.status === "pending")) return;
      }
      this.push(session, { role: "error", text: `这一轮已经走了 ${limit} 步还没做完，先停在这里。看看上面的进展，再告诉我接着做什么。` });
    } catch (error) {
      if (signal.aborted) this.push(session, { role: "error", text: "已停止。" });
      else if (error instanceof ApiError) this.push(session, { role: "error", text: `对话模型出错：${error.message}`, raw: error.raw });
      else this.push(session, { role: "error", text: error instanceof Error ? error.message : String(error) });
    }
  }

  /** 用户在“智能体与技能”里关掉的权限，写进任务说明，让模型知道为什么没有改的工具。 */
  private limitsText(session: ChatSession): string {
    const allowed = agentPermissions(this.store.data.settings);
    return [
      session.canvasId && !allowed.canvas ? "用户在设置里关掉了“可以改画布和分镜”：这里你只能读画布、出主意，具体改动请用户自己动手。" : "",
      session.timelineId && !allowed.timeline ? "用户在设置里关掉了“可以改时间线”：这里你只能读时间线、出主意，具体改动请用户自己动手。" : "",
      allowed.askBeforeSpend ? "用户设了“花钱之前先问我”：你发起的生成都会先停在“等你确认”，用户点了才开始。" : "",
    ]
      .filter(Boolean)
      .join("\n");
  }

  /** 发起生成时要不要先停下来等用户点头。 */
  private hold(): string | undefined {
    const settings = this.store.data.settings;
    if (settings.autonomy === "ask") return "你设了每一步都先问";
    return agentPermissions(settings).askBeforeSpend ? "你设了花钱之前先问" : undefined;
  }

  /** 画布助手的那段任务说明。画布已经被删掉时返回空。 */
  private canvasText(session: ChatSession): string {
    const timeline = this.store.data.timelines.find((t) => t.id === session.timelineId);
    if (timeline) {
      const picked = timeline.clips.filter((c) => session.selected?.includes(c.id)).map((c) => `${c.id}「${c.name}」`);
      return timelineTaskText(`${describeTimeline(timeline)}\n用户选中的片段：${picked.join("、") || "没有"}`, this.store.data.settings.autonomy);
    }
    const doc = this.store.data.canvases.find((c) => c.id === session.canvasId);
    if (!doc) return "";
    return canvasTaskText(describeCanvas(doc, (n) => this.canvases.statusOf(n), session.selected), this.store.data.settings.autonomy);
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
        case "save_skill": {
          if (!this.saveSkill) return void this.pushTool(session, call, args, "这里存不了技能。");
          const skill = this.saveSkill(args);
          this.pushTool(session, call, args, `已经存进用户的技能库：${skill.name}（${skill.id}，分类：${skill.category ?? "通用"}）。用户可以在“设置 · 智能体与技能”里看到、改或删掉它。`);
          return;
        }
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
            { projectId: session.projectId, chatId: session.id, holdReason: this.hold() },
          );
          // 先把卡片放进对话，用户马上能看到进度，需要批准时也有地方点。
          const item = this.pushTool(session, call, args, "正在生成…", { taskId: task.id });
          const done = await this.tasks.wait(task.id, signal);
          item.result = describeTask(done);
          this.changed();
          return;
        }
        case "generate_video":
        case "generate_speech":
        case "generate_music": {
          const where = { projectId: session.projectId, chatId: session.id, holdReason: this.hold() };
          const frame = (key: string) => {
            const id = str(key);
            if (!id) return undefined;
            const url = this.tasks.tasks.find((t) => t.id === id)?.outputs.find((o) => !o.kind || o.kind === "image")?.url;
            if (!url) throw new RequestError(`任务 ${id} 没有可以当画面用的图。`);
            return url;
          };
          const num = (key: string, fallback: number) => (typeof args[key] === "number" ? (args[key] as number) : fallback);
          const base = { prompt: str("prompt"), ratio: str("ratio") || "16:9", count: 1, modelId: "auto", rewrite: false };
          const task =
            call.name === "generate_video"
              ? this.tasks.createVideo(
                  {
                    ...base,
                    count: num("candidates", 1),
                    assetIds: Array.isArray(args.asset_ids) ? this.resolveAssets(args.asset_ids) : [],
                    video: { mode: (str("mode") || (str("last_task_id") ? "first-last" : str("first_task_id") ? "image" : "text")) as VideoModeId, seconds: num("seconds", 5), resolution: "720p", withAudio: false, first: frame("first_task_id"), last: frame("last_task_id") },
                  },
                  where,
                )
              : call.name === "generate_speech"
                ? this.tasks.createSpeech({ ...base, prompt: str("text"), speech: this.voiceOf(str("voice"), num("speed", 1), str("instructions")) }, where)
                : this.tasks.createMusic({ ...base, music: { seconds: num("seconds", 30), kind: args.kind === "sfx" ? "sfx" : "music" } }, where);
          const item = this.pushTool(session, call, args, "正在生成…", { taskId: task.id });
          item.result = describeTask(await this.tasks.wait(task.id, signal, 45 * 60_000));
          this.changed();
          return;
        }
        case "look_at_result": {
          const task = this.tasks.tasks.find((t) => t.id === str("task_id"));
          if (!task) return void this.pushTool(session, call, args, "没有这个任务。");
          if (task.kind !== "image") return void this.pushTool(session, call, args, `这个任务出的是${TASK_KIND_LABEL[task.kind]}，你看不了也听不了。如实告诉用户让他自己检查。技术检查的结果：${describeTask(task)}`);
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
        case "timeline_get_state": {
          const timeline = this.store.data.timelines.find((t) => t.id === session.timelineId);
          this.pushTool(session, call, args, timeline ? describeTimeline(timeline) : "这段对话没有连着时间线。");
          return;
        }
        case "timeline_apply": {
          if (!session.timelineId) return void this.pushTool(session, call, args, "这段对话没有连着时间线。");
          if (!agentPermissions(this.store.data.settings).timeline) return void this.pushTool(session, call, args, "用户关掉了“可以改时间线”，改动没有提交。把建议说给用户，让他自己改。");
          if (session.items.some((i) => i.role === "tool" && i.proposal?.status === "pending")) return void this.pushTool(session, call, args, "已经有一份改动在等用户决定，这一份没有提交。");
          const timeline = this.timelines.find(session.timelineId);
          const ops = this.timelines.prepare(session.timelineId, args.ops);
          const proposal: CanvasProposal = { target: "timeline", summary: str("summary"), lines: describeTimelineOps(timeline, ops), ops, run: [], status: "pending" };
          if (this.store.data.settings.autonomy === "free") {
            const item = this.pushTool(session, call, args, "正在执行…", { proposal });
            item.result = await this.execute(session, "", proposal, signal);
            this.changed();
            return;
          }
          this.pushTool(session, call, args, "改动已经交给用户看，等他决定。", { proposal });
          return;
        }
        case "canvas_get_state": {
          const doc = this.store.data.canvases.find((c) => c.id === session.canvasId);
          this.pushTool(session, call, args, doc ? describeCanvas(doc, (n) => this.canvases.statusOf(n), session.selected) : "这段对话没有连着画布。");
          return;
        }
        case "canvas_apply": {
          if (!session.canvasId) return void this.pushTool(session, call, args, "这段对话没有连着画布。");
          if (!agentPermissions(this.store.data.settings).canvas) return void this.pushTool(session, call, args, "用户关掉了“可以改画布和分镜”，改动没有提交。把建议说给用户，让他自己改。");
          if (session.items.some((i) => i.role === "tool" && i.proposal?.status === "pending")) {
            return void this.pushTool(session, call, args, "已经有一份改动在等用户决定，这一份没有提交。");
          }
          const doc = this.canvases.find(session.canvasId);
          const ops = this.canvases.prepare(session.canvasId, args.ops);
          const run = Array.isArray(args.run) ? args.run.filter((id): id is string => typeof id === "string") : [];
          if (session.scope) {
            const outside = [...new Set([...opsOutsideScope(ops, session.scope), ...run.filter((id) => !session.scope!.includes(id) && !ops.some((o) => o.type === "add_node" && o.node.id === id))])];
            if (outside.length) return void this.pushTool(session, call, args, `这次只许改选中的节点和它的上游，计划里动到了 ${outside.map((id) => doc.nodes.find((n) => n.id === id)?.title ?? id).join("、")}，没有提交。改成只动范围里的节点再提一次。`);
          }
          const proposal: CanvasProposal = { summary: str("summary"), lines: describeOps(doc, ops), ops, run, status: "pending" };
          if (this.store.data.settings.autonomy === "free") {
            const item = this.pushTool(session, call, args, "正在执行…", { proposal });
            item.result = await this.execute(session, session.canvasId, proposal, signal);
            this.changed();
            return;
          }
          this.pushTool(session, call, args, "改动已经交给用户看，等他决定。", { proposal });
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

  /** 音色可以是模型自带的名字，也可以是一个音色资产的 id 或编号。 */
  private voiceOf(voice: string, speed: number, instructions: string): { voice: string; speed: number; instructions?: string } {
    const asset = this.store.data.assets.find((a) => !a.deletedAt && a.voice && (a.id === voice || a.code === voice));
    return { voice: asset?.voice!.voiceId ?? voice, speed, instructions: instructions || undefined };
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
    // 视频的结果存成视频资产，不管说的是哪一类。
    if (output.kind === "video") kind = "video";
    if (kind === "video" && output.kind !== "video") throw new RequestError("这个结果是图片，不能存成视频资产。");
    const asset: Asset = {
      id: randomUUID().slice(0, 8),
      code: this.store.nextAssetCode(),
      projectId,
      kind,
      name: name || task.request.prompt.slice(0, 16),
      description,
      tags: [],
      images: output.kind === "video" ? [] : [output.url],
      rating: 0,
      ...(output.kind === "video" ? { video: { url: output.url, seconds: output.seconds ?? null } } : {}),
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
      else if (item.role === "made") {
        const task = this.tasks.tasks.find((t) => t.id === item.taskId);
        messages.push({ role: "user", content: `（我自己点的：${item.text}。任务编号 ${item.taskId}，${task ? describeTask(task) : "这个任务已经不在了"}）` });
      }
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

  private pushTool(session: ChatSession, call: { id: string; name: string }, args: Record<string, unknown>, result: string, extra: { taskId?: string; assetId?: string; plan?: PlanStep[]; proposal?: CanvasProposal } = {}) {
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
    const cost = `花费 ${task.cost === null ? "未知" : `¥${task.cost}`}。`;
    if (task.kind === "voice") return `任务 ${task.id} 已完成。克隆出的音色编号是 ${task.text}。${cost}`;
    const outputs = task.outputs
      .map((o, i) => {
        const what = o.kind === "video" || o.kind === "audio" ? `第 ${i + 1} 个${o.seconds ? ` ${o.seconds} 秒` : ""}` : `第 ${i + 1} 张 ${o.width ?? "?"}×${o.height ?? "?"}`;
        return `${what}${o.issues.length ? `，问题：${o.issues.join("；")}` : ""}`;
      })
      .join("；");
    return `任务 ${task.id} 已完成${task.kind === "image" ? "" : `（${TASK_KIND_LABEL[task.kind]}）`}。${outputs}。${task.notes?.length ? `${task.notes.join("；")}。` : ""}${cost}`;
  }
  if (task.status === "failed") return `任务 ${task.id} 没成功：${task.error?.message ?? "原因未知"}${task.error?.raw ? `（${task.error.raw.slice(0, 300)}）` : ""}。没有计费。`;
  if (task.status === "cancelled") return `任务 ${task.id} 被用户取消了。`;
  if (task.status === "awaiting_approval") return `任务 ${task.id} 还在等用户批准（${task.gateReason ?? ""}）。告诉用户去批准，不要重复发起。`;
  return `任务 ${task.id} 还在进行中，等了很久没结束。告诉用户可以在任务中心看进度。`;
}
