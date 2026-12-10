import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, statfsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CATEGORY_LABEL, MODE_LABEL, describeCanvas, describeTimeline, handoffNotes, jianyingDraft, premiereXml, subtitleRows, timelineDuration, toSrt, type MediaFacts } from "@super-media/core";
import type { ChatManager } from "./agent";
import type { CanvasManager } from "./canvas";
import type { Store } from "./store";
import { RequestError, type TaskManager } from "./tasks";
import type { TimelineManager } from "./timeline";

const safeName = (s: string) => s.replace(/[\\/:*?"<>|\s]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "未命名";

/** 把时间线交给别的剪辑软件：写一个文件夹，里面是工程文件、字幕和说明。素材不复制，用原来的位置。 */
export class HandoffManager {
  constructor(
    private store: Store,
    private tasks: TaskManager,
    private timelines: TimelineManager,
  ) {}

  async write(timelineId: string): Promise<{ folder: string; files: Array<{ name: string; what: string }>; notes: string[] }> {
    const timeline = this.timelines.find(timelineId);
    if (timelineDuration(timeline) <= 0) throw new RequestError("时间线是空的，没有可以交出去的东西。");
    // 每个素材在磁盘上的位置和尺寸。尺寸读不出来就按时间线的算。
    const facts = new Map<string, MediaFacts>();
    for (const src of new Set(timeline.clips.filter((c) => c.kind !== "adjust").map((c) => c.src))) {
      let path: string;
      try {
        path = this.tasks.mediaFile(src);
      } catch {
        throw new RequestError("有一个片段的素材文件找不到了。把它删掉或者换一个素材再试。");
      }
      const info = await this.timelines.probe(src).catch(() => null);
      facts.set(src, { path, width: info?.width ?? null, height: info?.height ?? null });
    }
    const media = (src: string) => facts.get(src)!;
    const name = safeName(timeline.title);
    const folder = join(this.store.dir, "handoff", `${name}-${randomUUID().slice(0, 6)}`);
    const draftFolder = join(folder, "剪映草稿", name);
    mkdirSync(draftFolder, { recursive: true });
    const files: Array<{ name: string; what: string }> = [];
    const put = (relative: string, content: string, what: string) => {
      writeFileSync(join(folder, relative), content);
      files.push({ name: relative, what });
    };
    put(`${name}.xml`, premiereXml(timeline, media), "Premiere、达芬奇、Final Cut 用：在软件里选“导入”，挑这个文件");
    const draft = jianyingDraft(timeline, media, () => randomUUID(), Date.now());
    put(join("剪映草稿", name, "draft_content.json"), JSON.stringify(draft.content), "剪映草稿的内容");
    put(join("剪映草稿", name, "draft_meta_info.json"), JSON.stringify(draft.meta), "剪映草稿的索引");
    const rows = subtitleRows(timeline);
    if (rows.length) put(`${name}.srt`, toSrt(rows), "字幕，到那边可以改字");
    const notes = [...new Set([...handoffNotes(timeline, "premiere"), ...handoffNotes(timeline, "jianying")])];
    put(
      "说明.txt",
      [
        `“${timeline.title}”的工程文件`,
        "",
        `${name}.xml：Premiere、达芬奇、Final Cut 都认的 FCP7 XML。在软件里选“文件 → 导入”，挑这个文件。`,
        `剪映草稿/${name}：把这个文件夹整个复制到剪映的草稿目录里（在剪映的“设置 → 草稿位置”能看到是哪），重开剪映。`,
        "  这份草稿是照 5.9 版的格式写的，没有在剪映里实际打开验证过；新版剪映会给草稿加密，很可能认不了。打不开的话请用 XML 走达芬奇或 Premiere。",
        ...(rows.length ? [`${name}.srt：字幕。`] : []),
        "",
        "素材没有复制进来，工程文件里记的是素材在这台电脑上的位置。挪动或删除数据目录、换一台电脑打开，都需要在剪辑软件里重新找一遍素材。",
        "",
        "带不过去的：",
        ...(notes.length ? notes.map((n) => `- ${n}`) : ["- 这条时间线没有用到带不过去的东西。"]),
        "",
      ].join("\n"),
      "带得过去和带不过去的都写在这",
    );
    return { folder, files, notes };
  }
}

const GROUPS: Array<{ id: string; label: string; test: (name: string) => boolean }> = [
  { id: "export", label: "导出的成片", test: (n) => n.startsWith("export-") },
  { id: "motion", label: "动效", test: (n) => n.startsWith("motion-") },
  { id: "proxy", label: "轻量副本", test: (n) => n.startsWith("proxy-") },
  { id: "nest", label: "嵌套渲染出来的", test: (n) => n.startsWith("nest-") },
  { id: "stock", label: "素材站下载的", test: (n) => n.startsWith("stock-") },
  { id: "upload", label: "导入的文件", test: (n) => n.startsWith("up-") },
  { id: "made", label: "生成的图片、视频和声音", test: () => true },
];

/** 占了多少地方、哪些文件已经没人用了。 */
export class StorageManager {
  constructor(
    private store: Store,
    private tasks: TaskManager,
  ) {}

  private scan() {
    // 数据里出现过的媒体地址都算“有人用”：任务结果、资产、画布、时间线、导出记录、版本、参考片……
    const referenced = new Set([...JSON.stringify(this.store.data).matchAll(/\/media\/([A-Za-z0-9._-]+)/g)].map((m) => m[1]!));
    const now = Date.now();
    return readdirSync(this.store.mediaDir, { withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => {
        const stat = statSync(join(this.store.mediaDir, e.name));
        // 十分钟内的新文件不算没人用：可能刚导入，还没来得及放到哪。
        return { name: e.name, bytes: stat.size, orphan: !referenced.has(e.name) && now - stat.mtimeMs > 10 * 60_000, group: GROUPS.find((g) => g.test(e.name))!.id };
      });
  }

  report() {
    const files = this.scan();
    const sum = (list: typeof files) => list.reduce((n, f) => n + f.bytes, 0);
    const orphans = files.filter((f) => f.orphan);
    const finished = this.store.data.exports.filter((e) => e.url && e.status === "succeeded");
    return {
      dir: this.store.dir,
      total: { count: files.length, bytes: sum(files) },
      groups: GROUPS.map((g) => ({ id: g.id, label: g.label, count: files.filter((f) => f.group === g.id).length, bytes: sum(files.filter((f) => f.group === g.id)) })),
      orphans: { count: orphans.length, bytes: sum(orphans) },
      exports: { count: finished.length, bytes: finished.reduce((n, e) => n + (e.bytes ?? 0), 0) },
      disk: this.disk(),
    };
  }

  /** 数据目录所在的盘还剩多少。读不出来（个别系统不支持）就不显示。 */
  private disk(): { free: number; total: number } | null {
    try {
      const fs = statfsSync(this.store.mediaDir);
      return { free: fs.bavail * fs.bsize, total: fs.blocks * fs.bsize };
    } catch {
      return null;
    }
  }

  /** 清理。orphans：删掉没人用的文件。exports：删掉所有导出的成片和它们的记录。proxies：删掉剪辑用的轻量副本（要的时候在时间线上再做）。 */
  clean(what: string): { removed: number; bytes: number } {
    let removed = 0;
    let bytes = 0;
    if (what === "orphans") {
      for (const file of this.scan().filter((f) => f.orphan)) {
        rmSync(join(this.store.mediaDir, file.name), { force: true });
        removed += 1;
        bytes += file.bytes;
      }
    } else if (what === "exports") {
      if (this.store.data.exports.some((e) => e.status === "running" || e.status === "queued")) throw new RequestError("还有导出在进行，等它做完再清。");
      for (const record of this.store.data.exports) {
        if (!record.url) continue;
        rmSync(join(this.store.mediaDir, record.url.slice("/media/".length)), { force: true });
        removed += 1;
        bytes += record.bytes ?? 0;
      }
      this.store.data.exports = [];
      this.store.save();
    } else if (what === "proxies") {
      if (this.store.data.proxies.some((p) => p.status === "running")) throw new RequestError("轻量副本还在做，等它做完再清。");
      for (const proxy of this.store.data.proxies) {
        if (!proxy.url) continue;
        const file = join(this.store.mediaDir, proxy.url.slice("/media/".length));
        if (existsSync(file)) bytes += statSync(file).size;
        rmSync(file, { force: true });
        removed += 1;
      }
      this.store.data.proxies = [];
      this.store.save();
    } else throw new RequestError("只能清“没人用的文件”“导出的成片”或者“轻量副本”。");
    this.tasks.emit("change");
    return { removed, bytes };
  }
}

const PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26"];
const TOKEN = "mcp:token";
const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, required, additionalProperties: false });
const s = (description: string) => ({ type: "string", description });

const TOOLS = [
  { name: "list_projects", description: "列出所有项目，以及每个项目里的时间线和画布。先调这个，拿到后面要用的编号。", inputSchema: obj({}) },
  { name: "list_models", description: "列出已经接好的模型，各自能做什么（出图、出视频、配音……）。", inputSchema: obj({}) },
  { name: "describe_timeline", description: "看一条时间线现在的样子：有哪些轨、每个片段在哪、多长。", inputSchema: obj({ timelineId: s("时间线的编号") }, ["timelineId"]) },
  { name: "describe_canvas", description: "看一张画布现在的样子：有哪些节点、怎么连的。", inputSchema: obj({ canvasId: s("画布的编号") }, ["canvasId"]) },
  {
    name: "propose_timeline_edit",
    description: "提一份对时间线的改动。改动不会马上生效：它会出现在用户的界面上，用户点同意才执行。操作的写法和内置助手一样：move_clip、trim_clip、split_clip、delete_clips、update_clip、set_speed、add_clip（src 只能是已有的 /media/ 地址）等。锁住的轨道改不了。",
    inputSchema: obj({ timelineId: s("时间线的编号"), summary: s("一句话告诉用户打算怎么改、为什么"), ops: { type: "array", items: { type: "object" }, description: "这次要做的所有操作，一批交上来" } }, ["timelineId", "summary", "ops"]),
  },
  {
    name: "propose_canvas_edit",
    description: "提一份对画布的改动。同样要用户点同意才执行，而且不会自动开始生成——生成要花钱，由用户自己点。",
    inputSchema: obj({ canvasId: s("画布的编号"), summary: s("一句话告诉用户打算怎么改、为什么"), ops: { type: "array", items: { type: "object" }, description: "这次要做的所有操作" } }, ["canvasId", "summary", "ops"]),
  },
  {
    name: "request_image",
    description: "请用户生成一张图。任务会停在“等你确认”，用户在任务中心点了才开始、才花钱。返回任务编号，之后用 get_task 看结果。",
    inputSchema: obj({ projectId: s("项目的编号"), prompt: s("画面里要有什么"), ratio: s("画幅，比如 16:9") }, ["projectId", "prompt"]),
  },
  { name: "get_task", description: "看一个生成任务的状态和结果。", inputSchema: obj({ taskId: s("任务的编号") }, ["taskId"]) },
];

/**
 * 让外面的智能体（Claude Code、Cursor 这类）连进来的 MCP 服务。
 *
 * 默认关着。打开后要带令牌才能用。它能看、能提改动、能请用户生成，但不能直接改、不能直接花钱：
 * 改动走“先给用户看，同意才执行”，生成任务一律停在“等你确认”。
 */
export class McpServer {
  constructor(
    private store: Store,
    private tasks: TaskManager,
    private timelines: TimelineManager,
    private canvases: CanvasManager,
    private chats: ChatManager,
  ) {}

  status(): { enabled: boolean; token: string | null } {
    const token = this.store.key(TOKEN);
    return { enabled: !!token, token: token ?? null };
  }

  /** 打开就发一个新令牌，关掉就把令牌删了。 */
  setEnabled(enabled: boolean): { enabled: boolean; token: string | null } {
    if (enabled && !this.store.key(TOKEN)) this.store.setKey(TOKEN, randomBytes(24).toString("base64url"));
    if (!enabled) this.store.setKey(TOKEN, null);
    return this.status();
  }

  renew(): { enabled: boolean; token: string | null } {
    if (!this.store.key(TOKEN)) throw new RequestError("先把外部智能体接入打开。");
    this.store.setKey(TOKEN, randomBytes(24).toString("base64url"));
    return this.status();
  }

  /** 处理一条发到 /mcp 的消息。返回 HTTP 状态和要回的内容（没有内容就是 null）。 */
  handle(method: string, headers: { authorization?: string; version?: string }, body: unknown): { status: number; body: unknown } {
    const rpcError = (id: unknown, code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
    const token = this.store.key(TOKEN);
    if (!token) return { status: 403, body: rpcError(null, -32000, "外部智能体接入没有打开。在本程序的“设置 → 扩展”里打开。") };
    const given = Buffer.from((headers.authorization ?? "").replace(/^Bearer\s+/i, ""));
    const expected = Buffer.from(token);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return { status: 401, body: rpcError(null, -32000, "令牌不对。") };
    if (method === "GET") return { status: 405, body: rpcError(null, -32000, "这个服务不主动推消息，只接受 POST。") };
    if (method !== "POST") return { status: 405, body: null };
    if (headers.version && !PROTOCOLS.includes(headers.version)) return { status: 400, body: rpcError(null, -32600, `不支持的协议版本 ${headers.version}。`) };
    const message = body as { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown } | null;
    if (!message || typeof message !== "object" || Array.isArray(message) || message.jsonrpc !== "2.0") return { status: 400, body: rpcError(null, -32600, "要发一条 JSON-RPC 2.0 消息。") };
    // 没有 id 的是通知，或者是对方对我们的回应：收下就行。
    if (message.id === undefined || typeof message.method !== "string") return { status: 202, body: null };
    const reply = (result: unknown) => ({ status: 200, body: { jsonrpc: "2.0", id: message.id, result } });
    const params = (typeof message.params === "object" && message.params !== null ? message.params : {}) as Record<string, unknown>;
    switch (message.method) {
      case "initialize": {
        const asked = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
        const who = typeof (params.clientInfo as { name?: unknown } | undefined)?.name === "string" ? (params.clientInfo as { name: string }).name : "";
        if (who) this.client = who.slice(0, 40);
        return reply({ protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0], capabilities: { tools: {} }, serverInfo: { name: "super-media", version: "0.10.0" }, instructions: "这是一个本机的多媒体工作台。你可以看项目、时间线和画布，可以提改动和请用户生成图片，但所有改动和花钱的事都要用户在界面上点同意才会发生。提完之后告诉用户去界面上看。" });
      }
      case "ping":
        return reply({});
      case "tools/list":
        return reply({ tools: TOOLS });
      case "tools/call": {
        const name = typeof params.name === "string" ? params.name : "";
        const args = (typeof params.arguments === "object" && params.arguments !== null ? params.arguments : {}) as Record<string, unknown>;
        if (!TOOLS.some((t) => t.name === name)) return { status: 200, body: rpcError(message.id, -32602, `没有“${name}”这个工具。`) };
        try {
          return reply({ content: [{ type: "text", text: this.call(name, args) }], isError: false });
        } catch (error) {
          // 用错了、被拒绝了，都当成工具的结果告诉它，这样它能自己改。
          return reply({ content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }], isError: true });
        }
      }
      default:
        return { status: 200, body: rpcError(message.id, -32601, `不认识的方法 ${message.method}。`) };
    }
  }

  /** 连进来的那个程序报的名字，写在它提的改动上。 */
  private client = "";

  private call(name: string, args: Record<string, unknown>): string {
    const str = (key: string) => {
      const v = args[key];
      if (typeof v !== "string" || !v.trim()) throw new RequestError(`缺少 ${key}。`);
      return v;
    };
    const { projects, timelines, canvases, models } = this.store.data;
    switch (name) {
      case "list_projects":
        return projects
          .filter((p) => !p.archived)
          .map((p) => [`项目 ${p.id}：${p.name}`, ...timelines.filter((t) => t.projectId === p.id).map((t) => `  时间线 ${t.id}：${t.title}（${timelineDuration(t)} 秒，${t.clips.length} 个片段）`), ...canvases.filter((c) => c.projectId === p.id).map((c) => `  画布 ${c.id}：${c.title}（${c.nodes.length} 个节点）`)].join("\n"))
          .join("\n");
      case "list_models":
        return models.filter((m) => m.enabled).map((m) => `${m.name}：${CATEGORY_LABEL[m.category]}，能做 ${m.modes.map((mode) => MODE_LABEL[mode]).join("、")}${m.verify.state === "verified" ? "，验证过能用" : ""}`).join("\n") || "还没有接任何模型。";
      case "describe_timeline":
        return describeTimeline(this.timelines.find(str("timelineId")));
      case "describe_canvas":
        return describeCanvas(this.canvases.find(str("canvasId")), (node) => this.canvases.statusOf(node));
      case "propose_timeline_edit":
      case "propose_canvas_edit": {
        const target = name === "propose_timeline_edit" ? "timeline" : "canvas";
        const made = this.chats.proposeExternal(target, str(target === "timeline" ? "timelineId" : "canvasId"), str("summary"), args.ops, this.client);
        return [`改动已经交给用户看了，还没有生效。他会在界面上（${target === "timeline" ? "剪辑 → 时间线 → 助手" : "画布 → 助手"}）看到下面这些，点同意才执行：`, ...made.lines.map((l) => `- ${l}`), "请告诉用户去看一下。在他处理完之前，不能再提下一份。"].join("\n");
      }
      case "request_image": {
        const task = this.tasks.createImage({ prompt: str("prompt"), ratio: typeof args.ratio === "string" && args.ratio ? args.ratio : "16:9", count: 1, modelId: "auto", rewrite: true }, { projectId: str("projectId"), holdReason: `这是“${this.client || "外部智能体"}”从外面请你生成的，你点了才开始` });
        return `任务 ${task.id} 已经建好，停在“等你确认”。用户在任务中心点了才会开始生成、才会花钱。请告诉用户去点一下，之后用 get_task 看结果。`;
      }
      case "get_task": {
        const taskId = str("taskId");
        const task = this.tasks.tasks.find((t) => t.id === taskId);
        if (!task) throw new RequestError("找不到这个任务。");
        const label = { awaiting_approval: "等用户确认", queued: "排队中", running: "正在生成", succeeded: "做好了", failed: "失败了", cancelled: "取消了" }[task.status];
        return [`任务 ${task.id}：${label}`, ...task.outputs.map((o, i) => `结果 ${i + 1}：${o.url}（${o.width ?? "?"}×${o.height ?? "?"}）`), ...(task.status === "succeeded" ? ["这些 /media/ 地址可以用在 propose_timeline_edit 的 add_clip 里。"] : [])].join("\n");
      }
      default:
        throw new RequestError(`没有“${name}”这个工具。`);
    }
  }
}
