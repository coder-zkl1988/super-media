import { mkdirSync, readFileSync, renameSync, writeFileSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { ExportRecord } from "./timeline";
import { DEFAULT_SETTINGS, type Asset, type CanvasDoc, type CustomAction, type ProjectTemplate, type PromptSource, type Recipe, type ChatSession, type Footage, type Production, type Reference, type Script, type Timeline, type Transcript, type ModelRecord, type Project, type Provider, type Settings, type Task } from "@super-media/core";

interface Data {
  providers: Provider[];
  models: ModelRecord[];
  settings: Settings;
  tasks: Task[];
  projects: Project[];
  assets: Asset[];
  chats: ChatSession[];
  canvases: CanvasDoc[];
  scripts: Script[];
  timelines: Timeline[];
  exports: ExportRecord[];
  transcripts: Transcript[];
  productions: Production[];
  references: Reference[];
  /** 从免费素材站导进来的视频，带着作者和许可。 */
  footage: Footage[];
  /** 轻量副本：大视频转的一份小的，预览时用它，导出还是用原片。 */
  proxies: Proxy[];
  /** 用户自己存的动作、做过的流程、自己存的项目模板。 */
  actions: CustomAction[];
  recipes: Recipe[];
  templates: ProjectTemplate[];
  /** 提示词库里用户自己加的来源，和上一次取到的内容（取不到时用它）。 */
  promptSources: PromptSource[];
  /** 资产编号用到几了。只增不减，删掉的编号不复用。 */
  assetSeq: number;
}

export interface Proxy {
  /** 原片的地址。 */
  src: string;
  status: "running" | "ready" | "failed";
  /** 副本的地址，做好了才有。 */
  url?: string;
  error?: string;
}

/**
 * 本机数据。两个文件：
 * - db.json：接口、模型记录、设置、任务。
 * - secrets.json：每个接口的密钥，单独放，权限收紧到只有当前用户可读。
 *
 * 密钥只在调用模型时在服务端读出来，任何接口都不把它返回给浏览器。
 */
export class Store {
  readonly dir: string;
  readonly mediaDir: string;
  data: Data;
  private secrets: Record<string, string>;

  constructor(dir: string) {
    this.dir = dir;
    this.mediaDir = join(dir, "media");
    mkdirSync(this.mediaDir, { recursive: true });
    const loaded = readJson<Partial<Data>>(join(dir, "db.json")) ?? {};
    this.data = {
      providers: loaded.providers ?? [],
      models: loaded.models ?? [],
      settings: { ...DEFAULT_SETTINGS, ...loaded.settings, preference: { ...DEFAULT_SETTINGS.preference, ...loaded.settings?.preference } },
      tasks: loaded.tasks ?? [],
      projects: loaded.projects ?? [],
      assets: loaded.assets ?? [],
      chats: loaded.chats ?? [],
      canvases: loaded.canvases ?? [],
      scripts: loaded.scripts ?? [],
      timelines: loaded.timelines ?? [],
      exports: loaded.exports ?? [],
      transcripts: loaded.transcripts ?? [],
      productions: loaded.productions ?? [],
      references: loaded.references ?? [],
      proxies: (loaded.proxies ?? []).filter((p) => p.status === "ready"),
      footage: loaded.footage ?? [],
      actions: loaded.actions ?? [],
      recipes: loaded.recipes ?? [],
      templates: loaded.templates ?? [],
      promptSources: loaded.promptSources ?? [],
      assetSeq: loaded.assetSeq ?? 0,
    };
    // 至少要有一个项目，任务、资产、对话都挂在项目下面。
    if (this.data.projects.length === 0) {
      this.data.projects.push({ id: randomUUID().slice(0, 8), name: "我的第一个项目", note: "", createdAt: new Date().toISOString(), archived: false });
    }
    this.secrets = readJson<Record<string, string>>(join(dir, "secrets.json")) ?? {};
  }

  /** 发一个新的资产编号，例如 A-0007。 */
  nextAssetCode(): string {
    this.data.assetSeq += 1;
    return `A-${String(this.data.assetSeq).padStart(4, "0")}`;
  }

  save(): void {
    writeAtomic(join(this.dir, "db.json"), JSON.stringify(this.data, null, 2));
  }

  key(providerId: string): string | undefined {
    return this.secrets[providerId];
  }

  setKey(providerId: string, key: string | null): void {
    if (key === null) delete this.secrets[providerId];
    else this.secrets[providerId] = key;
    const file = join(this.dir, "secrets.json");
    writeAtomic(file, JSON.stringify(this.secrets, null, 2));
    try {
      chmodSync(file, 0o600);
    } catch {
      // 有些文件系统不支持改权限（比如部分 Windows 盘），不影响使用。
    }
  }

  /** 给界面看的密钥提示：只露最后四位。 */
  keyHint(providerId: string): string {
    const key = this.secrets[providerId];
    if (!key) return "";
    return key.length > 8 ? `…${key.slice(-4)}` : "已保存";
  }
}

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    // 文件在但读不出来：不要悄悄当成空的再覆盖掉，那会把用户的数据抹了。
    throw new Error(`读不了 ${file}：${(error as Error).message}。请先处理这个文件再启动。`);
  }
}

/** 先写临时文件再改名，写到一半断电也不会留下半个文件。 */
function writeAtomic(file: string, content: string): void {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, content, "utf8");
  renameSync(tmp, file);
}
