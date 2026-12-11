/**
 * 时间线的数据和改动规则。
 *
 * 和画布一样：时间线是一份文档，所有改动都写成“操作”交给 applyTimelineOps，
 * 人在界面上拖一下、助手要改时间线，走的是同一条路；一批操作要么全部生效要么都不生效。
 * 锁住的轨道谁都改不了，包括助手。
 *
 * 操作的拆法参考了 FableCut 的 edit-ops。
 */
import { MOTION_BLOCKS, readBrand, readMotionParams, type MotionSpec } from "./motion";

export type TrackKind = "video" | "audio";

/** 调色。每一项都是 -1 到 1，0 是不动。 */
export interface Grade {
  exposure: number;
  contrast: number;
  saturation: number;
  /** 正的偏暖，负的偏冷。 */
  temperature: number;
  /** 正的偏品红，负的偏绿。 */
  tint: number;
  /** 分区的明暗：只提亮或压暗暗部、中间调、亮部。老数据里没有，按 0 算。 */
  shadows?: number;
  mids?: number;
  highs?: number;
  /** 色轮：暗部、中间调、亮部分别往哪个颜色偏、偏多少。 */
  wheels?: Wheels;
  /** 自己拖点的曲线：一条管亮度（三个通道一起），另外三条分别管红绿蓝。 */
  curves?: Curves;
  /** 颗粒：0 到 1，加一层会动的噪点，像胶片。 */
  grain?: number;
  /** 暗角：0 到 1，四周压暗。 */
  vignette?: number;
  /**
   * 只调一种颜色（调整层用）：只有和 color 接近的地方才吃到这个调色，range 是放多宽（0 到 1）。
   * 比如只把天空调得更蓝、只给肤色提亮。
   */
  qualify?: { color: string; range: number };
}

/** 色轮上的一点：hue 是往哪个颜色偏（度，0 红、120 绿、240 蓝），amount 是偏多少（0 到 1）。 */
export interface WheelShift {
  hue: number;
  amount: number;
}
export type Wheels = Partial<Record<"shadows" | "mids" | "highs", WheelShift>>;
export const WHEEL_KEYS: Array<"shadows" | "mids" | "highs"> = ["shadows", "mids", "highs"];
export const WHEEL_LABEL: Record<"shadows" | "mids" | "highs", string> = { shadows: "暗部", mids: "中间调", highs: "亮部" };

/** 曲线上的一个点：输入 x 的亮度变成 y（都是 0 到 1）。 */
export interface CurvePoint {
  x: number;
  y: number;
}
export type CurveChannel = "all" | "r" | "g" | "b";
export type Curves = Partial<Record<CurveChannel, CurvePoint[]>>;
export const CURVE_CHANNELS: CurveChannel[] = ["all", "r", "g", "b"];
export const CURVE_LABEL: Record<CurveChannel, string> = { all: "亮度", r: "红", g: "绿", b: "蓝" };
export const GRADE_KEYS: Array<"exposure" | "contrast" | "saturation" | "temperature" | "tint"> = ["exposure", "contrast", "saturation", "temperature", "tint"];
export const TONE_KEYS: Array<"shadows" | "mids" | "highs"> = ["shadows", "mids", "highs"];
export const GRADE_LABEL: Record<(typeof GRADE_KEYS)[number] | (typeof TONE_KEYS)[number], string> = { exposure: "曝光", contrast: "对比", saturation: "饱和", temperature: "色温", tint: "色调", shadows: "暗部", mids: "中间调", highs: "亮部" };
/**
 * 分区明暗对应的曲线：输入 0、0.25、0.5、0.75、1 这五个亮度各变成多少。没动就是 null。
 * 导出和预览用的是同一组点（导出是平滑曲线，预览是折线，中间会差一点点）。
 */
export function toneCurve(grade: Grade | undefined): number[] | null {
  const [s, m, h] = [grade?.shadows ?? 0, grade?.mids ?? 0, grade?.highs ?? 0];
  if (Math.abs(s) < 0.001 && Math.abs(m) < 0.001 && Math.abs(h) < 0.001) return null;
  const c = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 1000) / 1000;
  return [c(s * 0.12), c(0.25 + s * 0.12 + m * 0.05), c(0.5 + m * 0.15), c(0.75 + h * 0.12 + m * 0.05), c(1 + h * 0.12)];
}
export const NO_GRADE: Grade = { exposure: 0, contrast: 0, saturation: 0, temperature: 0, tint: 0 };

/**
 * 色轮的做法和常见调色软件的“提升、伽马、增益”一样，按通道算：
 * 暗部轮 out = in + lift·(1−in)（只动暗的地方），中间调轮 out = in^e^(−gamma)（两头不动、中间动），
 * 亮部轮 out = in·(1+gain)（越亮动得越多）。每个通道的 lift、gamma、gain 由色轮的方向决定：
 * 往哪个颜色偏，那个通道加、对面的通道减，三个加起来是零，所以整体亮度大致不变。
 */
const WHEEL_STRENGTH = { shadows: 0.15, mids: 0.35, highs: 0.25 };
function wheelShift(w: WheelShift | undefined, channel: 0 | 1 | 2, strength: number): number {
  return w && w.amount > 0 ? w.amount * strength * Math.cos(((w.hue - 120 * channel) * Math.PI) / 180) : 0;
}

/** 曲线上任一点的值：单调的三次插值（不会在两个点之间鼓出去），点外面的按最近的端点。 */
export function curveAt(points: CurvePoint[], x: number): number {
  const p = points;
  if (p.length === 0) return x;
  if (x <= p[0]!.x) return p[0]!.y;
  if (x >= p[p.length - 1]!.x) return p[p.length - 1]!.y;
  const d = p.slice(1).map((q, i) => (q.y - p[i]!.y) / (q.x - p[i]!.x));
  const m = p.map((_, i) => (i === 0 ? d[0]! : i === p.length - 1 ? d[i - 1]! : d[i - 1]! * d[i]! <= 0 ? 0 : (d[i - 1]! + d[i]!) / 2));
  for (let i = 0; i < d.length; i += 1) {
    if (d[i] === 0) {
      m[i] = m[i + 1] = 0;
      continue;
    }
    const a = m[i]! / d[i]!;
    const b = m[i + 1]! / d[i]!;
    const r = a * a + b * b;
    if (r > 9) {
      m[i] = (3 * a * d[i]!) / Math.sqrt(r);
      m[i + 1] = (3 * b * d[i]!) / Math.sqrt(r);
    }
  }
  let i = 0;
  while (x > p[i + 1]!.x) i += 1;
  const [a, b] = [p[i]!, p[i + 1]!];
  const h = b.x - a.x;
  const t = (x - a.x) / h;
  return (2 * t ** 3 - 3 * t ** 2 + 1) * a.y + (t ** 3 - 2 * t ** 2 + t) * h * m[i]! + (-2 * t ** 3 + 3 * t ** 2) * b.y + (t ** 3 - t ** 2) * h * m[i + 1]!;
}

/** 一条曲线是不是原样（过 (0,0) 和 (1,1) 的直线）。 */
function straight(points: CurvePoint[] | undefined): boolean {
  return !points || points.every((q) => Math.abs(q.x - q.y) < 0.002);
}

/** 色轮、分区明暗、自己拖的曲线有没有动过任何一样。 */
export function hasChannelWork(grade: Grade | undefined): boolean {
  if (!grade) return false;
  return WHEEL_KEYS.some((k) => (grade.wheels?.[k]?.amount ?? 0) > 0.001) || CURVE_CHANNELS.some((c) => !straight(grade.curves?.[c])) || toneCurve(grade) !== null;
}

/**
 * 色轮、分区明暗和曲线合起来，红绿蓝各一张 17 个点的查找表（输入 0、1/16、…、1 各变成多少）。
 * 导出时交给 ffmpeg 的 curves，预览里交给浏览器的查找表，用的是同一组数。没动过就是 null。
 */
export function gradeTables(grade: Grade | undefined): { r: number[]; g: number[]; b: number[] } | null {
  if (!grade || !hasChannelWork(grade)) return null;
  const tone = toneCurve(grade);
  const lookup5 = (v: number) => {
    if (!tone) return v;
    const p = Math.min(0.99999, Math.max(0, v)) * 4;
    const i = Math.floor(p);
    return tone[i]! + (tone[i + 1]! - tone[i]!) * (p - i);
  };
  const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
  const channel = (ch: 0 | 1 | 2): number[] =>
    Array.from({ length: 17 }, (_, i) => {
      let v = i / 16;
      const lift = wheelShift(grade.wheels?.shadows, ch, WHEEL_STRENGTH.shadows);
      const gamma = wheelShift(grade.wheels?.mids, ch, WHEEL_STRENGTH.mids);
      const gain = wheelShift(grade.wheels?.highs, ch, WHEEL_STRENGTH.highs);
      v = clamp01(v + lift * (1 - v));
      v = v <= 0 ? 0 : Math.pow(v, Math.exp(-gamma));
      v = clamp01(v * (1 + gain));
      v = clamp01(lookup5(v));
      const all = grade.curves?.all;
      if (all && !straight(all)) v = clamp01(curveAt(all, v));
      const own = grade.curves?.[(["r", "g", "b"] as const)[ch]];
      if (own && !straight(own)) v = clamp01(curveAt(own, v));
      return Math.round(v * 10000) / 10000;
    });
  return { r: channel(0), g: channel(1), b: channel(2) };
}
export const LOOKS: Array<{ id: string; label: string; grade: Grade }> = [
  { id: "soft-daylight", label: "柔和日光", grade: { exposure: 0.08, contrast: -0.15, saturation: -0.05, temperature: 0.12, tint: 0.02, highs: -0.2 } },
  { id: "cyber", label: "赛博", grade: { exposure: -0.05, contrast: 0.3, saturation: 0.35, temperature: -0.45, tint: 0.4 } },
  { id: "film", label: "电影感", grade: { exposure: -0.05, contrast: 0.25, saturation: -0.1, temperature: 0.1, tint: 0 } },
  { id: "teal-orange", label: "青橙", grade: { exposure: 0, contrast: 0.2, saturation: 0.15, temperature: 0.3, tint: -0.1 } },
  { id: "mono", label: "黑白", grade: { exposure: 0, contrast: 0.2, saturation: -1, temperature: 0, tint: 0 } },
  { id: "vintage", label: "复古", grade: { exposure: 0.05, contrast: -0.15, saturation: -0.3, temperature: 0.35, tint: 0.05 } },
  { id: "sunset", label: "日落", grade: { exposure: 0, contrast: 0.1, saturation: 0.2, temperature: 0.6, tint: 0.1 } },
  { id: "midnight", label: "午夜", grade: { exposure: -0.2, contrast: 0.15, saturation: -0.15, temperature: -0.5, tint: 0 } },
];
export function isGraded(grade: Grade | undefined): grade is Grade {
  return !!grade && (GRADE_KEYS.some((k) => Math.abs(grade[k]) > 0.001) || hasChannelWork(grade) || (grade.grain ?? 0) > 0.001 || (grade.vignette ?? 0) > 0.001);
}

/**
 * 看一眼画面，说几句人话：有没有过曝、暗部是不是压死了、整体偏什么颜色、肤色冷还是暖、整体亮还是暗。
 * data 是 RGBA 的像素（一般是缩小后的一帧）。透明的像素（画面没盖到的黑边）不算。fix 是建议怎么调（加在现在的调色上）。
 */
export function analyzeFrame(data: ArrayLike<number>, w: number, h: number): { notes: string[]; fix: Partial<Grade> } {
  const total = Math.floor(Math.min(data.length / 4, w * h));
  let n = 0;
  for (let i = 0; i < total; i += 1) if (data[i * 4 + 3]! >= 128) n += 1;
  if (!n) return { notes: ["这一刻没有画面。"], fix: {} };
  let clipped = 0;
  let crushed = 0;
  let luma = 0;
  // 中间调的偏色：只看不太亮也不太暗的像素，过曝和死黑的地方颜色不说明问题。
  let cr = 0;
  let cb = 0;
  let mid = 0;
  // 肤色：色相在 5° 到 50° 之间、饱和度适中的像素，看它的平均色相。
  let skin = 0;
  let skinHue = 0;
  for (let i = 0; i < total; i += 1) {
    if (data[i * 4 + 3]! < 128) continue;
    const r = data[i * 4]!;
    const g = data[i * 4 + 1]!;
    const b = data[i * 4 + 2]!;
    const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    luma += y;
    // 过曝看亮度：接近纯白才算。很纯的颜色（比如纯红）某个通道到顶，不算过曝。
    if (y >= 245) clipped += 1;
    if (y <= 6) crushed += 1;
    if (y > 50 && y < 205) {
      cr += r - g;
      cb += b - g;
      mid += 1;
    }
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const sat = max ? (max - min) / max : 0;
    if (max > 60 && sat > 0.15 && sat < 0.7 && r >= g && g >= b) {
      const hue = (60 * (g - b)) / Math.max(1, max - min);
      if (hue >= 5 && hue <= 50) {
        skin += 1;
        skinHue += hue;
      }
    }
  }
  const notes: string[] = [];
  const fix: Partial<Grade> = {};
  const pct = (k: number) => Math.round((k / n) * 100);
  if (clipped / n > 0.02) {
    notes.push(`有 ${pct(clipped)}% 的地方过曝了，亮部没有细节`);
    fix.highs = -0.3;
  } else notes.push("没有过曝");
  if (crushed / n > 0.08) {
    notes.push(`有 ${pct(crushed)}% 的地方暗部压死了`);
    fix.shadows = 0.25;
  } else notes.push("暗部有细节");
  const avg = luma / n;
  if (avg < 60) {
    notes.push("整体偏暗");
    fix.exposure = 0.2;
  } else if (avg > 190) {
    notes.push("整体偏亮");
    fix.exposure = -0.15;
  }
  if (mid > n * 0.05) {
    const r = cr / mid;
    const b = cb / mid;
    if (b - r > 12) {
      notes.push("整体偏蓝");
      fix.temperature = Math.min(0.5, Math.round(((b - r) / 120) * 100) / 100);
    } else if (r - b > 25) {
      notes.push("整体偏黄偏暖");
      fix.temperature = -Math.min(0.5, Math.round(((r - b) / 160) * 100) / 100);
    }
    if (-r > 10 && -b > 10) {
      notes.push("整体偏绿");
      fix.tint = 0.2;
    } else if (r > 15 && b > 15) {
      notes.push("整体偏品红");
      fix.tint = -0.2;
    }
  }
  if (skin > n * 0.02) {
    const hue = skinHue / skin;
    notes.push(hue < 14 ? "肤色有点红" : hue > 32 ? "肤色有点黄" : "肤色正常");
  }
  if (notes.length === 2 && notes[0] === "没有过曝" && notes[1] === "暗部有细节") notes.push("没看出明显的问题");
  return { notes, fix };
}

