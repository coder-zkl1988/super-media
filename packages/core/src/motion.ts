/**
 * 动效块：标题、人名条、数字、图表这些会动的图形。
 *
 * 每个块是一个纯函数：给它参数和“第几秒”，它就在画布上画出那一帧。同样的输入永远画出同样的帧，
 * 不读时钟、不用随机数，所以可以一帧一帧渲染成视频，也可以随便跳着预览。
 * 块都是内置的，用户改的是参数，不是代码。
 */
import { parseExpr } from "./expr";

/** 画图要用到的那一小部分画布接口。浏览器里的 2D 画布直接就能用。 */
export interface Pen {
  fillStyle: string | object;
  strokeStyle: string | object;
  lineWidth: number;
  font: string;
  textAlign: string;
  textBaseline: string;
  globalAlpha: number;
  save(): void;
  restore(): void;
  beginPath(): void;
  rect(x: number, y: number, w: number, h: number): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  arc(x: number, y: number, r: number, a0: number, a1: number): void;
  clip(): void;
  fill(): void;
  stroke(): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  fillText(text: string, x: number, y: number): void;
  measureText(text: string): { width: number };
}

export type BrandFont = "sans" | "serif" | "round" | "mono";
export const BRAND_FONT_LABEL: Record<BrandFont, string> = { sans: "黑体", serif: "宋体", round: "圆体", mono: "等宽" };
const FONT_STACK: Record<BrandFont, string> = {
  sans: '"PingFang SC", "Noto Sans SC", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif',
  serif: '"Songti SC", "Noto Serif SC", "Noto Serif CJK SC", "SimSun", serif',
  round: '"Yuanti SC", "HarmonyOS Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif',
  mono: '"JetBrains Mono", "SF Mono", "Cascadia Mono", "Noto Sans Mono CJK SC", monospace',
};

/** 品牌套件：一个项目里所有动效块共用的颜色和字体。 */
export interface Brand {
  /** 主色：色块、条、柱子。 */
  primary: string;
  /** 点缀色：细线、强调的数字。 */
  accent: string;
  /** 压在主色上的字。 */
  onPrimary: string;
  /** 直接压在画面上的字。 */
  text: string;
  font: BrandFont;
}
export const DEFAULT_BRAND: Brand = { primary: "#171717", accent: "#ffc53d", onPrimary: "#ffffff", text: "#ffffff", font: "sans" };

const isColor = (v: unknown): v is string => typeof v === "string" && /^#[0-9a-fA-F]{6}$/.test(v);

export function readBrand(input: unknown): Brand {
  const o = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
  return {
    primary: isColor(o.primary) ? o.primary : DEFAULT_BRAND.primary,
    accent: isColor(o.accent) ? o.accent : DEFAULT_BRAND.accent,
    onPrimary: isColor(o.onPrimary) ? o.onPrimary : DEFAULT_BRAND.onPrimary,
    text: isColor(o.text) ? o.text : DEFAULT_BRAND.text,
    font: (["sans", "serif", "round", "mono"] as const).find((f) => f === o.font) ?? DEFAULT_BRAND.font,
  };
}

export interface MotionField {
  key: string;
  label: string;
  /** lines 是一行一条的多行文字；code 是代码，保留缩进。 */
  type: "text" | "lines" | "number" | "code";
  default: string | number;
  hint?: string;
}

export interface MotionBlock {
  id: string;
  label: string;
  group: "标题" | "信息" | "数据" | "收尾" | "专项";
  description: string;
  /** 默认多长（秒）。 */
  seconds: number;
  fields: MotionField[];
}

export type MotionParams = Record<string, string | number>;

