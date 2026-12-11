import { PROTOCOLS } from "./protocols";
import type { Category, Mode, ModelRecord } from "./types";

/**
 * 按模型名猜它是哪一类。
 *
 * 用户只填 Base URL 和 Key，接口的模型列表只给名字，不说能做什么。
 * 这里的规则只是起点：猜出来的记录标成 guessed，界面上要用户确认，
 * 并且真正跑通一次之前不算“已验证”。规则故意只看很稳定的关键词，
 * 不写具体版本号，因为模型更新比代码快。
 */
const RULES: Array<[Category, RegExp]> = [
  ["other", /embed|rerank|moderation|guard/i],
  ["speech", /whisper|transcri|asr|stt/i],
  ["video", /video|seedance|kling|veo|sora|hailuo|vidu|pika|runway|ltx|cogvideo|wan[-_.]?\d|i2v|t2v/i],
  ["music", /music|suno|ace-?step|song|lyria/i],
  ["speech", /tts|speech|voice|audio-preview/i],
  ["image", /image|dall-?e|flux|sdxl|stable-?diffusion|imagen|seedream|midjourney|ideogram|recraft|z-image|kolors|t2i/i],
];

export function guessCategory(name: string): Category {
  for (const [category, pattern] of RULES) {
    if (pattern.test(name)) return category;
  }
  return "chat";
}

function isTranscriber(name: string): boolean {
  return /whisper|transcri|asr|stt/i.test(name);
}

/** 按名字猜这个模型用哪家的接口格式。猜不出来的视频模型先按 /videos 协议，音乐没有通用格式，要用户自己写。 */
export function guessProtocol(category: Category, name: string): string | undefined {
  if (category === "video") return /seedance|doubao/i.test(name) ? "ark" : /kling/i.test(name) ? "kling" : "videos";
  // 语音识别走通用的 /audio/transcriptions，不用选格式。
  if (category === "speech") return isTranscriber(name) ? undefined : "speech";
  if (category === "music") return "custom";
  return undefined;
}

const DEFAULT_MODES: Record<Category, Mode[]> = {
  chat: ["text"],
  image: ["text-to-image"],
  video: ["text-to-video"],
  speech: ["tts"],
  music: [],
  other: [],
};

/** 给一个刚发现的模型建一条默认记录。只声明最基本的用法，其余等验证或用户勾选。 */
export function draftModel(providerId: string, name: string): ModelRecord {
  const category = guessCategory(name);
  const protocol = guessProtocol(category, name);
  return {
    id: `${providerId}:${name}`,
    providerId,
    name,
    category,
    protocol,
    modes: category === "speech" && isTranscriber(name) ? ["transcribe"] : protocol && PROTOCOLS[protocol] ? PROTOCOLS[protocol].modes.filter((m) => MODES_BY_CATEGORY[category].includes(m)) : [...DEFAULT_MODES[category]],
    limits: {},
    quality: 3,
    speed: 3,
    enabled: category !== "other",
    source: "guessed",
    verify: { state: "unverified" },
  };
}

/**
 * 把新发现的模型名并进已有记录。
 * 已有的记录原样保留（用户可能改过类别、单价），只补新出现的。
 * 接口里已经没有的模型不删，标成停用，避免用户填的单价丢掉。
 */
export function mergeDiscovered(existing: ModelRecord[], providerId: string, names: string[]): ModelRecord[] {
  const seen = new Set(names);
  const mine = existing.filter((m) => m.providerId === providerId);
  const others = existing.filter((m) => m.providerId !== providerId);
  const known = new Set(mine.map((m) => m.name));
  const kept = mine.map((m) => (seen.has(m.name) ? m : { ...m, enabled: false }));
  const added = names.filter((n) => !known.has(n)).map((n) => draftModel(providerId, n));
  return [...others, ...kept, ...added];
}

export const CATEGORY_LABEL: Record<Category, string> = {
  chat: "对话",
  image: "图片",
  video: "视频",
  speech: "配音",
  music: "音乐",
  other: "用不上",
};

export const MODE_LABEL: Record<Mode, string> = {
  text: "文字对话",
  vision: "能看图",
  tools: "能调用工具",
  "text-to-image": "文生图",
  "image-to-image": "参考图生图",
  "image-edit": "图片编辑",
  "text-to-video": "文生视频",
  "first-frame": "首帧",
  "first-last-frame": "首尾帧",
  "subject-reference": "主体参考",
  keyframes: "关键帧",
  "lip-sync": "音频驱动口型",
  "multi-shot": "多镜头",
  "long-video": "超长视频",
  "video-edit": "改已有的视频",
  "video-extend": "续写视频",
  "video-cutout": "视频抠像",
  "motion-transfer": "动作迁移",
  tts: "文字转语音",
  "voice-tags": "认语气标记",
  "voice-clone": "克隆声音",
  "voice-design": "设计音色",
  transcribe: "语音识别",
  music: "生成音乐",
  sfx: "生成音效",
  upscale: "放大",
  cutout: "抠图",
  layers: "图层分离",
  vectorize: "矢量化",
  panorama: "全景",
};

export const MODES_BY_CATEGORY: Record<Category, Mode[]> = {
  chat: ["text", "vision", "tools"],
  image: ["text-to-image", "image-to-image", "image-edit", "upscale", "cutout", "layers", "vectorize", "panorama"],
  video: ["text-to-video", "first-frame", "first-last-frame", "subject-reference", "keyframes", "lip-sync", "multi-shot", "long-video", "video-edit", "video-extend", "video-cutout", "motion-transfer"],
  speech: ["tts", "voice-tags", "voice-clone", "voice-design", "transcribe"],
  music: ["music", "sfx"],
  other: [],
};
