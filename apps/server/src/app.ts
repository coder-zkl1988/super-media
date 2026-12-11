import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import { BUNDLE_LIMIT, exportProject, importProject } from "./bundle";
import { writeZip } from "./zip";
import { PageError, readHtml, readJson } from "./web";
import { CAMERA_EFFECTS, CATEGORY_LABEL, PROMPT_STEPS, stepRules, type PromptStepId, reviewFixText, packMessages, packText, readPack, readCustomPreset, agentPermissions, type AgentPermissions, CHARACTER_VIEWS, COPY_LOOK_PROMPT, sourceUsed, speedOf, type Clip, chainMoves, moveMessages, readMoveSteps, readParts, type CharacterViewId, mergeAssetFields, mergeDirection, musicBriefMessages, readDirection, readLyrics, readMusicBrief } from "@super-media/core";
import {
  meaningMessage,
  extractJson,
  readMeaning,
  pageBlocks,
  readPageInfo,
  MODES_BY_CATEGORY,
  PROJECT_STATUS,
  promptSourceDue,
  readProjectDefaults,
  readPromptFeed,
  readSeries,
  readWriting,
  writingMessage,
  type PromptSource,
  type ProjectStatus,
  PROTOCOLS,
  guessProtocol,
  readCustom,
  readMediaInfo,
  assembleSystemPrompt,
  imageTool,
  imageToolBlocked,
  imageToolPrompt,
  videoTool,
  videoToolBlocked,
  mergeDiscovered,
  readBrand,
  readImageInfo,
  parseSkill,
  skillSource,
  ASSET_KIND_LABEL,
  ASSIST_ASKS,
  PROJECT_TEMPLATES,
  assistMessage,
  readAction,
  readAssist,
  readTraits,
  readGlb,
  readFolder,
  readLooks,
  readSteps,
  selectModel,
  type AssistPurpose,
  type CustomAction,
  type Project,
  type Task,
  type ProjectTemplate,
  type Recipe,
  type Asset,
  type AssetKind,
  type Category,
  type ModelRecord,
  type Provider,
  type Settings,
  type Skill,
  type VideoModeId,
} from "@super-media/core";
import { ApiError, chat, listModels, type ChatContent } from "./openai";
import { Store } from "./store";
import { RequestError, TaskManager } from "./tasks";
import { verifyChatModel } from "./verify";
import { ChatManager } from "./agent";
import { CanvasManager } from "./canvas";
import { StoryManager } from "./story";
import { TimelineManager } from "./timeline";
import { TranscriptManager } from "./transcript";
import { LocalizeManager } from "./localize";
import { DirectorManager } from "./director";
import { ReferenceManager } from "./reference";
import { StockManager } from "./stock";
import { HandoffManager, McpServer, StorageManager } from "./extend";

export interface AppOptions {
  dataDir: string;
  skillsDir: string;
  /** 构建好的前端目录。没有就只提供接口（开发时由 Vite 提供页面）。 */
  webDir?: string;
  /** 多久去问一次模型服务做完了没有（毫秒）。测试里调小。 */
  pollMs?: number;
  /** ffmpeg 和 ffprobe 的命令名或路径。不给就用环境里的。 */
  bin?: { ffmpeg: string; ffprobe: string };
  /** 导演读网页时许不许读本机和内网的地址。只有测试里打开（假网站开在本机）。 */
  allowLocalPages?: boolean;
  /** 免费素材站的地址。只在测试里换成假的。 */
  stock?: Partial<Record<"pexels" | "pixabay" | "archive" | "nasa" | "commons" | "freesound" | "jamendo", string>>;
}

type Handler = (ctx: { req: IncomingMessage; res: ServerResponse; params: Record<string, string>; body: unknown }) => Promise<unknown> | unknown;

