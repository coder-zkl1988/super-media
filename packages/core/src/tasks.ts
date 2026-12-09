import type { Direction } from "./types";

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
}

export interface TaskOutput {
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
}

export interface Task {
  id: string;
  kind: "image";
  /** 属于哪个项目。第 1 阶段的旧任务没有。 */
  projectId?: string;
  /** 从哪段对话里发起的。 */
  chatId?: string;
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
  outputs: TaskOutput[];
  /** 失败时的说明，raw 是模型服务返回的原文。 */
  error?: { message: string; raw?: string };
}

export const STATUS_LABEL: Record<TaskStatus, string> = {
  awaiting_approval: "等你确认",
  queued: "排队中",
  running: "生成中",
  succeeded: "已完成",
  failed: "没成功",
  cancelled: "已取消",
};