/**
 * 吸一下白色：rgb 是画面里本该是白色或灰色的那一点（0 到 255，没调过色的原片），
 * 算出色温和色调各要多少才能把它拉回中性。和预览里调色的算法用的是同一组系数，所以吸完马上看得出效果。
 */
export function whiteBalance(rgb: [number, number, number]): { temperature: number; tint: number } {
  const [r, g, b] = rgb.map((v) => v / 255) as [number, number, number];
  const c = (v: number) => Math.round(Math.max(-1, Math.min(1, v)) * 100) / 100;
  return { temperature: c((b - r) / 0.3), tint: c((g - (r + b) / 2) / 0.18) };
}

/** 一条轨的效果链，按这个顺序处理：切低频 → 降噪 → 压缩 → 音量。 */
export interface TrackFx {
  /** 切掉这个频率以下的声音（赫兹），0 是不切。 */
  highpass: number;
  /** 降噪：0 关，1 轻，2 中，3 强。 */
  denoise: 0 | 1 | 2 | 3;
  /** 压缩：把忽大忽小的人声压平。 */
  compress: boolean;
  /** 自动让路：别的轨有声音时把这条轨压低，常用在音乐轨上。 */
  duck?: boolean;
  /** 三段均衡：低频（100 赫兹上下）、中频（1000 赫兹上下）、高频（8000 赫兹上下）各加减多少分贝，−12 到 12。 */
  eq?: { low: number; mid: number; high: number };
  /** 限幅：这条轨的峰值不超过 −1 分贝，防止爆音。 */
  limit?: boolean;
  /** 混响：0 关，1 小房间，2 大厅，3 很空旷。 */
  reverb?: 0 | 1 | 2 | 3;
  /** 切掉这个频率以上的声音（赫兹），0 是不切。电话音就是切掉 3400 以上。 */
  lowpass?: number;
  /** 效果链的顺序。不写就按默认顺序。音量和限幅总在最后。 */
  order?: FxStep[];
}
/** 效果链里能排顺序的几样。 */
export type FxStep = "highpass" | "lowpass" | "denoise" | "compress" | "eq" | "reverb";
export const FX_STEPS: FxStep[] = ["highpass", "lowpass", "denoise", "compress", "eq", "reverb"];
export const FX_LABEL: Record<FxStep, string> = { highpass: "切低频", lowpass: "切高频", denoise: "降噪", compress: "压缩", eq: "均衡", reverb: "混响" };
export const REVERB_LABEL = ["关", "小房间", "大厅", "很空旷"];
/** 效果链的实际顺序：存的顺序里认得的先排，没写到的按默认顺序补在后面。 */
export function fxOrder(fx: Pick<TrackFx, "order"> | undefined): FxStep[] {
  const mine = (fx?.order ?? []).filter((s, i, all) => FX_STEPS.includes(s) && all.indexOf(s) === i);
  return [...mine, ...FX_STEPS.filter((s) => !mine.includes(s))];
}
/** 一键人声：几套常用的效果组合。 */
export const VOICE_PRESETS: Array<{ id: string; label: string; hint: string; fx: TrackFx }> = [
  { id: "clean", label: "干净人声", hint: "去掉低频嗡嗡声和底噪，压平音量，高频亮一点", fx: { highpass: 80, denoise: 2, compress: true, eq: { low: 0, mid: 1, high: 2 } } },
  { id: "podcast", label: "播客", hint: "近讲、饱满、响度稳", fx: { highpass: 80, denoise: 1, compress: true, eq: { low: 2, mid: 0, high: 2 }, limit: true } },
  { id: "radio", label: "电台", hint: "中频突出，压得很紧", fx: { highpass: 120, denoise: 1, compress: true, eq: { low: -3, mid: 4, high: -2 }, limit: true } },
  { id: "deep", label: "低沉", hint: "低频厚，高频收一点", fx: { highpass: 0, denoise: 1, compress: true, eq: { low: 4, mid: -1, high: -3 } } },
  { id: "phone", label: "电话", hint: "只留 300 到 3400 赫兹，像打电话", fx: { highpass: 300, lowpass: 3400, denoise: 0, compress: true, eq: { low: 0, mid: 4, high: 0 } } },
  { id: "cinema", label: "电影感", hint: "低频多一点，带一点房间的混响", fx: { highpass: 60, denoise: 1, compress: true, eq: { low: 2, mid: 0, high: 1 }, reverb: 1 } },
];
/** 从量出来的响度（LUFS）拉到目标要乘的音量，限在 0.05 到 4 之间（约 −26 到 +12 分贝）。 */
export function gainToTarget(measured: number, target: number): number {
  return Math.round(Math.min(4, Math.max(0.05, Math.pow(10, (target - measured) / 20))) * 1000) / 1000;
}

/** 编组：几条轨先混在一起，过一遍编组自己的效果和音量，再去总输出。比如把几条人声轨编成一组一起压缩。 */
export interface Bus {
  id: string;
  name: string;
  volume: number;
  fx?: TrackFx;
}
export const NO_FX: TrackFx = { highpass: 0, denoise: 0, compress: false };
export const LOUDNESS_TARGETS: Array<{ value: number; label: string }> = [
  { value: -14, label: "−14 短视频" },
  { value: -16, label: "−16 播客" },
  { value: -23, label: "−23 广播" },
];

export interface Track {
  id: string;
  kind: TrackKind;
  name: string;
  /** 锁住后这条轨上的片段不能改。 */
  locked: boolean;
  /** 画面轨是“隐藏”，声音轨是“静音”：导出和预览时都不算它。 */
  off: boolean;
  /** 这条轨的音量，1 是原样。老数据里没有，按 1 算。 */
  volume?: number;
  fx?: TrackFx;
  /** 送到哪个编组。不写就直接去总输出。 */
  bus?: string;
  /**
   * 跟着主轨：主轨（最下面那条画面轨）上的片段挪动、波纹删除、波纹剪的时候，这条轨上对应的片段一起挪。
   * 比如配音轨跟着主轨，重剪画面时台词不会错位。主轨自己不用设。
   */
  follow?: boolean;
}

/** adjust 是调整层：自己没有画面，它的调色作用在它下面所有的画面上，只在它占的这段时间里生效。 */
export type ClipKind = "video" | "image" | "audio" | "text" | "adjust";

/** 可以做关键帧的属性。x、y 是相对画面宽高的偏移（0 是居中，0.5 是往右或往下半个画面）；scale 1 是刚好放进画面；opacity 0 到 1。 */
/** volume 是声音的：片段里音量随时间的变化（音量线），1 是这个片段设的音量。其余是画面的。 */
export type KeyProp = "x" | "y" | "scale" | "opacity" | "mask" | "maskX" | "maskY" | "volume";
export const KEY_PROPS: KeyProp[] = ["x", "y", "scale", "opacity", "mask", "maskX", "maskY", "volume"];
export const KEY_LABEL: Record<KeyProp, string> = { x: "左右", y: "上下", scale: "缩放", opacity: "不透明度", mask: "蒙版大小", maskX: "蒙版左右", maskY: "蒙版上下", volume: "音量线" };
const KEY_DEFAULT: Record<KeyProp, number> = { x: 0, y: 0, scale: 1, opacity: 1, mask: 0.8, maskX: 0.5, maskY: 0.5, volume: 1 };
const KEY_RANGE: Record<KeyProp, [number, number]> = { x: [-2, 2], y: [-2, 2], scale: [0.05, 8], opacity: [0, 1], mask: [0.05, 1], maskX: [0, 1], maskY: [0, 1], volume: [0, 2] };

/** t 是从片段开头算起的秒数。 */
export interface Keyframe {
  t: number;
  v: number;
  /** 从这一帧到下一帧怎么变：不写是匀速；in 缓入（慢慢起步）、out 缓出（慢慢停下）、inout 两头都慢。 */
  ease?: Ease;
}
export type Ease = "in" | "out" | "inout";
export const EASES: Array<{ id: Ease | "linear"; label: string }> = [
  { id: "linear", label: "匀速" },
  { id: "in", label: "缓入" },
  { id: "out", label: "缓出" },
  { id: "inout", label: "缓入缓出" },
];
/** u 是这一段走了多少（0 到 1），返回变化走了多少。 */
export function eased(ease: Ease | undefined, u: number): number {
  if (ease === "in") return u * u;
  if (ease === "out") return 1 - (1 - u) * (1 - u);
  if (ease === "inout") return u * u * (3 - 2 * u);
  return u;
}
const readEase = (v: unknown): Ease | undefined => (v === "in" || v === "out" || v === "inout" ? v : undefined);

/** 混合模式：这个画面怎么和下面的画面叠。正常就是盖上去。 */
export type BlendMode = "normal" | "multiply" | "screen" | "overlay" | "lighten" | "darken" | "add";
export const BLEND_MODES: Array<{ id: BlendMode; label: string }> = [
  { id: "normal", label: "正常" },
  { id: "multiply", label: "正片叠底" },
  { id: "screen", label: "滤色" },
  { id: "overlay", label: "叠加" },
  { id: "lighten", label: "变亮" },
  { id: "darken", label: "变暗" },
  { id: "add", label: "相加" },
];

export type MaskShape = "none" | "ellipse" | "rect";
export type TransitionType = "none" | "dissolve" | "dip";
export const TRANSITION_LABEL: Record<TransitionType, string> = { none: "硬切", dissolve: "交叉溶解", dip: "闪黑" };

export interface Clip {
  id: string;
  trackId: string;
  kind: ClipKind;
  name: string;
  /** 素材文件，/media/ 下的地址。文字片段是界面画好的一张透明图。 */
  src: string;
  /** 在时间线上从第几秒开始。 */
  start: number;
  duration: number;
  /** 从素材的第几秒开始用。图片和文字没有这个概念。 */
  offset: number;
  /** 素材本身多长。图片和文字没有上限。 */
  sourceDuration?: number;
  /** 素材里有没有声音（视频）。 */
  hasAudio?: boolean;
  /** 音量，1 是原样。 */
  volume: number;
  /** 声音淡入淡出的秒数。 */
  fadeIn: number;
  fadeOut: number;
  /** 进入这个片段时的转场。 */
  transition: { type: TransitionType; duration: number };
  /** 每个属性一组关键帧，按时间排好。没有关键帧的属性用默认值。 */
  keys: Partial<Record<KeyProp, Keyframe[]>>;
  /**
   * 蒙版：只露出一块。size 是露出的部分占画面的比例，feather 是边缘虚化的比例。
   * x、y 是这一块的中心在画面里的位置（0 到 1，老数据没有，按 0.5 算）；做了关键帧就跟着时间动。
   */
  mask: { shape: MaskShape; size: number; feather: number; x?: number; y?: number };
  /** 播放速度，1 是原速。老数据里没有，按 1 算。片段在时间线上的长度 = 用到的素材长度 ÷ 速度。 */
  speed?: number;
  /**
   * 变速曲线：开头是 speed，结尾是 to，中间可以再加几个点（mid，at 是这一点在用到的素材里的位置，0 到 1）。
   * 点和点之间速度随素材匀着变。used 是这段一共用掉多少秒素材（变速曲线下它和时间线上的长度不再是简单的倍数关系）。
   */
  ramp?: { to: number; used: number; mid?: RampPoint[] };
  /** 抠像：把接近这个颜色的地方变透明（绿幕、蓝幕）。similarity 越大抠得越多，blend 是边缘过渡。 */
  chroma?: { color: string; similarity: number; blend: number };
  /** 这个片段的调色。调整层的调色作用在它下面的所有画面上。 */
  color?: Grade;
  /** 文字片段的内容和样式，改了以后界面会重新画那张图。 */
  text?: { content: string; size: number; color: string; position: "top" | "middle" | "bottom"; highlight?: { chars: number; color: string } };
  /** 混合模式。不写就是正常。 */
  blend?: BlendMode;
  /** 动效片段：这段视频是哪个动效块、用什么参数渲染出来的。 */
  motion?: MotionSpec;
  /** 嵌套：这段视频是把另一条时间线渲染出来得到的。revision 是渲染时那条时间线的修订号，对不上就说明那边改过了。 */
  nest?: { timelineId: string; revision: number };
}