export const MOTION_BLOCKS: MotionBlock[] = [
  { id: "title", label: "大标题", group: "标题", description: "一条线划开，标题从线下面升上来。", seconds: 4, fields: [{ key: "title", label: "标题", type: "text", default: "冬天露营指南" }, { key: "subtitle", label: "副标题", type: "text", default: "零下十度也睡得暖" }] },
  { id: "chapter", label: "章节卡", group: "标题", description: "大号的序号加章节名，适合分段。", seconds: 3, fields: [{ key: "number", label: "序号", type: "text", default: "01" }, { key: "title", label: "章节名", type: "text", default: "先说保暖" }] },
  { id: "lower-third", label: "人名条", group: "信息", description: "左下角滑出来的名字和身份。", seconds: 4, fields: [{ key: "name", label: "名字", type: "text", default: "小满" }, { key: "role", label: "身份", type: "text", default: "户外领队" }] },
  { id: "bullets", label: "要点列表", group: "信息", description: "几条要点一条接一条出来。", seconds: 6, fields: [{ key: "title", label: "标题", type: "text", default: "出发前检查" }, { key: "items", label: "要点", type: "lines", default: "睡袋温标\n防潮垫\n一壶热水", hint: "一行一条，最多 5 条" }] },
  { id: "quote", label: "引用", group: "信息", description: "一句话放大，下面是出处。", seconds: 5, fields: [{ key: "text", label: "这句话", type: "lines", default: "冷不是问题，\n湿才是。" }, { key: "author", label: "出处", type: "text", default: "老营员的话" }] },
  { id: "counter", label: "数字滚动", group: "数据", description: "一个数字从小滚到大。", seconds: 4, fields: [{ key: "from", label: "从", type: "number", default: 0 }, { key: "to", label: "到", type: "number", default: 1280 }, { key: "unit", label: "单位", type: "text", default: "米" }, { key: "label", label: "说明", type: "text", default: "今晚营地的海拔" }] },
  { id: "bars", label: "柱状图", group: "数据", description: "几根柱子长出来，带数值。", seconds: 5, fields: [{ key: "title", label: "标题", type: "text", default: "睡袋舒适温标" }, { key: "items", label: "数据", type: "lines", default: "夏季款:10\n三季款:0\n冬季款:-12", hint: "一行一条，写成 名字:数值，最多 6 条" }] },
  { id: "end-card", label: "片尾", group: "收尾", description: "一句结束语和一个行动按钮。", seconds: 4, fields: [{ key: "headline", label: "结束语", type: "text", default: "下期见" }, { key: "action", label: "按钮上的字", type: "text", default: "关注" }, { key: "handle", label: "账号", type: "text", default: "@小满去露营" }] },
  { id: "code", label: "代码", group: "专项", description: "一个编辑器窗口，代码一个字一个字敲出来，带简单的着色。", seconds: 6, fields: [{ key: "title", label: "文件名", type: "text", default: "pack.py" }, { key: "code", label: "代码", type: "code", default: 'def pack(night_temp):\n    bag = "三季款"\n    if night_temp < 0:\n        bag = "冬季款"  # 留 5 度余量\n    return [bag, "防潮垫", "热水"]', hint: "最多 14 行，每行 64 个字符" }] },
  { id: "plot", label: "函数图像", group: "专项", description: "坐标轴先出来，曲线从左画到右。", seconds: 5, fields: [{ key: "expr", label: "y =", type: "text", default: "sin(x) * x / 2", hint: "能用 x、数字、+ - * / ^、括号、pi、e，和 sin cos tan exp ln log sqrt abs" }, { key: "from", label: "x 从", type: "number", default: -8 }, { key: "to", label: "x 到", type: "number", default: 8 }, { key: "label", label: "说明", type: "text", default: "振幅随距离变大" }] },
  { id: "formula", label: "公式推导", group: "专项", description: "几行式子一行一行出来，最后一行划重点。", seconds: 6, fields: [{ key: "steps", label: "每一步", type: "lines", default: "热量 = 质量 × 比热 × 温差\n= 0.5 × 4.2 × 80\n= 168 千焦", hint: "一行一步，最多 6 行。上下标直接用 ² ₁ 这样的字符" }] },
];

