/**
 * 导演模式：一句话走到成片。
 *
 * 一次“制作”按固定的几步走：研究 → 提案 → 脚本 → 素材 → 剪辑 → 合成。
 * 其中三处一定停下来等人：选哪个方案、脚本和镜头行不行、要花的钱认不认。
 * 每一步做了什么、谁定的、花了多少，都记在这次制作的记录里。
 *
 * 这里只放数据的形状、给模型的话和对模型回答的核对；真正按步骤往前推在服务端。
 */
import { StoryError } from "./story";

export type StageId = "research" | "proposal" | "script" | "assets" | "edit" | "compose";
export const STAGES: Array<{ id: StageId; label: string; does: string }> = [
  { id: "research", label: "研究", does: "弄清楚给谁看、讲哪几个点、有哪些讲法" },
  { id: "proposal", label: "提案", does: "给出三个不一样的方案，各带估价，等你选" },
  { id: "script", label: "脚本", does: "写旁白稿，划场，排镜头表，等你过目" },
  { id: "assets", label: "素材", does: "报价等你点头，然后出每个镜头的画面和旁白" },
  { id: "edit", label: "剪辑", does: "按镜头顺序排上时间线，旁白对上画面" },
  { id: "compose", label: "合成", does: "导出成片，读回文件核对" },
];

export interface Research {
  audience: string;
  /** 观众最想知道的几个问题。 */
  questions: string[];
  /** 值得讲的要点。 */
  points: string[];
  /** 可以切入的角度。 */
  angles: string[];
  /** 模型自己拿不准、需要人核实的地方。 */
  unsure: string[];
}

export interface Concept {
  id: string;
  title: string;
  /** 开头几秒怎么抓人。 */
  hook: string;
  /** 结构：分几段，每段讲什么。 */
  outline: string[];
  /** 画面风格，一句话。 */
  look: string;
  /** 大概几个镜头。 */
  shots: number;
  why: string;
  /** 程序算的估价（元）。null 表示有模型没填单价，算不出来。 */
  estimate: number | null;
  estimateBasis: string;
}

export interface LogEntry {
  at: string;
  stage: StageId;
  /** auto：程序自己走的一步。decision：人拍的板。cost：花的钱。problem：出了岔子。 */
  kind: "auto" | "decision" | "cost" | "problem";
  text: string;
}

export interface Production {
  id: string;
  projectId: string;
  /** 用户的那一句话。 */
  brief: string;
  /** 想要的成片长度（秒）。 */
  seconds: number;
  ratio: string;
  /** 旁白的音色。空表示不要旁白。 */
  voice: string;
  /** 从哪次“拆参考片”来的，选的是哪个做法。 */
  reference?: { id: string; approach: string };
  stage: StageId;
  /** working：程序正在干。waiting：等人拍板。done、failed、stopped 都是停了。 */
  status: "working" | "waiting" | "done" | "failed" | "stopped";
  /** 正在做的那一小步，给界面显示。 */
  step?: string;
  /** 等人定什么。 */
  waiting?: { kind: "concept" } | { kind: "script" } | { kind: "spend"; estimate: number | null; lines: string[] };
  research?: Research;
  concepts?: Concept[];
  conceptId?: string;
  scriptId?: string;
  timelineId?: string;
  exportId?: string;
  /** 每个镜头的旁白是哪个配音任务出的。重试时已经出好的不再出一遍。 */
  narration?: Record<string, string>;
  /** 这次制作里所有生成任务的编号，用来算实际花了多少。 */
  taskIds: string[];
  log: LogEntry[];
  error?: { message: string; raw?: string };
  createdAt: string;
  updatedAt: string;
}

const list = (v: unknown, max: number, each = 200): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()).map((x) => x.trim().slice(0, each)).slice(0, max) : []);
const str = (v: unknown, max = 300): string => (typeof v === "string" ? v.trim().slice(0, max) : "");

export function researchMessage(brief: string, seconds: number, reference?: string): string {
  return [
    `要做一条大约 ${seconds} 秒的视频。用户的要求是：${brief}`,
    ...(reference ? ["", "用户还给了一条参考片，下面是对它的分析和选定的做法，研究时照这个方向：", reference] : []),
    "",
    "先做前期研究。你现在不能上网查资料，所以只写你有把握的；拿不准的事实（数字、年份、谁说的）不要编，放到 unsure 里让人去核实。",
    '只回一个 JSON：{"audience":"给谁看，一句话","questions":["观众最想知道的 3 到 5 个问题"],"points":["值得讲的 4 到 8 个要点，具体，不要空话"],"angles":["至少 3 个不一样的切入角度"],"unsure":["需要人核实的地方，没有就空着"]}',
  ].join("\n");
}