export interface TimelineVersion {
  id: string;
  name: string;
  at: string;
  /** auto：程序在大改之前自动留的底。 */
  kind: "manual" | "auto";
  tracks: Track[];
  clips: Clip[];
}

/** 时间线上的一个标记：给自己或助手留的记号，比如“高潮”“这里换音乐”。 */
export interface Marker {
  id: string;
  t: number;
  label: string;
}

/** 一条审片意见，钉在时间线的某一秒上。 */
export interface ReviewComment {
  id: string;
  t: number;
  text: string;
  /** 处理完了。 */
  done: boolean;
  at: string;
}

export interface Timeline {
  id: string;
  projectId: string;
  title: string;
  width: number;
  height: number;
  fps: number;
  tracks: Track[];
  clips: Clip[];
  revision: number;
  /** 整条片子的调色，叠在每个片段自己的调色之上。 */
  grade?: Grade;
  /** 导出时把整体响度拉到这个数（LUFS）。不设就不动。 */
  loudness?: number | null;
  versions: TimelineVersion[];
  /** 审片意见。不算在撤销和版本里：恢复到旧版本时意见还在。 */
  comments?: ReviewComment[];
  /** 入点和出点：圈出一段时间，提走、抽掉都只动这一段。没圈就没有。 */
  range?: { in: number; out: number } | null;
  markers?: Marker[];
  buses?: Bus[];
  /** 节拍：从哪个声音片段找出来的、每分钟多少拍、第一拍在素材的第几秒。时间线上的位置是现算的，片段挪了节拍跟着挪。 */
  beats?: { clipId: string; bpm: number; first: number } | null;
  createdAt: string;
  updatedAt: string;
}

export type TimelineOp =
  | { type: "add_track"; track: Track; index?: number }
  | { type: "update_track"; id: string; patch: Partial<Pick<Track, "name" | "locked" | "off" | "volume" | "fx" | "follow">> & { bus?: string | null } }
  | { type: "add_bus"; bus: Bus }
  | { type: "update_bus"; id: string; patch: Partial<Pick<Bus, "name" | "volume" | "fx">> }
  | { type: "remove_bus"; id: string }
  | { type: "set_speed"; id: string; speed: number; to?: number; mid?: RampPoint[] }
  | { type: "set_master"; grade?: Grade; loudness?: number | null }
  | { type: "remove_track"; id: string }
  | { type: "add_clip"; clip: Clip }
  | { type: "update_clip"; id: string; patch: Partial<Pick<Clip, "name" | "volume" | "fadeIn" | "fadeOut" | "transition" | "mask" | "text" | "src" | "color" | "blend" | "offset" | "duration" | "sourceDuration" | "hasAudio">> & { chroma?: Clip["chroma"] | null } }
  | { type: "move_clip"; id: string; start: number; trackId?: string }
  | { type: "trim_clip"; id: string; edge: "start" | "end"; to: number; ripple?: boolean }
  | { type: "roll_edit"; id: string; to: number }
  | { type: "slide_clip"; id: string; start: number }
  | { type: "set_range"; range: { in: number; out: number } | null }
  | { type: "set_beats"; beats: NonNullable<Timeline["beats"]> | null }
  | { type: "remove_range"; from: number; to: number; ripple: boolean; trackIds?: string[]; newIds: string[] }
  | { type: "add_marker"; marker: Marker }
  | { type: "update_marker"; id: string; t?: number; label?: string }
  | { type: "remove_marker"; id: string }
  | { type: "slip_clip"; id: string; offset: number }
  | { type: "split_clip"; id: string; at: number; newId: string }
  | { type: "delete_clips"; ids: string[]; ripple?: boolean }
  | { type: "set_key"; id: string; prop: KeyProp; t: number; v: number | null; ease?: Ease | "linear" };

export class TimelineError extends Error {}

const MIN = 0.1;
const round = (n: number) => Math.round(n * 1000) / 1000;
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : undefined);

export function emptyTimeline(id: string, projectId: string, title: string, now: string, size = { width: 1920, height: 1080 }): Timeline {
  return {
    id,
    projectId,
    title,
    ...size,
    fps: 24,
    tracks: [
      { id: "v1", kind: "video", name: "主轨", locked: false, off: false },
      { id: "a1", kind: "audio", name: "配音", locked: false, off: false },
      { id: "a2", kind: "audio", name: "音乐", locked: false, off: false },
    ],
    clips: [],
    revision: 0,
    versions: [],
    createdAt: now,
    updatedAt: now,
  };
}

export function timelineDuration(t: Pick<Timeline, "clips">): number {
  return round(Math.max(0, ...t.clips.map((c) => c.start + c.duration)));
}

/** 一条轨上最后一个片段结束的时间。新片段默认接在它后面。 */
export function trackEnd(t: Pick<Timeline, "clips">, trackId: string): number {
  return round(Math.max(0, ...t.clips.filter((c) => c.trackId === trackId).map((c) => c.start + c.duration)));
}

/** 某个属性在片段的第 t 秒是多少。关键帧之间直线过渡，两头保持最近那一帧的值。 */
export function valueAt(clip: Pick<Clip, "keys">, prop: KeyProp, t: number): number {
  const keys = clip.keys[prop];
  if (!keys?.length) return KEY_DEFAULT[prop];
  if (t <= keys[0]!.t) return keys[0]!.v;
  for (let i = 1; i < keys.length; i += 1) {
    const a = keys[i - 1]!;
    const b = keys[i]!;
    if (t <= b.t) return a.v + (b.v - a.v) * eased(a.ease, (t - a.t) / Math.max(1e-6, b.t - a.t));
  }
  return keys[keys.length - 1]!.v;
}

function readTransition(v: unknown): Clip["transition"] | undefined {
  const o = (v ?? {}) as Record<string, unknown>;
  if (o.type !== "none" && o.type !== "dissolve" && o.type !== "dip") return undefined;
  return { type: o.type, duration: finite(o.duration) ? clamp(o.duration, 0.1, 5) : 0.5 };
}

/** 变速曲线中间的点：位置在 2% 到 98% 之间，速度在 0.25 到 4 之间，按位置排好，挨得太近的只留后一个，最多 6 个。 */
function readMid(list: unknown[]): RampPoint[] {
  if (list.length > 6) throw new TimelineError("变速曲线中间最多 6 个点。");
  const pts = list.map((p, i) => {
    const o = (p ?? {}) as Record<string, unknown>;
    if (!finite(o.at) || o.at <= 0 || o.at >= 1) throw new TimelineError(`变速曲线中间第 ${i + 1} 个点的位置 at 要在 0 到 1 之间（不含头尾）。`);
    if (!finite(o.speed) || o.speed < 0.25 || o.speed > 4) throw new TimelineError(`变速曲线中间第 ${i + 1} 个点的速度要在 0.25 到 4 之间。`);
    return { at: Math.round(clamp(o.at, 0.02, 0.98) * 1000) / 1000, speed: Math.round(o.speed * 100) / 100 };
  });
  pts.sort((a, b) => a.at - b.at);
  return pts.filter((p, i) => i === pts.length - 1 || pts[i + 1]!.at - p.at >= 0.02);
}

function readMask(v: unknown): Clip["mask"] | undefined {
  const o = (v ?? {}) as Record<string, unknown>;
  if (o.shape !== "none" && o.shape !== "ellipse" && o.shape !== "rect") return undefined;
  const out: Clip["mask"] = { shape: o.shape, size: finite(o.size) ? clamp(o.size, 0.05, 1) : 0.8, feather: finite(o.feather) ? clamp(o.feather, 0, 0.5) : 0.05 };
  // 中心不在正中才存下来，老数据和不挪的蒙版保持原样。
  if (finite(o.x) && Math.abs(o.x - 0.5) > 1e-6) out.x = round(clamp(o.x, 0, 1));
  if (finite(o.y) && Math.abs(o.y - 0.5) > 1e-6) out.y = round(clamp(o.y, 0, 1));
  return out;
}

function readMotion(v: unknown): MotionSpec | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const o = v as Record<string, unknown>;
  if (typeof o.block !== "string" || !MOTION_BLOCKS.some((b) => b.id === o.block)) return undefined;
  return { block: o.block, params: readMotionParams(o.block, o.params), brand: readBrand(o.brand) };
}

/** 卡拉 OK 字幕：前 chars 个字用另一个颜色。 */
function readHighlight(v: unknown): { chars: number; color: string } | undefined {
  const o = (v ?? {}) as Record<string, unknown>;
  if (!finite(o.chars) || o.chars < 0) return undefined;
  return { chars: Math.round(clamp(o.chars, 0, 500)), color: typeof o.color === "string" && /^#[0-9a-f]{6}$/i.test(o.color) ? o.color : "#ffd84d" };
}
const readBlend = (v: unknown): BlendMode | undefined => (BLEND_MODES.some((b) => b.id === v) ? (v as BlendMode) : undefined);

function readText(v: unknown): Clip["text"] | undefined {
  const o = (v ?? {}) as Record<string, unknown>;
  if (typeof o.content !== "string") return undefined;
  return {
    content: o.content.slice(0, 500),
    size: finite(o.size) ? clamp(o.size, 12, 300) : 64,
    color: typeof o.color === "string" && /^#[0-9a-f]{6}$/i.test(o.color) ? o.color : "#ffffff",
    position: o.position === "top" || o.position === "middle" ? o.position : "bottom",
    ...(readHighlight(o.highlight) ? { highlight: readHighlight(o.highlight) } : {}),
  };
}

function readGrade(v: unknown): Grade | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const o = v as Record<string, unknown>;
  const grade = { ...NO_GRADE };
  for (const key of GRADE_KEYS) if (finite(o[key])) grade[key] = clamp(o[key] as number, -1, 1);
  for (const key of TONE_KEYS) if (finite(o[key]) && o[key] !== 0) grade[key] = clamp(o[key] as number, -1, 1);
  const wheels = readWheels(o.wheels);
  if (wheels) grade.wheels = wheels;
  const curves = readCurves(o.curves);
  if (curves) grade.curves = curves;
  if (finite(o.grain) && o.grain > 0.001) grade.grain = Math.round(clamp(o.grain, 0, 1) * 100) / 100;
  if (finite(o.vignette) && o.vignette > 0.001) grade.vignette = Math.round(clamp(o.vignette, 0, 1) * 100) / 100;
  const q = (o.qualify ?? null) as Record<string, unknown> | null;
  if (q && typeof q.color === "string" && /^#[0-9a-f]{6}$/i.test(q.color)) grade.qualify = { color: q.color.toLowerCase(), range: finite(q.range) ? Math.round(clamp(q.range, 0.02, 1) * 100) / 100 : 0.25 };
  return grade;
}

/** 色轮：方向取 0 到 360 度，量取 0 到 1。没偏的轮子不存。 */
function readWheels(v: unknown): Wheels | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const o = v as Record<string, unknown>;
  const out: Wheels = {};
  for (const key of WHEEL_KEYS) {
    const w = (o[key] ?? {}) as Record<string, unknown>;
    if (!finite(w.hue) || !finite(w.amount) || w.amount <= 0.001) continue;
    out[key] = { hue: Math.round((((w.hue % 360) + 360) % 360) * 10) / 10, amount: Math.round(clamp(w.amount, 0, 1) * 1000) / 1000 };
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * 曲线：每条 2 到 12 个点，x、y 都在 0 到 1。按 x 排好，x 挨得太近（不到 0.02）的只留后一个；
 * 两头没有点的补上 (0,0)、(1,1)。原样的直线不存。
 */
function readCurves(v: unknown): Curves | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const o = v as Record<string, unknown>;
  const out: Curves = {};
  for (const ch of CURVE_CHANNELS) {
    const list = o[ch];
    if (!Array.isArray(list)) continue;
    if (list.length > 12) throw new TimelineError("一条曲线最多 12 个点。");
    const pts = list.flatMap((p: { x?: unknown; y?: unknown }) => (finite(p?.x) && finite(p?.y) ? [{ x: Math.round(clamp(p.x, 0, 1) * 1000) / 1000, y: Math.round(clamp(p.y, 0, 1) * 1000) / 1000 }] : []));
    pts.sort((a, b) => a.x - b.x);
    const kept = pts.filter((p, i) => i === pts.length - 1 || pts[i + 1]!.x - p.x >= 0.02);
    if (!kept.length || kept[0]!.x > 0.02) kept.unshift({ x: 0, y: 0 });
    if (kept[kept.length - 1]!.x < 0.98) kept.push({ x: 1, y: 1 });
    if (!straight(kept)) out[ch] = kept;
  }
  return Object.keys(out).length ? out : undefined;
}

function readEq(v: unknown): TrackFx["eq"] | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const o = v as Record<string, unknown>;
  const band = (x: unknown) => (finite(x) ? clamp(Math.round(x * 2) / 2, -12, 12) : 0);
  const eq = { low: band(o.low), mid: band(o.mid), high: band(o.high) };
  return eq.low || eq.mid || eq.high ? eq : undefined;
}