/** 把参数收拾干净：只留这个块认识的字段，长度和范围都有上限。 */
export function readMotionParams(blockId: string, input: unknown): MotionParams {
  const block = MOTION_BLOCKS.find((b) => b.id === blockId);
  if (!block) throw new Error("没有这个动效块。");
  const o = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
  const out: MotionParams = {};
  for (const field of block.fields) {
    const v = o[field.key];
    if (field.type === "number") out[field.key] = typeof v === "number" && Number.isFinite(v) ? Math.max(-1e9, Math.min(1e9, v)) : (field.default as number);
    else if (field.type === "code") out[field.key] = typeof v === "string" ? v.replace(/\r/g, "").replace(/\t/g, "    ").split("\n").map((l) => l.trimEnd().slice(0, 64)).slice(0, 14).join("\n").replace(/\n+$/, "") : (field.default as string);
    else if (field.type === "lines") out[field.key] = typeof v === "string" ? v.split("\n").map((l) => l.trim().slice(0, 40)).filter(Boolean).slice(0, 6).join("\n") : (field.default as string);
    else out[field.key] = typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, 60) : (field.default as string);
  }
  return out;
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
/** 先快后慢。 */
const ease = (v: number) => 1 - (1 - clamp01(v)) ** 3;
/** 从 start 秒开始、用 len 秒走完的进度（0 到 1，带缓动）。 */
const span = (t: number, start: number, len: number) => ease((t - start) / len);
const OUT = 0.4;

