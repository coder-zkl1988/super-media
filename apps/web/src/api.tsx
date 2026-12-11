import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import type { Asset, PromptSource, CanvasDoc, ChatSession, CustomAction, ProjectTemplate, Recipe, Footage, ModelRecord, Production, Reference, Script, StockProvider, Timeline, Transcript, Project, Provider, Settings, Task } from "@super-media/core";

export interface AppState {
  providers: Array<Provider & { keyHint: string }>;
  models: ModelRecord[];
  settings: Settings;
  tasks: Task[];
  spent: number;
  skills: Array<{ id: string; name: string; description: string; when: string; category: string; mine: boolean }>;
  projects: Project[];
  assets: Asset[];
  chats: ChatSession[];
  canvases: CanvasDoc[];
  scripts: Script[];
  timelines: Timeline[];
  exports: ExportRecord[];
  /** 语音识别的结果，按素材文件存。 */
  transcripts: Transcript[];
  /** 正在识别的素材文件。 */
  transcribing: string[];
  /** 正在按字幕配音的时间线和进度。 */
  /** 导演模式的每一次制作。spent 是到现在实际花的钱。 */
  productions: Array<Production & { spent: number }>;
  references: Reference[];
  /** 从免费素材站导进来的视频。 */
  footage: Footage[];
  /** 自己存的动作、做过的流程、项目模板（内置的加自己存的）。 */
  actions: CustomAction[];
  recipes: Recipe[];
  templates: ProjectTemplate[];
  promptSources: PromptSource[];
  /** 素材站的密钥填了没有（只有提示，没有密钥本身）。 */
  stock: Partial<Record<StockProvider, { hint: string }>>;
  dubbing: Array<{ timelineId: string; done: number; total: number; running: boolean; notes: string[]; error?: string }>;
  timelineUndo: string[];
  /** 时间线上用到、但本机找不到的文件。 */
  missingMedia: string[];
  /** 轻量副本：原片的地址对应一份小的。 */
  proxies: Array<{ src: string; status: "running" | "ready" | "failed"; url?: string; error?: string }>;
  /** 这台电脑上有没有 ffmpeg。没有就不能导出。 */
  ffmpeg: { available: boolean; version?: string; h265?: boolean };
  /** 正在整组执行的分镜组，形如 "画布编号:分组编号"。 */
  canvasRuns: string[];
  /** 现在可以撤销的画布。 */
  canvasUndo: string[];
  /** 现在可以撤销的剧本，和撤销的是哪一步。 */
  scriptUndo: Array<{ id: string; label: string }>;
  assistantModelId: string | null;
}

export interface Uploaded {
  url: string;
  kind?: "image" | "video" | "audio" | "model";
  width: number;
  height: number;
  seconds?: number | null;
  bytes: number;
}

/** 一次导出。和服务端 timeline.ts 里的 ExportRecord 是同一个形状。 */
export interface ExportRecord {
  id: string;
  timelineId: string;
  title: string;
  status: "queued" | "running" | "succeeded" | "failed" | "cancelled";
  batch?: string;
  preset?: string;
  filename?: string;
  progress: number;
  /** 正式开始前在干什么（比如先更新嵌套片段）。 */
  step?: string;
  width: number;
  height: number;
  fps: number;
  duration: number;
  url?: string;
  bytes?: number;
  notes: string[];
  check?: { seconds: number; width: number; height: number; hasAudio: boolean; problems: string[]; checks?: Array<{ ok: boolean; text: string }>; loudness?: number; peak?: number };
  error?: { message: string; raw?: string };
  createdAt: string;
  finishedAt?: string;
}

/** 把一张图片存到本地服务的媒体目录里。 */
export async function upload(file: Blob): Promise<Uploaded> {
  let response: Response;
  try {
    response = await fetch("/api/uploads", { method: "POST", headers: { "Content-Type": file.type || "application/octet-stream" }, body: file });
  } catch {
    throw new CallError("连不上本地服务。确认它还在运行。");
  }
  const data = (await response.json().catch(() => null)) as (Uploaded & { error?: string }) | null;
  if (!response.ok || !data) throw new CallError(data?.error ?? `上传失败（${response.status}）`);
  return data;
}