function readFx(v: unknown): TrackFx | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const o = v as Record<string, unknown>;
  const reverb = ([1, 2, 3] as const).find((n) => n === o.reverb);
  const lowpass = finite(o.lowpass) && o.lowpass > 0 ? clamp(Math.round(o.lowpass), 1000, 16000) : 0;
  const order = Array.isArray(o.order) ? o.order.filter((s): s is FxStep => FX_STEPS.includes(s as FxStep)).filter((s, i, all) => all.indexOf(s) === i) : [];
  return {
    highpass: finite(o.highpass) ? clamp(Math.round(o.highpass), 0, 400) : 0,
    denoise: ([0, 1, 2, 3] as const).find((n) => n === o.denoise) ?? 0,
    compress: o.compress === true,
    ...(o.duck === true ? { duck: true } : {}),
    ...(readEq(o.eq) ? { eq: readEq(o.eq) } : {}),
    ...(o.limit === true ? { limit: true } : {}),
    ...(reverb ? { reverb } : {}),
    ...(lowpass ? { lowpass } : {}),
    ...(order.length ? { order } : {}),
  };
}

/** 片段的播放速度。 */
export function speedOf(clip: Pick<Clip, "speed">): number {
  return clip.speed && clip.speed > 0 ? clip.speed : 1;
}

/** 变速曲线中间的一个点：在用到的素材的什么位置（0 到 1），那一刻的速度。 */
export interface RampPoint {
  at: number;
  speed: number;
}

type Timed = Pick<Clip, "speed" | "ramp" | "duration">;
/** 这个片段一共用掉多少秒素材。 */
export function sourceUsed(clip: Timed): number {
  return clip.ramp ? clip.ramp.used : clip.duration * speedOf(clip);
}

/** 变速曲线上的每个点：素材的第几秒（u），那一刻的速度（s）。没有曲线就是头尾两个一样快的点。 */
export function rampPoints(clip: Timed): Array<{ u: number; s: number }> {
  const a = speedOf(clip);
  if (!clip.ramp) return [{ u: 0, s: a }, { u: clip.duration * a, s: a }];
  const used = clip.ramp.used;
  return [{ u: 0, s: a }, ...(clip.ramp.mid ?? []).map((p) => ({ u: p.at * used, s: p.speed })), { u: used, s: clip.ramp.to }];
}

/** 一段素材长 L，速度从 a 匀着变到 b，在时间线上占多长。 */
function stretch(L: number, a: number, b: number): number {
  return Math.abs(b - a) < 1e-9 ? L / a : (L / (b - a)) * Math.log(b / a);
}

/** 变速曲线下，用掉 used 秒素材、速度从 a 经过中间几个点变到 b，在时间线上占多长。 */
export function rampDuration(used: number, a: number, b: number, mid: RampPoint[] = []): number {
  const pts = [{ u: 0, s: a }, ...mid.map((p) => ({ u: p.at * used, s: p.speed })), { u: used, s: b }];
  let total = 0;
  for (let i = 1; i < pts.length; i += 1) total += stretch(pts[i]!.u - pts[i - 1]!.u, pts[i - 1]!.s, pts[i]!.s);
  return total;
}

/** 一段里走了 t 秒，在素材上走了多远。 */
function walked(L: number, a: number, b: number, t: number): number {
  if (Math.abs(b - a) < 1e-9) return t * a;
  const k = (b - a) / L;
  return (a / k) * (Math.exp(k * t) - 1);
}

/** 片段播到第 local 秒时，放到了素材的第几秒（从片段用到的那段素材的开头算）。 */
export function sourceAt(clip: Timed, local: number): number {
  if (!clip.ramp) return local * speedOf(clip);
  const pts = rampPoints(clip);
  let spent = 0;
  for (let i = 1; i < pts.length; i += 1) {
    const [p, q] = [pts[i - 1]!, pts[i]!];
    const L = q.u - p.u;
    const d = stretch(L, p.s, q.s);
    if (local <= spent + d || i === pts.length - 1) return Math.min(clip.ramp.used, p.u + Math.min(L, walked(L, p.s, q.s, Math.max(0, local - spent))));
    spent += d;
  }
  return clip.ramp.used;
}

/** 反过来：素材的第 used 秒落在片段的第几秒。 */
export function localAt(clip: Timed, used: number): number {
  if (!clip.ramp) return used / speedOf(clip);
  const pts = rampPoints(clip);
  let spent = 0;
  for (let i = 1; i < pts.length; i += 1) {
    const [p, q] = [pts[i - 1]!, pts[i]!];
    const L = q.u - p.u;
    if (used <= q.u || i === pts.length - 1) {
      const x = Math.max(0, used - p.u);
      if (Math.abs(q.s - p.s) < 1e-9) return spent + x / p.s;
      const k = (q.s - p.s) / L;
      return spent + Math.log(1 + (k * x) / p.s) / k;
    }
    spent += stretch(L, p.s, q.s);
  }
  return spent;
}

/** 放到素材第 u 秒时的速度。 */
export function speedAtSource(clip: Timed, u: number): number {
  const pts = rampPoints(clip);
  for (let i = 1; i < pts.length; i += 1) {
    const [p, q] = [pts[i - 1]!, pts[i]!];
    if (u <= q.u || i === pts.length - 1) return q.u - p.u < 1e-9 ? q.s : p.s + ((q.s - p.s) * Math.min(1, Math.max(0, (u - p.u) / (q.u - p.u))));
  }
  return speedOf(clip);
}

/** 片段播到第 local 秒那一刻的速度。 */
export function speedAt(clip: Timed, local: number): number {
  return clip.ramp ? speedAtSource(clip, sourceAt(clip, local)) : speedOf(clip);
}

/** 几种现成的变速曲线：开头、中间几个点、结尾的速度。 */
export const RAMP_PRESETS: Array<{ id: string; label: string; speed: number; to: number; mid: RampPoint[] }> = [
  { id: "speed-up", label: "越来越快", speed: 1, to: 3, mid: [] },
  { id: "slow-down", label: "越来越慢", speed: 3, to: 1, mid: [] },
  { id: "burst", label: "中间冲一下", speed: 1, to: 1, mid: [{ at: 0.35, speed: 1 }, { at: 0.5, speed: 3 }, { at: 0.65, speed: 1 }] },
  { id: "slowmo", label: "中间放慢", speed: 1, to: 1, mid: [{ at: 0.4, speed: 1 }, { at: 0.5, speed: 0.3 }, { at: 0.6, speed: 1 }] },
  { id: "ramp-in", label: "冲进来再放慢", speed: 3, to: 0.5, mid: [{ at: 0.5, speed: 1 }] },
];

/** 蒙版在片段第 t 秒的大小：做了关键帧就按关键帧，没做就是固定的那个值。 */
export function maskSizeAt(clip: Pick<Clip, "keys" | "mask">, t: number): number {
  return clip.keys.mask?.length ? valueAt(clip, "mask", t) : clip.mask.size;
}
/** 蒙版在片段第 t 秒的中心（画面里的比例位置）。 */
export function maskCenterAt(clip: Pick<Clip, "keys" | "mask">, t: number): { x: number; y: number } {
  return {
    x: clip.keys.maskX?.length ? valueAt(clip, "maskX", t) : (clip.mask.x ?? 0.5),
    y: clip.keys.maskY?.length ? valueAt(clip, "maskY", t) : (clip.mask.y ?? 0.5),
  };
}

function readChroma(v: unknown): Clip["chroma"] | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const o = v as Record<string, unknown>;
  if (typeof o.color !== "string" || !/^#[0-9a-f]{6}$/i.test(o.color)) return undefined;
  return { color: o.color.toLowerCase(), similarity: finite(o.similarity) ? clamp(o.similarity, 0.01, 0.6) : 0.15, blend: finite(o.blend) ? clamp(o.blend, 0, 0.5) : 0.08 };
}

const media = (v: unknown): string | undefined => (typeof v === "string" && /^\/media\/[^/]+$/.test(v) ? v : undefined);

/**
 * 把外面来的松散数据整理成合法的操作。缺的编号在这里补；新片段没说放哪，就接在那条轨的末尾。
 */