/** 画一帧。t 是这个块里的第几秒，duration 是它一共多长。背景是透明的，直接盖在画面上。 */
export function drawMotion(pen: Pen, blockId: string, params: MotionParams, brand: Brand, width: number, height: number, t: number, duration: number): void {
  const u = Math.min(width, height) / 1080;
  const family = FONT_STACK[brand.font];
  const font = (px: number, weight = 700) => `${weight} ${Math.round(px * u)}px ${family}`;
  const str = (key: string) => String(params[key] ?? "");
  const lines = (key: string) => str(key).split("\n").filter(Boolean);
  // 结尾统一淡出，免得硬生生消失。
  const leave = clamp01((duration - t) / OUT);
  const shadowed = (text: string, x: number, y: number, color: string) => {
    pen.fillStyle = "rgba(0,0,0,0.45)";
    pen.fillText(text, x + 2 * u, y + 3 * u);
    pen.fillStyle = color;
    pen.fillText(text, x, y);
  };
  /** 文字从一条看不见的线下面升上来。 */
  const rise = (text: string, x: number, baseline: number, size: number, progress: number, color: string, align = "left") => {
    pen.save();
    pen.beginPath();
    pen.rect(0, baseline - size * u * 1.25, width, size * u * 1.55);
    pen.clip();
    pen.font = font(size);
    pen.textAlign = align;
    pen.textBaseline = "alphabetic";
    shadowed(text, x, baseline + (1 - progress) * size * u * 1.3, color);
    pen.restore();
  };

  pen.save();
  pen.globalAlpha = leave;

  if (blockId === "title") {
    const cx = width / 2;
    const cy = height * 0.5;
    const line = span(t, 0, 0.6);
    pen.fillStyle = brand.accent;
    pen.fillRect(cx - (line * 360 * u) / 2, cy + 18 * u, line * 360 * u, 6 * u);
    rise(str("title"), cx, cy - 10 * u, 112, span(t, 0.25, 0.7), brand.text, "center");
    pen.globalAlpha = leave * span(t, 0.8, 0.6);
    pen.font = font(44, 500);
    pen.textAlign = "center";
    pen.textBaseline = "alphabetic";
    shadowed(str("subtitle"), cx, cy + 92 * u, brand.text);
  } else if (blockId === "chapter") {
    const x = width * 0.1;
    const cy = height * 0.5;
    const wipe = span(t, 0, 0.6);
    pen.fillStyle = brand.primary;
    pen.fillRect(0, cy - 130 * u, width * wipe, 260 * u);
    pen.font = font(170);
    const numberWidth = pen.measureText(str("number")).width;
    rise(str("number"), x, cy + 58 * u, 170, span(t, 0.2, 0.6), brand.accent);
    rise(str("title"), x + numberWidth + 44 * u, cy + 30 * u, 84, span(t, 0.4, 0.6), brand.onPrimary);
  } else if (blockId === "lower-third") {
    const x = width * 0.06;
    const y = height * 0.8;
    pen.font = font(56);
    const nameWidth = pen.measureText(str("name")).width;
    pen.font = font(34, 500);
    const roleWidth = pen.measureText(str("role")).width;
    const w = Math.max(nameWidth, roleWidth) + 76 * u;
    const slide = span(t, 0, 0.5);
    pen.save();
    pen.beginPath();
    pen.rect(x, y - 96 * u, w * slide, 170 * u);
    pen.clip();
    pen.fillStyle = brand.primary;
    pen.fillRect(x, y - 96 * u, w, 170 * u);
    pen.fillStyle = brand.accent;
    pen.fillRect(x, y - 96 * u, 10 * u, 170 * u);
    pen.textAlign = "left";
    pen.textBaseline = "alphabetic";
    pen.font = font(56);
    pen.fillStyle = brand.onPrimary;
    pen.fillText(str("name"), x + 38 * u, y - 14 * u);
    pen.globalAlpha = leave * span(t, 0.35, 0.5);
    pen.font = font(34, 500);
    pen.fillText(str("role"), x + 38 * u, y + 42 * u);
    pen.restore();
  } else if (blockId === "bullets") {
    const x = width * 0.1;
    const items = lines("items").slice(0, 5);
    const top = height * 0.5 - (items.length * 92 * u) / 2;
    rise(str("title"), x, top - 30 * u, 72, span(t, 0, 0.6), brand.text);
    pen.fillStyle = brand.accent;
    pen.fillRect(x, top - 6 * u, span(t, 0.2, 0.5) * 160 * u, 6 * u);
    items.forEach((item, i) => {
      const p = span(t, 0.6 + i * 0.45, 0.5);
      const y = top + 86 * u + i * 92 * u;
      pen.globalAlpha = leave * p;
      pen.fillStyle = brand.accent;
      pen.beginPath();
      pen.arc(x + 14 * u, y - 16 * u, 10 * u, 0, Math.PI * 2);
      pen.fill();
      pen.font = font(50, 500);
      pen.textAlign = "left";
      pen.textBaseline = "alphabetic";
      shadowed(item, x + 52 * u + (1 - p) * 40 * u, y, brand.text);
    });
  } else if (blockId === "quote") {
    const cx = width / 2;
    const rows = lines("text").slice(0, 4);
    const top = height * 0.5 - (rows.length * 104 * u) / 2;
    pen.globalAlpha = leave * span(t, 0, 0.5);
    pen.font = font(220);
    pen.textAlign = "center";
    pen.textBaseline = "alphabetic";
    pen.fillStyle = brand.accent;
    pen.fillText("“", cx, top + 20 * u);
    pen.globalAlpha = leave;
    rows.forEach((row, i) => rise(row, cx, top + 110 * u + i * 104 * u, 80, span(t, 0.3 + i * 0.3, 0.6), brand.text, "center"));
    pen.globalAlpha = leave * span(t, 0.6 + rows.length * 0.3, 0.6);
    pen.font = font(38, 500);
    pen.textAlign = "center";
    shadowed(`— ${str("author")}`, cx, top + 110 * u + rows.length * 104 * u + 10 * u, brand.text);
  } else if (blockId === "counter") {
    const cx = width / 2;
    const cy = height * 0.5;
    const from = Number(params.from) || 0;
    const to = Number(params.to) || 0;
    // 滚动占前七成的时间，后面停住让人看清。小数位跟着目标值走。
    const decimals = Number.isInteger(from) && Number.isInteger(to) ? 0 : 1;
    const value = (from + (to - from) * span(t, 0.2, Math.max(0.5, duration * 0.7 - 0.2))).toFixed(decimals);
    pen.globalAlpha = leave * span(t, 0, 0.4);
    pen.font = font(200);
    pen.textAlign = "center";
    pen.textBaseline = "alphabetic";
    // 数字的宽度按目标值算，滚动时单位不会左右晃。
    const numberWidth = pen.measureText(to.toFixed(decimals)).width;
    shadowed(value, cx - 30 * u, cy + 40 * u, brand.accent);
    pen.font = font(64, 500);
    pen.textAlign = "left";
    shadowed(str("unit"), cx - 30 * u + numberWidth / 2 + 16 * u, cy + 40 * u, brand.text);
    pen.font = font(44, 500);
    pen.textAlign = "center";
    shadowed(str("label"), cx, cy + 130 * u, brand.text);
  } else if (blockId === "bars") {
    const items = lines("items").slice(0, 6).map((row) => {
      const at = row.lastIndexOf(":") >= 0 ? row.lastIndexOf(":") : row.lastIndexOf("：");
      return { name: at >= 0 ? row.slice(0, at).trim() : row, value: at >= 0 ? Number(row.slice(at + 1)) || 0 : 0 };
    });
    const x = width * 0.1;
    const w = width * 0.8;
    const top = height * 0.5 - (items.length * 96 * u) / 2;
    rise(str("title"), x, top - 36 * u, 64, span(t, 0, 0.6), brand.text);
    const max = Math.max(1, ...items.map((i) => Math.abs(i.value)));
    pen.font = font(40, 500);
    const labelWidth = Math.max(...items.map((i) => pen.measureText(i.name).width), 0) + 28 * u;
    items.forEach((item, i) => {
      const p = span(t, 0.4 + i * 0.25, 0.8);
      const y = top + 30 * u + i * 96 * u;
      const full = (w - labelWidth - 170 * u) * (Math.abs(item.value) / max);
      pen.globalAlpha = leave * span(t, 0.3 + i * 0.25, 0.4);
      pen.font = font(40, 500);
      pen.textAlign = "left";
      pen.textBaseline = "middle";
      shadowed(item.name, x, y + 28 * u, brand.text);
      pen.fillStyle = item.value < 0 ? brand.primary : brand.accent;
      pen.fillRect(x + labelWidth, y, Math.max(4 * u, full * p), 56 * u);
      pen.font = font(40);
      shadowed(String(Math.round(item.value * p * 10) / 10), x + labelWidth + Math.max(4 * u, full * p) + 18 * u, y + 28 * u, brand.text);
    });
  } else if (blockId === "end-card") {
    const cx = width / 2;
    const cy = height * 0.5;
    rise(str("headline"), cx, cy - 60 * u, 120, span(t, 0, 0.7), brand.text, "center");
    const pop = span(t, 0.5, 0.5);
    pen.font = font(48);
    const w = pen.measureText(str("action")).width + 110 * u;
    pen.globalAlpha = leave * pop;
    pen.fillStyle = brand.accent;
    pen.fillRect(cx - (w * (0.8 + 0.2 * pop)) / 2, cy + 10 * u, w * (0.8 + 0.2 * pop), 96 * u);
    pen.fillStyle = brand.primary;
    pen.textAlign = "center";
    pen.textBaseline = "middle";
    pen.fillText(str("action"), cx, cy + 60 * u);
    pen.globalAlpha = leave * span(t, 0.9, 0.5);
    pen.font = font(40, 500);
    pen.textBaseline = "alphabetic";
    shadowed(str("handle"), cx, cy + 180 * u, brand.text);
  } else if (blockId === "code") {
    const rows = str("code").split("\n");
    const mono = (px: number, weight = 500) => `${weight} ${Math.round(px * u)}px ${FONT_STACK.mono}`;
    // 字号跟着代码走：尽量把窗口撑到画面的八成宽，行数多了再往回缩，别顶出画面。
    const cols = Math.max(...rows.map((r) => r.length), 24);
    const size = Math.max(22, Math.min(60, (width * 0.8) / u / (cols * 0.62 + 4), ((height * 0.84) / u - 150) / (rows.length * 1.5)));
    const lineHeight = size * 1.5 * u;
    pen.font = mono(size);
    const charWidth = pen.measureText("m").width;
    const w = Math.min(width * 0.86, Math.max(...rows.map((r) => r.length), 24) * charWidth + 150 * u);
    const h = rows.length * lineHeight + 150 * u;
    const x = (width - w) / 2;
    const y = (height - h) / 2 + (1 - span(t, 0, 0.5)) * 40 * u;
    pen.globalAlpha = leave * span(t, 0, 0.4);
    pen.fillStyle = "#15191b";
    pen.fillRect(x, y, w, h);
    pen.fillStyle = "#23292c";
    pen.fillRect(x, y, w, 64 * u);
    ["#ff5f57", "#febc2e", "#28c840"].forEach((color, i) => {
      pen.fillStyle = color;
      pen.beginPath();
      pen.arc(x + 34 * u + i * 30 * u, y + 32 * u, 9 * u, 0, Math.PI * 2);
      pen.fill();
    });
    pen.font = mono(26);
    pen.textAlign = "center";
    pen.textBaseline = "middle";
    pen.fillStyle = "#9aa3a0";
    pen.fillText(str("title"), x + w / 2, y + 32 * u);
    // 打字：从 0.5 秒开始，到结尾前 1.2 秒打完，中间匀速。
    const total = rows.reduce((n, r) => n + r.length, 0);
    let budget = Math.floor(total * clamp01((t - 0.5) / Math.max(0.5, duration - 1.7)));
    pen.font = mono(size);
    pen.textAlign = "left";
    pen.textBaseline = "alphabetic";
    let caret: [number, number] | null = [x + 96 * u, y + 64 * u + lineHeight];
    rows.forEach((row, i) => {
      const baseline = y + 64 * u + (i + 1) * lineHeight + 4 * u;
      pen.fillStyle = "#59615e";
      pen.textAlign = "right";
      if (budget > 0 || i === 0) pen.fillText(String(i + 1), x + 70 * u, baseline);
      pen.textAlign = "left";
      let col = 0;
      for (const token of tokenize(row)) {
        if (budget <= 0) break;
        const shown = token.text.slice(0, budget);
        budget -= shown.length;
        pen.fillStyle = { word: "#e6e9e7", key: brand.accent, text: "#f2a65a", note: "#6f7a76", num: "#7fc8f8" }[token.kind];
        pen.fillText(shown, x + 96 * u + col * charWidth, baseline);
        col += shown.length;
      }
      if (col > 0 || (i === 0 && budget === 0)) caret = [x + 96 * u + col * charWidth, baseline];
    });
    // 光标每半秒闪一下。闪不闪只看 t，不看时钟。
    if (caret && Math.floor(t * 2) % 2 === 0) {
      pen.fillStyle = brand.accent;
      pen.fillRect(caret[0] + 2 * u, caret[1] - size * u * 0.85, 4 * u, size * u);
    }
  } else if (blockId === "plot") {
    const x0 = width * 0.12;
    const y0 = height * 0.2;
    const w = width * 0.76;
    const h = height * 0.56;
    const from = Number(params.from);
    const to = Number(params.to);
    let fn: ((x: number) => number) | null = null;
    let problem = "";
    try {
      fn = parseExpr(str("expr"));
      if (!(to > from)) throw new Error("“x 到”要比“x 从”大。");
    } catch (error) {
      problem = (error as Error).message;
    }
    const N = 240;
    const points = fn ? Array.from({ length: N + 1 }, (_, i) => fn!(from + ((to - from) * i) / N)) : [];
    const finite = points.filter((v) => Number.isFinite(v));
    const lo = Math.min(0, ...finite);
    const hi = Math.max(0, ...finite);
    const range = hi - lo || 1;
    const px = (i: number) => x0 + (w * i) / N;
    const py = (v: number) => y0 + h - ((Math.max(lo, Math.min(hi, v)) - lo) / range) * h;
    const axes = span(t, 0, 0.6);
    pen.strokeStyle = "rgba(255,255,255,0.75)";
    pen.lineWidth = 3 * u;
    pen.beginPath();
    pen.moveTo(x0, py(0));
    pen.lineTo(x0 + w * axes, py(0));
    if (from < 0 && to > 0) {
      const ax = x0 + (w * -from) / (to - from);
      pen.moveTo(ax, y0 + h);
      pen.lineTo(ax, y0 + h - h * axes);
    }
    pen.stroke();
    pen.font = font(30, 500);
    pen.textBaseline = "alphabetic";
    pen.globalAlpha = leave * axes;
    pen.textAlign = "left";
    shadowed(String(from), x0, y0 + h + 44 * u, brand.text);
    pen.textAlign = "right";
    shadowed(String(to), x0 + w, y0 + h + 44 * u, brand.text);
    pen.globalAlpha = leave;
    if (problem) {
      pen.font = font(40, 500);
      pen.textAlign = "center";
      shadowed(problem, width / 2, height / 2, brand.text);
    } else {
      const drawn = Math.floor(N * clamp01((t - 0.5) / Math.max(0.5, duration - 2)));
      pen.strokeStyle = brand.accent;
      pen.lineWidth = 7 * u;
      pen.beginPath();
      let down = false;
      for (let i = 0; i <= drawn; i += 1) {
        // 断开的地方（比如 tan 的渐近线、根号下是负数）不连线。
        if (!Number.isFinite(points[i]!)) {
          down = false;
          continue;
        }
        if (down) pen.lineTo(px(i), py(points[i]!));
        else pen.moveTo(px(i), py(points[i]!));
        down = true;
      }
      pen.stroke();
      if (drawn < N && Number.isFinite(points[drawn]!)) {
        pen.fillStyle = brand.accent;
        pen.beginPath();
        pen.arc(px(drawn), py(points[drawn]!), 12 * u, 0, Math.PI * 2);
        pen.fill();
      }
    }
    pen.globalAlpha = leave * span(t, 0.2, 0.6);
    pen.font = font(52);
    pen.textAlign = "left";
    shadowed(`y = ${str("expr")}`, x0, y0 - 40 * u, brand.text);
    pen.globalAlpha = leave * span(t, duration - 1.6, 0.6);
    pen.font = font(38, 500);
    pen.textAlign = "right";
    shadowed(str("label"), x0 + w, y0 - 44 * u, brand.text);
  } else if (blockId === "formula") {
    const rows = lines("steps").slice(0, 6);
    const cx = width / 2;
    const gap = 118 * u;
    const top = height / 2 - ((rows.length - 1) * gap) / 2;
    const each = Math.max(0.6, (duration - 1.6) / Math.max(1, rows.length));
    rows.forEach((row, i) => {
      const p = span(t, 0.2 + i * each, 0.6);
      const last = i === rows.length - 1;
      pen.globalAlpha = leave * p * (last || t < 0.2 + (i + 1) * each ? 1 : 0.55);
      pen.font = `${last ? 700 : 500} ${Math.round((last ? 92 : 76) * u)}px ${FONT_STACK.serif}`;
      pen.textAlign = "center";
      pen.textBaseline = "middle";
      shadowed(row, cx, top + i * gap + (1 - p) * 30 * u, last ? brand.accent : brand.text);
      if (last) {
        const mark = span(t, 0.2 + i * each + 0.5, 0.5);
        const lineWidth = pen.measureText(row).width;
        pen.fillStyle = brand.accent;
        pen.fillRect(cx - lineWidth / 2, top + i * gap + 62 * u, lineWidth * mark, 6 * u);
      }
    });
  } else {
    pen.restore();
    throw new Error("没有这个动效块。");
  }
  pen.restore();
}