export function readResearch(answer: unknown): Research {
  const o = (answer ?? {}) as Record<string, unknown>;
  const research: Research = { audience: str(o.audience), questions: list(o.questions, 6), points: list(o.points, 10), angles: list(o.angles, 6), unsure: list(o.unsure, 8) };
  if (!research.audience || research.points.length < 3 || research.angles.length < 2) throw new StoryError("研究的结果不够用：要说清楚给谁看、至少 3 个要点、至少 2 个角度。");
  return research;
}

export function proposalMessage(brief: string, seconds: number, research: Research, redo?: string): string {
  return [
    `要做一条大约 ${seconds} 秒的视频。用户的要求是：${brief}`,
    "",
    "前期研究的结论：",
    `给谁看：${research.audience}`,
    `观众想知道：${research.questions.join("；")}`,
    `要点：${research.points.join("；")}`,
    `角度：${research.angles.join("；")}`,
    ...(redo ? ["", `上一轮的方案用户不满意，他说：${redo}`] : []),
    "",
    "给出 3 个真的不一样的方案——结构、开头、风格至少有两样不同，不要同一个方案换三种说法。每个方案都要能用静态画面加旁白做出来（画面是一张张生成的图，带缓慢的推拉）。",
    `镜头数按时长来：一个镜头 3 到 6 秒，${seconds} 秒大概 ${Math.max(3, Math.round(seconds / 5))} 个上下。`,
    '只回一个 JSON：{"concepts":[{"title":"方案名，10 个字以内","hook":"开头 3 秒怎么抓人","outline":["分几段，每段一句话"],"look":"画面风格，一句话","shots":镜头数,"why":"为什么这个方案适合这个题目"}]}',
  ].join("\n");
}

/** 读方案。估价由调用的地方按镜头数另外算，不听模型报的价。 */
export function readConcepts(answer: unknown, makeId: () => string): Array<Omit<Concept, "estimate" | "estimateBasis">> {
  const rows = (answer as { concepts?: unknown } | null)?.concepts;
  const out = (Array.isArray(rows) ? rows : []).flatMap((row) => {
    const o = (row ?? {}) as Record<string, unknown>;
    const concept = { id: makeId(), title: str(o.title, 40), hook: str(o.hook), outline: list(o.outline, 8), look: str(o.look, 120), shots: Math.max(2, Math.min(40, Math.round(Number(o.shots)) || 0)), why: str(o.why) };
    return concept.title && concept.hook && concept.outline.length >= 2 && Number.isFinite(Number(o.shots)) ? [concept] : [];
  });
  if (out.length < 2) throw new StoryError("模型给的方案不够：至少要两个写完整的（名字、开头、分段、镜头数）。");
  return out.slice(0, 3);
}

export function scriptMessage(brief: string, seconds: number, research: Research, concept: Pick<Concept, "title" | "hook" | "outline" | "look" | "shots">, redo?: string): string {
  // 中文旁白大约每秒 4 个字。
  const chars = Math.round(seconds * 4);
  return [
    `要做一条大约 ${seconds} 秒的视频。用户的要求是：${brief}`,
    "",
    `选定的方案是“${concept.title}”。开头：${concept.hook}。分段：${concept.outline.join("；")}。画面风格：${concept.look}。`,
    `能用的要点：${research.points.join("；")}`,
    ...(research.unsure.length ? [`这些地方还没核实，稿子里不要写成确定的事实：${research.unsure.join("；")}`] : []),
    ...(redo ? ["", `上一稿用户不满意，他说：${redo}`] : []),
    "",
    `写成一篇可以直接拍的稿子：每一段先用一两句话写画面里看得见什么（谁、在哪、在做什么、光线和色调），再另起一行写旁白，旁白用“旁白：”开头。`,
    `一共 ${concept.shots} 段左右（一段就是一个镜头），旁白加起来 ${chars} 个字上下（按每秒 4 个字算）。段和段之间空一行。不要写镜头号、时间码、括号里的说明。`,
    '只回一个 JSON：{"title":"片名","text":"整篇稿子"}',
  ].join("\n");
}

export function readScriptText(answer: unknown): { title: string; text: string } {
  const o = (answer ?? {}) as Record<string, unknown>;
  const text = typeof o.text === "string" ? o.text.replace(/\r/g, "").trim().slice(0, 20_000) : "";
  if (text.length < 40 || !text.includes("旁白")) throw new StoryError("模型交的稿子不能用：太短，或者没有按“旁白：”的格式写。");
  return { title: str(o.title, 60) || "未命名", text };
}

/** 一个镜头的旁白：镜头表里“对白或旁白”那一栏，去掉开头的“旁白：”。 */
export function narrationOf(line: string): string {
  return line.replace(/^\s*(旁白|画外音|解说)\s*[:：]\s*/, "").trim();
}

/** 所有步骤里，这一步排第几。 */
export function stageIndex(stage: StageId): number {
  return STAGES.findIndex((s) => s.id === stage);
}
