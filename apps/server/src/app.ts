import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import {
  MODES_BY_CATEGORY,
  assembleSystemPrompt,
  imageTool,
  imageToolPrompt,
  mergeDiscovered,
  readImageInfo,
  parseSkill,
  ASSET_KIND_LABEL,
  type Asset,
  type AssetKind,
  type Category,
  type ModelRecord,
  type Provider,
  type Settings,
  type Skill,
} from "@super-media/core";
import { ApiError, listModels } from "./openai";
import { Store } from "./store";
import { RequestError, TaskManager } from "./tasks";
import { verifyChatModel } from "./verify";
import { ChatManager } from "./agent";
import { CanvasManager } from "./canvas";

export interface AppOptions {
  dataDir: string;
  skillsDir: string;
  /** 构建好的前端目录。没有就只提供接口（开发时由 Vite 提供页面）。 */
  webDir?: string;
}

type Handler = (ctx: { req: IncomingMessage; res: ServerResponse; params: Record<string, string>; body: unknown }) => Promise<unknown> | unknown;

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function createApp(options: AppOptions): { server: Server; store: Store; tasks: TaskManager; chats: ChatManager; canvases: CanvasManager } {
  const store = new Store(options.dataDir);
  const { skills, problems } = loadSkills(options.skillsDir);
  for (const problem of problems) console.warn(`技能文件有问题，已跳过：${problem}`);
  const tasks = new TaskManager(store, () => skills);
  const canvases = new CanvasManager(store, tasks);
  const chats = new ChatManager(store, tasks, () => skills, canvases);
  const routes: Array<{ method: string; pattern: RegExp; keys: string[]; handler: Handler }> = [];

  const on = (method: string, path: string, handler: Handler) => {
    const keys: string[] = [];
    const pattern = new RegExp(`^${path.replace(/:([a-z]+)/g, (_, key: string) => (keys.push(key), "([^/]+)"))}$`);
    routes.push({ method, pattern, keys, handler });
  };

  const publicState = () => ({
    providers: store.data.providers.map((p) => ({ ...p, keyHint: store.keyHint(p.id) })),
    models: store.data.models,
    settings: store.data.settings,
    tasks: tasks.tasks.slice(0, 300),
    spent: tasks.spent(),
    skills: skills.map(({ id, name, description, when }) => ({ id, name, description, when })),
    projects: store.data.projects,
    assets: store.data.assets,
    chats: store.data.chats,
    canvases: store.data.canvases,
    /** 正在整组执行的分镜组，形如 "画布编号:分组编号"。 */
    canvasRuns: canvases.runningGroups,
    /** 哪些画布现在可以撤销。 */
    canvasUndo: store.data.canvases.filter((c) => canvases.canUndo(c.id)).map((c) => c.id),
    /** 助手会用哪个对话模型。没有能调工具的就是 null。 */
    assistantModelId: chats.pickModel()?.id ?? null,
  });

  const provider = (id: string): Provider => {
    const found = store.data.providers.find((p) => p.id === id);
    if (!found) throw new RequestError("找不到这个接口。");
    return found;
  };
  const endpointOf = (p: Provider) => {
    const apiKey = store.key(p.id);
    if (!apiKey) throw new RequestError("这个接口还没填密钥。");
    return { baseUrl: p.baseUrl, apiKey };
  };
  const model = (id: string): ModelRecord => {
    const found = store.data.models.find((m) => m.id === id);
    if (!found) throw new RequestError("找不到这个模型。");
    return found;
  };
  const saved = () => {
    store.save();
    tasks.emit("change");
  };

  on("GET", "/api/state", publicState);

  on("POST", "/api/providers", async ({ body }) => {
    const input = asObject(body);
    const baseUrl = cleanUrl(input.baseUrl);
    const apiKey = text(input.apiKey);
    if (!apiKey) throw new RequestError("填一下 API Key。");
    const created: Provider = { id: randomUUID().slice(0, 8), name: text(input.name) || new URL(baseUrl).host, baseUrl, kind: "openai-compatible" };
    // 先连一次再保存：地址或密钥填错时当场告诉用户，不留一条用不了的记录。
    const names = await listModels({ baseUrl, apiKey });
    store.data.providers.push(created);
    store.setKey(created.id, apiKey);
    store.data.models = mergeDiscovered(store.data.models, created.id, names);
    saved();
    return { provider: created, found: names.length };
  });

  on("POST", "/api/providers/:id/discover", async ({ params }) => {
    const p = provider(params.id!);
    const names = await listModels(endpointOf(p));
    store.data.models = mergeDiscovered(store.data.models, p.id, names);
    saved();
    return { found: names.length };
  });

  on("DELETE", "/api/providers/:id", ({ params }) => {
    const p = provider(params.id!);
    store.data.providers = store.data.providers.filter((x) => x.id !== p.id);
    store.data.models = store.data.models.filter((m) => m.providerId !== p.id);
    store.setKey(p.id, null);
    saved();
    return { ok: true };
  });

  on("PATCH", "/api/models/:id", ({ params, body }) => {
    const m = model(decodeURIComponent(params.id!));
    const input = asObject(body);
    if (typeof input.category === "string" && input.category in MODES_BY_CATEGORY && input.category !== m.category) {
      m.category = input.category as Category;
      // 换了类别，原来的用法就不成立了，回到这个类别最基本的那一种。
      m.modes = MODES_BY_CATEGORY[m.category].slice(0, 1);
      m.verify = { state: "unverified" };
    }
    if (Array.isArray(input.modes)) m.modes = MODES_BY_CATEGORY[m.category].filter((mode) => (input.modes as unknown[]).includes(mode));
    if (typeof input.enabled === "boolean") m.enabled = input.enabled;
    if (typeof input.quality === "number") m.quality = clamp(input.quality);
    if (typeof input.speed === "number") m.speed = clamp(input.speed);
    if (input.price === null) delete m.price;
    else if (typeof input.price === "number" && input.price >= 0) {
      const unit = m.category === "image" ? "image" : m.category === "video" ? "second" : m.category === "speech" ? "1k-chars" : "1k-tokens";
      m.price = { unit, amount: input.price };
    }
    m.source = "user";
    saved();
    return m;
  });

  on("POST", "/api/models/:id/verify", async ({ params }) => {
    const m = model(decodeURIComponent(params.id!));
    if (m.category !== "chat") {
      throw new RequestError("生成类模型不做空测：测一次就是真出一张图，要花钱。第一次生成成功后会自动标成已验证。");
    }
    const verified = await verifyChatModel(endpointOf(provider(m.providerId)), m);
    Object.assign(m, verified);
    saved();
    return m;
  });

  on("PUT", "/api/settings", ({ body }) => {
    const input = asObject(body) as Partial<Settings>;
    const s = store.data.settings;
    if (input.singleLimit === null || (typeof input.singleLimit === "number" && input.singleLimit >= 0)) s.singleLimit = input.singleLimit;
    if (input.monthlyBudget === null || (typeof input.monthlyBudget === "number" && input.monthlyBudget >= 0)) s.monthlyBudget = input.monthlyBudget;
    if (typeof input.rewritePrompts === "boolean") s.rewritePrompts = input.rewritePrompts;
    if (input.autonomy === "ask" || input.autonomy === "balanced" || input.autonomy === "free") s.autonomy = input.autonomy;
    if (input.preference && typeof input.preference === "object") {
      for (const key of Object.keys(s.preference) as Array<keyof Settings["preference"]>) {
        const value = input.preference[key];
        if (value === "quality" || value === "balanced" || value === "cost") s.preference[key] = value;
      }
    }
    saved();
    return s;
  });

  on("POST", "/api/generate/image", ({ body }) => {
    const input = asObject(body);
    const projectId = text(input.projectId) || undefined;
    const assetIds = Array.isArray(input.assetIds) ? input.assetIds.filter((id): id is string => typeof id === "string" && store.data.assets.some((a) => a.id === id && !a.deletedAt)) : [];
    return tasks.createImage({
      assetIds,
      prompt: text(input.prompt),
      ratio: text(input.ratio) || "1:1",
      count: typeof input.count === "number" ? input.count : 1,
      modelId: text(input.modelId) || "auto",
      rewrite: input.rewrite !== false,
      direction: typeof input.style === "string" && input.style ? { style: input.style } : undefined,
      skillId: text(input.skillId) || undefined,
    }, { projectId });
  });

  // ---- 项目 ----
  const project = (id: string) => {
    const found = store.data.projects.find((p) => p.id === id);
    if (!found) throw new RequestError("找不到这个项目。");
    return found;
  };
  on("POST", "/api/projects", ({ body }) => {
    const input = asObject(body);
    const name = text(input.name);
    if (!name) throw new RequestError("给项目起个名字。");
    const created = { id: randomUUID().slice(0, 8), name, note: text(input.note), createdAt: new Date().toISOString(), archived: false };
    store.data.projects.unshift(created);
    saved();
    return created;
  });
  on("PATCH", "/api/projects/:id", ({ params, body }) => {
    const p = project(params.id!);
    const input = asObject(body);
    if (typeof input.name === "string" && input.name.trim()) p.name = input.name.trim();
    if (typeof input.note === "string") p.note = input.note.trim();
    if (typeof input.archived === "boolean") {
      if (input.archived && store.data.projects.filter((x) => !x.archived).length <= 1) throw new RequestError("至少要留一个没归档的项目。");
      p.archived = input.archived;
    }
    saved();
    return p;
  });

  // ---- 资产 ----
  const asset = (id: string): Asset => {
    const found = store.data.assets.find((a) => a.id === id);
    if (!found) throw new RequestError("找不到这个资产。");
    return found;
  };
  on("POST", "/api/assets", ({ body }) => {
    const input = asObject(body);
    const kind = text(input.kind) as AssetKind;
    if (!(kind in ASSET_KIND_LABEL)) throw new RequestError("选一个资产类别。");
    const projectId = text(input.projectId);
    if (text(input.taskId)) {
      return chats.saveFromTask(project(projectId).id, text(input.taskId), typeof input.index === "number" ? input.index : 1, kind, text(input.name), text(input.description));
    }
    const name = text(input.name);
    if (!name) throw new RequestError("给资产起个名字。");
    const created: Asset = {
      id: randomUUID().slice(0, 8),
      code: store.nextAssetCode(),
      projectId: input.shared === true ? null : project(projectId).id,
      kind,
      name,
      description: text(input.description),
      tags: [],
      images: [],
      rating: 0,
      createdAt: new Date().toISOString(),
    };
    store.data.assets.unshift(created);
    saved();
    return created;
  });
  on("PATCH", "/api/assets/:id", ({ params, body }) => {
    const a = asset(params.id!);
    const input = asObject(body);
    if (typeof input.name === "string" && input.name.trim()) a.name = input.name.trim();
    if (typeof input.description === "string") a.description = input.description.trim();
    if (typeof input.kind === "string" && input.kind in ASSET_KIND_LABEL) a.kind = input.kind as AssetKind;
    if (Array.isArray(input.tags)) a.tags = [...new Set(input.tags.filter((t): t is string => typeof t === "string").map((t) => t.trim()).filter(Boolean))].slice(0, 12);
    if (typeof input.rating === "number") a.rating = Math.min(5, Math.max(0, Math.round(input.rating)));
    if (typeof input.shared === "boolean") a.projectId = input.shared ? null : (a.projectId ?? project(text(input.projectId)).id);
    // 删除先进回收站，可以恢复。
    if (input.deleted === true) a.deletedAt = new Date().toISOString();
    if (input.deleted === false) delete a.deletedAt;
    saved();
    return a;
  });
  on("DELETE", "/api/assets/:id", ({ params }) => {
    const a = asset(params.id!);
    if (!a.deletedAt) throw new RequestError("先放进回收站，再彻底删除。");
    store.data.assets = store.data.assets.filter((x) => x.id !== a.id);
    saved();
    return { ok: true };
  });

  // ---- 创作对话 ----
  on("POST", "/api/chats", ({ body }) => chats.create(text(asObject(body).projectId), text(asObject(body).canvasId) || undefined));
  on("POST", "/api/chats/:id/messages", ({ params, body }) => {
    const input = asObject(body);
    const selected = Array.isArray(input.selected) ? input.selected.filter((id): id is string => typeof id === "string").slice(0, 50) : [];
    return chats.send(params.id!, text(input.text), selected);
  });
  on("POST", "/api/chats/:id/proposals/:item", ({ params, body }) => chats.decide(params.id!, params.item!, asObject(body).accept === true));

  // ---- 画布 ----

  on("POST", "/api/canvases", ({ body }) => canvases.create(text(asObject(body).projectId), text(asObject(body).title)));
  on("PATCH", "/api/canvases/:id", ({ params, body }) => canvases.rename(params.id!, text(asObject(body).title)));
  on("DELETE", "/api/canvases/:id", ({ params }) => {
    canvases.remove(params.id!);
    // 画布没了，它的助手对话也跟着删，不留一段连不上画布的对话。
    for (const chat of store.data.chats.filter((c) => c.canvasId === params.id)) chats.remove(chat.id);
    return { ok: true };
  });
  on("POST", "/api/canvases/:id/ops", ({ params, body }) => canvases.apply(params.id!, asObject(body).ops));
  on("POST", "/api/canvases/:id/undo", ({ params }) => canvases.undo(params.id!));
  on("POST", "/api/canvases/:id/nodes/:node/run", ({ params }) => canvases.runNode(params.id!, params.node!));
  on("POST", "/api/canvases/:id/groups/:node/run", ({ params }) => canvases.runGroup(params.id!, params.node!));
  on("POST", "/api/canvases/:id/groups/:node/stop", ({ params }) => (canvases.stopGroup(params.id!, params.node!), { ok: true }));

  // ---- 图片工具 ----

  on("POST", "/api/image-tools", ({ body }) => {
    const input = asObject(body);
    const tool = imageTool(text(input.tool));
    if (!tool) throw new RequestError("没有这个图片工具。");
    if (tool.how === "none") throw new RequestError(`“${tool.label}”现在做不了：${tool.missing}。`);
    if (tool.how === "local") throw new RequestError(`“${tool.label}”在浏览器里直接完成，不需要调模型。`);
    const source = text(input.source);
    const mask = text(input.mask) || undefined;
    if (tool.needsMask && !mask) throw new RequestError(`“${tool.label}”要先涂出要处理的地方。`);
    const info = readImageInfo(readFileSync(tasks.mediaFile(source)));
    if (!info) throw new RequestError("这个文件不是能识别的图片。");
    let prompt: string;
    try {
      prompt = imageToolPrompt(tool, {
        prompt: text(input.prompt),
        preset: text(input.preset),
        strength: typeof input.strength === "number" ? input.strength : undefined,
        tone: input.tone === "warm" || input.tone === "cool" ? input.tone : "neutral",
      });
    } catch (error) {
      throw new RequestError((error as Error).message);
    }
    // 九宫格和设定图是把多个画面排在一张方图上，其余的保持原图的比例。
    const ratio = tool.id === "grid9" ? "1:1" : tool.id === "sheet" ? "3:2" : `${info.width}:${info.height}`;
    const canvasId = text(input.canvasId) || undefined;
    return tasks.createImage(
      { prompt, ratio, count: typeof input.count === "number" ? input.count : 1, modelId: text(input.modelId) || "auto", rewrite: false, edit: { tool: tool.id, source, mask } },
      { projectId: text(input.projectId) || undefined, canvasId, nodeId: canvasId ? text(input.nodeId) || undefined : undefined },
    );
  });
  on("POST", "/api/chats/:id/stop", ({ params }) => (chats.stop(params.id!), { ok: true }));
  on("DELETE", "/api/chats/:id", ({ params }) => (chats.remove(params.id!), { ok: true }));

  on("POST", "/api/tasks/:id/approve", ({ params }) => tasks.approve(params.id!));
  on("POST", "/api/tasks/:id/cancel", ({ params }) => tasks.cancel(params.id!));
  on("POST", "/api/tasks/:id/retry", ({ params }) => tasks.retry(params.id!));

  // 让用户能看到“大模型现在知道什么”：把系统提示原样给出来。
  on("GET", "/api/context", () => ({ system: assembleSystemPrompt({ models: store.data.models, skills }) }));

  on("GET", "/api/skills/:id", ({ params }) => {
    const skill = skills.find((s) => s.id === params.id);
    if (!skill) throw new RequestError("找不到这个技能。");
    return skill;
  });

  const server = createServer((req, res) => {
    void handle(req, res).catch((error: unknown) => {
      console.error(error);
      if (!res.headersSent) json(res, 500, { error: "程序内部出错了，详情见服务端日志。" });
      else res.end();
    });
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // 只认本机的访问。别的 Host 头一律拒绝，防止恶意网页借域名解析绕进来读本机数据。
    const host = (req.headers.host ?? "").replace(/:\d+$/, "");
    if (!LOCAL_HOSTS.has(host)) return json(res, 400, { error: "只接受本机访问。" });
    const origin = req.headers.origin;
    if (origin && req.method !== "GET" && !LOCAL_HOSTS.has(safeHost(origin))) return json(res, 403, { error: "只接受本机页面发起的操作。" });

    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname;

    if (path === "/api/events") return events(req, res);
    if (path === "/api/uploads" && req.method === "POST") return upload(req, res);
    if (path.startsWith("/api/")) {
      for (const route of routes) {
        const match = route.method === req.method ? route.pattern.exec(path) : null;
        if (!match) continue;
        const params = Object.fromEntries(route.keys.map((key, i) => [key, match[i + 1]!]));
        try {
          const body = req.method === "GET" || req.method === "DELETE" ? undefined : await readBody(req);
          return json(res, 200, await route.handler({ req, res, params, body }));
        } catch (error) {
          if (error instanceof RequestError) return json(res, 400, { error: error.message });
          if (error instanceof ApiError) return json(res, 502, { error: error.message, raw: error.raw });
          throw error;
        }
      }
      return json(res, 404, { error: "没有这个接口。" });
    }
    if (path.startsWith("/media/")) return file(res, join(store.mediaDir, basename(path)));
    if (options.webDir) {
      const asset = resolve(options.webDir, `.${path}`);
      const inside = asset.startsWith(resolve(options.webDir));
      if (inside && existsSync(asset) && statSync(asset).isFile()) return file(res, asset);
      return file(res, join(options.webDir, "index.html"));
    }
    json(res, 404, { error: "页面还没构建。开发时请打开 Vite 的地址。" });
  }

  /**
   * 收一张图片（请求体就是文件本身），存进媒体目录。
   * 用户上传的素材、浏览器里裁好或垫好边的图、涂抹出来的遮罩都走这里。
   */
  async function upload(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > 40_000_000) return json(res, 400, { error: "图片太大了，最多 40MB。" });
      chunks.push(chunk as Buffer);
    }
    const bytes = Buffer.concat(chunks);
    // 不信请求头说的类型，看文件本身是不是图片。
    const info = readImageInfo(bytes);
    if (!info) return json(res, 400, { error: "这个文件不是能识别的图片。支持 PNG、JPEG、WebP。" });
    const name = `up-${randomUUID()}.${info.format === "jpeg" ? "jpg" : info.format}`;
    writeFileSync(join(store.mediaDir, name), bytes);
    json(res, 200, { url: `/media/${name}`, width: info.width, height: info.height, bytes: bytes.length });
  }

  function events(req: IncomingMessage, res: ServerResponse): void {
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
    res.write("retry: 2000\n\n");
    const send = () => res.write("data: change\n\n");
    const beat = setInterval(() => res.write(": keep-alive\n\n"), 25_000);
    tasks.on("change", send);
    req.on("close", () => {
      clearInterval(beat);
      tasks.off("change", send);
    });
  }

  return { server, store, tasks, chats, canvases };
}