const KEYWORDS = new Set("def return if else elif for while in import from class const let var function async await try catch except finally new not and or true false none null fn pub use match type interface export".split(" "));

/** 给一行代码粗粗分个类，好上色：关键字、字符串、注释、数字、其他。不追求像编辑器那么准。 */
export function tokenize(line: string): Array<{ kind: "word" | "key" | "text" | "note" | "num"; text: string }> {
  const out: Array<{ kind: "word" | "key" | "text" | "note" | "num"; text: string }> = [];
  let rest = line;
  while (rest) {
    const note = /^(#|\/\/).*/.exec(rest);
    const text = /^("([^"\\]|\\.)*"?|'([^'\\]|\\.)*'?)/.exec(rest);
    const num = /^\d+(\.\d+)?/.exec(rest);
    const word = /^[A-Za-z_\u4e00-\u9fff][\w\u4e00-\u9fff]*/.exec(rest);
    const [kind, value] = note ? (["note", note[0]] as const) : text ? (["text", text[0]] as const) : num ? (["num", num[0]] as const) : word ? ([KEYWORDS.has(word[0].toLowerCase()) ? "key" : "word", word[0]] as const) : (["word", rest[0]!] as const);
    const last = out[out.length - 1];
    if (last && last.kind === kind && kind === "word") last.text += value;
    else out.push({ kind, text: value });
    rest = rest.slice(value.length);
  }
  return out;
}

/** 记在片段上的动效信息：是哪个块、填了什么。以后要改参数时靠它重新渲染。 */
export interface MotionSpec {
  block: string;
  params: MotionParams;
  brand: Brand;
}