/** 导出全部作品的总上限：zip 不带 zip64，再大就装不下了。 */
const EXPORT_ALL_LIMIT = 2 * 1024 * 1024 * 1024;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function createApp(options: AppOptions): { server: Server; store: Store; tasks: TaskManager; chats: ChatManager; canvases: CanvasManager; story: StoryManager; timelines: TimelineManager; localize: LocalizeManager; director: DirectorManager; ready: Promise<void> } {
  const store = new Store(options.dataDir);
  // 自己写的技能放在数据目录里，和程序自带的分开：升级程序不会冲掉，删也只能删自己的。
  const mySkillsDir = join(options.dataDir, "skills");
  const loadAllSkills = () => {
    const built = loadSkills(options.skillsDir);
    const mine = loadSkills(mySkillsDir);
    for (const problem of [...built.problems, ...mine.problems]) console.warn(`技能文件有问题，已跳过：${problem}`);
    return [...built.skills, ...mine.skills.filter((m) => !built.skills.some((b) => b.id === m.id)).map((m) => ({ ...m, mine: true }))];
  };
  let skills = loadAllSkills();
  const makeSkill = (input: Record<string, unknown>) => {
    try {
      return skillSource({ name: input.name, description: input.description, when: input.when, category: input.category, body: input.body });
    } catch (error) {
      throw new RequestError(error instanceof Error ? error.message : String(error));
    }
  };
  const saveSkill = (input: Record<string, unknown>, replace: boolean): Skill => {
    const made = makeSkill(input);
    const file = join(mySkillsDir, `${made.id}.md`);
    if (!replace && existsSync(file)) throw new RequestError("已经有一个同名的技能了。换个名字，或者在技能库里改那一个。");
    mkdirSync(mySkillsDir, { recursive: true });
    writeFileSync(file, made.source);
    skills = loadAllSkills();
    return skills.find((k) => k.id === made.id)!;
  };
  const tasks = new TaskManager(store, () => skills, options.pollMs);
  const canvases = new CanvasManager(store, tasks);
  const timelines = new TimelineManager(store, tasks, options.bin);
  const chats = new ChatManager(store, tasks, () => skills, canvases, timelines);
  chats.saveSkill = (input) => saveSkill(input, false);
  const story = new StoryManager(store, tasks, () => skills, canvases);
  const transcripts = new TranscriptManager(store, tasks, timelines, () => skills);
  const localize = new LocalizeManager(store, tasks, timelines, () => skills);
  const director = new DirectorManager(store, tasks, story, timelines, () => skills, options.allowLocalPages === true);
  const references = new ReferenceManager(store, tasks, timelines, director, () => skills);
  const stock = new StockManager(store, tasks, timelines, options.stock);
  tasks.pitchShift = (file, semitones) => timelines.shiftPitch(file, semitones);
  const handoff = new HandoffManager(store, tasks, timelines);
  const storage = new StorageManager(store, tasks);
  const mcp = new McpServer(store, tasks, timelines, canvases, chats);
  const ready = timelines.detect();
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
    skills: skills.map(({ id, name, description, when, category, mine }) => ({ id, name, description, when, category: category ?? "通用", mine: mine === true })),
    projects: store.data.projects,
    assets: store.data.assets,
    chats: store.data.chats,
    canvases: store.data.canvases,
    scripts: store.data.scripts,
    timelines: store.data.timelines,
    exports: store.data.exports.slice(0, 30),
    /** 现在可以撤销的时间线。 */
    transcripts: store.data.transcripts,
    /** 正在识别的素材。 */
    transcribing: transcripts.busy,
    /** 正在按字幕配音的时间线和进度。 */
    dubbing: localize.status,
    productions: store.data.productions.map((p) => ({ ...p, spent: director.spent(p) })),
    references: store.data.references,
    footage: store.data.footage,
    proxies: store.data.proxies,
    actions: store.data.actions,
    recipes: store.data.recipes,
    templates: [...PROJECT_TEMPLATES, ...store.data.templates],
    promptSources: store.data.promptSources,
    stock: stock.status(),
    timelineUndo: store.data.timelines.filter((t) => timelines.canUndo(t.id)).map((t) => t.id),
    /** 时间线上用到、但本机媒体目录里找不到的文件（被删了、挪走了）。 */
    missingMedia: missingMedia(),
    /** 这台电脑上有没有 ffmpeg。没有就不能导出。 */
    ffmpeg: timelines.ffmpeg,
    /** 正在整组执行的分镜组，形如 "画布编号:分组编号"。 */
    canvasRuns: canvases.runningGroups,
    /** 哪些画布现在可以撤销。 */
    canvasUndo: store.data.canvases.filter((c) => canvases.canUndo(c.id)).map((c) => c.id),
    scriptUndo: story.undoable(),
    /** 助手会用哪个对话模型。没有能调工具的就是 null。 */
    assistantModelId: chats.pickModel()?.id ?? null,
  });

  function missingMedia(): string[] {
    const srcs = new Set(store.data.timelines.flatMap((t) => t.clips.map((c) => c.src)).filter((src) => src.startsWith("/media/")));
    return [...srcs].filter((src) => {
      try {
        return !existsSync(tasks.mediaFile(src));
      } catch {
        return true;
      }
    });
  }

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
      m.protocol = guessProtocol(m.category, m.name);
      m.verify = { state: "unverified" };
    }
    if (Array.isArray(input.modes)) m.modes = MODES_BY_CATEGORY[m.category].filter((mode) => (input.modes as unknown[]).includes(mode));
    if (typeof input.enabled === "boolean") m.enabled = input.enabled;
    if (typeof input.quality === "number") m.quality = clamp(input.quality);
    if (typeof input.speed === "number") m.speed = clamp(input.speed);
    if (input.price === null) delete m.price;
    else if (typeof input.price === "number" && input.price >= 0) {
      const unit = m.category === "image" ? "image" : m.category === "video" || m.category === "music" ? "second" : m.category === "speech" ? "1k-chars" : "1k-tokens";
      m.price = { unit, amount: input.price };
    }
    if (typeof input.protocol === "string") {
      if (input.protocol !== "" && !PROTOCOLS[input.protocol]) throw new RequestError("没有这种接口格式。");
      m.protocol = input.protocol || undefined;
    }
    if (input.custom !== undefined) {
      // 存之前先检查一遍，写错了当场说，不等到生成时才失败。
      try {
        if (input.custom !== null) readCustom(input.custom);
      } catch (error) {
        throw new RequestError((error as Error).message);
      }
      m.custom = input.custom ?? undefined;
    }
    const limits = asObject(input.limits);
    if (Array.isArray(limits.voices)) m.limits.voices = limits.voices.filter((v): v is string => typeof v === "string" && v.trim() !== "").map((v) => v.trim()).slice(0, 200);
    for (const key of ["maxSeconds", "maxReferenceImages"] as const) {
      if (typeof limits[key] === "number" && limits[key] > 0) m.limits[key] = Math.round(limits[key]);
      else if (limits[key] === null) delete m.limits[key];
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
    if (typeof input.searchUrl === "string") {
      const url = input.searchUrl.trim().slice(0, 500);
      if (url && (!/^https?:\/\//i.test(url) || !url.includes("{q}"))) throw new RequestError("搜索地址要以 http:// 或 https:// 开头，并且带 {q}（它会被换成要搜的话）。");
      s.searchUrl = url || undefined;
    }
    if (input.preference && typeof input.preference === "object") {
      for (const key of Object.keys(s.preference) as Array<keyof Settings["preference"]>) {
        const value = input.preference[key];
        if (value === "quality" || value === "balanced" || value === "cost") s.preference[key] = value;
      }
    }
    if (input.defaultModels && typeof input.defaultModels === "object") {
      const next = { ...s.defaultModels };
      for (const key of ["image", "video", "speech", "music", "chat"] as const) {
        if (!(key in input.defaultModels)) continue;
        const id = input.defaultModels[key];
        if (id === null || id === "" || id === undefined) delete next[key];
        else if (typeof id === "string" && store.data.models.some((m) => m.id === id && m.category === key)) next[key] = id;
        else throw new RequestError(`“${CATEGORY_LABEL[key]}”的默认模型找不到，或者不是${CATEGORY_LABEL[key]}模型。`);
      }
      s.defaultModels = next;
    }
    if (input.agent && typeof input.agent === "object") {
      const now = agentPermissions(s);
      for (const key of Object.keys(now) as Array<keyof AgentPermissions>) if (typeof input.agent[key] === "boolean") now[key] = input.agent[key];
      s.agent = now;
    }
    if (input.canvasBackground === "dots" || input.canvasBackground === "grid" || input.canvasBackground === "blank") s.canvasBackground = input.canvasBackground;
    saved();
    return s;
  });

  on("POST", "/api/generate/image", ({ body }) => {
    const input = asObject(body);
    const projectId = text(input.projectId) || undefined;
    const assetIds = Array.isArray(input.assetIds) ? input.assetIds.filter((id): id is string => typeof id === "string" && store.data.assets.some((a) => a.id === id && !a.deletedAt)) : [];
    const looks = readLooks(input.looks, store.data.assets.filter((a) => assetIds.includes(a.id)));
    // 设计稿的“参考图”：带一张自己传的图，按它来出（走“参考生成”，要能改图的模型）。
    const reference = text(input.reference);
    if (reference && !existsSync(tasks.mediaFile(reference))) throw new RequestError("参考图找不到了，重新传一张。");
    return tasks.createImage({
      ...(reference ? { edit: { tool: "reference", source: `/media/${basename(tasks.mediaFile(reference))}` } } : {}),
      assetIds,
      ...(looks ? { looks } : {}),
      prompt: text(input.prompt),
      ratio: text(input.ratio) || "1:1",
      count: typeof input.count === "number" ? input.count : 1,
      modelId: text(input.modelId) || "auto",
      rewrite: input.rewrite !== false,
      // 快速生成只给一个“风格”：和项目的影视指导合在一起（风格用这次选的）。
      direction: read(() => readDirection(input.direction)) ?? (typeof input.style === "string" && input.style ? mergeDirection(store.data.projects.find((p) => p.id === projectId)?.direction, { style: input.style }) : undefined),
      ...readSeed(input.seed),
      skillId: text(input.skillId) || undefined,
      ...(input.quality === "high" ? { quality: "high" as const } : {}),
    }, { projectId });
  });

  /** 生成接口共用的部分：属于哪个项目、引用了哪些资产、用哪个模型。 */
  const common = (input: Record<string, unknown>) => ({
    prompt: text(input.prompt),
    ratio: text(input.ratio) || "16:9",
    count: typeof input.count === "number" ? input.count : 1,
    modelId: text(input.modelId) || "auto",
    rewrite: input.rewrite !== false,
    assetIds: Array.isArray(input.assetIds) ? input.assetIds.filter((id): id is string => typeof id === "string" && store.data.assets.some((a) => a.id === id && !a.deletedAt)) : [],
    ...((looks) => (looks ? { looks } : {}))(readLooks(input.looks, store.data.assets)),
  });
  const where = (input: Record<string, unknown>) => ({ projectId: text(input.projectId) || undefined });
  /** 音高：−12 到 12 个半音的整数，0 或不给就是不调。 */
  function readPitch(value: unknown): { pitch?: number } {
    if (value === undefined || value === null || value === 0 || value === "") return {};
    if (typeof value === "number" && Number.isInteger(value) && value >= -12 && value <= 12) return { pitch: value };
    throw new RequestError("音高要是 −12 到 12 之间的整数（半音）。");
  }
  /** 随机种子：给了整数就用它；"random" 是这次明确要随机（不跟随项目）；不给就跟随项目。 */
  function readSeed(value: unknown): { seed?: number | null } {
    if (value === undefined || value === null || value === "" || value === "project") return {};
    if (value === "random") return { seed: null };
    if (typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 2147483647) return { seed: value };
    throw new RequestError("随机种子要是 0 到 2147483647 之间的整数。");
  }
  const num = (value: unknown, fallback: number) => (typeof value === "number" && Number.isFinite(value) ? value : fallback);
  const urls = (value: unknown) => (Array.isArray(value) ? value.filter((u): u is string => typeof u === "string" && u !== "") : []);

  on("POST", "/api/generate/video", ({ body }) => {
    const input = asObject(body);
    return tasks.createVideo(
      {
        ...common(input),
        ...readSeed(input.seed),
        direction: read(() => readDirection(input.direction)),
        video: {
          mode: text(input.mode) as VideoModeId,
          seconds: num(input.seconds, 5),
          resolution: text(input.resolution) || "720p",
          withAudio: input.withAudio === true,
          camera: text(input.camera) || undefined,
          effect: CAMERA_EFFECTS.some((e) => e.id === input.effect) ? (input.effect as string) : undefined,
          first: text(input.first) || undefined,
          last: text(input.last) || undefined,
          references: urls(input.references),
          audio: text(input.audio) || undefined,
          tool: text(input.tool) || undefined,
          source: text(input.source) || undefined,
          range: typeof asObject(input.range).from === "number" && typeof asObject(input.range).to === "number" ? { from: asObject(input.range).from as number, to: asObject(input.range).to as number } : undefined,
        },
      },
      where(input),
    );
  });
  /**
   * 改一帧，套用整段，一步做完：从视频里取出第 at 秒那一帧，按 instruction 交给能改图的模型改；
   * 改好以后自动把这张图和原视频交给“改一帧，套用整段”。两个模型都得先有，免得改了图却用不上。
   */
  on("POST", "/api/video-tools/restyle-frame", async ({ body }) => {
    const input = asObject(body);
    const instruction = text(input.instruction);
    if (instruction.length < 2) throw new RequestError("写一句这一帧要怎么改。");
    const tool = videoTool("restyle")!;
    const blocked = videoToolBlocked(tool, store.data.models);
    if (blocked) throw new RequestError(blocked);
    if (!store.data.models.some((m) => m.category === "image" && m.enabled && m.modes.includes("image-edit"))) throw new RequestError("改那一帧要一个能改图的模型。在“设置 · 模型与接口”里给一个图片模型勾上“图片编辑”。");
    if (!timelines.ffmpeg.available) throw new RequestError("这台电脑上没有 ffmpeg，没法从视频里取出那一帧。装好 ffmpeg 后重启本程序。");
    const source = text(input.source);
    const file = tasks.mediaFile(source);
    const info = await timelines.probe(source);
    if (info.kind !== "video" || !info.seconds) throw new RequestError("选的不是一段视频，或者读不出它多长。");
    const at = typeof input.at === "number" && Number.isFinite(input.at) ? Math.min(Math.max(0, input.at), Math.max(0, info.seconds - 0.05)) : 0;
    const png = await timelines.grabStill(file, at);
    if (!png) throw new RequestError(`没能从视频里取出第 ${at.toFixed(2)} 秒那一帧。`);
    const frame = `frame-${randomUUID()}.png`;
    writeFileSync(join(store.mediaDir, frame), png);
    const size = readImageInfo(png);
    const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);
    const ratio = size ? `${size.width / gcd(size.width, size.height)}:${size.height / gcd(size.width, size.height)}` : "16:9";
    const said = text(input.prompt);
    const image = tasks.createImage({ prompt: instruction, ratio, count: 1, modelId: "auto", rewrite: false, edit: { tool: "reference", source: `/media/${frame}` } }, where(input));
    image.next = { kind: "restyle", source: `/media/${basename(file)}`, seconds: Math.min(120, Math.max(1, Math.round(info.seconds))), at: Math.round(at * 100) / 100, said };
    saved();
    followUps();
    return image;
  });
  /**
   * 任务做成以后接着做的那一步（现在只有“改好的一帧拿去套用整段”）。每次任务有变化都看一遍；
   * 程序重启以后也会接着把没接上的接上。上一步没做成就不接，写明原因。
   */
  let following = false;
  function followUps(): void {
    if (following) return;
    following = true;
    try {
      for (const t of store.data.tasks) {
        const next = t.next;
        if (!next || next.taskId || next.error) continue;
        if (t.status === "failed" || t.status === "cancelled") {
          next.error = `改那一帧${t.status === "cancelled" ? "被取消了" : "没做成"}，没有接着套用到整段。`;
          saved();
          continue;
        }
        if (t.status !== "succeeded") continue;
        const edited = t.outputs[(t.pick ?? 1) - 1] ?? t.outputs[0];
        try {
          if (!edited || edited.kind === "video") throw new RequestError("改那一帧没有出图。");
          const video = tasks.createVideo(
            { prompt: next.said || "照着改好的这一帧改整段", ratio: t.request.ratio, count: 1, modelId: "auto", rewrite: false, video: { mode: "image", seconds: next.seconds, resolution: "720p", withAudio: false, tool: "restyle", source: next.source, first: edited.url, said: next.said } },
            { projectId: t.projectId },
          );
          next.taskId = video.id;
        } catch (error) {
          next.error = `改好的那一帧没能接着套用到整段：${error instanceof Error ? error.message : String(error)}`;
        }
        saved();
      }
    } finally {
      following = false;
    }
  }
  tasks.on("change", followUps);
  followUps();
  on("POST", "/api/generate/speech", ({ body }) => {
    const input = asObject(body);
    // 音色可以是模型自带的名字，也可以是一个音色资产（克隆出来的）。
    const voiceAsset = store.data.assets.find((a) => a.id === input.voice && a.kind === "voice" && a.voice && !a.deletedAt);
    return tasks.createSpeech(
      { ...common(input), modelId: voiceAsset?.voice!.modelId ?? (text(input.modelId) || "auto"), speech: { voice: voiceAsset?.voice!.voiceId ?? text(input.voice), speed: num(input.speed, 1), instructions: text(input.instructions) || undefined, ...readPitch(input.pitch) } },
      where(input),
    );
  });
  on("POST", "/api/generate/music", ({ body }) => {
    const input = asObject(body);
    const lyrics = readLyrics(input.lyrics);
    return tasks.createMusic({ ...common(input), music: { seconds: num(input.seconds, 30), kind: input.kind === "sfx" ? "sfx" : "music", ...(lyrics ? { lyrics } : {}) } }, where(input));
  });
  /**
   * 按画面配乐：从一段视频里均匀取 4 帧，交给能看图的对话模型写一段音乐描述和速度。
   * 只回描述，不直接生成：用户看过、改过再点生成，免得白花钱。
   */
  on("POST", "/api/music/from-picture", async ({ body }) => {
    const input = asObject(body);
    if (!timelines.ffmpeg.available) throw new RequestError("这台电脑上没有 ffmpeg，没法从视频里取画面。");
    const { models, settings, providers } = store.data;
    const model = selectModel(models.filter((m) => m.modes.includes("vision")), { category: "chat", mode: "vision", preference: settings.preference.chat, prefer: settings.defaultModels?.chat }).chosen?.model;
    const provider = model && providers.find((x) => x.id === model.providerId);
    const apiKey = model && store.key(model.providerId);
    if (!model || !provider || !apiKey) throw new RequestError("按画面配乐要一个能看图的对话模型。去“设置 · 模型与接口”接一个，并勾上“能看图”。");
    const src = text(input.src);
    const file = tasks.mediaFile(src);
    const info = await timelines.probe(src);
    if (info.kind !== "video" || !info.seconds) throw new RequestError("选的不是一段视频，或者读不出它多长。");
    const frames = (await Promise.all([0.1, 0.35, 0.6, 0.85].map((at) => timelines.grabFrame(file, info.seconds! * at)))).filter((f): f is Buffer => !!f);
    if (frames.length === 0) throw new RequestError("没能从视频里取出画面。");
    const content: ChatContent = [{ type: "text", text: musicBriefMessages(info.seconds, text(input.note).slice(0, 200)) }, ...frames.map((f) => ({ type: "image_url" as const, image_url: { url: `data:image/jpeg;base64,${f.toString("base64")}` } }))];
    const reply = (await chat({ baseUrl: provider.baseUrl, apiKey }, model.name, [{ role: "user", content }], { timeoutMs: 120_000 })).text;
    const brief = read(() => readMusicBrief(reply));
    return { ...brief, seconds: Math.min(180, Math.max(5, Math.round(info.seconds))), model: model.name, frames: frames.length };
  });
  /**
   * 3D 导演台的“说一句话让镜头自己走”：对话模型只负责把这句话拆成几步现成的运镜（推、拉、环绕、升降、横移、停住），
   * 路径是本机按这几步从现在的机位算出来的，模型不直接给坐标。
   */
  on("POST", "/api/stage/move", async ({ body }) => {
    const input = asObject(body);
    const said = text(input.text);
    if (!said) throw new RequestError("说一句镜头怎么走，比如“先慢慢推近，再绕到左边”。");
    if (said.length > 200) throw new RequestError("这句话太长了，200 字以内。");
    const camera = asObject(input.camera);
    const vec3 = (v: unknown): [number, number, number] | null => (Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === "number" && Number.isFinite(n)) ? [v[0], v[1], v[2]] : null);
    const p = vec3(camera.p);
    const target = vec3(camera.target);
    const fov = typeof camera.fov === "number" && Number.isFinite(camera.fov) ? Math.min(100, Math.max(5, camera.fov)) : 38;
    if (!p || !target) throw new RequestError("机位的坐标不对。");
    const seconds = typeof input.seconds === "number" && Number.isFinite(input.seconds) ? Math.min(30, Math.max(1, input.seconds)) : 6;
    const { models, settings, providers } = store.data;
    const model = selectModel(models, { category: "chat", mode: "text", preference: settings.preference.chat, prefer: settings.defaultModels?.chat }).chosen?.model;
    const provider = model && providers.find((x) => x.id === model.providerId);
    const apiKey = model && store.key(model.providerId);
    if (!model || !provider || !apiKey) throw new RequestError("说一句话让镜头自己走，要一个对话模型。去“设置 · 模型与接口”接一个。");
    const reply = (await chat({ baseUrl: provider.baseUrl, apiKey }, model.name, [{ role: "user", content: moveMessages(said, seconds) }], { timeoutMs: 60_000 })).text;
    const steps = read(() => readMoveSteps(reply));
    return { steps, path: chainMoves(steps, { p, target, fov }), model: model.name };
  });
  /** 人声粗分（只用 ffmpeg，见 timeline.separate）。 */
  on("POST", "/api/audio-tools/separate", async ({ body }) => timelines.separate(text(asObject(body).src)));
  on("POST", "/api/audio-tools/denoise", async ({ body }) => timelines.denoise(text(asObject(body).src)));
  on("POST", "/api/generate/voice", ({ body }) => {
    const input = asObject(body);
    if (input.consent !== true) throw new RequestError("克隆声音前要先确认：这是你本人的声音，或者你已经拿到了授权。");
    return tasks.createClone({ ...common(input), clone: { sample: text(input.sample), name: text(input.name) } }, where(input));
  });
  on("POST", "/api/generate/voice-design", ({ body }) => {
    const input = asObject(body);
    return tasks.createDesign({ ...common(input), design: { name: text(input.name), description: text(input.description) } }, where(input));
  });
  on("POST", "/api/tasks/:id/video", ({ params, body }) => {
    const input = asObject(body);
    return chats.followVideo(params.id!, { index: typeof input.index === "number" ? input.index : undefined, prompt: text(input.prompt), seconds: typeof input.seconds === "number" ? input.seconds : undefined });
  });
  on("POST", "/api/tasks/:id/pick", ({ params, body }) => tasks.pick(params.id!, num(asObject(body).index, 0)));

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
    // 可以照一个模板建：模板带着的说明、品牌、资产和起步稿一起带过来。
    const templateId = text(input.templateId);
    const template = templateId ? [...PROJECT_TEMPLATES, ...store.data.templates].find((t) => t.id === templateId) : undefined;
    if (templateId && !template) throw new RequestError("找不到这个模板。");
    const created: Project = { id: randomUUID().slice(0, 8), name, note: text(input.note) || template?.note || "", createdAt: new Date().toISOString(), archived: false, ...(template?.brand ? { brand: structuredClone(template.brand) } : {}) };
    store.data.projects.unshift(created);
    for (const a of [...(template?.assets ?? [])].reverse()) {
      // 模板里的图是本机媒体目录里的文件；文件已经不在了的图不带。
      const keep = (url: string | undefined) => (url && existsSync(join(store.mediaDir, basename(url))) ? url : undefined);
      store.data.assets.unshift({ ...structuredClone(a), images: a.images.flatMap((u) => keep(u) ?? []), sheet: keep(a.sheet), id: randomUUID().slice(0, 8), code: store.nextAssetCode(), projectId: created.id, rating: 0, createdAt: created.createdAt });
    }
    saved();
    if (template?.script) story.update(story.create(created.id, template.script.title, template.script.text).id, { ratio: template.script.ratio });
    return created;
  });

  // ---- 项目模板 ----
  on("POST", "/api/templates", ({ body }) => {
    const input = asObject(body);
    const from = project(text(input.projectId));
    const name = text(input.name).slice(0, 30);
    if (!name) throw new RequestError("给模板起个名字。");
    if (store.data.templates.length >= 30) throw new RequestError("自己存的模板最多 30 个。先删掉几个不用的。");
    const assets = store.data.assets.filter((a) => a.projectId === from.id && !a.deletedAt).slice(0, 60);
    const script = store.data.scripts.find((s) => s.projectId === from.id && s.text.trim());
    const made: ProjectTemplate = {
      id: `tpl-${randomUUID().slice(0, 8)}`,
      name,
      does: text(input.does).slice(0, 80) || `照“${from.name}”存的`,
      builtin: false,
      note: from.note,
      ...(from.brand ? { brand: structuredClone(from.brand) } : {}),
      assets: assets.map((a) => ({ kind: a.kind, name: a.name, description: a.description, tags: [...a.tags], images: [...a.images], sheet: a.sheet, traits: a.traits, voice: a.voice, folder: a.folder })),
      ...(input.withScript === true && script ? { script: { title: script.title, text: script.text.slice(0, 20_000), ratio: script.ratio } } : {}),
      createdAt: new Date().toISOString(),
    };
    store.data.templates.unshift(made);
    saved();
    return made;
  });
  on("DELETE", "/api/templates/:id", ({ params }) => {
    if (PROJECT_TEMPLATES.some((t) => t.id === params.id)) throw new RequestError("内置的模板不能删。");
    const before = store.data.templates.length;
    store.data.templates = store.data.templates.filter((t) => t.id !== params.id);
    if (store.data.templates.length === before) throw new RequestError("找不到这个模板。");
    saved();
    return { ok: true };
  });

  // ---- 自定义动作 ----
  const read = <T>(make: () => T): T => {
    try {
      return make();
    } catch (error) {
      throw new RequestError(error instanceof Error ? error.message : String(error));
    }
  };
  on("POST", "/api/actions", ({ body }) => {
    if (store.data.actions.length >= 50) throw new RequestError("自己存的动作最多 50 个。先删掉几个不用的。");
    const made: CustomAction = { id: `act-${randomUUID().slice(0, 8)}`, ...read(() => readAction(body)), createdAt: new Date().toISOString() };
    if (store.data.actions.some((a) => a.name === made.name && a.target === made.target)) throw new RequestError("已经有一个同名的动作了。");
    store.data.actions.unshift(made);
    saved();
    return made;
  });
  on("DELETE", "/api/actions/:id", ({ params }) => {
    store.data.actions = store.data.actions.filter((a) => a.id !== params.id);
    saved();
    return { ok: true };
  });
  /** 对一张图用一个动作：把动作里那句话当改图的指令。 */
  on("POST", "/api/actions/:id/run", ({ params, body }) => {
    const input = asObject(body);
    const action = store.data.actions.find((a) => a.id === params.id);
    if (!action) throw new RequestError("找不到这个动作。");
    if (action.target !== "image") throw new RequestError("这个动作是对文字用的，在写提示词的地方点“小助手”用它。");
    if (!store.data.models.some((m) => m.category === "image" && m.enabled && m.modes.includes("image-edit"))) throw new RequestError("对图片用的动作要一个能改图的模型。在“设置 · 模型与接口”里给一个图片模型勾上“图片编辑”。");
    const source = `/media/${basename(tasks.mediaFile(text(input.source)))}`;
    return tasks.createImage({ prompt: action.instruction, ratio: text(input.ratio) || "1:1", count: 1, modelId: "auto", rewrite: false, edit: { tool: "reference", source } }, { projectId: text(input.projectId) || undefined });
  });

  // ---- 小助手：在写提示词的地方帮着改一段文字 ----
  on("POST", "/api/assist", async ({ body }) => {
    const input = asObject(body);
    const original = typeof input.text === "string" ? input.text.trim().slice(0, 8000) : "";
    if (!original) throw new RequestError("先写点东西，小助手才有得改。");
    const mine = store.data.actions.find((a) => a.id === input.actionId && a.target === "text");
    const ask = ASSIST_ASKS.find((a) => a.id === input.askId)?.ask ?? mine?.instruction ?? text(input.ask).slice(0, 500);
    if (!ask) throw new RequestError("选一种改法，或者写一句想怎么改。");
    const { models, settings, providers } = store.data;
    const model = selectModel(models, { category: "chat", mode: "text", preference: settings.preference.chat, prefer: settings.defaultModels?.chat }).chosen?.model;
    const provider = model && providers.find((x) => x.id === model.providerId);
    const apiKey = model && store.key(model.providerId);
    if (!model || !provider || !apiKey) throw new RequestError("小助手需要一个对话模型。去“设置 · 模型与接口”接一个。");
    const purpose = (["image", "video", "speech", "text"] as const).find((p) => p === input.purpose) ?? ("text" as AssistPurpose);
    const answer = (await chat({ baseUrl: provider.baseUrl, apiKey }, model.name, [{ role: "user", content: assistMessage(original, ask, purpose) }], { timeoutMs: 60_000 })).text;
    return { text: read(() => readAssist(answer, original)), model: model.name };
  });

  /** 快速生成里的“文字”：让对话模型写一段文案、标题、口播稿或出图提示词。不是任务，写完就回来。 */
  on("POST", "/api/generate/text", async ({ body }) => {
    const input = asObject(body);
    const said = text(input.prompt).slice(0, 4000);
    if (said.length < 2) throw new RequestError("说说要写什么。");
    const { models, settings, providers } = store.data;
    const model = selectModel(models, { category: "chat", mode: "text", preference: settings.preference.chat, prefer: settings.defaultModels?.chat }).chosen?.model;
    const provider = model && providers.find((x) => x.id === model.providerId);
    const apiKey = model && store.key(model.providerId);
    if (!model || !provider || !apiKey) throw new RequestError("写文字要一个对话模型。去“设置 · 模型与接口”接一个。");
    const answer = (await chat({ baseUrl: provider.baseUrl, apiKey }, model.name, [{ role: "user", content: writingMessage(text(input.kind), said) }], { timeoutMs: 90_000 })).text;
    return { text: read(() => readWriting(answer)), model: model.name };
  });

  // ---- 提示词库的来源 ----
  const promptSource = (id: string): PromptSource => {
    const found = store.data.promptSources.find((s) => s.id === id);
    if (!found) throw new RequestError("找不到这个来源。");
    return found;
  };
  /** 去取一个来源。取到了就换掉缓存；取不到就留着上一次的，记下原因。 */
  async function fetchPromptSource(source: PromptSource): Promise<void> {
    source.triedAt = new Date().toISOString();
    try {
      source.entries = readPromptFeed(await readJson(source.url), source.id);
      source.fetchedAt = source.triedAt;
      delete source.error;
    } catch (error) {
      source.error = error instanceof Error ? error.message : String(error);
    }
    saved();
  }
  const readEvery = (value: unknown): PromptSource["every"] => (value === "week" || value === "manual" ? value : "day");
  on("POST", "/api/prompt-sources", async ({ body }) => {
    const input = asObject(body);
    const url = text(input.url);
    if (!/^https?:\/\//i.test(url)) throw new RequestError("来源要填一个 http 或 https 开头的网址。");
    if (store.data.promptSources.length >= 20) throw new RequestError("提示词来源最多 20 个。");
    const source: PromptSource = { id: `src-${randomUUID().slice(0, 8)}`, name: text(input.name).slice(0, 20) || new URL(url).host, url, every: readEvery(input.every), entries: [] };
    await fetchPromptSource(source);
    // 第一次就取不到的不留：多半是地址填错了。
    if (source.error) throw new RequestError(`这个来源取不到：${source.error}`);
    store.data.promptSources.push(source);
    saved();
    return source;
  });
  on("POST", "/api/prompt-sources/:id/refresh", async ({ params }) => {
    const source = promptSource(params.id!);
    await fetchPromptSource(source);
    return source;
  });
  on("PATCH", "/api/prompt-sources/:id", ({ params, body }) => {
    const source = promptSource(params.id!);
    const input = asObject(body);
    if (typeof input.name === "string" && input.name.trim()) source.name = input.name.trim().slice(0, 20);
    if ("every" in input) source.every = readEvery(input.every);
    saved();
    return source;
  });
  on("DELETE", "/api/prompt-sources/:id", ({ params }) => {
    promptSource(params.id!);
    store.data.promptSources = store.data.promptSources.filter((s) => s.id !== params.id);
    saved();
    return { ok: true };
  });
  // 每小时看一眼哪些来源到时候了。断网时取不到就用上一次的缓存。
  const promptTimer = setInterval(() => {
    for (const source of store.data.promptSources) if (promptSourceDue(source, Date.now())) void fetchPromptSource(source);
  }, 3_600_000);
  promptTimer.unref();
  tasks.once("dispose", () => clearInterval(promptTimer));

  // ---- 做过的流程 ----
  on("POST", "/api/recipes", ({ body }) => {
    const input = asObject(body);
    const task = tasks.tasks.find((t) => t.id === text(input.taskId));
    if (!task) throw new RequestError("找不到这个任务。");
    if (task.status !== "succeeded") throw new RequestError("只有做成了的任务才能存成流程。");
    if (task.kind === "voice") throw new RequestError("克隆声音和设计音色不能存成流程。");
    if (store.data.recipes.length >= 100) throw new RequestError("存下来的流程最多 100 个。先删掉几个不用的。");
    const r = task.request;
    const how = task.kind === "image" ? (r.edit ? `改图（${imageTool(r.edit.tool)?.label ?? r.edit.tool}）` : "文生图") : task.kind === "video" ? (r.video?.tool ? "改已有的视频" : `视频（${r.video?.mode ?? ""}，${r.video?.seconds ?? 5} 秒）`) : task.kind === "speech" ? `配音（${r.speech?.voice || "默认音色"}）` : `音乐（${r.music?.seconds ?? 30} 秒）`;
    const made: Recipe = {
      id: `rcp-${randomUUID().slice(0, 8)}`,
      name: text(input.name).slice(0, 30) || r.prompt.slice(0, 20),
      kind: task.kind,
      request: structuredClone(r) as unknown as Record<string, unknown>,
      summary: `${how} · ${r.ratio}${r.assetIds?.length ? ` · 引用 ${r.assetIds.length} 个资产` : ""}`,
      modelName: store.data.models.find((m) => m.id === task.decision.modelId)?.name ?? "",
      createdAt: new Date().toISOString(),
      uses: 0,
    };
    store.data.recipes.unshift(made);
    saved();
    return made;
  });
  /** 给流程后面接几步：拿第一步的结果接着改图、用图片工具处理、做成视频。只有出图的流程能接。 */
  on("PATCH", "/api/recipes/:id", ({ params, body }) => {
    const input = asObject(body);
    const recipe = store.data.recipes.find((r) => r.id === params.id);
    if (!recipe) throw new RequestError("找不到这个流程。");
    if (typeof input.name === "string" && input.name.trim()) recipe.name = input.name.trim().slice(0, 30);
    if (input.then !== undefined) {
      if (recipe.kind !== "image") throw new RequestError("只有出图的流程能在后面接步骤。");
      const steps = read(() => readSteps(input.then, store.data.actions.filter((a) => a.target === "image").map((a) => a.id)));
      recipe.then = steps.length ? steps : undefined;
    }
    saved();
    return recipe;
  });
  on("DELETE", "/api/recipes/:id", ({ params }) => {
    store.data.recipes = store.data.recipes.filter((r) => r.id !== params.id);
    saved();
    return { ok: true };
  });
  /** 照存下来的流程再做一遍：参数都照旧，只把那句话换成新的。引用的资产、带的图要是不在了，会说清楚。 */
  on("POST", "/api/recipes/:id/run", ({ params, body }) => {
    const input = asObject(body);
    const recipe = store.data.recipes.find((r) => r.id === params.id);
    if (!recipe) throw new RequestError("找不到这个流程。");
    const request = structuredClone(recipe.request) as unknown as Task["request"];
    if (text(input.prompt)) request.prompt = text(input.prompt);
    // 当时指定的模型不在了或者停用了，就让程序另挑。
    if (!store.data.models.some((m) => m.id === request.modelId && m.enabled)) request.modelId = "auto";
    const gone = (request.assetIds ?? []).filter((id) => !store.data.assets.some((a) => a.id === id && !a.deletedAt));
    if (gone.length) throw new RequestError(`这个流程引用的资产有 ${gone.length} 个已经不在了，照着做不出原来的效果。删掉这个流程，或者把资产从回收站恢复。`);
    const projectId = text(input.projectId) || undefined;
    if (recipe.then?.length && recipe.lastRun?.status === "running") throw new RequestError("这个流程上一次还没走完，等它做完或者停下来再照着做。");
    const task = tasks.again(recipe.kind, request, { projectId });
    recipe.uses += 1;
    if (recipe.then?.length) void runChain(recipe, task, projectId);
    else recipe.lastRun = undefined;
    saved();
    return task;
  });

  /**
   * 流程后面接的几步：上一步做成了，拿它选定的那个结果接着做下一步；哪一步没做成就停在那里，说清楚是第几步、为什么。
   * 每一步都是一个普通的任务，在任务中心里看得到；超过单次花费上限的照样停下来等确认。
   */
  const chains = new AbortController();
  tasks.once("dispose", () => chains.abort());
  // 上次程序关掉时正在跑的那一串不会接着跑，标成停了，不然这个流程永远“还没走完”。
  for (const r of store.data.recipes) {
    if (r.lastRun?.status === "running") Object.assign(r.lastRun, { status: "failed", error: "程序关掉了，后面的步骤没有接着做。" });
  }
  async function runChain(recipe: Recipe, first: Task, projectId: string | undefined): Promise<void> {
    const run: NonNullable<Recipe["lastRun"]> = { taskIds: [first.id], status: "running", at: new Date().toISOString() };
    recipe.lastRun = run;
    let current = first;
    try {
      for (const [i, step] of (recipe.then ?? []).entries()) {
        const done = await tasks.wait(current.id, chains.signal, 60 * 60_000);
        if (done.status !== "succeeded") throw new RequestError(`第 ${i + 1} 步${done.status === "cancelled" ? "被取消了" : `没做成${done.error ? `（${done.error.message}）` : ""}`}，后面的没有接着做。`);
        const out = done.outputs[(done.pick ?? 1) - 1] ?? done.outputs[0];
        if (!out || out.kind === "video") throw new RequestError(`第 ${i + 1} 步没有能接着用的图。`);
        if (step.kind === "action") {
          const action = store.data.actions.find((a) => a.id === step.actionId);
          if (!action) throw new RequestError(`第 ${i + 2} 步用的动作已经删了。`);
          current = tasks.createImage({ prompt: action.instruction, ratio: done.request.ratio, count: 1, modelId: "auto", rewrite: false, edit: { tool: "reference", source: out.url } }, { projectId });
        } else if (step.kind === "tool") {
          current = imageToolTask({ tool: step.tool, source: out.url, prompt: step.prompt ?? "", projectId: projectId ?? "" });
        } else {
          current = tasks.createVideo({ prompt: step.prompt ?? first.request.prompt, ratio: done.request.ratio, count: 1, modelId: "auto", rewrite: true, assetIds: first.request.assetIds, ...(first.request.looks ? { looks: first.request.looks } : {}), video: { mode: "image", seconds: step.seconds, resolution: "720p", withAudio: false, first: out.url } }, { projectId });
        }
        run.taskIds.push(current.id);
        saved();
      }
      const last = await tasks.wait(current.id, chains.signal, 60 * 60_000);
      if (last.status !== "succeeded") throw new RequestError(`最后一步${last.status === "cancelled" ? "被取消了" : "没做成"}。`);
      run.status = "done";
    } catch (error) {
      if (chains.signal.aborted) return;
      run.status = "failed";
      run.error = error instanceof Error ? error.message : String(error);
    }
    saved();
  }
  on("PATCH", "/api/projects/:id", ({ params, body }) => {
    const p = project(params.id!);
    const input = asObject(body);
    if (typeof input.name === "string" && input.name.trim()) p.name = input.name.trim();
    if (typeof input.note === "string") p.note = input.note.trim();
    if (typeof input.archived === "boolean") {
      if (input.archived && store.data.projects.filter((x) => !x.archived).length <= 1) throw new RequestError("至少要留一个没归档的项目。");
      p.archived = input.archived;
    }
    if ("status" in input) p.status = readStatus(input.status);
    if ("series" in input) p.series = readSeries(input.series);
    if ("defaults" in input) {
      const next = read(() => readProjectDefaults(input.defaults, p.defaults));
      if (Object.keys(next).length) p.defaults = next;
      else delete p.defaults;
    }
    if ("direction" in input) {
      const next = read(() => readDirection(input.direction));
      if (next) p.direction = next;
      else delete p.direction;
    }
    if ("moodboard" in input) {
      const list = Array.isArray(input.moodboard) ? [...new Set(input.moodboard.filter((u): u is string => typeof u === "string"))] : [];
      if (list.length > 8) throw new RequestError("定调素材最多 8 张。");
      for (const url of list) {
        const file = tasks.mediaFile(url);
        if (readImageInfo(readFileSync(file))?.format === undefined) throw new RequestError("定调素材只能是图片。");
      }
      if (list.length) p.moodboard = list;
      else delete p.moodboard;
    }
    saved();
    return p;
  });
  function readStatus(value: unknown): ProjectStatus | undefined {
    if (value === null || value === "" || value === "active") return undefined;
    const found = PROJECT_STATUS.find((s) => s.id === value);
    if (!found) throw new RequestError("项目状态只能是草稿、进行中、拍摄中、等你拍板、已完成。");
    return found.id;
  }
  /** 批量管理：几个项目一起改状态、系列，或者一起归档。先全查一遍，有一个不行就都不改。 */
  on("POST", "/api/projects/batch", ({ body }) => {
    const input = asObject(body);
    const ids = Array.isArray(input.ids) ? [...new Set(input.ids.filter((id): id is string => typeof id === "string"))] : [];
    if (!ids.length) throw new RequestError("先勾上要改的项目。");
    const picked = ids.map((id) => project(id));
    const status = "status" in input ? readStatus(input.status) : null;
    const series = "series" in input ? readSeries(input.series) : null;
    if (input.archived === true && store.data.projects.filter((x) => !x.archived && !ids.includes(x.id)).length < 1) throw new RequestError("至少要留一个没归档的项目。");
    for (const p of picked) {
      if ("status" in input) p.status = status ?? undefined;
      if ("series" in input) p.series = series ?? undefined;
      if (typeof input.archived === "boolean") p.archived = input.archived;
    }
    saved();
    return picked;
  });

  // ---- 资产 ----
  const asset = (id: string): Asset => {
    const found = store.data.assets.find((a) => a.id === id);
    if (!found) throw new RequestError("找不到这个资产。");
    return found;
  };
  on("POST", "/api/assets", async ({ body }) => {
    const input = asObject(body);
    const kind = text(input.kind) as AssetKind;
    if (!(kind in ASSET_KIND_LABEL)) throw new RequestError("选一个资产类别。");
    const projectId = text(input.projectId);
    const from = store.data.tasks.find((t) => t.id === text(input.taskId));
    if (kind === "voice") {
      // 音色资产只能从一次成功的克隆里来：编号是模型服务给的，不能手填一个不存在的。
      if (!from || from.kind !== "voice" || !from.text) throw new RequestError("音色要从一次成功的克隆里保存。");
      const made: Asset = {
        id: randomUUID().slice(0, 8),
        code: store.nextAssetCode(),
        projectId: input.shared === false ? project(projectId).id : null,
        kind,
        name: text(input.name) || from.request.design?.name || from.request.prompt,
        description: text(input.description) || from.request.design?.description || "",
        tags: [],
        images: [],
        rating: 0,
        voice: { modelId: from.decision.modelId, voiceId: from.text },
        source: { taskId: from.id, index: 1 },
        createdAt: new Date().toISOString(),
      };
      store.data.assets.unshift(made);
      saved();
      return made;
    }
    if (text(input.taskId)) {
      return chats.saveFromTask(project(projectId).id, text(input.taskId), typeof input.index === "number" ? input.index : 1, kind, text(input.name), text(input.description));
    }
    const name = text(input.name);
    if (!name) throw new RequestError("给资产起个名字。");
    // 可以带一张已经在本机的图（导入的文件、3D 导演台拍的参考帧）。只认媒体目录里的图片。
    const picture = typeof input.image === "string" && input.image ? input.image : null;
    if (picture && !readImageInfo(readFileSync(tasks.mediaFile(picture)))) throw new RequestError("带的那个文件不是图片。");
    // 视频资产：带一个已经在本机的视频文件（比如 3D 导演台录的运镜）。
    let clip: Asset["video"];
    if (kind === "video") {
      const url = text(input.video);
      if (!url) throw new RequestError("视频资产要带一个视频文件。");
      const file = tasks.mediaFile(url);
      const info = readMediaInfo(readFileSync(file));
      if (info?.kind !== "video") throw new RequestError("带的那个文件不是视频。");
      // 浏览器录的 WebM 文件头里常常没有时长，ffprobe 也读不出；那就用页面上量的时长。
      const said = typeof input.seconds === "number" && Number.isFinite(input.seconds) && input.seconds > 0 ? Math.min(3600, input.seconds) : null;
      clip = { url: `/media/${basename(file)}`, seconds: info.seconds ?? (await timelines.probe(url).catch(() => null))?.seconds ?? said };
    }
    const created: Asset = {
      id: randomUUID().slice(0, 8),
      code: store.nextAssetCode(),
      projectId: input.shared === true ? null : project(projectId).id,
      kind,
      name,
      description: text(input.description),
      tags: [],
      images: picture ? [picture] : [],
      rating: 0,
      ...(clip ? { video: clip } : {}),
      ...(kind === "character" && Object.keys(readTraits(input.traits)).length ? { traits: readTraits(input.traits) } : {}),
      createdAt: new Date().toISOString(),
    };
    store.data.assets.unshift(created);
    saved();
    return created;
  });
  on("PATCH", "/api/assets/:id", ({ params, body }) => {
    const a = asset(params.id!);
    const input = asObject(body);
    // 视频资产带着视频文件，别的资产没有：两边不能互相改。先查，免得改了一半才报错。
    if (typeof input.kind === "string" && input.kind !== a.kind && (a.video || input.kind === "video")) throw new RequestError("视频资产和别的资产不能互相改类别。");
    const folder = typeof input.folder === "string" ? read(() => readFolder(input.folder as string)) : undefined;
    if (typeof input.name === "string" && input.name.trim()) a.name = input.name.trim();
    if (typeof input.description === "string") a.description = input.description.trim();
    if (typeof input.kind === "string" && input.kind in ASSET_KIND_LABEL && input.kind !== a.kind) a.kind = input.kind as AssetKind;
    if (Array.isArray(input.tags)) a.tags = [...new Set(input.tags.filter((t): t is string => typeof t === "string").map((t) => t.trim()).filter(Boolean))].slice(0, 12);
    if (typeof input.rating === "number") a.rating = Math.min(5, Math.max(0, Math.round(input.rating)));
    if (typeof input.shared === "boolean") a.projectId = input.shared ? null : (a.projectId ?? project(text(input.projectId)).id);
    // 主图和设定图都只能指向媒体目录里已有的文件。
    if (typeof input.image === "string") a.images = input.image ? [`/media/${basename(tasks.mediaFile(input.image))}`, ...a.images.filter((u) => u !== input.image)].slice(0, 12) : a.images;
    if (typeof input.sheet === "string") a.sheet = input.sheet ? `/media/${basename(tasks.mediaFile(input.sheet))}` : undefined;
    if (typeof input.voiceRef === "string") a.voiceRef = input.voiceRef || undefined;
    if (typeof input.folder === "string") a.folder = folder;
    if (typeof input.starred === "boolean") a.starred = input.starred || undefined;
    if (input.traits !== undefined) a.traits = readTraits(input.traits);
    if (input.parts !== undefined) {
      if (a.kind !== "character") throw new RequestError("只有角色能分项写设定。");
      const parts = read(() => readParts(input.parts, a.parts));
      if (parts) a.parts = parts;
      else delete a.parts;
    }
    if (input.voicePitch !== undefined) {
      const pitch = readPitch(input.voicePitch).pitch;
      if (pitch) a.voicePitch = pitch;
      else delete a.voicePitch;
    }
    // 视角：设一张（本机已有的图）或者清掉。
    const view = input.view === undefined ? null : asObject(input.view);
    if (view) {
      if (a.kind !== "character") throw new RequestError("只有角色有视角。");
      const id = text(view.id) as CharacterViewId;
      if (!CHARACTER_VIEWS.some((v) => v.id === id)) throw new RequestError("没有这个视角。");
      const image = text(view.image);
      if (image && !readImageInfo(readFileSync(tasks.mediaFile(image)))) throw new RequestError("视角要是一张图。");
      const views = { ...a.views };
      if (image) views[id] = `/media/${basename(tasks.mediaFile(image))}`;
      else delete views[id];
      a.views = Object.keys(views).length ? views : undefined;
      if (a.viewTasks?.[id]) {
        const rest = { ...a.viewTasks };
        delete rest[id];
        a.viewTasks = Object.keys(rest).length ? rest : undefined;
      }
    }
    // 造型：加一套（名字加一张已经在本机的图），改一套的名字和说明，或者删一套。
    const look = input.look === undefined ? null : asObject(input.look);
    if (look) {
      if (a.kind !== "character") throw new RequestError("只有角色有造型。");
      const looks = a.looks ?? [];
      if (typeof look.remove === "string") a.looks = looks.filter((l) => l.id !== look.remove);
      else if (typeof look.id === "string") {
        if (!looks.some((l) => l.id === look.id)) throw new RequestError("没有这套造型。");
        a.looks = looks.map((l) => (l.id === look.id ? { ...l, ...(text(look.name) ? { name: text(look.name).slice(0, 30) } : {}), ...(typeof look.note === "string" ? { note: look.note.trim().slice(0, 200) } : {}) } : l));
      } else {
        const image = text(look.image);
        if (!text(look.name)) throw new RequestError("给这套造型起个名字，比如“冬装”“礼服”。");
        if (!image || !readImageInfo(readFileSync(tasks.mediaFile(image)))) throw new RequestError("造型要带一张图。");
        if (looks.length >= 12) throw new RequestError("一个角色最多 12 套造型。");
        a.looks = [...looks, { id: randomUUID().slice(0, 6), name: text(look.name).slice(0, 30), image: `/media/${basename(tasks.mediaFile(image))}`, note: text(look.note).slice(0, 200) }];
      }
    }
    // 删除先进回收站，可以恢复。
    if (input.deleted === true) a.deletedAt = new Date().toISOString();
    if (input.deleted === false) delete a.deletedAt;
    saved();
    return a;
  });
  /** 批量操作：几个资产一起放进文件夹、加标签、收藏、进回收站或恢复。有一个找不到就都不改。 */
  on("POST", "/api/assets/batch", ({ body }) => {
    const input = asObject(body);
    const ids = Array.isArray(input.ids) ? [...new Set(input.ids.filter((id): id is string => typeof id === "string"))] : [];
    if (!ids.length) throw new RequestError("先勾上要改的资产。");
    if (ids.length > 500) throw new RequestError("一次最多改 500 个。");
    const picked = ids.map(asset);
    const folder = typeof input.folder === "string" ? read(() => readFolder(input.folder as string)) : undefined;
    const tag = typeof input.addTag === "string" ? input.addTag.trim().slice(0, 20) : "";
    for (const a of picked) {
      if (typeof input.folder === "string") a.folder = folder;
      if (tag && !a.tags.includes(tag)) a.tags = [...a.tags, tag].slice(0, 12);
      if (typeof input.starred === "boolean") a.starred = input.starred || undefined;
      if (input.deleted === true) a.deletedAt ??= new Date().toISOString();
      if (input.deleted === false) delete a.deletedAt;
      if (typeof input.shared === "boolean") a.projectId = input.shared ? null : (a.projectId ?? project(text(input.projectId)).id);
    }
    saved();
    return { changed: picked.length };
  });
  /** 重新出角色的某一个视角：从主图用“多角度”重出。出好了不自动换，等用户挑。 */
  on("POST", "/api/assets/:id/views/:view", ({ params, body }) => {
    const a = asset(params.id!);
    if (a.kind !== "character") throw new RequestError("只有角色有视角。");
    const view = CHARACTER_VIEWS.find((v) => v.id === params.view);
    if (!view) throw new RequestError("没有这个视角。");
    const main = a.images[0];
    if (!main) throw new RequestError("先有一张主图，才能按它出别的视角。");
    const task = imageToolTask({ tool: "angle", preset: view.angle, source: main, prompt: [view.extra, a.description.trim()].filter(Boolean).join(" "), count: 2, projectId: text(asObject(body).projectId) || a.projectId || undefined });
    a.viewTasks = { ...a.viewTasks, [view.id]: task.id };
    saved();
    return task;
  });
  /** 照一张照片复刻妆造：主图和照片一起发给能改图的模型，衣服、发型、妆容照照片的，脸照主图的。出好了可以存成一套造型。 */
  on("POST", "/api/assets/:id/copy-look", ({ params, body }) => {
    const a = asset(params.id!);
    if (a.kind !== "character") throw new RequestError("只有角色能复刻妆造。");
    const main = a.images[0];
    if (!main) throw new RequestError("先有一张主图。");
    const photo = text(asObject(body).photo);
    if (!photo || !readImageInfo(readFileSync(tasks.mediaFile(photo)))) throw new RequestError("要一张照片。");
    if (!store.data.models.some((m) => m.category === "image" && m.enabled && m.modes.includes("image-edit"))) throw new RequestError("复刻妆造要一个能改图的模型（图片模型勾上“图片编辑”），它得能一次收两张图。");
    const info = readImageInfo(readFileSync(tasks.mediaFile(main)))!;
    return tasks.createImage({ prompt: COPY_LOOK_PROMPT, ratio: `${info.width}:${info.height}`, count: 2, modelId: "auto", rewrite: false, edit: { tool: "copy-look", source: main, extra: [`/media/${basename(tasks.mediaFile(photo))}`] } }, { projectId: text(asObject(body).projectId) || a.projectId || undefined });
  });
  /**
   * 合并两个资产（同一类的）：留下 keep，drop 的图、标签、造型并进来，用到 drop 的地方都改成 keep
   * （剧本里认出来的对象、镜头选的造型、生成任务引用的资产、角色绑的音色），然后把 drop 放进回收站。
   */
  on("POST", "/api/assets/merge", ({ body }) => {
    const input = asObject(body);
    const keep = asset(text(input.keep));
    const drop = asset(text(input.drop));
    if (keep.id === drop.id) throw new RequestError("选了同一个资产。");
    if (keep.deletedAt || drop.deletedAt) throw new RequestError("回收站里的资产不能合并。");
    if (keep.kind !== drop.kind) throw new RequestError("只能合并同一类的资产。");
    Object.assign(keep, mergeAssetFields(keep, drop));
    if (!keep.looks) delete keep.looks;
    if (!keep.voiceRef) delete keep.voiceRef;
    let moved = 0;
    const swapLooks = (looks: Record<string, string> | undefined) => {
      if (!looks || !(drop.id in looks)) return looks;
      const { [drop.id]: look, ...rest } = looks;
      return keep.id in rest ? rest : { ...rest, [keep.id]: look! };
    };
    for (const script of store.data.scripts) {
      for (const o of script.objects) if (o.assetId === drop.id) (o.assetId = keep.id), (moved += 1);
      for (const shot of script.shots) if (shot.looks && drop.id in shot.looks) (shot.looks = swapLooks(shot.looks)), (moved += 1);
    }
    for (const task of tasks.tasks) {
      const r = task.request;
      if (r.assetIds?.includes(drop.id)) (r.assetIds = [...new Set(r.assetIds.map((x) => (x === drop.id ? keep.id : x)))]), (moved += 1);
      if (r.looks && drop.id in r.looks) r.looks = swapLooks(r.looks);
    }
    for (const other of store.data.assets) if (other.voiceRef === drop.id) (other.voiceRef = keep.id), (moved += 1);
    drop.deletedAt = new Date().toISOString();
    drop.tags = [...new Set([...drop.tags, `并进了 ${keep.code}`])];
    saved();
    return { keep, moved };
  });
  on("DELETE", "/api/assets/:id", ({ params }) => {
    const a = asset(params.id!);
    if (!a.deletedAt) throw new RequestError("先放进回收站，再彻底删除。");
    store.data.assets = store.data.assets.filter((x) => x.id !== a.id);
    saved();
    return { ok: true };
  });

  // ---- 创作对话 ----
  on("POST", "/api/chats", ({ body }) => chats.create(text(asObject(body).projectId), text(asObject(body).canvasId) || undefined, text(asObject(body).timelineId) || undefined));
  on("POST", "/api/chats/:id/messages", ({ params, body }) => {
    const input = asObject(body);
    const selected = Array.isArray(input.selected) ? input.selected.filter((id): id is string => typeof id === "string").slice(0, 50) : [];
    const refs = asObject(input.refs ?? {});
    const ids = (value: unknown) => (Array.isArray(value) ? value.filter((id): id is string => typeof id === "string").slice(0, 6) : []);
    return chats.send(params.id!, text(input.text), selected, { first: text(refs.first) || undefined, last: text(refs.last) || undefined, assetIds: ids(refs.assetIds) }, text(input.nodeId) || undefined);
  });
  on("POST", "/api/chats/:id/proposals/:item", ({ params, body }) => chats.decide(params.id!, params.item!, asObject(body).accept === true));

  // ---- 画布 ----

  on("POST", "/api/canvases", ({ body }) => canvases.create(text(asObject(body).projectId), text(asObject(body).title)));
  on("PATCH", "/api/canvases/:id", ({ params, body }) => {
    const input = asObject(body);
    return typeof input.background === "string" ? canvases.setBackground(params.id!, input.background) : canvases.rename(params.id!, text(input.title));
  });
  on("POST", "/api/canvases/import", ({ body }) => canvases.import(text(asObject(body).projectId), asObject(body).data));
  on("GET", "/api/canvases/:id/export", ({ params }) => canvases.export(params.id!));
  on("POST", "/api/canvases/:id/paste", ({ params, body }) => {
    const input = asObject(body);
    return canvases.paste(params.id!, input.clip, { x: typeof input.x === "number" ? input.x : 80, y: typeof input.y === "number" ? input.y : 80 });
  });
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

  on("POST", "/api/canvases/:id/shots", ({ params, body }) => {
    const input = asObject(body);
    return story.toCanvas(params.id!, text(input.scriptId), Array.isArray(input.shotIds) ? input.shotIds.filter((s): s is string => typeof s === "string") : []);
  });
  on("POST", "/api/canvases/:id/shots/sync", ({ params }) => story.fromCanvas(params.id!));
  on("POST", "/api/canvases/:id/nodes/:node/breakdown", ({ params }) => story.breakdown(params.id!, params.node!));

  // ---- 剧本和分镜 ----

  on("POST", "/api/scripts", ({ body }) => story.create(text(asObject(body).projectId), text(asObject(body).title), typeof asObject(body).text === "string" ? (asObject(body).text as string) : "", asObject(body).episode === true));
  on("PATCH", "/api/scripts/:id", ({ params, body }) => {
    const input = asObject(body);
    return story.update(params.id!, { title: text(input.title) || undefined, text: typeof input.text === "string" ? input.text : undefined, ratio: text(input.ratio) || undefined, outline: typeof input.outline === "string" ? input.outline : undefined, episode: "episode" in input ? input.episode : undefined });
  });
  on("POST", "/api/scripts/:id/undo", ({ params }) => story.undo(params.id!));
  on("POST", "/api/scripts/:id/versions", ({ params, body }) => story.saveVersion(params.id!, text(asObject(body).name)));
  on("POST", "/api/scripts/:id/versions/:version/restore", ({ params }) => story.restoreVersion(params.id!, params.version!));
  on("DELETE", "/api/scripts/:id/versions/:version", ({ params }) => story.removeVersion(params.id!, params.version!));
  on("POST", "/api/scripts/:id/write", ({ params, body }) => {
    const input = asObject(body);
    return story.write(params.id!, text(input.how), typeof input.brief === "string" ? input.brief : "", text(input.referenceId) || undefined);
  });
  on("POST", "/api/scripts/:id/suggest", ({ params, body }) => story.suggest(params.id!, text(asObject(body).ask)));
  on("POST", "/api/scripts/:id/suggestions/:suggestion", ({ params, body }) => story.suggestion(params.id!, params.suggestion!, text(asObject(body).action)));
  on("POST", "/api/scripts/:id/continuity", ({ params, body }) => story.continuity(params.id!, asObject(body).useModel !== false));
  on("POST", "/api/scripts/:id/shots/:shot/transition", ({ params, body }) => story.addTransition(params.id!, params.shot!, text(asObject(body).note)));
  on("DELETE", "/api/scripts/:id", ({ params }) => (story.remove(params.id!), { ok: true }));
  on("POST", "/api/scripts/:id/divide", ({ params }) => story.divide(params.id!));
  on("POST", "/api/scripts/:id/extract", ({ params }) => story.extract(params.id!));
  on("POST", "/api/scripts/:id/scenes", ({ params, body }) => story.sceneOp(params.id!, asObject(body)));
  on("POST", "/api/scripts/:id/objects/:object", ({ params, body }) => story.objectAction(params.id!, params.object!, text(asObject(body).action), text(asObject(body).assetId) || undefined));
  on("POST", "/api/scripts/:id/scenes/:scene/shots", ({ params, body }) => {
    const input = asObject(body);
    if (text(input.motion)) return story.addMotionShot(params.id!, params.scene!, text(input.motion));
    return input.blank === true ? story.addShot(params.id!, params.scene!) : story.planShots(params.id!, params.scene!);
  });
  on("PATCH", "/api/scripts/:id/shots/:shot", ({ params, body }) => story.patchShot(params.id!, params.shot!, asObject(body)));
  on("DELETE", "/api/scripts/:id/shots/:shot", ({ params }) => story.removeShot(params.id!, params.shot!));
  on("POST", "/api/scripts/:id/shots/:shot/keyframe", ({ params, body }) => story.keyframe(params.id!, params.shot!, typeof asObject(body).count === "number" ? (asObject(body).count as number) : 1));
  on("POST", "/api/scripts/:id/lines", ({ params, body }) => {
    const input = asObject(body);
    return story.voiceLines(params.id!, Array.isArray(input.shotIds) ? input.shotIds.filter((s): s is string => typeof s === "string") : [], text(input.voice));
  });
  on("POST", "/api/scripts/:id/shots/:shot/video", ({ params }) => story.video(params.id!, params.shot!));
  on("POST", "/api/scripts/:id/shots/:shot/review", ({ params }) => story.review(params.id!, params.shot!));
  on("POST", "/api/scripts/:id/keyframes", ({ params, body }) => {
    const ids = asObject(body).shotIds;
    return story.keyframes(params.id!, Array.isArray(ids) ? ids.filter((x): x is string => typeof x === "string") : []);
  });

  on("POST", "/api/scripts/:id/timeline", async ({ params }) => timelines.fromScript(story.find(params.id!)));

  // ---- 时间线 ----

  on("POST", "/api/timelines/from-reference", async ({ body }) => {
    const input = asObject(body);
    const referenceId = text(input.referenceId);
    if (referenceId) {
      const ref = store.data.references.find((r) => r.id === referenceId);
      if (!ref) throw new RequestError("找不到这次拆解。");
      // 拆过的参考片已经量过切点（量完才算统计），直接用；还没量完的重新量。
      return timelines.fromReference({ projectId: ref.projectId, src: ref.src, name: ref.name, cuts: ref.stats ? ref.cuts : undefined });
    }
    return timelines.fromReference({ projectId: text(input.projectId), src: text(input.src), name: typeof input.name === "string" ? input.name : "" });
  });
  on("POST", "/api/motion/from-page", async ({ body }) => {
    const url = text(asObject(body).url).trim();
    if (!/^https?:\/\//i.test(url)) throw new RequestError("贴一个 http:// 或 https:// 开头的网址。");
    const page = await readHtml(url, { allowPrivate: options.allowLocalPages === true }).catch((error: unknown) => {
      throw error instanceof PageError ? new RequestError(`没取到这一页：${error.message}`) : error;
    });
    const info = readPageInfo(page.html, page.url);
    return { info, blocks: pageBlocks(info) };
  });
  on("POST", "/api/timelines", ({ body }) => timelines.create(text(asObject(body).projectId), text(asObject(body).title), text(asObject(body).ratio) || "16:9"));
  on("PATCH", "/api/timelines/:id", ({ params, body }) => {
    const input = asObject(body);
    return timelines.update(params.id!, { title: text(input.title) || undefined, ratio: text(input.ratio) || undefined, fps: typeof input.fps === "number" ? input.fps : undefined });
  });
  on("DELETE", "/api/timelines/:id", ({ params }) => {
    timelines.remove(params.id!);
    for (const chat of store.data.chats.filter((c) => c.timelineId === params.id)) chats.remove(chat.id);
    return { ok: true };
  });
  on("POST", "/api/timelines/:id/ops", ({ params, body }) => timelines.apply(params.id!, asObject(body).ops));
  on("POST", "/api/timelines/:id/undo", ({ params }) => timelines.undo(params.id!));
  /**
   * 从网址导入：只认直接指向视频、图片、声音文件的地址（网页里嵌的视频不认）。最多 500MB、10 分钟。
   * 存进本机媒体目录，和上传的文件一样用。
   */
  on("POST", "/api/media/from-url", async ({ body }) => {
    const raw = text(asObject(body).url);
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw new RequestError("这不是一个网址。");
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") throw new RequestError("只认 http 和 https 的网址。");
    const LIMIT = 500_000_000;
    let response: Response;
    try {
      response = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(600_000) });
    } catch (error) {
      throw new RequestError(`连不上这个网址：${(error as Error).message}`);
    }
    if (!response.ok || !response.body) throw new RequestError(`这个网址返回了 ${response.status}。`);
    if (Number(response.headers.get("content-length") ?? 0) > LIMIT) throw new RequestError("文件太大了，从网址导入最多 500MB。");
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.length;
      if (size > LIMIT) throw new RequestError("文件太大了，从网址导入最多 500MB。");
      chunks.push(Buffer.from(chunk));
    }
    const bytes = Buffer.concat(chunks);
    if (/text\/html/i.test(response.headers.get("content-type") ?? "") || !(readImageInfo(bytes) || readMediaInfo(bytes) || readGlb(bytes))) throw new RequestError("这个网址给的不是视频、图片或声音文件（可能是一个网页）。要用直接指向文件的地址，网页里嵌的视频导不进来。");
    const saved = await keepMedia(bytes);
    const name = decodeURIComponent(basename(url.pathname)).replace(/\.[^.]+$/, "").slice(0, 30) || url.hostname;
    return { ...saved, name };
  });
  /** 换素材：这个片段换成另一个文件，位置、长度、效果、关键帧都留着。新素材短了就从头用，还不够就把片段剪短。 */
  on("POST", "/api/timelines/:id/clips/:clip/replace", async ({ params, body }) => {
    const timeline = timelines.find(params.id!);
    const clip = timeline.clips.find((c) => c.id === params.clip);
    if (!clip) throw new RequestError("找不到这个片段。");
    const src = text(asObject(body).src);
    return timelines.apply(params.id!, [{ type: "update_clip", id: clip.id, patch: await replacement(clip, src) }]);
  });
  /** 重新链接：用到这个（找不到的）文件的片段都换成新文件。 */
  on("POST", "/api/timelines/:id/relink", async ({ params, body }) => {
    const input = asObject(body);
    const from = text(input.from);
    const to = text(input.to);
    const timeline = timelines.find(params.id!);
    const hit = timeline.clips.filter((c) => c.src === from);
    if (!hit.length) throw new RequestError("这条时间线上没有用到这个文件的片段。");
    const ops = [];
    for (const clip of hit) ops.push({ type: "update_clip", id: clip.id, patch: await replacement(clip, to) });
    return timelines.apply(params.id!, ops);
  });
  async function replacement(clip: Clip, src: string): Promise<Record<string, unknown>> {
    if (clip.kind === "text" || clip.kind === "adjust") throw new RequestError("文字和调整层没有素材文件可以换。");
    if (!src.startsWith("/media/") || !existsSync(tasks.mediaFile(src))) throw new RequestError("要换上的文件不在本机媒体目录里。");
    const info = await timelines.probe(src);
    const kind = info.kind === "image" ? "image" : info.kind;
    if ((clip.kind === "audio") !== (kind === "audio")) throw new RequestError(clip.kind === "audio" ? "声音片段只能换成声音文件。" : "画面片段只能换成视频或图片。");
    if (clip.kind === "image" && kind !== "image") throw new RequestError("图片片段只能换成图片。要换成视频，删掉它再放视频。");
    if (clip.kind === "video" && kind !== "video") throw new RequestError("视频片段只能换成视频。");
    if (kind === "image") return { src };
    if (!info.seconds) throw new RequestError("读不出新文件有多长。装上 ffmpeg 后再试，或者换成 MP4。");
    const used = sourceUsed(clip);
    const patch: Record<string, unknown> = { src, sourceDuration: info.seconds, hasAudio: kind === "audio" ? true : info.hasAudio };
    if (clip.offset + used > info.seconds) {
      patch.offset = 0;
      if (used > info.seconds) {
        if (clip.ramp) throw new RequestError(`新文件只有 ${info.seconds} 秒，“${clip.name}”做了变速曲线又比它长，换不了。`);
        patch.duration = Math.round((info.seconds / speedOf(clip)) * 1000) / 1000;
      }
    }
    return patch;
  }
  /** 把选中的片段各自拉平到目标响度（改片段的音量）。 */
  on("POST", "/api/timelines/:id/normalize", async ({ params, body }) => {
    const input = asObject(body);
    const ids = Array.isArray(input.clipIds) ? input.clipIds.filter((x): x is string => typeof x === "string") : [];
    return timelines.normalizeClips(params.id!, ids, typeof input.target === "number" ? input.target : -16);
  });
  on("POST", "/api/timelines/:id/media", ({ params, body }) => {
    const input = asObject(body);
    return timelines.addMedia(params.id!, { src: text(input.src), name: text(input.name) || undefined, trackId: text(input.trackId) || undefined, start: typeof input.start === "number" ? input.start : undefined, duration: typeof input.duration === "number" ? input.duration : undefined, offset: typeof input.offset === "number" ? input.offset : undefined });
  });
  on("POST", "/api/timelines/:id/versions", ({ params, body }) => timelines.saveVersion(params.id!, text(asObject(body).name)));
  on("POST", "/api/timelines/:id/versions/:version/restore", ({ params }) => timelines.restoreVersion(params.id!, params.version!));
  on("DELETE", "/api/timelines/:id/versions/:version", ({ params }) => timelines.removeVersion(params.id!, params.version!));
  on("POST", "/api/timelines/:id/versions/:version/revert", ({ params, body }) => timelines.revertItem(params.id!, params.version!, text(asObject(body).key)));
  // 把还没处理的审片意见交给这条时间线的助手：它要改时也是先交给你看。
  on("POST", "/api/timelines/:id/review-fix", ({ params }) => {
    const timeline = timelines.find(params.id!);
    const open = (timeline.comments ?? []).filter((c) => !c.done);
    if (!open.length) throw new RequestError("没有待处理的审片意见。");
    if (!agentPermissions(store.data.settings).timeline) throw new RequestError("你在“设置 · 智能体与技能”里关掉了“可以改时间线”。打开它，或者自己照着意见改。");
    const session = store.data.chats.find((c) => c.timelineId === timeline.id) ?? chats.create(timeline.projectId, undefined, timeline.id);
    return chats.send(session.id, reviewFixText(timeline.comments ?? []));
  });
  on("POST", "/api/timelines/:id/export", ({ params, body }) => timelines.startExport(params.id!, typeof asObject(body).short === "number" ? (asObject(body).short as number) : 1080));
  on("POST", "/api/transcripts", ({ body }) => transcripts.transcribe(text(asObject(body).src), typeof asObject(body).modelId === "string" ? (asObject(body).modelId as string) : undefined));
  on("POST", "/api/timelines/:id/cut", ({ params, body }) => {
    const input = asObject(body);
    const ranges = (value: unknown) => (Array.isArray(value) ? value : []).flatMap((r: { from?: unknown; to?: unknown }) => (typeof r?.from === "number" && typeof r?.to === "number" ? [{ from: r.from, to: r.to }] : []));
    const cuts = Array.isArray(input.cuts) ? input.cuts.slice(0, 500).map((c: { clipId?: unknown; ranges?: unknown }) => ({ clipId: text(c?.clipId), ranges: ranges(c?.ranges) })) : [{ clipId: text(input.clipId), ranges: ranges(input.ranges) }];
    return transcripts.cut(params.id!, cuts);
  });
  on("POST", "/api/timelines/:id/highlights", ({ params, body }) => transcripts.highlights(params.id!, text(asObject(body).clipId)));
  on("POST", "/api/timelines/:id/short", ({ params, body }) => {
    const input = asObject(body);
    if (typeof input.from !== "number" || typeof input.to !== "number") throw new RequestError("要说清楚是哪一段。");
    return transcripts.short(params.id!, text(input.clipId), { from: input.from, to: input.to }, typeof input.title === "string" ? input.title : "");
  });
  /** 只要高光的混剪：挑出来的几段按时间顺序接在一条新时间线上。 */
  on("POST", "/api/timelines/:id/montage", ({ params, body }) => {
    const input = asObject(body);
    const picks = Array.isArray(input.picks) ? input.picks.map((raw) => ({ from: Number(asObject(raw).from), to: Number(asObject(raw).to) })) : [];
    return transcripts.montage(params.id!, text(input.clipId), picks, text(input.ratio) || "same", text(input.title));
  });
  /** 说话人：改名字，或者把一段时间里的词标成某个人说的。 */
  on("PATCH", "/api/transcripts/:id", ({ params, body }) => {
    const input = asObject(body);
    const assign = input.assign === undefined ? undefined : asObject(input.assign);
    return transcripts.speakers(params.id!, {
      names: input.names === undefined ? undefined : (asObject(input.names) as Record<string, unknown>),
      assign: assign ? { from: Number(assign.from), to: Number(assign.to), speaker: text(assign.speaker) } : undefined,
    });
  });
  on("POST", "/api/timelines/:id/shorts", ({ params, body }) => {
    const input = asObject(body);
    const picks = Array.isArray(input.picks)
      ? input.picks.map((raw) => {
          const o = asObject(raw);
          return { from: Number(o.from), to: Number(o.to), title: text(o.title).slice(0, 40) || "短片" };
        })
      : [];
    return transcripts.shorts(params.id!, text(input.clipId), picks, text(input.ratio) || "same");
  });
  on("POST", "/api/timelines/:id/deliver", ({ params, body }) => {
    const input = asObject(body);
    return timelines.deliver(params.id!, { presets: Array.isArray(input.presets) ? input.presets.filter((p): p is string => typeof p === "string").slice(0, 12) : [], reframe: input.reframe === "fit" ? "fit" : "fill", platformLoudness: input.platformLoudness === true });
  });
  on("POST", "/api/timelines/:id/duplicate", ({ params }) => timelines.duplicate(params.id!));
  on("POST", "/api/timelines/:id/clips/:clip/track", ({ params, body }) => {
    const from = asObject(body).from;
    return timelines.trackMask(params.id!, params.clip!, typeof from === "number" && Number.isFinite(from) ? from : 0);
  });
  on("POST", "/api/timelines/:id/beats", ({ params, body }) => timelines.detectBeats(params.id!, text(asObject(body).clipId)));
  on("POST", "/api/timelines/:id/proxies", ({ params }) => ({ proxies: timelines.makeProxies(params.id!) }));
  on("DELETE", "/api/proxies", () => (timelines.removeProxies(), { ok: true }));
  on("POST", "/api/timelines/:id/nest", ({ params, body }) => {
    const input = asObject(body);
    return timelines.nest(params.id!, text(input.timelineId), { trackId: text(input.trackId) || undefined, start: typeof input.start === "number" ? input.start : undefined });
  });
  on("POST", "/api/timelines/:id/nest/:clip/refresh", ({ params }) => timelines.refreshNest(params.id!, params.clip!));
  on("POST", "/api/timelines/:id/comments", ({ params, body }) => timelines.addComment(params.id!, Number(asObject(body).t), text(asObject(body).text)));
  on("PATCH", "/api/timelines/:id/comments/:comment", ({ params, body }) => timelines.updateComment(params.id!, params.comment!, asObject(body)));
  on("DELETE", "/api/timelines/:id/comments/:comment", ({ params }) => timelines.removeComment(params.id!, params.comment!));
  on("POST", "/api/timelines/:id/translate", ({ params, body }) => localize.translate(params.id!, text(asObject(body).trackId), text(asObject(body).language)));
  on("POST", "/api/timelines/:id/dub", ({ params, body }) => {
    const input = asObject(body);
    return localize.dub(params.id!, text(input.trackId), text(input.voice), typeof input.modelId === "string" && input.modelId ? input.modelId : "auto");
  });
  on("GET", "/api/timelines/:id/credits", ({ params }) => ({ text: localize.credits(params.id!) }));
  /**
   * 发布包：这一批成片、按各自尺寸截的封面、3 版标题和 3 版简介（要接了对话模型）、署名，打成一个 zip。
   * 没接对话模型照样打包，只是标题简介那段换成一句说明。
   */
  on("POST", "/api/timelines/:id/pack", async ({ params, body }) => {
    const input = asObject(body);
    const timeline = timelines.find(params.id!);
    const records = timelines.packBatch(timeline.id, text(input.batch) || undefined);
    const { models, settings, providers } = store.data;
    const model = selectModel(models, { category: "chat", mode: "text", preference: settings.preference.chat, prefer: settings.defaultModels?.chat }).chosen?.model;
    const provider = model && providers.find((x) => x.id === model.providerId);
    const apiKey = model && store.key(model.providerId);
    let words: { titles: string[]; descriptions: string[] } | null = null;
    let note = "";
    if (!model || !provider || !apiKey) note = "没接对话模型，标题和简介没有写。接好以后再打一次包，或者自己写。";
    else {
      try {
        const messages = packMessages({
          title: timeline.title,
          seconds: records[0]!.duration,
          platforms: records.map((r) => r.preset ?? `${r.width}×${r.height}`),
          texts: [...timeline.clips].sort((a, b) => a.start - b.start).flatMap((c) => (c.text?.content.trim() ? [c.text.content.trim()] : [])),
          clips: timeline.clips.filter((c) => c.kind !== "text" && c.kind !== "adjust").map((c) => c.name),
        });
        words = readPack((await chat({ baseUrl: provider.baseUrl, apiKey }, model.name, messages, { timeoutMs: 120_000 })).text);
      } catch (error) {
        note = `标题和简介没写成：${error instanceof Error ? error.message : String(error)}。成片、封面和署名照样打进包里了。`;
      }
    }
    const made = await timelines.pack(records, packText(words, localize.credits(timeline.id), note));
    return { ...made, titles: words?.titles ?? [], descriptions: words?.descriptions ?? [], note, model: words ? model!.name : null };
  });
  // 流程里的小助手：每一步的说明可以改，改一次存一版，随时换回哪一版或者默认。
  const stepOf = (raw: string): PromptStepId => {
    const step = PROMPT_STEPS.find((p) => p.id === raw);
    if (!step) throw new RequestError("没有这一步。");
    return step.id;
  };
  on("POST", "/api/prompt-steps/:id/versions", ({ params, body }) => {
    const stepId = stepOf(params.id!);
    const said = typeof asObject(body).text === "string" ? (asObject(body).text as string).replace(/\r/g, "").trim() : "";
    if (said.length < 10) throw new RequestError("说明写具体一点，至少 10 个字。");
    if (said.length > 4000) throw new RequestError("说明太长了，4000 字以内。");
    const s = store.data.settings;
    const own = s.prompts?.[stepId] ?? { versions: [], use: -1 };
    // 最多留 10 版，挤掉最旧的；正在用的那一版跟着挪。
    const versions = [...own.versions, { text: said, at: new Date().toISOString() }].slice(-10);
    s.prompts = { ...s.prompts, [stepId]: { versions, use: versions.length - 1 } };
    saved();
    return s;
  });
  on("POST", "/api/prompt-steps/:id/use", ({ params, body }) => {
    const stepId = stepOf(params.id!);
    const s = store.data.settings;
    const own = s.prompts?.[stepId] ?? { versions: [], use: -1 };
    const use = asObject(body).use;
    if (typeof use !== "number" || !Number.isInteger(use) || use < -1 || use >= own.versions.length) throw new RequestError("没有这一版。");
    s.prompts = { ...s.prompts, [stepId]: { ...own, use } };
    saved();
    return s;
  });
  on("POST", "/api/prompt-steps/:id/try", async ({ params, body }) => {
    const stepId = stepOf(params.id!);
    const input = asObject(body);
    const rules = typeof input.text === "string" && input.text.trim() ? input.text : stepRules(stepId, store.data.settings.prompts?.[stepId]);
    return story.tryStep(stepId, rules, text(input.sample));
  });
  on("POST", "/api/settings/delivery-presets", ({ body }) => {
    const s = store.data.settings;
    const list = s.deliveryPresets ?? [];
    if (list.length >= 20) throw new RequestError("自定预设最多存 20 个，先删掉几个用不到的。");
    const preset = read(() => readCustomPreset(body, list.map((p) => p.label), () => randomUUID().slice(0, 8)));
    if (preset.codec === "h265" && timelines.ffmpeg.h265 === false) throw new RequestError("这台电脑上的 ffmpeg 没带 H.265 编码器（libx265），存了也导不出来。换成 H.264，或者装一个带 libx265 的 ffmpeg。");
    s.deliveryPresets = [...list, preset];
    saved();
    return s;
  });
  on("DELETE", "/api/settings/delivery-presets/:id", ({ params }) => {
    const s = store.data.settings;
    s.deliveryPresets = (s.deliveryPresets ?? []).filter((p) => p.id !== params.id);
    saved();
    return s;
  });
  on("PUT", "/api/projects/:id/brand", ({ params, body }) => {
    const project = store.data.projects.find((p) => p.id === params.id);
    if (!project) throw new RequestError("找不到这个项目。");
    project.brand = readBrand(body);
    saved();
    return project;
  });
  on("POST", "/api/productions", ({ body }) => {
    const input = asObject(body);
    const ref = typeof input.reference === "object" && input.reference !== null ? (input.reference as Record<string, unknown>) : null;
    // 分集只收“一共几集”，第几集和系列编号由程序定（下一集走 /next）。
    const episodes = typeof input.episodes === "number" && input.episodes > 1 ? { total: input.episodes } : undefined;
    return director.create({ projectId: text(input.projectId), brief: text(input.brief), seconds: Number(input.seconds), ratio: typeof input.ratio === "string" ? input.ratio : "16:9", pipeline: input.pipeline, sources: typeof input.sources === "string" ? input.sources : "", voice: typeof input.voice === "string" ? input.voice : "", reference: ref ? { id: text(ref.id), approach: text(ref.approach) } : undefined, filmType: input.filmType, look: input.look, budget: input.budget, series: episodes });
  });
  on("POST", "/api/productions/:id/next", ({ params, body }) => director.next(params.id!, text(asObject(body).brief)));
  on("POST", "/api/productions/:id/decide", ({ params, body }) => director.decide(params.id!, asObject(body)));
  on("POST", "/api/productions/:id/stop", ({ params }) => director.stop(params.id!));
  on("POST", "/api/productions/:id/resume", ({ params }) => director.resume(params.id!));
  on("DELETE", "/api/productions/:id", ({ params }) => (director.remove(params.id!), { ok: true }));
  on("POST", "/api/references", ({ body }) => {
    const input = asObject(body);
    return references.analyze({ projectId: text(input.projectId), src: text(input.src), name: typeof input.name === "string" ? input.name : "", note: typeof input.note === "string" ? input.note : "" });
  });
  on("DELETE", "/api/references/:id", ({ params }) => (references.remove(params.id!), { ok: true }));
  on("PUT", "/api/stock/:provider/key", ({ params, body }) => (stock.setKey(params.provider!, typeof asObject(body).key === "string" ? (asObject(body).key as string) : ""), stock.status()));
  on("POST", "/api/stock/search", ({ body }) => {
    const input = asObject(body);
    return stock.search({ provider: text(input.provider), query: text(input.query), orientation: typeof input.orientation === "string" ? input.orientation : "any", search: typeof input.search === "string" ? input.search : undefined, extra: Array.isArray(input.extra) ? input.extra.filter((x): x is string => typeof x === "string") : undefined });
  });
  /** 按意思找：模型把一句话改成英文搜索词和近义词。只看文字，不看画面。 */
  on("POST", "/api/stock/meaning", async ({ body }) => {
    const query = text(asObject(body).query).trim();
    if (!query) throw new RequestError("写一句要找什么画面。");
    const { models, settings, providers } = store.data;
    const model = selectModel(models, { category: "chat", mode: "text", preference: settings.preference.chat, prefer: settings.defaultModels?.chat }).chosen?.model;
    const provider = model && providers.find((x) => x.id === model.providerId);
    const apiKey = model && store.key(model.providerId);
    if (!model || !provider || !apiKey) throw new RequestError("按意思找要一个对话模型。去“设置 · 模型与接口”接一个；不接的话直接用英文词搜。");
    const reply = (await chat({ baseUrl: provider.baseUrl, apiKey }, model.name, [{ role: "user", content: meaningMessage(query) }], { timeoutMs: 60_000 })).text;
    return { ...read(() => readMeaning(extractJson(reply))), model: model.name };
  });
  on("POST", "/api/footage/own", ({ body }) => {
    const input = asObject(body);
    return stock.addOwn({ projectId: text(input.projectId), src: text(input.src), name: text(input.name).slice(0, 80) || "我的素材", recording: input.recording === true });
  });
  on("POST", "/api/footage/from-url", ({ body }) => stock.fromUrl({ projectId: text(asObject(body).projectId), url: text(asObject(body).url), allowPrivate: options.allowLocalPages === true }));
  on("POST", "/api/footage/arrange", ({ body }) => {
    const input = asObject(body);
    return stock.arrange({ projectId: text(input.projectId), ids: Array.isArray(input.ids) ? input.ids.filter((x): x is string => typeof x === "string") : [], timelineId: text(input.timelineId) || undefined, order: input.order === "picked" ? "picked" : "arc" });
  });
  /** 把参考片的音乐提出来放进素材：立体声的用左右声道相减去掉正中间的人声，单声道的就是整条声音；顺便量节拍和响度。 */
  on("POST", "/api/references/:id/music", async ({ params }) => {
    const ref = store.data.references.find((r) => r.id === params.id);
    if (!ref) throw new RequestError("找不到这次拆解。");
    if (!timelines.ffmpeg.available) throw new RequestError("要用 ffmpeg 提取声音，这台电脑上没有找到。");
    const info = await timelines.probe(ref.src);
    if (!info.hasAudio) throw new RequestError("这条参考片没有声音。");
    let url: string;
    let separated = false;
    try {
      url = (await timelines.separate(ref.src)).backing;
      separated = true;
    } catch {
      const name = `ref-audio-${randomUUID()}.m4a`;
      await timelines.run(["-hide_banner", "-loglevel", "error", "-y", "-i", tasks.mediaFile(ref.src), "-vn", "-c:a", "aac", "-b:a", "192k", join(store.mediaDir, name)]);
      if (!existsSync(join(store.mediaDir, name))) throw new RequestError("ffmpeg 没能把声音提出来。");
      url = `/media/${name}`;
    }
    const beats = await timelines.tempo(ref.src).catch(() => null);
    const loud = await timelines.measureLoudness(tasks.mediaFile(ref.src)).catch(() => null);
    // 这是别人片子里的音乐：记成原作者的，许可写明不能直接发出去。
    const footage = await stock.addOwn({ projectId: ref.projectId, src: url, name: ref.name, title: `“${ref.name}”的音乐${separated ? "（去了人声）" : ""}`, author: `参考片“${ref.name}”的原作者`, license: "从参考片里提取，版权归原作者，只能自己参考，发出去前要换掉" });
    ref.music = { footageId: footage.id, url, separated, bpm: beats && beats.confidence >= 0.15 ? beats.bpm : null, loudness: loud ? Math.round(loud.loudness * 10) / 10 : null };
    store.save();
    tasks.emit("change");
    return ref;
  });
  on("POST", "/api/stock/import", ({ body }) => stock.import({ projectId: text(asObject(body).projectId), provider: text(asObject(body).provider), id: text(asObject(body).id) }));
  on("DELETE", "/api/footage/:id", ({ params }) => (stock.remove(params.id!), { ok: true }));
  on("POST", "/api/timelines/:id/handoff", ({ params }) => handoff.write(params.id!));
  on("GET", "/api/storage", () => storage.report());
  on("POST", "/api/storage/clean", ({ body }) => storage.clean(text(asObject(body).what)));
  // 令牌只在这一个接口里给，不放进大家都拿的状态里。
  on("GET", "/api/mcp", () => mcp.status());
  on("PUT", "/api/mcp", ({ body }) => mcp.setEnabled(asObject(body).enabled === true));
  on("POST", "/api/mcp/token", () => mcp.renew());
  on("POST", "/api/exports/:id/cancel", ({ params }) => (timelines.cancelExport(params.id!), { ok: true }));
  on("DELETE", "/api/exports/:id", ({ params }) => (timelines.removeExport(params.id!), { ok: true }));

  // ---- 图片工具 ----

  /** 用一个图片工具处理一张图。图片工具页和流程里接的那一步都走这里。 */
  function imageToolTask(input: Record<string, unknown>) {
    const tool = imageTool(text(input.tool));
    if (!tool) throw new RequestError("没有这个图片工具。");
    if (tool.how === "local") throw new RequestError(`“${tool.label}”在浏览器里直接完成，不需要调模型。`);
    const blocked = imageToolBlocked(tool, store.data.models);
    if (blocked) throw new RequestError(blocked);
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
        light: typeof asObject(input.light).x === "number" && typeof asObject(input.light).y === "number" ? { x: asObject(input.light).x as number, y: asObject(input.light).y as number } : undefined,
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
  }
  on("POST", "/api/image-tools", ({ body }) => imageToolTask(asObject(body)));
  on("POST", "/api/chats/:id/stop", ({ params }) => (chats.stop(params.id!), { ok: true }));
  on("DELETE", "/api/chats/:id", ({ params }) => (chats.remove(params.id!), { ok: true }));

  on("POST", "/api/tasks/:id/approve", ({ params }) => tasks.approve(params.id!));
  on("POST", "/api/tasks/:id/cancel", ({ params }) => tasks.cancel(params.id!));
  on("POST", "/api/tasks/:id/retry", ({ params }) => tasks.retry(params.id!));
  /** 照这个任务原样再做一次（画布的历史里“重试”用）。原来在画布节点上的，新任务也回到那个节点。 */
  on("POST", "/api/tasks/:id/again", ({ params }) => {
    const task = tasks.tasks.find((t) => t.id === params.id);
    if (!task) throw new RequestError("找不到这个任务。");
    return tasks.again(task.kind, structuredClone(task.request), { projectId: task.projectId, canvasId: task.canvasId, nodeId: task.canvasId && store.data.canvases.find((c) => c.id === task.canvasId)?.nodes.some((n) => n.id === task.nodeId) ? task.nodeId : undefined });
  });

  // 让用户能看到“大模型现在知道什么”：把系统提示原样给出来。
  on("GET", "/api/context", () => ({ system: assembleSystemPrompt({ models: store.data.models, skills }) }));

  on("GET", "/api/skills/:id", ({ params }) => {
    const skill = skills.find((s) => s.id === params.id);
    if (!skill) throw new RequestError("找不到这个技能。");
    return skill;
  });

  on("POST", "/api/skills", ({ body }) => {
    const input = asObject(body);
    if (typeof input.id === "string" && input.id) {
      // 改自己的技能：名字变了 id 也会变，先删旧文件。
      const old = skills.find((k) => k.id === input.id);
      if (!old?.mine) throw new RequestError("程序自带的技能不能改。可以照着它另写一个自己的。");
      const made = makeSkill(input);
      if (made.id !== old.id) {
        if (existsSync(join(mySkillsDir, `${made.id}.md`))) throw new RequestError("已经有一个同名的技能了，换个名字。");
        rmSync(join(mySkillsDir, `${old.id}.md`), { force: true });
      }
      return saveSkill(input, true);
    }
    return saveSkill(input, false);
  });

  on("DELETE", "/api/skills/:id", ({ params }) => {
    const skill = skills.find((s) => s.id === params.id);
    if (!skill) throw new RequestError("找不到这个技能。");
    if (!skill.mine) throw new RequestError("程序自带的技能不能删。");
    rmSync(join(mySkillsDir, `${skill.id}.md`), { force: true });
    skills = loadAllSkills();
    return { ok: true };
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
    // 工程文件：导出是一个文件下载，导入是直接传上来一个文件，都不走普通接口的 JSON。
    const exporting = /^\/api\/projects\/([^/]+)\/export$/.exec(path);
    if (exporting && req.method === "GET") {
      try {
        const made = exportProject(store, decodeURIComponent(exporting[1]!));
        res.writeHead(200, { "Content-Type": "application/zip", "Content-Length": made.bytes.length, "Content-Disposition": `attachment; filename="project.smproj"; filename*=UTF-8''${encodeURIComponent(made.name)}` });
        return void res.end(made.bytes);
      } catch (error) {
        return json(res, 400, { error: error instanceof Error ? error.message : String(error) });
      }
    }
    // 导出全部作品：每个项目一个 .smproj，再装进一个 zip。哪个项目太大打不进去，就写在包里的说明里。
    if (path === "/api/export-all" && req.method === "GET") {
      const entries: Array<{ name: string; data: Uint8Array }> = [];
      const skipped: string[] = [];
      const used = new Set<string>();
      let total = 0;
      for (const project of store.data.projects) {
        try {
          const made = exportProject(store, project.id);
          total += made.bytes.length;
          if (total > EXPORT_ALL_LIMIT) {
            skipped.push(`${project.name}：加上它整个包超过 2GB 了，到项目列表里单独导出`);
            total -= made.bytes.length;
            continue;
          }
          let name = made.name;
          for (let n = 2; used.has(name); n += 1) name = made.name.replace(/\.smproj$/, ` (${n}).smproj`);
          used.add(name);
          entries.push({ name, data: made.bytes });
        } catch (error) {
          skipped.push(`${project.name}：${error instanceof Error ? error.message : String(error)}`);
        }
      }
      if (!entries.length) return json(res, 400, { error: skipped.length ? `一个项目都没打进去：${skipped.join("；")}` : "还没有项目。" });
      entries.push({ name: "说明.txt", data: new TextEncoder().encode([`导出时间：${new Date().toLocaleString("zh-CN", { hour12: false })}`, `打进来 ${entries.length} 个项目，每个是一个 .smproj，在“项目”里点“导入旧工程”一个个导回去。`, "密钥没有打进来，换电脑后要重新填。", ...(skipped.length ? ["", "没打进来的：", ...skipped] : [])].join("\n")) });
      const bytes = writeZip(entries);
      const day = new Date().toISOString().slice(0, 10);
      res.writeHead(200, { "Content-Type": "application/zip", "Content-Length": bytes.length, "Content-Disposition": `attachment; filename="all-projects-${day}.zip"; filename*=UTF-8''${encodeURIComponent(`全部作品_${day}.zip`)}` });
      return void res.end(bytes);
    }
    if (path === "/api/projects/import" && req.method === "POST") {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        size += (chunk as Buffer).length;
        if (size > BUNDLE_LIMIT) return json(res, 400, { error: "工程文件太大了，最多 1GB。" });
        chunks.push(chunk as Buffer);
      }
      try {
        const made = importProject(store, Buffer.concat(chunks));
        saved();
        return json(res, 200, made);
      } catch (error) {
        return json(res, 400, { error: error instanceof Error ? error.message : String(error) });
      }
    }
    if (path === "/mcp") {
      // 外部智能体的入口。上面已经挡掉了不是本机来的请求；这里再认令牌。
      let message: unknown = null;
      if (req.method === "POST") {
        try {
          message = await readBody(req);
        } catch {
          return json(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "发来的不是 JSON。" } });
        }
      }
      const version = req.headers["mcp-protocol-version"];
      const answer = mcp.handle(req.method ?? "", { authorization: req.headers.authorization, version: typeof version === "string" ? version : undefined }, message);
      if (answer.body === null) return void res.writeHead(answer.status).end();
      return json(res, answer.status, answer.body);
    }
    if (path === "/api/motion/render" && req.method === "POST") {
      // 请求体是一串 PNG 帧，可能很大，直接流给 ffmpeg，不走普通接口那条“先读完再解析”的路。
      try {
        const query = new URL(req.url ?? "", "http://x").searchParams;
        return json(res, 200, await timelines.renderMotion(req, Number(query.get("fps")), query.get("format") === "gif" ? "gif" : "webm"));
      } catch (error) {
        return json(res, 400, { error: error instanceof Error ? error.message : String(error) });
      }
    }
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
    if (path.startsWith("/media/")) return file(res, join(store.mediaDir, basename(path)), req.headers.range);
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
      if (size > 200_000_000) return json(res, 400, { error: "文件太大了，最多 200MB。" });
      chunks.push(chunk as Buffer);
    }
    try {
      json(res, 200, await keepMedia(Buffer.concat(chunks)));
    } catch (error) {
      json(res, 400, { error: (error as Error).message });
    }
  }

  /** 把一个文件存进本机媒体目录。不信请求头说的类型，看文件本身是什么。 */
  async function keepMedia(bytes: Buffer) {
    const info = readImageInfo(bytes);
    const media = info ? null : readMediaInfo(bytes);
    // 3D 模型（.glb）：给 3D 导演台用，最多 50MB。
    if (!info && !media && readGlb(bytes)) {
      if (bytes.length > 50_000_000) throw new RequestError("3D 模型太大了，最多 50MB。");
      const name = `up-${randomUUID()}.glb`;
      writeFileSync(join(store.mediaDir, name), bytes);
      return { url: `/media/${name}`, kind: "model", width: null, height: null, seconds: null, bytes: bytes.length };
    }
    if (!info && !media) throw new RequestError("这个文件认不出来。图片支持 PNG、JPEG、WebP；声音支持 MP3、WAV、M4A、OGG、FLAC；视频支持 MP4、MOV、WebM；3D 模型支持 .glb。");
    const name = `up-${randomUUID()}.${info ? (info.format === "jpeg" ? "jpg" : info.format) : media!.ext}`;
    writeFileSync(join(store.mediaDir, name), bytes);
    // 非 MP4 的时长文件头里读不出来，有 ffprobe 就让它读。
    const probed = media && media.seconds === null ? await timelines.probe(`/media/${name}`).catch(() => null) : null;
    return { url: `/media/${name}`, kind: info ? "image" : media!.kind, width: info?.width ?? probed?.width ?? null, height: info?.height ?? probed?.height ?? null, seconds: media?.seconds ?? probed?.seconds ?? null, bytes: bytes.length };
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

  return { server, store, tasks, chats, canvases, story, timelines, localize, director, ready };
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
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".glb": "model/gltf-binary",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".ogg": "audio/ogg",
  ".flac": "audio/flac",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

/** 发一个文件。带 Range 时只发那一段，视频和音频拖进度条靠这个。 */
function file(res: ServerResponse, path: string, range?: string): void {
  if (!existsSync(path) || !statSync(path).isFile()) return json(res, 404, { error: "找不到这个文件。" });
  const type = TYPES[extname(path)] ?? "application/octet-stream";
  const bytes = readFileSync(path);
  const match = range ? /^bytes=(\d*)-(\d*)$/.exec(range) : null;
  if (!match || (match[1] === "" && match[2] === "")) {
    res.writeHead(200, { "Content-Type": type, "Content-Length": bytes.length, "Accept-Ranges": "bytes" });
    return void res.end(bytes);
  }
  // “-500” 是最后 500 个字节；“500-” 是从第 500 个到结尾。
  const start = match[1] === "" ? Math.max(0, bytes.length - Number(match[2])) : Number(match[1]);
  const end = match[1] === "" || match[2] === "" ? bytes.length - 1 : Math.min(Number(match[2]), bytes.length - 1);
  if (start > end || start >= bytes.length) {
    res.writeHead(416, { "Content-Range": `bytes */${bytes.length}` });
    return void res.end();
  }
  res.writeHead(206, { "Content-Type": type, "Content-Length": end - start + 1, "Content-Range": `bytes ${start}-${end}/${bytes.length}`, "Accept-Ranges": "bytes" });
  res.end(bytes.subarray(start, end + 1));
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