/** 接口报错。raw 是模型服务返回的原文，有就原样展示。 */
export class CallError extends Error {
  constructor(
    message: string,
    readonly raw?: string,
  ) {
    super(message);
  }
}

/**
 * 顶栏上“已自动保存”用的：现在有几个改东西的请求在路上，最后一个改东西的请求成没成。
 * 只看会改东西的请求（不是 GET 的），读数据不算。
 */
const saving = { pending: 0, failed: false, listeners: new Set<() => void>() };
function savingChanged() {
  for (const listener of saving.listeners) listener();
}
export function useSaving(): { pending: boolean; failed: boolean } {
  const [, bump] = useState(0);
  useEffect(() => {
    const listener = () => bump((n) => n + 1);
    saving.listeners.add(listener);
    return () => void saving.listeners.delete(listener);
  }, []);
  return { pending: saving.pending > 0, failed: saving.failed };
}

export async function call<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  const writes = method !== "GET";
  if (writes) (saving.pending += 1), savingChanged();
  let ok = false;
  try {
    let response: Response;
    try {
      response = await fetch(path, {
        method,
        headers: body === undefined ? undefined : { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new CallError("连不上本地服务。确认它还在运行。");
    }
    const data = (await response.json().catch(() => null)) as { error?: string; raw?: string } | null;
    // 服务端说“不行”（比如没填完、超上限）不算没存上：那是请求本身不成立，界面上会说原因。
    ok = response.status < 500;
    if (!response.ok) throw new CallError(data?.error ?? `请求失败（${response.status}）`, data?.raw);
    return data as T;
  } finally {
    if (writes) {
      saving.pending -= 1;
      saving.failed = !ok;
      savingChanged();
    }
  }
}

interface Ctx {
  state: AppState | null;
  /** 本地服务连不上时的说明。 */
  offline: string | null;
  refresh: () => Promise<void>;
  /** 现在在哪个项目里。任务、资产、对话都按它过滤。 */
  project: Project | null;
  setProject: (id: string) => void;
}

const StateContext = createContext<Ctx>({ state: null, offline: null, refresh: async () => {}, project: null, setProject: () => {} });

const PROJECT_KEY = "super-media.project";

function remembered(): string | null {
  try {
    return localStorage.getItem(PROJECT_KEY);
  } catch {
    return null;
  }
}

/**
 * 全局状态：启动时取一次，之后服务端每有变化就通过事件流通知，再重新取。
 * 任务进度、模型验证结果都靠这个更新，页面不用各自轮询。
 */
export function StateProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AppState | null>(null);
  const [offline, setOffline] = useState<string | null>(null);
  const [projectId, setProjectId] = useState<string | null>(remembered);

  const refresh = useCallback(async () => {
    try {
      setState(await call<AppState>("GET", "/api/state"));
      setOffline(null);
    } catch (error) {
      setOffline(error instanceof Error ? error.message : "连不上本地服务。");
    }
  }, []);

  useEffect(() => {
    void refresh();
    const source = new EventSource("/api/events");
    source.onmessage = () => void refresh();
    source.onerror = () => setOffline("和本地服务的连接断了，正在重连。");
    source.onopen = () => void refresh();
    return () => source.close();
  }, [refresh]);

  const open = state?.projects.filter((p) => !p.archived) ?? [];
  const project = open.find((p) => p.id === projectId) ?? open[0] ?? null;
  const setProject = useCallback((id: string) => {
    setProjectId(id);
    try {
      localStorage.setItem(PROJECT_KEY, id);
    } catch {
      // 存不了就只在这次打开期间记住。
    }
  }, []);

  return <StateContext.Provider value={{ state, offline, refresh, project, setProject }}>{children}</StateContext.Provider>;
}

export function useApp(): Ctx {
  return useContext(StateContext);
}

/** 包一层异步操作：管 loading 和报错，页面里少写重复代码。 */
export function useAction(): { busy: boolean; error: CallError | null; run: (fn: () => Promise<unknown>) => Promise<boolean>; clear: () => void } {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<CallError | null>(null);
  const run = useCallback(async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      return true;
    } catch (e) {
      setError(e instanceof CallError ? e : new CallError(e instanceof Error ? e.message : "出错了"));
      return false;
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, error, run, clear: () => setError(null) };
}
