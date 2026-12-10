/**
 * 拆参考片：把一条片子拆成能量得出来的东西（在哪切、每个镜头多长、声音哪里响），
 * 再让模型在这些数字的基础上说“留什么、换什么、可以怎么做得不一样”。
 *
 * 切点和响度是 ffmpeg 量的，不是模型看出来的。模型只负责解读。
 */
import { StoryError } from "./story";

export interface ReferenceStats {
  shots: number;
  /** 平均一个镜头多长（秒）。 */
  average: number;
  shortest: number;
  longest: number;
  /** 前三分之一和后三分之一的平均镜头长度，用来看节奏是越来越快还是越来越慢。 */
  opening: number;
  ending: number;
  /** 声音最响的那一秒在第几秒。没有声音就是 null。 */
  loudestAt: number | null;
}

export interface Approach {
  id: string;
  title: string;
  /** 具体怎么做。 */
  how: string;
  shots: number;
  estimate: number | null;
  estimateBasis: string;
}

export interface ReferenceReport {
  summary: string;
  keep: string[];
  change: string[];
  approaches: Approach[];
}

export interface Reference {
  id: string;
  projectId: string;
  name: string;
  src: string;
  status: "working" | "done" | "failed";
  step?: string;
  seconds: number;
  width: number | null;
  height: number | null;
  /** 镜头切换的时间点（秒），不含开头。 */
  cuts: number[];
  /** 每秒的响度，0 到 1，按这条片子自己最响和最轻的地方归一。没有声音就是空的。 */
  energy: number[];
  stats?: ReferenceStats;
  /** 模型有没有真的看到画面（抽帧发给了能看图的模型）。没看到的话，它的解读只基于上面这些数字。 */
  sawFrames: boolean;
  report?: ReferenceReport;
  /** 提取出来放进素材的音乐：separated 是用左右声道相减去掉了正中间的人声；单声道的分不开，就是整条声音。 */
  music?: { footageId: string; url: string; separated: boolean; bpm: number | null; loudness: number | null };
  error?: { message: string; raw?: string };
  createdAt: string;
}

const round = (n: number, digits = 2) => Math.round(n * 10 ** digits) / 10 ** digits;

/** 从 ffmpeg showinfo 的输出里读出切点。太靠近的（半秒以内）算一个，免得闪白和快速叠化被数成好几刀。 */
export function readCuts(log: string, seconds: number): number[] {
  const out: number[] = [];
  for (const match of log.matchAll(/pts_time:([\d.]+)/g)) {
    const t = round(Number(match[1]));
    if (t > 0.3 && t < seconds - 0.3 && (out.length === 0 || t - out[out.length - 1]! >= 0.5)) out.push(t);
  }
  return out;
}

/** 从 ebur128 的输出里读出每秒的响度，归一到 0–1。全程很安静（或者没声音）就返回空。 */
export function readEnergy(log: string, seconds: number): number[] {
  const perSecond: number[][] = [];
  for (const match of log.matchAll(/t:\s*([\d.]+)\s+TARGET:.*?M:\s*(-?[\d.]+)/g)) {
    const second = Math.floor(Number(match[1]));
    const value = Number(match[2]);
    if (second < 0 || second > seconds + 1 || !Number.isFinite(value)) continue;
    (perSecond[second] ??= []).push(Math.max(-70, value));
  }
  const levels = Array.from({ length: Math.max(1, Math.round(seconds)) }, (_, i) => (perSecond[i]?.length ? perSecond[i]!.reduce((a, b) => a + b, 0) / perSecond[i]!.length : -70));
  const top = Math.max(...levels);
  if (top < -50) return [];
  // 比最响处低 30 分贝以上的都算“没声音”。
  const floor = top - 30;
  return levels.map((v) => round(Math.max(0, Math.min(1, (v - floor) / (top - floor)))));
}

export function referenceStats(cuts: number[], energy: number[], seconds: number): ReferenceStats {
  const edges = [0, ...cuts, seconds];
  const lengths = edges.slice(1).map((t, i) => t - edges[i]!);
  const mean = (list: number[]) => (list.length ? round(list.reduce((a, b) => a + b, 0) / list.length) : 0);
  const third = Math.max(1, Math.ceil(lengths.length / 3));
  const peak = energy.length ? energy.indexOf(Math.max(...energy)) : -1;
  return { shots: lengths.length, average: mean(lengths), shortest: round(Math.min(...lengths)), longest: round(Math.max(...lengths)), opening: mean(lengths.slice(0, third)), ending: mean(lengths.slice(-third)), loudestAt: peak >= 0 ? peak : null };
}

