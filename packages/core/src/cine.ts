/**
 * 视频生成和声音页的第二批：影视指导的预设、台词里的停顿和语气、按画面配乐、人声粗分、素材的许可。
 *
 * 这些都只是把用户的选择写成发给模型（或 ffmpeg）的东西。模型认不认，各家不一样，
 * 认不了的地方这里如实说出来，不假装做到了。
 */
import { StoryError, extractJson } from "./story";
import type { Direction } from "./types";

// ---- 影视指导 ----

export const DIRECTION_FIELDS: Array<{ key: keyof Direction; label: string; options: string[] }> = [
  { key: "style", label: "风格", options: ["纪实手持", "电影感", "干净商业", "胶片写实", "动画", "水墨"] },
  { key: "palette", label: "配色", options: ["冰川冷蓝加暖金", "低饱和大地色", "高对比黑白", "暖橙青绿", "粉彩", "霓虹夜色"] },
  { key: "composition", label: "构图", options: ["三分法 · 留白", "居中对称", "前景遮挡", "低机位仰拍", "俯拍", "大远景小人物"] },
  { key: "camera", label: "相机", options: ["35mm · 景深很浅", "24mm 广角", "50mm 标准", "85mm 人像", "长焦压缩", "鱼眼"] },
  { key: "rhythm", label: "节奏", options: ["长镜揭示", "快切", "慢节奏留白", "卡音乐节拍", "先慢后快"] },
];

/** “换一套”轮换的几套完整的指导。 */
export const DIRECTION_SETS: Array<{ name: string; direction: Required<Direction> }> = [
  { name: "雪山纪实", direction: { style: "纪实手持", palette: "冰川冷蓝加暖金", composition: "三分法 · 留白", camera: "35mm · 景深很浅", rhythm: "长镜揭示" } },
  { name: "商业产品", direction: { style: "干净商业", palette: "低饱和大地色", composition: "居中对称", camera: "85mm 人像", rhythm: "卡音乐节拍" } },
  { name: "都市夜景", direction: { style: "电影感", palette: "霓虹夜色", composition: "前景遮挡", camera: "24mm 广角", rhythm: "快切" } },
  { name: "怀旧胶片", direction: { style: "胶片写实", palette: "暖橙青绿", composition: "大远景小人物", camera: "50mm 标准", rhythm: "慢节奏留白" } },
  { name: "国风", direction: { style: "水墨", palette: "高对比黑白", composition: "三分法 · 留白", camera: "长焦压缩", rhythm: "先慢后快" } },
];

