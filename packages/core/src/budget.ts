import type { ModelRecord, Settings } from "./types";

export interface Estimate {
  /** null 表示估不出来：这个模型没填单价。 */
  amount: number | null;
  basis: string;
}

/** 按用户填的单价估这次要花多少。units 是张数或秒数。 */
export function estimateCost(model: ModelRecord, units: number): Estimate {
  if (!model.price) return { amount: null, basis: "这个模型没填单价，估不出花费" };
  const unitLabel = { image: "张", second: "秒", "1k-chars": "千字", "1k-tokens": "千 token" }[model.price.unit];
  const amount = Math.round(model.price.amount * units * 100) / 100;
  return { amount, basis: `¥${model.price.amount} / ${unitLabel} × ${units}` };
}

export type GateDecision =
  | { action: "run" }
  | { action: "ask"; reason: string };

/**
 * 花钱之前的闸门。
 *
 * 只有两种结果：直接跑，或者停下来等用户点批准。没有“直接拒绝”，
 * 因为钱是用户的，超不超由他说了算，我们只负责不让它在他不知情时发生。
 * 估不出花费时不拦：拦了用户也没法判断，但任务上会标明“花费未知”。
 */
export function gate(estimate: Estimate, settings: Settings, spentThisMonth: number): GateDecision {
  if (estimate.amount === null) return { action: "run" };
  if (settings.singleLimit !== null && estimate.amount > settings.singleLimit) {
    return { action: "ask", reason: `预计 ¥${estimate.amount}，超过单次上限 ¥${settings.singleLimit}` };
  }
  if (settings.monthlyBudget !== null && spentThisMonth + estimate.amount > settings.monthlyBudget) {
    const left = Math.max(0, Math.round((settings.monthlyBudget - spentThisMonth) * 100) / 100);
    return { action: "ask", reason: `预计 ¥${estimate.amount}，本月预算只剩 ¥${left}` };
  }
  return { action: "run" };
}

/** 本月已花：只算成功的任务，失败和取消的不计。 */
export function spentInMonth(tasks: Array<{ status: string; cost: number | null; finishedAt?: string; imported?: boolean }>, now: Date): number {
  const month = now.toISOString().slice(0, 7);
  let total = 0;
  for (const t of tasks) {
    // 导入旧工程带进来的任务，钱是在别处花的。
    if (t.status === "succeeded" && t.cost !== null && !t.imported && t.finishedAt?.startsWith(month)) total += t.cost;
  }
  return Math.round(total * 100) / 100;
}

/** 今天（按这台电脑的日期）花了多少。没成功、取消的不算，导入旧工程带进来的不算。 */
export function spentOnDay(tasks: Array<{ status: string; cost: number | null; finishedAt?: string; imported?: boolean }>, now: Date): number {
  const day = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  const today = day(now);
  let total = 0;
  for (const t of tasks) {
    if (t.status === "succeeded" && t.cost !== null && !t.imported && t.finishedAt && day(new Date(t.finishedAt)) === today) total += t.cost;
  }
  return Math.round(total * 100) / 100;
}
