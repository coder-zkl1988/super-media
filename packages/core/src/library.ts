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
  /** 角色的几项属性，用来筛选。都是可选的。 */
  traits?: CharacterTraits;
  /** 角色的几套造型（服装）。每套有名字、一张图和一句说明。主图还是 images 里的第一张。 */
  looks?: CharacterLook[];
  createdAt: string;
  /** 进了回收站的时间。 */
  deletedAt?: string;
}

export interface CharacterTraits {
  gender?: "男" | "女" | "其他";
  age?: "儿童" | "少年" | "青年" | "中年" | "老年";
  style?: "写实" | "动画" | "国风" | "像素" | "其他";
}
export const TRAIT_OPTIONS: { [K in keyof CharacterTraits]-?: { label: string; values: Array<NonNullable<CharacterTraits[K]>> } } = {
  gender: { label: "性别", values: ["男", "女", "其他"] },
  age: { label: "年龄段", values: ["儿童", "少年", "青年", "中年", "老年"] },
  style: { label: "画风", values: ["写实", "动画", "国风", "像素", "其他"] },
};

export interface CharacterLook {
  id: string;
  name: string;
  /** 本机媒体文件的地址。 */
  image: string;
  /** 这套造型穿的是什么。引用这套造型时附给模型。 */
  note: string;
}

/** 读一份属性：只留认识的项和认识的值。 */
export function readTraits(value: unknown): CharacterTraits {
  const input = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  const out: CharacterTraits = {};
  for (const key of Object.keys(TRAIT_OPTIONS) as Array<keyof CharacterTraits>) {
    if ((TRAIT_OPTIONS[key].values as string[]).includes(input[key] as string)) (out as Record<string, string>)[key] = input[key] as string;
  }
  return out;
}

/** 按属性筛角色。没选的项不管；选了的项，角色没填就不算符合。 */
export function matchTraits(asset: Pick<Asset, "traits">, want: CharacterTraits): boolean {
  return (Object.keys(want) as Array<keyof CharacterTraits>).every((key) => !want[key] || asset.traits?.[key] === want[key]);
}

/**
 * 现成的角色设定，当起点用：选一个，改改名字和细节，就是自己的角色。
 * 只有文字，没有图：图要用你自己接的模型生成，长相才和你项目的画风一致。
 */
export const CHARACTER_PRESETS: Array<{ name: string; description: string; traits: CharacterTraits }> = [
  { name: "登山向导", description: "三十出头的男性，健硕，短发，皮肤晒得偏黑，左眉有一道浅疤，深灰冲锋衣，红色围巾，背一个旧的橙色登山包", traits: { gender: "男", age: "青年", style: "写实" } },
  { name: "咖啡店主", description: "二十七八岁的女性，齐肩黑发扎成低马尾，圆框眼镜，米色亚麻围裙套在白衬衫外面，袖子挽到小臂，手腕上一根红绳", traits: { gender: "女", age: "青年", style: "写实" } },
  { name: "退休教师", description: "六十多岁的男性，花白短发，清瘦，戴一副老花镜，藏青色开衫毛衣，浅灰衬衫，胸前口袋插着一支钢笔", traits: { gender: "男", age: "老年", style: "写实" } },
  { name: "小学生", description: "八九岁的女孩，齐刘海，两条短辫子，黄色雨衣，红色雨靴，背着一个蓝色的方形书包", traits: { gender: "女", age: "儿童", style: "动画" } },
  { name: "产品讲解员", description: "三十岁上下的女性，利落的短发，深蓝色西装外套，白色高领打底，没有首饰，站姿挺拔，表情亲切", traits: { gender: "女", age: "青年", style: "写实" } },
  { name: "侠客", description: "二十多岁的男性，长发束成高马尾，眉眼锋利，月白色交领长袍，墨色腰带，背后斜挎一把长剑，剑鞘是深青色", traits: { gender: "男", age: "青年", style: "国风" } },
  { name: "机修工", description: "四十多岁的男性，络腮胡，壮实，油渍斑斑的深蓝色连体工装，袖口卷起，左胸口袋别着一把扳手，戴一顶褪色的棒球帽", traits: { gender: "男", age: "中年", style: "写实" } },
  { name: "少年画家", description: "十五六岁的男孩，乱糟糟的卷发，脸上有几点雀斑，宽大的白色 T 恤上沾着颜料，牛仔背带裤，一只手里总拿着画笔", traits: { gender: "男", age: "少年", style: "动画" } },
];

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
  /** 用户自己在对话里点出来的生成（比如拿上一张图直接做视频），不是助手调的工具。 */
  | { id: string; at: string; role: "made"; taskId: string; text: string }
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
