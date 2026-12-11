import type { Preference } from "./types";
import type { Direction } from "./types";
import type { VideoModeId } from "./video";

export type TaskKind = "image" | "video" | "speech" | "music" | "voice";

export const TASK_KIND_LABEL: Record<TaskKind, string> = { image: "图片", video: "视频", speech: "配音", music: "音乐", voice: "克隆声音" };

export type TaskStatus = "awaiting_approval" | "queued" | "running" | "succeeded" | "failed" | "cancelled";

export interface ImageRequest {
  prompt: string;
  ratio: string;
  count: number;
  /** "auto" 表示让程序按偏好挑。 */
  modelId: string;
  rewrite: boolean;
  direction?: Direction;
  /** 按哪份技能来做。不填就是自由发挥。 */
  skillId?: string;
  /** 引用的资产。它们的设定会附在提示词后面。 */
  assetIds?: string[];
  /** 引用的角色这次穿哪套造型：资产编号 → 造型编号。没写的用主图。 */
  looks?: Record<string, string>;
  /** 有这一项就是改一张已有的图，而不是从头生成。 */
  edit?: ImageEdit;
  /** 画质：high 时对认这个参数的模型要高画质（见 decisions）；不写就是模型自己的默认。 */
  quality?: "standard" | "high";
  /** 随机种子。项目设了“全项目固定”时自动带上；只有收这个参数的接口会用上。null 是这次明确要随机，不跟随项目。 */
  seed?: number | null;
  /** 视频任务的参数。prompt 是画面里发生什么，count 是候选数。 */
  video?: VideoSpec;
  /** 配音任务的参数。prompt 是要念的稿子。 */
  speech?: { voice: string; speed: number; instructions?: string; pitch?: number };
  /** 音乐或音效任务的参数。prompt 是描述。 */
  music?: { seconds: number; kind: "music" | "sfx"; lyrics?: string };
  /** 克隆声音：用哪段录音。 */
  clone?: { sample: string; name: string };
  /** 设计音色：不给录音，写一句话描述想要的声音。 */
  design?: { name: string; description: string };
}

export interface VideoSpec {
  mode: VideoModeId;
  seconds: number;
  resolution: string;
  withAudio: boolean;
  /** 运镜，拼进提示词。 */
  camera?: string;
  /** 特效（子弹时间、甩镜转场……），也是拼进提示词的一句话。 */
  effect?: string;
  /** 用到的图片，都是 /media/ 下的地址。 */
  first?: string;
  last?: string;
  references?: string[];
  /** 口型用的音频。 */
  audio?: string;
  /** 改已有的视频：用哪个工具、改哪段视频、只动哪一段。有 tool 时 mode 不起作用。 */
  tool?: string;
  source?: string;
  range?: { from: number; to: number };
  /** 用户自己写的那句话。任务的提示词是程序拼好的完整指令，重新生成时要从这句原话重新拼。 */
  said?: string;
}

export interface ImageEdit {
  /** 用的哪个图片工具；"reference" 表示画布上拿上游图片当参考。 */
  tool: string;
  /** 要改的图，/media/ 下的地址。 */
  source: string;
  /** 涂抹区域（透明的地方是要改的），/media/ 下的地址。 */
  mask?: string;
  /** 跟着一起发的别的图（比如复刻妆造时的那张照片），/media/ 下的地址。 */
  extra?: string[];
}

export interface TaskOutput {
  /** 不写就是图片。 */
  kind?: "image" | "video" | "audio";
  /** 视频和音频的时长。读不出来就没有。 */
  seconds?: number;
  url: string;
  width: number | null;
  height: number | null;
  bytes: number;
  issues: string[];
}

export interface TaskDecision {
  modelId: string;
  reasons: string[];
  alternatives: Array<{ modelId: string; score: number }>;
  rejected: Array<{ modelId: string; reason: string }>;
  /** 自动挑的时候按哪种偏好挑的。用户指定模型时没有。 */
  preference?: Preference;
}

/** 排着队的任务前面还有几个在排（先来的先跑）。不在排队的返回 null。 */
export function queueAhead(tasks: Array<Pick<Task, "id" | "status" | "createdAt">>, task: Pick<Task, "id" | "status" | "createdAt">): number | null {
  if (task.status !== "queued") return null;
  return tasks.filter((t) => t.id !== task.id && t.status === "queued" && t.createdAt <= task.createdAt).length;
}

export interface Task {
  id: string;
  kind: TaskKind;
  /** 属于哪个项目。第 1 阶段的旧任务没有。 */
  projectId?: string;
  /** 从哪段对话里发起的。 */
  chatId?: string;
  /** 从哪张画布的哪个节点发起的。结果会显示在那个节点上。 */
  canvasId?: string;
  nodeId?: string;
  status: TaskStatus;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  request: ImageRequest;
  decision: TaskDecision;
  estimate: { amount: number | null; basis: string };
  /** 只有成功的任务有花费。失败和取消是 null。 */
  cost: number | null;
  /** 停在“等你确认”时的原因。 */
  gateReason?: string;
  /** 正在做哪一步，给界面显示。 */
  step?: string;
  /** 真正发给生成模型的提示词。 */
  finalPrompt?: string;
  rewriteNote?: string;
  /** 需要如实告诉用户的事，比如“上游的参考图没有用上”。 */
  notes?: string[];
  outputs: TaskOutput[];
  /** 模型服务那边的任务编号，一个候选一个。程序中途被关掉后靠它接着查，不用重新花钱。 */
  jobs?: string[];
  /** 进度，0 到 100。模型服务不给就没有。 */
  progress?: number;
  /** 多个候选里选定的那个（从 1 数）。 */
  pick?: number;
  /** 结果是一段文字时放这里（比如克隆出来的音色编号）。 */
  text?: string;
  /** 失败时的说明，raw 是模型服务返回的原文。 */
  error?: { message: string; raw?: string };
  /** 这个任务做成以后自动接着做的那一步，和接上以后那个任务的编号（或者没接上的原因）。 */
  next?: TaskNext;
  /** 从别的工程文件导进来的（“导入旧工程”）：钱是在别处花的，不算进这里的花费。 */
  imported?: boolean;
}

/**
 * 做成以后接着做的一步。现在只有一种：改好的这一帧拿去“改一帧，套用整段”。
 * source 是原视频，seconds 是它多长，at 是这一帧在第几秒，said 是用户补充的话。
 */
export interface TaskNext {
  kind: "restyle";
  source: string;
  seconds: number;
  at: number;
  said: string;
  taskId?: string;
  error?: string;
}

export const STATUS_LABEL: Record<TaskStatus, string> = {
  awaiting_approval: "等你确认",
  queued: "排队中",
  running: "生成中",
  succeeded: "已完成",
  failed: "没成功",
  cancelled: "已取消",
};