export function normalizeTimelineOps(timeline: Timeline, input: unknown, makeId: () => string): TimelineOp[] {
  if (!Array.isArray(input)) throw new TimelineError("操作要写成一个列表。");
  if (input.length > 200) throw new TimelineError("一次最多 200 个操作。");
  // 同一批里连着加几个片段时，后一个要接在前一个后面。
  const ends = new Map<string, number>();
  const endOf = (trackId: string) => ends.get(trackId) ?? trackEnd(timeline, trackId);

  return input.map((raw, index): TimelineOp => {
    const op = (raw ?? {}) as Record<string, unknown>;
    const fail = (why: string): never => {
      throw new TimelineError(`第 ${index + 1} 个操作不对：${why}`);
    };
    const id = () => str(op.id, 80) || fail("要写 id。");
    switch (op.type) {
      case "add_track": {
        const t = ((op.track as Record<string, unknown> | undefined) ?? op) as Record<string, unknown>;
        if (t.kind !== "video" && t.kind !== "audio") fail("轨道的 kind 只能是 video 或 audio。");
        const kind = t.kind as TrackKind;
        return { type: "add_track", track: { id: str(t.id, 80) || `${kind[0]}-${makeId()}`, kind, name: str(t.name, 40) || (kind === "video" ? "画面轨" : "声音轨"), locked: false, off: false }, index: finite(op.index) ? op.index : undefined };
      }
      case "update_track": {
        const p = ((op.patch as Record<string, unknown> | undefined) ?? op) as Record<string, unknown>;
        const patch: Extract<TimelineOp, { type: "update_track" }>["patch"] = {};
        if (typeof p.name === "string" && p.name.trim()) patch.name = p.name.trim().slice(0, 40);
        if (typeof p.locked === "boolean") patch.locked = p.locked;
        if (typeof p.off === "boolean") patch.off = p.off;
        if (typeof p.follow === "boolean") patch.follow = p.follow;
        if (finite(p.volume)) patch.volume = clamp(p.volume, 0, 4);
        const fx = readFx(p.fx);
        if (fx) patch.fx = fx;
        if (p.bus === null || p.bus === "") patch.bus = null;
        else if (typeof p.bus === "string") patch.bus = p.bus.slice(0, 80);
        return { type: "update_track", id: id(), patch };
      }
      case "add_bus": {
        const b = ((op.bus as Record<string, unknown> | undefined) ?? op) as Record<string, unknown>;
        return { type: "add_bus", bus: { id: str(b.id, 80) || `bus-${makeId()}`, name: (str(b.name, 40) ?? "").trim() || "编组", volume: finite(b.volume) ? clamp(b.volume, 0, 4) : 1, ...(readFx(b.fx) ? { fx: { ...readFx(b.fx)!, duck: undefined } } : {}) } };
      }
      case "update_bus": {
        const p = ((op.patch as Record<string, unknown> | undefined) ?? op) as Record<string, unknown>;
        const patch: Extract<TimelineOp, { type: "update_bus" }>["patch"] = {};
        if (typeof p.name === "string" && p.name.trim()) patch.name = p.name.trim().slice(0, 40);
        if (finite(p.volume)) patch.volume = clamp(p.volume, 0, 4);
        const fx = readFx(p.fx);
        if (fx) patch.fx = { ...fx, duck: undefined };
        return { type: "update_bus", id: id(), patch };
      }
      case "remove_bus":
        return { type: "remove_bus", id: id() };
      case "remove_track":
        return { type: "remove_track", id: id() };
      case "set_speed":
        return {
          type: "set_speed",
          id: id(),
          speed: finite(op.speed) && op.speed >= 0.25 && op.speed <= 4 ? Math.round(op.speed * 100) / 100 : fail("速度在 0.25 到 4 之间。"),
          ...(op.to === undefined || op.to === null ? {} : { to: finite(op.to) && op.to >= 0.25 && op.to <= 4 ? Math.round(op.to * 100) / 100 : fail("变速曲线结尾的速度 to 也在 0.25 到 4 之间。") }),
          ...(Array.isArray(op.mid) && op.mid.length ? { mid: readMid(op.mid) } : {}),
        };
      case "set_master": {
        const out: Extract<TimelineOp, { type: "set_master" }> = { type: "set_master" };
        const grade = readGrade(op.grade);
        if (grade) out.grade = grade;
        if (op.loudness === null) out.loudness = null;
        else if (finite(op.loudness)) out.loudness = clamp(Math.round(op.loudness), -30, -8);
        return out;
      }
      case "add_clip": {
        const c = ((op.clip as Record<string, unknown> | undefined) ?? op) as Record<string, unknown>;
        const kind = c.kind as ClipKind;
        if (!["video", "image", "audio", "text", "adjust"].includes(kind)) fail("片段的 kind 只能是 video、image、audio、text、adjust。");
        // 调整层没有素材文件。
        const src = kind === "adjust" ? "" : (media(c.src) ?? fail("片段要有 src（/media/ 下的文件）。"));
        const trackId = str(c.trackId ?? c.track, 80) || timeline.tracks.find((t) => t.kind === (kind === "audio" ? "audio" : "video") && !t.locked)?.id || fail("没有能放这个片段的轨道。");
        const sourceDuration = finite(c.sourceDuration) && c.sourceDuration > 0 ? round(c.sourceDuration) : undefined;
        const offset = finite(c.offset) ? Math.max(0, round(c.offset)) : 0;
        const speed = sourceDuration && finite(c.speed) ? clamp(c.speed, 0.25, 4) : 1;
        const wanted = finite(c.duration) && c.duration > 0 ? c.duration : ((sourceDuration ?? 4) - offset) / speed;
        const duration = round(Math.max(MIN, sourceDuration ? Math.min(wanted, (sourceDuration - offset) / speed) : wanted));
        const start = finite(c.start) ? Math.max(0, round(c.start)) : endOf(trackId);
        ends.set(trackId, Math.max(endOf(trackId), start + duration));
        const keys: Clip["keys"] = {};
        for (const prop of KEY_PROPS) {
          const list = (c.keys as Record<string, unknown> | undefined)?.[prop];
          if (Array.isArray(list)) keys[prop] = list.flatMap((k: { t?: unknown; v?: unknown; ease?: unknown }) => (finite(k?.t) && finite(k?.v) ? [{ t: round(clamp(k.t, 0, duration)), v: clamp(k.v, ...KEY_RANGE[prop]), ...(readEase(k.ease) ? { ease: readEase(k.ease) } : {}) }] : [])).sort((a, b) => a.t - b.t);
        }
        return {
          type: "add_clip",
          clip: {
            id: str(c.id, 80) || `clip-${makeId()}`,
            trackId,
            kind,
            name: str(c.name, 80) || { video: "视频", image: "图片", audio: "声音", text: "文字", adjust: "调整层" }[kind],
            src,
            start,
            duration,
            offset,
            sourceDuration,
            hasAudio: kind === "audio" ? true : c.hasAudio === true,
            volume: finite(c.volume) ? clamp(c.volume, 0, 4) : 1,
            fadeIn: finite(c.fadeIn) ? clamp(c.fadeIn, 0, 30) : 0,
            fadeOut: finite(c.fadeOut) ? clamp(c.fadeOut, 0, 30) : 0,
            transition: readTransition(c.transition) ?? { type: "none", duration: 0.5 },
            keys,
            mask: readMask(c.mask) ?? { shape: "none", size: 0.8, feather: 0.05 },
            speed: speed === 1 ? undefined : speed,
            color: readGrade(c.color),
            chroma: kind === "video" || kind === "image" ? readChroma(c.chroma) : undefined,
            blend: kind !== "audio" && kind !== "adjust" && readBlend(c.blend) !== "normal" ? readBlend(c.blend) : undefined,
            text: kind === "text" ? (readText(c.text) ?? fail("文字片段要有 text.content。")) : undefined,
            motion: kind === "video" ? readMotion(c.motion) : undefined,
            nest: kind === "video" && typeof (c.nest as { timelineId?: unknown } | undefined)?.timelineId === "string" ? { timelineId: String((c.nest as { timelineId: string }).timelineId).slice(0, 80), revision: finite((c.nest as { revision?: unknown }).revision) ? Math.round((c.nest as { revision: number }).revision) : 0 } : undefined,
          },
        };
      }
      case "update_clip": {
        const p = ((op.patch as Record<string, unknown> | undefined) ?? op) as Record<string, unknown>;
        const patch: Extract<TimelineOp, { type: "update_clip" }>["patch"] = {};
        if (typeof p.name === "string" && p.name.trim()) patch.name = p.name.trim().slice(0, 80);
        if (finite(p.volume)) patch.volume = clamp(p.volume, 0, 4);
        if (finite(p.fadeIn)) patch.fadeIn = clamp(p.fadeIn, 0, 30);
        if (finite(p.fadeOut)) patch.fadeOut = clamp(p.fadeOut, 0, 30);
        const transition = readTransition(p.transition);
        if (transition) patch.transition = transition;
        const mask = readMask(p.mask);
        if (mask) patch.mask = mask;
        const text = readText(p.text);
        if (text) patch.text = text;
        if (media(p.src)) patch.src = media(p.src);
        // 换素材时服务端会把新素材的长度、有没有声音、从哪开始用、多长一起带上。
        if (patch.src) {
          if (finite(p.sourceDuration) && p.sourceDuration > 0) patch.sourceDuration = round(p.sourceDuration);
          if (typeof p.hasAudio === "boolean") patch.hasAudio = p.hasAudio;
          if (finite(p.offset) && p.offset >= 0) patch.offset = round(p.offset);
          if (finite(p.duration) && p.duration >= MIN) patch.duration = round(p.duration);
        }
        const blend = readBlend(p.blend);
        if (blend) patch.blend = blend;
        const color = readGrade(p.color);
        if (color) patch.color = color;
        if (p.chroma === null) patch.chroma = null;
        else if (readChroma(p.chroma)) patch.chroma = readChroma(p.chroma);
        return { type: "update_clip", id: id(), patch };
      }
      case "move_clip":
        return { type: "move_clip", id: id(), start: finite(op.start) ? Math.max(0, round(op.start)) : fail("要写 start（秒）。"), trackId: str(op.trackId ?? op.track, 80) };
      case "trim_clip":
        if (op.edge !== "start" && op.edge !== "end") fail("edge 只能是 start 或 end。");
        return { type: "trim_clip", id: id(), edge: op.edge as "start" | "end", to: finite(op.to) ? (op.ripple === true ? round(op.to) : Math.max(0, round(op.to))) : fail("要写 to（时间线上的秒数）。"), ...(op.ripple === true ? { ripple: true } : {}) };
      case "roll_edit":
        return { type: "roll_edit", id: id(), to: finite(op.to) ? Math.max(0, round(op.to)) : fail("要写 to（剪辑点挪到时间线上的第几秒）。") };
      case "slide_clip":
        return { type: "slide_clip", id: id(), start: finite(op.start) ? Math.max(0, round(op.start)) : fail("要写 start（秒）。") };
      case "set_range": {
        const r = (op.range === null ? null : ((op.range as Record<string, unknown> | undefined) ?? op)) as Record<string, unknown> | null;
        if (r === null || (r.in === null && r.out === null)) return { type: "set_range", range: null };
        if (!finite(r.in) || !finite(r.out)) fail("要写 in 和 out（秒），或者写 range: null 取消。");
        const a = Math.max(0, round(Math.min(r.in as number, r.out as number)));
        const b = round(Math.max(r.in as number, r.out as number));
        if (b - a < MIN) fail(`入点和出点至少隔 ${MIN} 秒。`);
        return { type: "set_range", range: { in: a, out: b } };
      }
      case "set_beats": {
        const b = (op.beats === null ? null : ((op.beats as Record<string, unknown> | undefined) ?? op)) as Record<string, unknown> | null;
        if (b === null) return { type: "set_beats", beats: null };
        if (typeof b.clipId !== "string" || !finite(b.bpm) || b.bpm < 30 || b.bpm > 300) fail("要写 clipId 和 bpm（30 到 300），或者写 beats: null 去掉节拍。");
        return { type: "set_beats", beats: { clipId: (b.clipId as string).slice(0, 80), bpm: Math.round((b.bpm as number) * 10) / 10, first: finite(b.first) ? Math.max(0, round(b.first)) : 0 } };
      }
      case "remove_range": {
        const from = finite(op.from) ? op.from : (timeline.range?.in ?? fail("要写 from 和 to，或者先设好入点和出点。"));
        const to = finite(op.to) ? op.to : (timeline.range?.out ?? fail("要写 from 和 to，或者先设好入点和出点。"));
        // 合拢空隙时可能只有一两帧，所以这里比片段的最短长度放得宽。
        if (to - from < 0.02) fail("要去掉的那段至少 0.02 秒。");
        const trackIds = Array.isArray(op.trackIds) ? op.trackIds.filter((x): x is string => typeof x === "string").slice(0, 50) : undefined;
        // 跨过这一段的片段会被切成两半，后一半要一个新编号；最多每个片段一个。
        return { type: "remove_range", from: Math.max(0, round(from)), to: round(to), ripple: op.ripple === true, trackIds, newIds: timeline.clips.map(() => `clip-${makeId()}`) };
      }
      case "add_marker": {
        const m = ((op.marker as Record<string, unknown> | undefined) ?? op) as Record<string, unknown>;
        return { type: "add_marker", marker: { id: str(m.id, 80) || `mark-${makeId()}`, t: finite(m.t) ? Math.max(0, round(m.t)) : fail("要写 t（秒）。"), label: (str(m.label, 40) ?? "").trim() || "标记" } };
      }
      case "update_marker": {
        const out: Extract<TimelineOp, { type: "update_marker" }> = { type: "update_marker", id: id() };
        if (finite(op.t)) out.t = Math.max(0, round(op.t));
        if (typeof op.label === "string" && op.label.trim()) out.label = op.label.trim().slice(0, 40);
        return out;
      }
      case "remove_marker":
        return { type: "remove_marker", id: id() };
      case "slip_clip":
        return { type: "slip_clip", id: id(), offset: finite(op.offset) ? Math.max(0, round(op.offset)) : fail("要写 offset（素材里的秒数）。") };
      case "split_clip":
        return { type: "split_clip", id: id(), at: finite(op.at) ? round(op.at) : fail("要写 at（时间线上的秒数）。"), newId: str(op.newId, 80) || `clip-${makeId()}` };
      case "delete_clips":
      case "delete_clip": {
        const ids = Array.isArray(op.ids) ? op.ids.filter((x): x is string => typeof x === "string") : typeof op.id === "string" ? [op.id] : [];
        if (ids.length === 0) fail("要写 ids。");
        return { type: "delete_clips", ids, ripple: op.ripple === true };
      }
      case "set_key": {
        if (!KEY_PROPS.includes(op.prop as KeyProp)) fail(`prop 只能是 ${KEY_PROPS.join("、")}。`);
        const prop = op.prop as KeyProp;
        const ease = op.ease === "linear" ? "linear" : readEase(op.ease);
        return { type: "set_key", id: id(), prop, t: finite(op.t) ? Math.max(0, round(op.t)) : fail("要写 t（从片段开头算起的秒数）。"), v: op.v === null ? null : finite(op.v) ? clamp(op.v, ...KEY_RANGE[prop]) : fail("要写 v，或者写 null 删掉这一帧。"), ...(ease ? { ease } : {}) };
      }
      default:
        return fail(`不认识的操作类型“${String(op.type)}”。`);
    }
  });
}

