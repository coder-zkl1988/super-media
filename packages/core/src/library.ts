import type { Brand } from "./motion";
import type { CanvasOp } from "./canvas";
import type { TimelineOp } from "./timeline";
/** 项目、资产、对话：第 2 阶段的数据。 */

export interface Project {
  id: string;
  name: string;
  note: string;
  createdAt: string;
  archived: boolean;
  /** 品牌套件：这个项目里动效块共用的颜色和字体。 */
  brand?: Brand;
}

export type AssetKind = "character" | "scene" | "prop" | "style" | "image" | "prompt" | "text" | "voice";

export const ASSET_KIND_LABEL: Record<AssetKind, string> = {
  character: "角色",
  scene: "场景",
  prop: "道具与服装",
  style: "风格",
  image: "图片",
  prompt: "提示词",
  text: "文本",
  voice: "音色",
};

/**
 * 资产是带编号的。需要保持一致的东西（角色长相、场景、风格）引用编号，
 * 生成时由程序把设定附上，不靠模型从对话里回忆。
 */
export interface Asset {
  id: string;
  /** 给人和模型看的短编号，例如 A-0007。 */
  code: string;
  /** null 表示所有项目共用。 */
  projectId: string | null;
  kind: AssetKind;
  name: string;
  /** 设定文字。生成时原样附给模型，所以要写看得见的特征。 */
  description: string;
  tags: string[];
  /** 本机媒体文件的地址。 */
  images: string[];
  rating: number;
  source?: { taskId: string; index: number };
  /** 音色资产：在哪个配音模型上、叫什么。 */
  voice?: { modelId: string; voiceId: string };
  /** 角色绑定的音色（另一个音色资产的 id，或者模型自带音色的名字）。 */
  voiceRef?: string;
  /** 角色的多视角设定图。生成时和主图一起当参考。 */
  sheet?: string;
  createdAt: string;
  /** 进了回收站的时间。 */
  deletedAt?: string;
}

/** 把引用的资产拼成一段附在提示词后面的设定。没有可用的就返回空串。 */
export function assetBrief(assets: Asset[]): string {
  const usable = assets.filter((a) => !a.deletedAt && a.description.trim());
  if (usable.length === 0) return "";
  return usable.map((a) => `${ASSET_KIND_LABEL[a.kind]}「${a.name}」(${a.code}): ${a.description.trim()}`).join("\n");
}

export type Autonomy = "ask" | "balanced" | "free";

export const AUTONOMY_LABEL: Record<Autonomy, string> = { ask: "每步都问", balanced: "平衡", free: "尽量自己做" };

export interface PlanStep {
  title: string;
  status: "pending" | "in_progress" | "completed";
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: string;
}

/** 助手想对画布做的一批改动。先给用户看，同意了才执行。 */
export interface CanvasProposal {
  /** 一句话说明为什么这样改。 */
  summary: string;
  /** 每个操作说成一句人话。 */
  lines: string[];
  ops: CanvasOp[] | TimelineOp[];
  /** 改的是什么。不写就是画布。 */
  target?: "canvas" | "timeline";
  /** 改完后要接着生成的图片节点。 */
  run: string[];
  status: "pending" | "applied" | "rejected" | "failed";
  /** 这份改动不是内置助手提的，是从外面连进来的智能体提的。这里是它报的名字。 */
  external?: string;
  /** 这次改动之后各节点对应的任务，界面用来显示结果。 */
  taskIds?: string[];
}

/** 对话里的一条。除了你和助手说的话，还有助手的计划、它调的工具、它看的图。 */
export type ChatItem =
  | { id: string; at: string; role: "user"; text: string }
  | { id: string; at: string; role: "assistant"; text: string; toolCalls?: ToolCall[] }
  | { id: string; at: string; role: "tool"; callId: string; name: string; args: Record<string, unknown>; result: string; taskId?: string; assetId?: string; plan?: PlanStep[]; proposal?: CanvasProposal }
  | { id: string; at: string; role: "look"; taskId: string }
  | { id: string; at: string; role: "error"; text: string; raw?: string };

export interface ChatSession {
  id: string;
  projectId: string;
  title: string;
  createdAt: string;
  items: ChatItem[];
  /** 助手正在干活。 */
  running: boolean;
  /** 这段对话是哪张画布的助手。普通的创作对话没有。 */
  canvasId?: string;
  /** 这段对话是哪条时间线的助手。 */
  timelineId?: string;
  /** 用户发上一句话时在画布上选中的节点（或时间线上选中的片段）。 */
  selected?: string[];
}

/** 解析助手交上来的计划，丢掉格式不对的步骤。 */
export function readPlan(input: unknown): PlanStep[] {
  const steps = (input as { steps?: unknown } | null)?.steps;
  if (!Array.isArray(steps)) return [];
  return steps.flatMap((step): PlanStep[] => {
    const { title, status } = (step ?? {}) as { title?: unknown; status?: unknown };
    if (typeof title !== "string" || !title.trim()) return [];
    return [{ title: title.trim(), status: status === "completed" || status === "in_progress" ? status : "pending" }];
  });
}