/** 读影视指导：五项都是可选的短字符串，空的去掉；全空就是 undefined。 */
export function readDirection(value: unknown): Direction | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) throw new Error("影视指导的格式不对。");
  const input = value as Record<string, unknown>;
  const out: Direction = {};
  for (const { key } of DIRECTION_FIELDS) {
    const v = typeof input[key] === "string" ? (input[key] as string).replace(/\s+/g, " ").trim().slice(0, 40) : "";
    if (v) out[key] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

/** 没改写提示词时，影视指导直接写在原话后面。 */
export function directionText(direction: Direction | undefined): string {
  if (!direction) return "";
  return DIRECTION_FIELDS.filter((f) => direction[f.key]).map((f) => `${f.label}：${direction[f.key]}`).join("；");
}

/** 这一次的指导：这一镜单独改的盖过项目的。 */
export function mergeDirection(project: Direction | undefined, shot: Direction | undefined): Direction | undefined {
  return readDirection({ ...project, ...shot });
}

// ---- 台词里的停顿和语气 ----

export const SPEECH_MARKS: Array<{ id: string; label: string; token: string; tag: string }> = [
  { id: "pause", label: "加停顿", token: "[停 0.5 秒]", tag: '<break time="0.5s" />' },
  { id: "laugh", label: "笑声", token: "[笑声]", tag: "[laughs]" },
  { id: "sigh", label: "叹气", token: "[叹气]", tag: "[sighs]" },
  { id: "breath", label: "呼吸", token: "[呼吸]", tag: "[breathes]" },
  { id: "cough", label: "咳嗽", token: "[咳嗽]", tag: "[coughs]" },
];

/**
 * 把稿子里的标记换成发给配音模型的写法。
 * 模型标了“认语气标记”的：停顿写成 <break time="…s" />，语气写成 [laughs] 这样的英文标记（ElevenLabs v3 一类的写法）；
 * 没标的：停顿换成省略号（多数模型会停一下，停多久不一定），语气没法表达，去掉，并说去掉了哪些。
 */
export function speechText(text: string, tags: boolean): { text: string; dropped: string[] } {
  const dropped: string[] = [];
  const out = text.replace(/\[(停\s*(\d+(?:\.\d+)?)\s*秒|笑声|叹气|呼吸|咳嗽)\]/g, (whole, inner: string, seconds?: string) => {
    if (seconds !== undefined) {
      const s = Math.min(5, Math.max(0.1, Number(seconds)));
      return tags ? `<break time="${s}s" />` : "……".repeat(Math.min(4, Math.max(1, Math.round(s / 0.5))));
    }
    const mark = SPEECH_MARKS.find((m) => m.token === whole);
    if (tags && mark) return mark.tag;
    dropped.push(inner);
    return "";
  });
  return { text: out.replace(/[ \t]{2,}/g, " ").trim(), dropped };
}

// ---- 按画面配乐 ----

export function musicBriefMessages(seconds: number, note: string): string {
  return [
    `这几张图是一段 ${Math.round(seconds)} 秒视频里均匀取的帧。给它配一段背景音乐，写成发给音乐模型的一段描述。`,
    "看画面的情绪、节奏和场景，写清楚：风格、主要乐器、情绪、速度（BPM）、有没有人声（默认没有）。",
    note ? `用户的要求：${note}` : "",
    '只回 JSON，不要别的话：{"prompt":"英文的音乐描述","bpm":90,"mood":"用一句中文说这段画面的情绪"}',
  ]
    .filter(Boolean)
    .join("\n");
}

export function readMusicBrief(reply: string): { prompt: string; bpm: number | null; mood: string } {
  const o = extractJson(reply) as Record<string, unknown>;
  const prompt = typeof o.prompt === "string" ? o.prompt.trim().slice(0, 600) : "";
  if (!prompt) throw new StoryError("模型没给出音乐描述。", reply.slice(0, 2000));
  const bpm = typeof o.bpm === "number" && o.bpm >= 30 && o.bpm <= 240 ? Math.round(o.bpm) : null;
  return { prompt: bpm && !/bpm/i.test(prompt) ? `${prompt}, ${bpm} BPM` : prompt, bpm, mood: typeof o.mood === "string" ? o.mood.trim().slice(0, 80) : "" };
}

/** 歌词：去掉两头空白，最多 3000 字。 */
export function readLyrics(value: unknown): string | undefined {
  const text = typeof value === "string" ? value.replace(/\r/g, "").trim().slice(0, 3000) : "";
  return text || undefined;
}

// ---- 人声粗分 ----

/**
 * 只用 ffmpeg 做不到真正的人声分离（那要专门的模型）。这里用的是老办法：
 * 人声一般放在左右声道正中间，左右相减就把正中间的去掉了，剩下伴奏（会变成单声道，混在中间的鼓和贝斯也会被减弱）；
 * 左右相加再只留人声的频段，得到“偏人声”的一轨（伴奏还在，只是小一点）。单声道的素材没法这么分。
 */
export const SEPARATE_FILTERS = {
  vocals: "pan=mono|c0=0.5*c0+0.5*c1,highpass=f=120,lowpass=f=7500,dynaudnorm",
  backing: "pan=mono|c0=c0-c1,dynaudnorm",
} as const;

/** 克隆前的降噪：去掉低频的嗡嗡声，压一下底噪，再把响度拉到一个常用的水平。 */
export const DENOISE_FILTER = "highpass=f=80,afftdn=nf=-25,loudnorm=I=-18:TP=-1.5:LRA=11";

/**
 * 调音高不改快慢：先按升降的半音数改采样率（音高和快慢一起变），再用 atempo 把快慢拉回来。
 * atempo 每一级只能在 0.5 到 2 之间，超出的拆成几级。
 */
export function pitchFilter(semitones: number, sampleRate: number): string {
  const n = Math.max(-12, Math.min(12, Math.round(semitones)));
  const ratio = 2 ** (n / 12);
  let tempo = 1 / ratio;
  const steps: string[] = [];
  while (tempo < 0.5) (steps.push("atempo=0.5"), (tempo /= 0.5));
  while (tempo > 2) (steps.push("atempo=2"), (tempo /= 2));
  steps.push(`atempo=${tempo.toFixed(6)}`);
  return [`asetrate=${Math.round(sampleRate * ratio)}`, `aresample=${sampleRate}`, ...steps].join(",");
}

// ---- 素材的许可 ----

/** 从知识共享许可的网址读出它叫什么、要不要署名、能不能商用。认不出的照实说认不出。 */
export function ccLicense(url: string): { label: string; credit: boolean; commercial: boolean | null } {
  const u = url.toLowerCase();
  if (/publicdomain\/zero|cc0/.test(u)) return { label: "CC0（公共领域）", credit: false, commercial: true };
  const m = /licenses\/([a-z-]+)\/(\d(?:\.\d)?)/.exec(u);
  if (m) {
    const parts = m[1]!.split("-");
    return { label: `CC ${m[1]!.toUpperCase()} ${m[2]}`, credit: parts.includes("by"), commercial: !parts.includes("nc") };
  }
  if (/sampling\+/.test(u)) return { label: "Sampling+", credit: true, commercial: null };
  if (/artlibre/.test(u)) return { label: "自由艺术许可（LAL）", credit: true, commercial: true };
  return { label: url ? "其他许可（看原页面）" : "没写许可", credit: true, commercial: null };
}
