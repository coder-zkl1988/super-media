import { CATEGORY_LABEL, MODE_LABEL } from "./models";
import { SPEECH_VOICES } from "./protocols";
import type { Category, Mode, ModelRecord, Preference } from "./types";

export interface SelectRequest {
  category: Category;
  mode: Mode;
  preference: Preference;
  /** 这次要出几张（或几秒），用来比较花费。 */
  units?: number;
  /** 用户在“每种活儿默认用谁”里定的模型编号。能用就用它，用不了就照常自动挑。 */
  prefer?: string;
}

export interface Candidate {
  model: ModelRecord;
  score: number;
  reasons: string[];
}

export interface Selection {
  chosen: Candidate | null;
  /** 排在后面的可用候选，给用户看“还考虑过谁”。 */
  alternatives: Candidate[];
  /** 被排除的模型和原因。 */
  rejected: Array<{ model: ModelRecord; reason: string }>;
}

const WEIGHTS: Record<Preference, { quality: number; cost: number; speed: number }> = {
  quality: { quality: 0.6, cost: 0.15, speed: 0.25 },
  balanced: { quality: 0.4, cost: 0.3, speed: 0.3 },
  cost: { quality: 0.2, cost: 0.6, speed: 0.2 },
};

/**
 * 给一次任务挑模型。
 *
 * 先排除不能用的（停用、类别不对、不支持这种用法、验证失败），
 * 再按偏好给剩下的打分。每一步的理由都留下来，任务中心会原样展示，
 * 这样用户能看到“为什么是它”，而不是一个黑盒。
 */
export function selectModel(models: ModelRecord[], req: SelectRequest): Selection {
  const rejected: Selection["rejected"] = [];
  const usable: ModelRecord[] = [];
  for (const m of models) {
    if (m.category !== req.category) continue;
    if (!m.enabled) rejected.push({ model: m, reason: "已停用" });
    else if (!m.modes.includes(req.mode)) rejected.push({ model: m, reason: `不支持${MODE_LABEL[req.mode]}` });
    else if (m.verify.state === "failed") rejected.push({ model: m, reason: "上次验证没通过" });
    else usable.push(m);
  }

  const prices = usable.map((m) => m.price?.amount).filter((p): p is number => p !== undefined);
  const maxPrice = prices.length ? Math.max(...prices) : 0;
  const w = WEIGHTS[req.preference];

  const candidates = usable
    .map((m): Candidate => {
      const reasons: string[] = [];
      const quality = clamp(m.quality) / 5;
      const speed = clamp(m.speed) / 5;
      // 没填单价时按中间值算，不奖励也不惩罚。
      const cost = m.price === undefined || maxPrice === 0 ? 0.5 : 1 - m.price.amount / (maxPrice * 1.25);
      let score = quality * w.quality + cost * w.cost + speed * w.speed;
      reasons.push(`质量 ${clamp(m.quality)}/5，速度 ${clamp(m.speed)}/5`);
      reasons.push(m.price ? `单价 ¥${m.price.amount}` : "没填单价，花费按未知算");
      if (m.verify.state === "verified") {
        score += 0.1;
        reasons.push("已验证能用");
      } else {
        reasons.push("还没验证过");
      }
      return { model: m, score: round(score), reasons };
    })
    .sort((a, b) => b.score - a.score || a.model.name.localeCompare(b.model.name));

  if (req.prefer) {
    const at = candidates.findIndex((c) => c.model.id === req.prefer);
    if (at >= 0) {
      const [picked] = candidates.splice(at, 1);
      candidates.unshift({ ...picked!, reasons: ["你在“每种活儿默认用谁”里定了它", ...picked!.reasons] });
    } else if (candidates[0]) {
      const why = rejected.find((r) => r.model.id === req.prefer)?.reason ?? (models.some((m) => m.id === req.prefer) ? "不是这一类的模型" : "已经删掉了");
      candidates[0] = { ...candidates[0], reasons: [`默认的那个这次用不了（${why}），按偏好自动挑了这个`, ...candidates[0].reasons] };
    }
  }
  const [chosen, ...alternatives] = candidates;
  return { chosen: chosen ?? null, alternatives, rejected };
}

/**
 * 给对话模型看的“现在手上有什么”。
 *
 * 每次请求现拼，不写死在提示词里：用户增删模型、验证结果变化，
 * 下一次请求就能反映出来。只列启用的模型，验证失败的明确标出来不让选。
 */
export function catalogText(models: ModelRecord[]): string {
  const order: Category[] = ["image", "video", "speech", "music", "chat"];
  const lines: string[] = [];
  for (const category of order) {
    const group = models.filter((m) => m.category === category && m.enabled);
    if (group.length === 0) {
      lines.push(`${CATEGORY_LABEL[category]}模型：没有接入。需要这类能力时，直接告诉用户还没接，不要假装能做。`);
      continue;
    }
    lines.push(`${CATEGORY_LABEL[category]}模型（${group.length} 个）：`);
    for (const m of group) {
      const parts = [m.modes.map((x) => MODE_LABEL[x]).join("、") || "用法未声明"];
      if (m.limits.sizes?.length) parts.push(`尺寸 ${m.limits.sizes.join(" / ")}`);
      if (m.limits.maxCount) parts.push(`一次最多 ${m.limits.maxCount} 张`);
      if (m.limits.maxReferenceImages) parts.push(`最多 ${m.limits.maxReferenceImages} 张参考图`);
      if (m.limits.maxSeconds) parts.push(`最长 ${m.limits.maxSeconds} 秒`);
      if (m.limits.audioTrack !== undefined) parts.push(m.limits.audioTrack ? "带音轨" : "不带音轨");
      if (m.modes.includes("tts")) parts.push(`音色 ${(m.limits.voices?.length ? m.limits.voices : m.protocol === "speech" ? SPEECH_VOICES : []).slice(0, 30).join("、") || "未知，问用户"}`);
      const state = m.verify.state === "verified" ? "已验证" : m.verify.state === "failed" ? "验证失败，不要选" : "未验证";
      lines.push(`- ${m.id}：${parts.join("；")}；${state}`);
    }
  }
  return lines.join("\n");
}

function clamp(n: number): number {
  return Math.min(5, Math.max(1, Math.round(n)));
}

function round(n: number): number {
  return Math.round(n * 1000) / 1000;
}
