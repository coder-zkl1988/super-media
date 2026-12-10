/** 模型能做哪一类事。other 是我们用不上的（向量、审核等）。 */
export type Category = "chat" | "image" | "video" | "speech" | "music" | "other";

/** 一个模型具体支持的用法。生成任务按这个来匹配模型，而不是按名字猜。 */
export type Mode =
  | "text"
  | "vision"
  | "tools"
  | "text-to-image"
  | "image-to-image"
  | "image-edit"
  | "text-to-video"
  | "first-frame"
  | "first-last-frame"
  | "subject-reference"
  | "keyframes"
  | "lip-sync"
  | "multi-shot"
  | "long-video"
  | "video-edit"
  | "video-extend"
  | "video-cutout"
  | "motion-transfer"
  | "tts"
  | "voice-tags"
  | "voice-clone"
  | "voice-design"
  | "transcribe"
  | "music"
  | "sfx"
  | "upscale"
  | "cutout"
  | "layers"
  | "vectorize"
  | "panorama";

export interface ModelLimits {
  /** 接口接受的尺寸，形如 "1536x1024"。空表示用通用尺寸表。 */
  sizes?: string[];
  maxCount?: number;
  maxReferenceImages?: number;
  maxSeconds?: number;
  audioTrack?: boolean;
  /** 配音模型能用的音色名。空表示用协议自带的那一组。 */
  voices?: string[];
}

export type PriceUnit = "image" | "second" | "1k-chars" | "1k-tokens";

/** 单价由用户填。我们不内置任何价格，没填就是“不知道”。 */
export interface Price {
  unit: PriceUnit;
  amount: number;
}

export type CheckResult = "ok" | "fail" | "skipped";

export interface Verification {
  state: "unverified" | "verified" | "failed";
  at?: string;
  /** 每一项检查的结果，例如 text、tools、vision、generate。 */
  checks?: Record<string, CheckResult>;
  /** 失败时模型服务返回的原始报错。 */
  detail?: string;
}

export interface ModelRecord {
  /** `${providerId}:${name}` */
  id: string;
  providerId: string;
  /** 接口里的模型名，调用时原样传过去。 */
  name: string;
  category: Category;
  modes: Mode[];
  limits: ModelLimits;
  /** 1 到 5，用户可以改。默认 3。 */
  quality: number;
  speed: number;
  price?: Price;
  enabled: boolean;
  /** guessed：按模型名猜的，等用户确认；user：用户确认或改过。 */
  source: "guessed" | "user";
  verify: Verification;
  /** 按哪家的接口格式调用。图片和对话走通用格式，不用填。 */
  protocol?: string;
  /** protocol 为 "custom" 时，用户自己写的请求格式。 */
  custom?: unknown;
}

export interface Provider {
  id: string;
  name: string;
  baseUrl: string;
  kind: "openai-compatible";
}

export type Preference = "quality" | "balanced" | "cost";

export interface Settings {
  /** 单次任务估价超过这个数，先停下来问。null 表示不限。 */
  singleLimit: number | null;
  /** 每月预算。null 表示不限。 */
  monthlyBudget: number | null;
  preference: Record<"image" | "video" | "speech" | "music" | "chat", Preference>;
  /** 生成前是否让对话模型把提示词改写成目标模型吃的格式。 */
  rewritePrompts: boolean;
  /** 助手的放手程度。 */
  autonomy: "ask" | "balanced" | "free";
  /** 导演做研究时用的搜索服务：一个返回 JSON 的地址，里面的 {q} 换成要搜的话。空着就不搜。 */
  searchUrl?: string;
}

export const DEFAULT_SETTINGS: Settings = {
  singleLimit: 5,
  monthlyBudget: 200,
  preference: { image: "quality", video: "quality", speech: "balanced", music: "balanced", chat: "balanced" },
  rewritePrompts: true,
  autonomy: "balanced",
};

export interface Skill {
  id: string;
  name: string;
  description: string;
  /** 什么时候该用它，一句话。 */
  when: string;
  body: string;
}

/** 影视指导：结构化字段，由程序拼进提示词，不靠模型自由发挥。 */
export interface Direction {
  style?: string;
  palette?: string;
  composition?: string;
  camera?: string;
  rhythm?: string;
}