function loadSkills(dir: string): { skills: Skill[]; problems: string[] } {
  const skills: Skill[] = [];
  const problems: string[] = [];
  if (!existsSync(dir)) return { skills, problems };
  for (const name of readdirSync(dir).sort()) {
    if (!name.endsWith(".md")) continue;
    const skill = parseSkill(name.slice(0, -3), readFileSync(join(dir, name), "utf8"));
    if (skill) skills.push(skill);
    else problems.push(name);
  }
  return { skills, problems };
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

function file(res: ServerResponse, path: string): void {
  if (!existsSync(path) || !statSync(path).isFile()) return json(res, 404, { error: "找不到这个文件。" });
  res.writeHead(200, { "Content-Type": TYPES[extname(path)] ?? "application/octet-stream" });
  res.end(readFileSync(path));
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body ?? null));
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > 1_000_000) throw new RequestError("请求内容太大。");
    chunks.push(chunk as Buffer);
  }
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new RequestError("请求内容不是合法的 JSON。");
  }
}

function asObject(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function cleanUrl(value: unknown): string {
  const raw = text(value).replace(/\/+$/, "");
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error();
    return raw;
  } catch {
    throw new RequestError("接口地址要以 http:// 或 https:// 开头，一般填到 /v1 为止。");
  }
}

function safeHost(origin: string): string {
  try {
    return new URL(origin).hostname.replace(/^\[?(.*?)\]?$/, (_, h: string) => (h.includes(":") ? `[${h}]` : h));
  } catch {
    return "";
  }
}

function clamp(n: number): number {
  return Math.min(5, Math.max(1, Math.round(n)));
}