/** 应用一批操作，返回新的时间线（修订号加一）。任何一步不合法就整批不生效。 */
export function applyTimelineOps(timeline: Timeline, ops: TimelineOp[], now: string): Timeline {
  let tracks = timeline.tracks;
  let clips = timeline.clips;
  let master: Pick<Timeline, "grade" | "loudness"> = { grade: timeline.grade, loudness: timeline.loudness };
  let range = timeline.range ?? null;
  let markers = timeline.markers ?? [];
  let buses = timeline.buses ?? [];
  let beats = timeline.beats ?? null;
  /** 同一条轨上紧挨着的前一个和后一个片段（中间没有空隙才算）。 */
  const neighbours = (clip: Clip) => {
    const mine = clips.filter((c) => c.trackId === clip.trackId && c.id !== clip.id);
    return {
      prev: mine.find((c) => Math.abs(c.start + c.duration - clip.start) < 2e-3),
      next: mine.find((c) => Math.abs(c.start - (clip.start + clip.duration)) < 2e-3),
    };
  };
  /** 一个片段的结尾最远能拉到时间线上的第几秒，开头最早能拉到第几秒（受素材长度限制）。 */
  /** 做了变速曲线的片段，长度和素材不再是简单的倍数关系，所以不让剪，免得悄悄算错。 */
  const noRamp = (c: Clip, what: string) => {
    if (c.ramp) fail(`“${c.name}”做了变速曲线，不能${what}。先把它的变速曲线去掉（结尾速度设成和开头一样），改完再加回来。`);
  };
  const latestEnd = (c: Clip) => (c.sourceDuration ? c.start + (c.sourceDuration - c.offset) / speedOf(c) : Infinity);
  const earliestStart = (c: Clip) => (c.sourceDuration ? Math.max(0, c.start - c.offset / speedOf(c)) : 0);
  /** 把片段的开头挪到 to，结尾不动。 */
  const withStart = (c: Clip, to: number): Clip => {
    noRamp(c, "剪开头");
    const end = c.start + c.duration;
    const delta = to - c.start;
    return { ...c, start: round(to), duration: round(end - to), offset: c.sourceDuration ? round(c.offset + delta * speedOf(c)) : 0, keys: clipKeys(c.keys, delta, end - to) };
  };
  /** 把片段的结尾挪到 to，开头不动。 */
  const withEnd = (c: Clip, to: number): Clip => {
    noRamp(c, "剪结尾");
    return { ...c, duration: round(to - c.start), keys: clipKeys(c.keys, 0, to - c.start) };
  };
  const track = (id: string): Track => tracks.find((t) => t.id === id) ?? fail(`没有编号为 ${id} 的轨道。`);
  const fail = (message: string): never => {
    throw new TimelineError(message);
  };
  /** 取一个片段，并确认它所在的轨没锁。 */
  const editable = (id: string): Clip => {
    const clip = clips.find((c) => c.id === id) ?? fail(`没有编号为 ${id} 的片段。`);
    if (track(clip.trackId).locked) fail(`“${track(clip.trackId).name}”这条轨锁住了，上面的“${clip.name}”不能改。`);
    return clip;
  };
  const put = (next: Clip) => {
    clips = clips.map((c) => (c.id === next.id ? next : c));
  };
  /** 主轨：最下面那条画面轨。 */
  const mainId = () => mainTrackId({ tracks });
  /** 跟着主轨的轨（锁住的不动）。 */
  const followers = () => tracks.filter((t) => t.follow && !t.locked && t.id !== mainId()).map((t) => t.id);
  /** 主轨上 from 之后的东西整体挪了 by 秒：跟着的轨上从 from 开始的片段一起挪。 */
  const shiftFollowers = (from: number, by: number) => {
    if (Math.abs(by) < 1e-6) return;
    const ids = followers();
    clips = clips.map((c) => {
      if (!ids.includes(c.trackId) || c.start < from - 2e-3) return c;
      if (c.start + by < -1e-6) fail(`跟着主轨的“${c.name}”会被挪到 0 秒之前。`);
      return { ...c, start: round(Math.max(0, c.start + by)) };
    });
  };

  for (const op of ops) {
    switch (op.type) {
      case "add_track": {
        if (tracks.some((t) => t.id === op.track.id)) fail(`轨道编号 ${op.track.id} 已经有了。`);
        const at = op.index === undefined ? (op.track.kind === "video" ? 0 : tracks.length) : clamp(Math.round(op.index), 0, tracks.length);
        tracks = [...tracks.slice(0, at), { ...op.track }, ...tracks.slice(at)];
        break;
      }
      case "update_track": {
        const { bus, ...rest } = op.patch;
        if (bus && !buses.some((b) => b.id === bus)) fail(`没有编号为 ${bus} 的编组。`);
        track(op.id);
        tracks = tracks.map((t) => {
          if (t.id !== op.id) return t;
          const next: Track = { ...t, ...rest };
          if (bus === null) delete next.bus;
          else if (bus) next.bus = bus;
          return next;
        });
        break;
      }
      case "add_bus":
        if (buses.some((b) => b.id === op.bus.id)) fail(`编组编号 ${op.bus.id} 已经有了。`);
        if (buses.length >= 8) fail("一条时间线最多 8 个编组。");
        buses = [...buses, { ...op.bus }];
        break;
      case "update_bus":
        if (!buses.some((b) => b.id === op.id)) fail(`没有编号为 ${op.id} 的编组。`);
        buses = buses.map((b) => (b.id === op.id ? { ...b, ...op.patch } : b));
        break;
      case "remove_bus":
        if (!buses.some((b) => b.id === op.id)) fail(`没有编号为 ${op.id} 的编组。`);
        // 编组没了，送到它那里的轨改回直接去总输出。
        buses = buses.filter((b) => b.id !== op.id);
        tracks = tracks.map((t) => {
          if (t.bus !== op.id) return t;
          const { bus: _gone, ...rest } = t;
          return rest;
        });
        break;
      case "remove_track": {
        const t = track(op.id);
        if (t.locked) fail(`“${t.name}”这条轨锁住了，不能删。`);
        if (clips.some((c) => c.trackId === op.id)) fail(`“${t.name}”上还有片段，先删掉或挪走。`);
        tracks = tracks.filter((x) => x.id !== op.id);
        break;
      }
      case "add_clip": {
        if (clips.some((c) => c.id === op.clip.id)) fail(`片段编号 ${op.clip.id} 已经有了。`);
        const t = track(op.clip.trackId);
        if (t.locked) fail(`“${t.name}”这条轨锁住了，不能往上加片段。`);
        clips = [...clips, { ...op.clip }];
        break;
      }
      case "update_clip": {
        const clip = editable(op.id);
        const { chroma, blend, ...rest } = op.patch;
        if (chroma && clip.kind !== "video" && clip.kind !== "image") fail(`“${clip.name}”不是视频或图片，没有可以抠的画面。`);
        if (blend && (clip.kind === "audio" || clip.kind === "adjust")) fail(`“${clip.name}”没有画面，用不了混合模式。`);
        const next: Clip = { ...clip, ...rest };
        if (chroma === null) delete next.chroma;
        else if (chroma) next.chroma = chroma;
        if (blend === "normal") delete next.blend;
        else if (blend) next.blend = blend;
        if (rest.src && next.sourceDuration && next.offset + sourceUsed(next) > next.sourceDuration + 1e-3) fail(`换上的素材只有 ${next.sourceDuration} 秒，放不下“${clip.name}”这么长。`);
        put(next);
        break;
      }
      case "move_clip": {
        const clip = editable(op.id);
        if (op.trackId && track(op.trackId).locked) fail(`“${track(op.trackId).name}”这条轨锁住了，不能把片段挪上去。`);
        // 主轨上的片段在本轨挪动：跟着主轨的轨上、落在它这段时间里开始的片段一起挪。
        if (clip.trackId === mainId() && (!op.trackId || op.trackId === clip.trackId)) {
          const by = op.start - clip.start;
          const ids = followers();
          clips = clips.map((c) => {
            if (!ids.includes(c.trackId) || c.start < clip.start - 2e-3 || c.start >= clip.start + clip.duration - 2e-3) return c;
            if (c.start + by < -1e-6) fail(`跟着主轨的“${c.name}”会被挪到 0 秒之前。`);
            return { ...c, start: round(Math.max(0, c.start + by)) };
          });
        }
        put({ ...clips.find((c) => c.id === clip.id)!, start: op.start, trackId: op.trackId ?? clip.trackId });
        break;
      }
      case "trim_clip": {
        const clip = editable(op.id);
        const end = clip.start + clip.duration;
        /** 波纹：这条轨上排在后面的片段跟着挪，保持彼此挨着。 */
        const shiftAfter = (from: number, by: number) => {
          if (!op.ripple || Math.abs(by) < 1e-6) return;
          clips = clips.map((c) => (c.trackId === clip.trackId && c.id !== clip.id && c.start >= from - 2e-3 ? { ...c, start: round(Math.max(0, c.start + by)) } : c));
        };
        const onMain = op.ripple && clip.trackId === mainId();
        if (op.edge === "end") {
          const to = Math.min(Math.max(op.to, 0), latestEnd(clip));
          if (to - clip.start < MIN) fail(`“${clip.name}”不能剪到比 ${MIN} 秒还短。`);
          put(withEnd(clip, to));
          shiftAfter(end, to - end);
          if (onMain) shiftFollowers(end, to - end);
        } else if (op.ripple) {
          // 波纹剪开头：片段留在原地，从素材里更晚（或更早）的地方开始，变短（或变长），后面的跟着挪。
          // 片段不挪位置，所以往回拉只受素材开头的限制，可以“拉到”比 0 秒还早的地方。
          const to = Math.max(op.to, clip.sourceDuration ? clip.start - clip.offset / speedOf(clip) : clip.start - 3600);
          if (end - to < MIN) fail(`“${clip.name}”不能剪到比 ${MIN} 秒还短。`);
          const trimmed = withStart(clip, to);
          put({ ...trimmed, start: clip.start });
          shiftAfter(end, clip.start - to);
          if (onMain) shiftFollowers(end, clip.start - to);
        } else {
          // 往前拉开头，最多拉到素材的第 0 秒；图片和文字没有这个限制。
          const to = Math.max(op.to, earliestStart(clip), 0);
          if (end - to < MIN) fail(`“${clip.name}”不能剪到比 ${MIN} 秒还短。`);
          put(withStart(clip, to));
        }
        break;
      }
      case "roll_edit": {
        // 滚动：两个挨着的片段之间那个剪辑点左右挪，一个变长一个变短，总长不变。
        const left = editable(op.id);
        const right = neighbours(left).next ?? fail(`“${left.name}”后面没有紧挨着的片段，没有剪辑点可以滚动。`);
        editable(right.id);
        const lo = Math.max(left.start + MIN, earliestStart(right));
        const hi = Math.min(right.start + right.duration - MIN, latestEnd(left));
        if (lo > hi + 1e-6) fail(`“${left.name}”和“${right.name}”之间的剪辑点没有余地可以挪。`);
        const to = clamp(op.to, lo, hi);
        put(withEnd(left, to));
        put(withStart(right, to));
        break;
      }
      case "slide_clip": {
        // 滑移：片段本身不变，夹在前后两个片段中间左右挪；前一个跟着变长或变短，后一个相反。
        const clip = editable(op.id);
        const { prev, next } = neighbours(clip);
        if (!prev || !next) fail(`“${clip.name}”要前后都紧挨着片段才能滑移。只想挪位置，直接拖就行。`);
        editable(prev!.id);
        editable(next!.id);
        const lo = Math.max(prev!.start + MIN, clip.start - (next!.start - earliestStart(next!)));
        const hi = Math.min(latestEnd(prev!), next!.start + next!.duration - MIN - clip.duration);
        if (lo > hi + 1e-6) fail(`“${clip.name}”前后的片段没有余地，滑不动。`);
        const start = clamp(op.start, lo, hi);
        put(withEnd(prev!, start));
        put({ ...clip, start: round(start) });
        put(withStart(next!, start + clip.duration));
        break;
      }
      case "set_range":
        range = op.range;
        break;
      case "set_beats":
        if (op.beats && !clips.some((c) => c.id === op.beats!.clipId && c.sourceDuration)) fail("节拍要挂在一个有素材的片段上，没找到这个片段。");
        beats = op.beats;
        break;
      case "remove_range": {
        const ids = [...op.newIds];
        const span = op.to - op.from;
        // 只动几条轨、其中有主轨的：跟着主轨的轨也一起去掉这一段。
        const wanted = op.trackIds && mainId() && op.trackIds.includes(mainId()!) ? [...op.trackIds, ...followers()] : op.trackIds;
        const targets = tracks.filter((t) => !t.locked && (!wanted || wanted.includes(t.id))).map((t) => t.id);
        if (op.trackIds) for (const tid of op.trackIds) if (track(tid).locked) fail(`“${track(tid).name}”这条轨锁住了，不能从上面去掉内容。`);
        const next: Clip[] = [];
        for (const c of clips) {
          const end = c.start + c.duration;
          if (!targets.includes(c.trackId) || end <= op.from + 1e-6) next.push(c);
          else if (c.start >= op.to - 1e-6) next.push(op.ripple ? { ...c, start: round(c.start - span) } : c);
          else {
            // 和这一段有重叠：留下前面露在外面的一截和后面露在外面的一截，都太短就整个去掉。
            const head = op.from - c.start >= MIN ? { ...withEnd(c, op.from), fadeOut: 0 } : null;
            let tail: Clip | null = null;
            if (end - op.to >= MIN) {
              const cut = withStart(c, op.to);
              tail = { ...cut, id: head ? (ids.shift() ?? fail("编号不够用，重试一次。")) : c.id, start: round(op.ripple ? op.from : op.to), fadeIn: 0, transition: head ? { type: "none", duration: c.transition.duration } : c.transition };
            }
            if (head) next.push(head);
            if (tail) next.push(tail);
          }
        }
        clips = next;
        if (op.ripple) {
          markers = markers.flatMap((m) => (m.t > op.from && m.t < op.to ? [] : [m.t >= op.to ? { ...m, t: round(m.t - span) } : m]));
          range = null;
        }
        break;
      }
      case "add_marker":
        if (markers.some((m) => m.id === op.marker.id)) fail(`标记编号 ${op.marker.id} 已经有了。`);
        if (markers.length >= 200) fail("一条时间线最多 200 个标记。");
        markers = [...markers, { ...op.marker }].sort((a, b) => a.t - b.t);
        break;
      case "update_marker": {
        const m = markers.find((x) => x.id === op.id) ?? fail(`没有编号为 ${op.id} 的标记。`);
        markers = markers.map((x) => (x.id === m.id ? { ...x, ...(op.t === undefined ? {} : { t: op.t }), ...(op.label ? { label: op.label } : {}) } : x)).sort((a, b) => a.t - b.t);
        break;
      }
      case "remove_marker":
        if (!markers.some((m) => m.id === op.id)) fail(`没有编号为 ${op.id} 的标记。`);
        markers = markers.filter((m) => m.id !== op.id);
        break;
      case "slip_clip": {
        const clip = editable(op.id);
        if (!clip.sourceDuration) fail(`“${clip.name}”是图片或文字，没有可以错开的素材。`);
        put({ ...clip, offset: round(clamp(op.offset, 0, clip.sourceDuration! - sourceUsed(clip))) });
        break;
      }
      case "split_clip": {
        const clip = editable(op.id);
        noRamp(clip, "切开");
        if (clips.some((c) => c.id === op.newId)) fail(`片段编号 ${op.newId} 已经有了。`);
        const cut = op.at - clip.start;
        if (cut < MIN || clip.duration - cut < MIN) fail(`要在“${clip.name}”中间切，现在这一刀太靠边了。`);
        put({ ...clip, duration: round(cut), fadeOut: 0, keys: clipKeys(clip.keys, 0, cut) });
        clips = [...clips, { ...clip, id: op.newId, start: round(op.at), duration: round(clip.duration - cut), offset: clip.sourceDuration ? round(clip.offset + cut * speedOf(clip)) : 0, fadeIn: 0, transition: { type: "none", duration: clip.transition.duration }, keys: clipKeys(clip.keys, cut, clip.duration - cut) }];
        break;
      }
      case "set_speed": {
        const clip = editable(op.id);
        if (!clip.sourceDuration) fail(`“${clip.name}”是图片或文字，没有速度可以改。直接改它的长度就行。`);
        // 用到的那段素材不变，变的是它在时间线上占多长。
        const used = sourceUsed(clip);
        const to = op.to ?? op.speed;
        const mid = op.mid ?? [];
        const ramped = Math.abs(to - op.speed) > 1e-6 || mid.some((p) => Math.abs(p.speed - op.speed) > 1e-6);
        const duration = round(ramped ? rampDuration(used, op.speed, to, mid) : used / op.speed);
        if (duration < MIN) fail(`“${clip.name}”这样变速后比 ${MIN} 秒还短。`);
        const ratio = duration / clip.duration;
        const keys: Clip["keys"] = {};
        for (const prop of KEY_PROPS) if (clip.keys[prop]) keys[prop] = clip.keys[prop]!.map((k) => ({ t: round(k.t * ratio), v: k.v }));
        const next: Clip = { ...clip, speed: op.speed === 1 ? undefined : op.speed, duration, keys };
        if (ramped) next.ramp = { to, used: round(used), ...(mid.length ? { mid } : {}) };
        else delete next.ramp;
        put(next);
        break;
      }
      case "set_master":
        if (op.grade) master = { ...master, grade: op.grade };
        if (op.loudness !== undefined) master = { ...master, loudness: op.loudness };
        break;
      case "delete_clips": {
        const gone = op.ids.map(editable);
        clips = clips.filter((c) => !op.ids.includes(c.id));
        if (op.ripple) {
          // 抽掉并合拢：同一条轨上后面的片段往前补上空出来的时间。
          for (const removed of [...gone].sort((a, b) => b.start - a.start)) {
            const end = removed.start + removed.duration;
            clips = clips.map((c) => (c.trackId === removed.trackId && c.start >= end - 1e-6 ? { ...c, start: round(c.start - removed.duration) } : c));
            if (removed.trackId !== mainId()) continue;
            // 主轨上抽掉的：跟着的轨上整个落在这段时间里的片段一起去掉，后面的一起往前挪；跨过边界的不替你剪，先停下。
            const ids = followers();
            const crossing = clips.find((c) => ids.includes(c.trackId) && c.start < end - 2e-3 && c.start + c.duration > removed.start + 2e-3 && !(c.start >= removed.start - 2e-3 && c.start + c.duration <= end + 2e-3));
            if (crossing) fail(`跟着主轨的“${crossing.name}”跨过了要抽掉的“${removed.name}”的边，合拢会让它错位。先把它剪短，或者让它所在的轨先不跟着主轨。`);
            clips = clips.filter((c) => !(ids.includes(c.trackId) && c.start >= removed.start - 2e-3 && c.start + c.duration <= end + 2e-3));
            shiftFollowers(end, -removed.duration);
          }
        }
        break;
      }
      case "set_key": {
        const clip = editable(op.id);
        if (op.prop === "volume") {
          if (clip.kind !== "audio" && !clip.hasAudio) fail(`“${clip.name}”没有声音，画不了音量线。`);
        } else if (clip.kind === "audio" || (clip.kind === "adjust" && !["mask", "maskX", "maskY"].includes(op.prop))) fail(clip.kind === "audio" ? "声音片段没有画面属性可以做关键帧。音量的变化用音量线（prop 为 volume）或淡入淡出。" : "调整层没有位置和大小，只有蒙版能做关键帧。");
        if (op.prop === "mask" && clip.mask.shape === "none") fail(`“${clip.name}”还没有蒙版。先给它选一个蒙版形状，再给蒙版大小做关键帧。`);
        if (op.t > clip.duration + 1e-6) fail(`关键帧的时间超出了“${clip.name}”的长度。`);
        const before = (clip.keys[op.prop] ?? []).find((k) => Math.abs(k.t - op.t) <= 0.02);
        const others = (clip.keys[op.prop] ?? []).filter((k) => Math.abs(k.t - op.t) > 0.02);
        // 缓动：这次说了就用这次的（linear 是去掉），没说就保留这一帧原来的。
        const ease = op.ease === "linear" ? undefined : (op.ease ?? before?.ease);
        const next = op.v === null ? others : [...others, { t: op.t, v: op.v, ...(ease ? { ease } : {}) }].sort((a, b) => a.t - b.t);
        const keys = { ...clip.keys };
        if (next.length) keys[op.prop] = next;
        else delete keys[op.prop];
        put({ ...clip, keys });
        break;
      }
    }
  }

  // 整批做完后统一检查。
  const ids = new Set<string>();
  for (const clip of clips) {
    if (ids.has(clip.id)) fail("有重复的片段编号。");
    ids.add(clip.id);
    const t = tracks.find((x) => x.id === clip.trackId) ?? fail(`片段“${clip.name}”所在的轨道不存在。`);
    if ((clip.kind === "audio") !== (t.kind === "audio")) fail(`“${clip.name}”是${clip.kind === "audio" ? "声音" : "画面"}，不能放在${t.kind === "audio" ? "声音" : "画面"}轨“${t.name}”上。`);
    if (clip.start < 0 || clip.duration < MIN - 1e-6) fail(`“${clip.name}”的位置或长度不对。`);
    if (clip.ramp && !clip.sourceDuration) fail(`“${clip.name}”没有素材长度，做不了变速曲线。`);
  }
  for (const t of tracks) {
    const mine = clips.filter((c) => c.trackId === t.id).sort((a, b) => a.start - b.start);
    for (let i = 1; i < mine.length; i += 1) {
      if (mine[i]!.start < mine[i - 1]!.start + mine[i - 1]!.duration - 1e-3) fail(`“${t.name}”上“${mine[i - 1]!.name}”和“${mine[i]!.name}”叠在一起了。同一条轨上的片段不能重叠，要叠就放到另一条轨。`);
    }
  }
  if (new Set(tracks.map((t) => t.id)).size !== tracks.length) fail("有重复的轨道编号。");

  // 节拍挂着的片段被删了，节拍也就没有了。
  if (beats && !clips.some((c) => c.id === beats!.clipId)) beats = null;
  return { ...timeline, ...master, tracks, clips, range, markers, buses, beats, revision: timeline.revision + 1, updatedAt: now };
}