/** 抽哪几个时间点的画面给模型看：每个镜头的中间，最多 count 张，均匀挑。 */
export function sampleTimes(cuts: number[], seconds: number, count = 6): number[] {
  const edges = [0, ...cuts, seconds];
  const mids = edges.slice(1).map((t, i) => round((t + edges[i]!) / 2));
  if (mids.length <= count) return mids;
  return Array.from({ length: count }, (_, i) => mids[Math.round((i * (mids.length - 1)) / (count - 1))]!);
}

export function referenceMessage(input: { name: string; seconds: number; stats: ReferenceStats; cuts: number[]; energy: number[]; frames: number[]; note: string }): string {
  const { stats } = input;
  // 能量曲线压成一行字符，模型看得懂大概的起伏就够了。
  const curve = input.energy.map((v) => "▁▂▃▄▅▆▇█"[Math.min(7, Math.floor(v * 8))]).join("");
  return [
    `用户想参考这条片子做一条自己的：“${input.name}”，长 ${input.seconds} 秒。下面是量出来的数据，不是估计。`,
    `镜头：一共 ${stats.shots} 个，平均 ${stats.average} 秒，最短 ${stats.shortest} 秒，最长 ${stats.longest} 秒。开头三分之一平均 ${stats.opening} 秒一个，结尾三分之一平均 ${stats.ending} 秒一个。`,
    `切点（秒）：${input.cuts.slice(0, 80).join("、") || "没有检测到切换，可能是一镜到底"}`,
    input.energy.length ? `每秒的响度（从左到右是时间，越高越响）：${curve}。最响在第 ${stats.loudestAt} 秒。` : "这条片子没有声音，或者声音很小。",
    input.frames.length ? `附了 ${input.frames.length} 张画面，分别取自第 ${input.frames.join("、")} 秒。` : "你没有看到画面，只有上面这些数字。说到画面内容和风格时要明说是猜的，或者干脆不说。",
    ...(input.note ? [`用户补充：${input.note}`] : []),
    "",
    "做三件事：一，这条片子在节奏和结构上哪些做法值得留下；二，哪些地方照搬会显得像抄、应该换掉；三，给出 3 个做得不一样的做法，每个都要具体到“开头怎么做、中间怎么排、大概几个镜头”。",
    "不要建议照抄画面、台词、音乐或者人物形象——参考的是节奏和结构。",
    '只回一个 JSON：{"summary":"一两句话说这条片子的节奏特点","keep":["值得留下的做法"],"change":["应该换掉的地方"],"approaches":[{"title":"做法的名字","how":"具体怎么做","shots":镜头数}]}',
  ].join("\n");
}

export function readReferenceReport(answer: unknown, makeId: () => string): Omit<ReferenceReport, "approaches"> & { approaches: Array<Omit<Approach, "estimate" | "estimateBasis">> } {
  const o = (answer ?? {}) as Record<string, unknown>;
  const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()).map((x) => x.trim().slice(0, 240)).slice(0, 8) : []);
  const approaches = (Array.isArray(o.approaches) ? o.approaches : []).flatMap((row) => {
    const a = (row ?? {}) as Record<string, unknown>;
    const title = text(a.title, 40);
    const how = text(a.how, 500);
    return title && how ? [{ id: makeId(), title, how, shots: Math.max(2, Math.min(40, Math.round(Number(a.shots)) || 6)) }] : [];
  });
  const report = { summary: text(o.summary, 400), keep: list(o.keep), change: list(o.change), approaches: approaches.slice(0, 3) };
  if (!report.summary || report.approaches.length < 2) throw new StoryError("模型对参考片的解读不能用：要有一句总结和至少两个做法。");
  return report;
}

/** 把一次拆解和选中的做法写成一段话，交给导演模式的研究那一步。 */
export function referenceBrief(reference: Pick<Reference, "name" | "seconds" | "stats" | "report">, approach: Pick<Approach, "title" | "how">): string {
  const s = reference.stats;
  return [`参考片“${reference.name}”：${reference.seconds} 秒${s ? `，${s.shots} 个镜头，平均 ${s.average} 秒一个` : ""}。${reference.report?.summary ?? ""}`, reference.report?.keep.length ? `留下：${reference.report.keep.join("；")}` : "", reference.report?.change.length ? `换掉：${reference.report.change.join("；")}` : "", `选定的做法“${approach.title}”：${approach.how}`].filter(Boolean).join("\n");
}