/** 片段被裁掉一截后，关键帧的时间跟着平移，落在外面的收到边上。 */
function clipKeys(keys: Clip["keys"], shift: number, duration: number): Clip["keys"] {
  const out: Clip["keys"] = {};
  for (const prop of KEY_PROPS) {
    const list = keys[prop];
    if (!list?.length) continue;
    const moved = list.map((k) => ({ ...k, t: round(clamp(k.t - shift, 0, duration)) }));
    // 收到同一个时间点上的只留最后一个。
    out[prop] = moved.filter((k, i) => i === moved.length - 1 || Math.abs(moved[i + 1]!.t - k.t) > 1e-3);
  }
  return out;
}

/** 节拍落在时间线上的哪些时刻。只算那个片段占着的这一段；片段挪了、剪了、变速了，这里跟着变。最多 2000 个。 */
export function beatTimes(timeline: Pick<Timeline, "clips" | "beats">): number[] {
  const beats = timeline.beats;
  const clip = beats && timeline.clips.find((c) => c.id === beats.clipId);
  if (!beats || !clip) return [];
  const step = 60 / beats.bpm;
  const from = clip.offset;
  const to = clip.offset + sourceUsed(clip);
  const out: number[] = [];
  for (let k = Math.ceil((from - beats.first) / step - 1e-6); out.length < 2000; k += 1) {
    const at = beats.first + k * step;
    if (at > to + 1e-6) break;
    if (at >= from - 1e-6) out.push(round(clip.start + localAt(clip, at - from)));
  }
  return out;
}

/** 在某一刻正在生效的调整层，以及每一层压在第几条画面轨上（数字小的在上面）。 */
export function adjustmentsAt(timeline: Pick<Timeline, "tracks" | "clips">, time: number): Array<{ clip: Clip; level: number }> {
  const order = timeline.tracks.filter((t) => t.kind === "video" && !t.off).map((t) => t.id);
  return timeline.clips.filter((c) => c.kind === "adjust" && order.includes(c.trackId) && isGraded(c.color) && time >= c.start && time < c.start + c.duration).map((clip) => ({ clip, level: order.indexOf(clip.trackId) }));
}

/** 在某一刻，各条画面轨上正在显示的片段，从下往上排（轨道列表里靠后的在下面）。 */
export function visibleAt(timeline: Pick<Timeline, "tracks" | "clips">, time: number): Clip[] {
  const order = timeline.tracks.filter((t) => t.kind === "video" && !t.off).map((t) => t.id);
  return timeline.clips
    .filter((c) => c.kind !== "audio" && c.kind !== "adjust" && order.includes(c.trackId) && time >= c.start && time < c.start + c.duration)
    .sort((a, b) => order.indexOf(b.trackId) - order.indexOf(a.trackId));
}

function clip(value: string, max: number): string {
  const s = value.replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

/** 给助手看的时间线概览。 */
/** 主轨：最下面那条画面轨（新时间线里叫“主轨”的那条）。 */
export function mainTrackId(t: Pick<Timeline, "tracks">): string | undefined {
  return [...t.tracks].reverse().find((x) => x.kind === "video")?.id;
}

/** 一条轨上的空隙。blocked：跟着主轨的轨在这段时间里有东西，合拢会把它剪掉，所以不合拢。 */
export interface Gap {
  trackId: string;
  from: number;
  to: number;
  blocked?: string;
}
/** 找一条轨（默认主轨）上的空隙：开头到第一个片段、片段和片段之间。不到一帧（1/24 秒左右）的不算。 */
export function findGaps(t: Pick<Timeline, "tracks" | "clips">, trackId = mainTrackId(t)): Gap[] {
  if (!trackId) return [];
  const mine = t.clips.filter((c) => c.trackId === trackId).sort((a, b) => a.start - b.start);
  const followers = trackId === mainTrackId(t) ? t.tracks.filter((x) => x.follow && x.id !== trackId).map((x) => x.id) : [];
  const gaps: Gap[] = [];
  let at = 0;
  for (const c of mine) {
    if (c.start - at > 0.04) {
      const inside = t.clips.find((x) => followers.includes(x.trackId) && x.start < c.start - 2e-3 && x.start + x.duration > at + 2e-3);
      gaps.push({ trackId, from: round(at), to: round(c.start), ...(inside ? { blocked: `${t.tracks.find((x) => x.id === inside.trackId)?.name ?? "跟着的轨"}这里有“${inside.name}”` } : {}) });
    }
    at = Math.max(at, c.start + c.duration);
  }
  return gaps;
}
/** 合拢空隙的操作：从后往前，每个空隙一次“抽掉这段并合拢”（只动这条轨和跟着它的轨）。被挡住的跳过。 */
export function closeGapsOps(t: Pick<Timeline, "tracks" | "clips">, trackId = mainTrackId(t)): { ops: unknown[]; closed: number; skipped: Gap[] } {
  const gaps = findGaps(t, trackId);
  const open = gaps.filter((g) => !g.blocked);
  return { ops: [...open].reverse().map((g) => ({ type: "remove_range", from: g.from, to: g.to, ripple: true, trackIds: [g.trackId] })), closed: open.length, skipped: gaps.filter((g) => g.blocked) };
}

export function describeTimeline(t: Timeline): string {
  const lines = [`时间线「${t.title}」，${t.width}×${t.height}，${t.fps} 帧每秒，总长 ${timelineDuration(t)} 秒，修订 ${t.revision}。`, "轨道从上到下（画面轨靠上的盖住靠下的）："];
  for (const track of t.tracks) {
    const mine = t.clips.filter((c) => c.trackId === track.id).sort((a, b) => a.start - b.start);
    lines.push(`- 轨 ${track.id}「${track.name}」（${track.kind === "video" ? "画面" : "声音"}${track.locked ? "，锁住了，不能改" : ""}${track.off ? "，已停用" : ""}）${mine.length ? "" : "：空"}`);
    for (const c of mine) {
      const extra = [c.ramp ? `变速曲线 ${[speedOf(c), ...(c.ramp.mid ?? []).map((p) => p.speed), c.ramp.to].join("→")} 倍速` : speedOf(c) !== 1 ? `${speedOf(c)} 倍速` : "", c.kind === "adjust" ? "调整层，调色作用在它下面的画面上" : "", c.chroma ? `抠掉 ${c.chroma.color}` : "", c.kind === "text" ? `文字“${clip(c.text?.content ?? "", 30)}”` : "", c.sourceDuration ? `素材长 ${c.sourceDuration} 秒，从第 ${c.offset} 秒用起` : "", c.transition.type !== "none" ? `入场${TRANSITION_LABEL[c.transition.type]} ${c.transition.duration} 秒` : "", Object.keys(c.keys).length ? `有关键帧：${Object.keys(c.keys).join("、")}` : ""].filter(Boolean);
      lines.push(`  - ${c.id} | ${c.kind} | 「${clip(c.name, 30)}」 | ${c.start} 到 ${round(c.start + c.duration)} 秒${extra.length ? ` | ${extra.join("，")}` : ""}`);
    }
  }
  if (t.beats) lines.push(`节拍：每分钟 ${t.beats.bpm} 拍（从片段 ${t.beats.clipId} 找出来的），时间线上前几拍在 ${beatTimes(t).slice(0, 8).join("、")} 秒。把剪辑点对在拍子上会更有节奏。`);
  if (t.range) lines.push(`入点 ${t.range.in} 秒，出点 ${t.range.out} 秒。`);
  if (t.markers?.length) lines.push(`标记：${t.markers.map((m) => `${m.id} 在 ${m.t} 秒「${clip(m.label, 20)}」`).join("；")}`);
  return lines.join("\n");
}

/** 把一批操作说成人话，给用户看“打算这样改时间线”。 */
export function describeTimelineOps(t: Timeline, ops: TimelineOp[]): string[] {
  const names = new Map(t.clips.map((c) => [c.id, c.name]));
  for (const op of ops) if (op.type === "add_clip") names.set(op.clip.id, op.clip.name);
  const name = (id: string) => `“${names.get(id) ?? id}”`;
  const trackName = (id: string) => `“${t.tracks.find((x) => x.id === id)?.name ?? ops.flatMap((o) => (o.type === "add_track" && o.track.id === id ? [o.track.name] : []))[0] ?? id}”`;
  return ops.map((op) => {
    switch (op.type) {
      case "add_track":
        return `加一条${op.track.kind === "video" ? "画面" : "声音"}轨“${op.track.name}”`;
      case "update_track":
        return `${trackName(op.id)}轨：${[op.patch.name ? `改名为“${op.patch.name}”` : "", op.patch.locked === undefined ? "" : op.patch.locked ? "锁住" : "解锁", op.patch.off === undefined ? "" : op.patch.off ? "停用" : "启用", op.patch.volume === undefined ? "" : `音量 ${Math.round(op.patch.volume * 100)}%`, op.patch.fx ? "改效果链" : "", op.patch.bus === undefined ? "" : op.patch.bus === null ? "不再送到编组" : "送到一个编组"].filter(Boolean).join("，")}`;
      case "remove_track":
        return `删掉${trackName(op.id)}轨`;
      case "add_bus":
        return `加一个编组“${op.bus.name}”`;
      case "update_bus":
        return `改编组${op.patch.name ? `，名字改成“${op.patch.name}”` : ""}${op.patch.volume === undefined ? "" : `，音量 ${op.patch.volume}`}${op.patch.fx ? "，改效果链" : ""}`;
      case "remove_bus":
        return "删掉一个编组，送到它那里的轨改回直接输出";
      case "add_clip":
        return `在${trackName(op.clip.trackId)}的第 ${op.clip.start} 秒放上${name(op.clip.id)}，长 ${op.clip.duration} 秒`;
      case "update_clip":
        return `修改${name(op.id)}：${Object.keys(op.patch).map((k) => ({ name: "名字", volume: "音量", fadeIn: "淡入", fadeOut: "淡出", transition: `入场转场改成${TRANSITION_LABEL[op.patch.transition?.type ?? "none"]}`, mask: "蒙版", text: "文字", src: "素材", color: "调色", chroma: op.patch.chroma === null ? "取消抠像" : "抠像" })[k] ?? k).join("、")}`;
      case "move_clip":
        return `把${name(op.id)}挪到${op.trackId ? `${trackName(op.trackId)}的` : ""}第 ${op.start} 秒`;
      case "trim_clip":
        return `把${name(op.id)}的${op.edge === "start" ? "开头" : "结尾"}剪到第 ${op.to} 秒${op.ripple ? "，后面的片段跟着挪" : ""}`;
      case "roll_edit":
        return `把${name(op.id)}和它后面那个片段之间的剪辑点挪到第 ${op.to} 秒`;
      case "slide_clip":
        return `把${name(op.id)}滑到第 ${op.start} 秒，前后的片段跟着伸缩`;
      case "set_beats":
        return op.beats ? `记下节拍：每分钟 ${op.beats.bpm} 拍` : "去掉节拍";
      case "set_range":
        return op.range ? `入点设在第 ${op.range.in} 秒，出点设在第 ${op.range.out} 秒` : "取消入点和出点";
      case "remove_range":
        return `去掉第 ${op.from} 到 ${op.to} 秒${op.trackIds ? `（只动 ${op.trackIds.map(trackName).join("、")}）` : ""}${op.ripple ? "，后面的往前合拢" : "，留下空隙"}`;
      case "add_marker":
        return `在第 ${op.marker.t} 秒加一个标记“${op.marker.label}”`;
      case "update_marker":
        return `改标记${op.label ? `，名字改成“${op.label}”` : ""}${op.t === undefined ? "" : `，挪到第 ${op.t} 秒`}`;
      case "remove_marker":
        return "删掉一个标记";
      case "slip_clip":
        return `${name(op.id)}改成从素材的第 ${op.offset} 秒用起`;
      case "split_clip":
        return `在第 ${op.at} 秒把${name(op.id)}切成两段`;
      case "set_speed":
        return op.mid?.length ? `把${name(op.id)}做成变速曲线：${[op.speed, ...op.mid.map((p) => p.speed), op.to ?? op.speed].join("→")} 倍速` : op.to !== undefined && op.to !== op.speed ? `把${name(op.id)}做成变速曲线：从 ${op.speed} 倍速匀速变到 ${op.to} 倍速` : `把${name(op.id)}改成 ${op.speed} 倍速`;
      case "set_master":
        return `整条片子：${[op.grade ? "改整体调色" : "", op.loudness === undefined ? "" : op.loudness === null ? "不再统一响度" : `导出时把响度拉到 ${op.loudness} LUFS`].filter(Boolean).join("，")}`;
      case "delete_clips":
        return `删掉 ${op.ids.map(name).join("、")}${op.ripple ? "，后面的片段往前合拢" : ""}`;
      case "set_key":
        return op.v === null ? `去掉${name(op.id)}在第 ${op.t} 秒的${KEY_LABEL[op.prop]}关键帧` : `${name(op.id)}在第 ${op.t} 秒把${KEY_LABEL[op.prop]}设成 ${op.v}`;
    }
  });
}

/**
 * 两个版本之间差在哪。按片段的编号对：多了谁、少了谁、谁被挪了、剪了、改了。
 * before 是旧的，after 是新的。
 */
/**
 * 两个版本之间的一处不同，带着“把现在这一处撤回成 before 那样”要做的操作。
 * 撤回时拿 before 里存着的那个片段原样放回去（先删掉现在的），轨道没了先把轨道加回来。
 */
export interface DiffItem {
  key: string;
  text: string;
  /** 撤回这一处的操作，作用在 after 上。 */
  revert: TimelineOp[];
}

export function diffItems(before: Pick<Timeline, "tracks" | "clips">, after: Pick<Timeline, "tracks" | "clips">): DiffItem[] {
  const out: DiffItem[] = [];
  const quote = (c: Clip) => `“${c.name}”`;
  const trackName = (state: Pick<Timeline, "tracks">, id: string) => state.tracks.find((t) => t.id === id)?.name ?? id;
  const old = new Map(before.clips.map((c) => [c.id, c]));
  const now = new Map(after.clips.map((c) => [c.id, c]));
  const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  /** 放回一个片段前，它在的那条轨现在没有了就先加回来。 */
  const ensureTrack = (trackId: string): TimelineOp[] => {
    const was = before.tracks.find((t) => t.id === trackId);
    return after.tracks.some((t) => t.id === trackId) || !was ? [] : [{ type: "add_track", track: structuredClone(was), index: before.tracks.indexOf(was) }];
  };
  const restore = (was: Clip): TimelineOp[] => [{ type: "add_clip", clip: structuredClone(was) }, ...(was.ramp ? [{ type: "set_speed" as const, id: was.id, speed: was.speed ?? 1, to: was.ramp.to, ...(was.ramp.mid ? { mid: was.ramp.mid } : {}) }] : [])];
  for (const track of after.tracks) if (!before.tracks.some((t) => t.id === track.id)) out.push({ key: `track+:${track.id}`, text: `多了一条轨“${track.name}”`, revert: [...(after.clips.some((c) => c.trackId === track.id) ? [{ type: "delete_clips" as const, ids: after.clips.filter((c) => c.trackId === track.id).map((c) => c.id) }] : []), { type: "remove_track", id: track.id }] });
  for (const track of before.tracks) if (!after.tracks.some((t) => t.id === track.id)) out.push({ key: `track-:${track.id}`, text: `少了一条轨“${track.name}”`, revert: ensureTrack(track.id) });
  for (const c of [...after.clips].sort((a, b) => a.start - b.start)) {
    const was = old.get(c.id);
    if (!was) {
      out.push({ key: `clip+:${c.id}`, text: `多了${quote(c)}：在${trackName(after, c.trackId)}的第 ${c.start} 秒，长 ${c.duration} 秒`, revert: [{ type: "delete_clips", ids: [c.id] }] });
      continue;
    }
    const changes: string[] = [];
    if (was.trackId !== c.trackId) changes.push(`从${trackName(before, was.trackId)}换到${trackName(after, c.trackId)}`);
    if (was.start !== c.start) changes.push(`从第 ${was.start} 秒挪到第 ${c.start} 秒`);
    if (was.duration !== c.duration) changes.push(`长度从 ${was.duration} 秒变成 ${c.duration} 秒`);
    if (was.offset !== c.offset) changes.push(`素材起点从 ${was.offset} 秒变成 ${c.offset} 秒`);
    if (speedOf(was) !== speedOf(c)) changes.push(`速度从 ${speedOf(was)}× 变成 ${speedOf(c)}×`);
    if (was.name !== c.name) changes.push(`改名（原来叫“${was.name}”）`);
    const touched = [
      was.volume !== c.volume || was.fadeIn !== c.fadeIn || was.fadeOut !== c.fadeOut ? "声音" : "",
      !same(was.transition, c.transition) ? "转场" : "",
      !same(was.keys, c.keys) ? "关键帧" : "",
      !same(was.mask, c.mask) ? "蒙版" : "",
      !same(was.color, c.color) ? "调色" : "",
      !same(was.text, c.text) || !same(was.motion, c.motion) || was.src !== c.src ? "内容" : "",
    ].filter(Boolean);
    if (touched.length) changes.push(`改了${touched.join("、")}`);
    if (changes.length) out.push({ key: `clip~:${c.id}`, text: `${quote(c)}：${changes.join("，")}`, revert: [...ensureTrack(was.trackId), { type: "delete_clips", ids: [c.id] }, ...restore(was)] });
  }
  for (const c of [...before.clips].sort((a, b) => a.start - b.start)) if (!now.has(c.id)) out.push({ key: `clip-:${c.id}`, text: `少了${quote(c)}（原来在${trackName(before, c.trackId)}的第 ${c.start} 秒）`, revert: [...ensureTrack(c.trackId), ...restore(c)] });
  for (const track of after.tracks) {
    const was = before.tracks.find((t) => t.id === track.id);
    if (was && !(was.name === track.name && !!was.off === !!track.off && !!was.locked === !!track.locked && (was.volume ?? 1) === (track.volume ?? 1) && same(readFx(was.fx ?? {}), readFx(track.fx ?? {})))) {
      out.push({ key: `track~:${track.id}`, text: `“${track.name}”这条轨的设置变了`, revert: [{ type: "update_track", id: track.id, patch: { name: was.name, off: !!was.off, locked: !!was.locked, volume: was.volume ?? 1, fx: was.fx ? structuredClone(was.fx) : readFx({})! } }] });
    }
  }
  return out;
}

/** 交给智能体的话：按还没处理的审片意见改这条时间线。 */
export function reviewFixText(comments: Array<{ t: number; text: string; done: boolean }>): string {
  const open = comments.filter((c) => !c.done).sort((a, b) => a.t - b.t);
  const at = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, "0")}`;
  return [
    `按下面这 ${open.length} 条审片意见改这条时间线。时间是时间线上的位置。`,
    ...open.map((c) => `- ${at(c.t)} ${c.text}`),
    "先用 timeline_get_state 看清楚每条意见对应的是哪个片段，再一次把改动交上来。看不了画面、听不了声音的地方（比如“这里太暗”“这句听不清”），能用调色、音量这类操作改的就改；改不了的直接告诉我，不要假装改好了。",
    "改完以后，不要自己把意见标成已处理，我看过再勾。",
  ].join("\n");
}

/** 两个版本差在哪，一处一句话。 */
export function diffTimelines(before: Pick<Timeline, "tracks" | "clips">, after: Pick<Timeline, "tracks" | "clips">): string[] {
  return diffItems(before, after).map((d) => d.text);
}
