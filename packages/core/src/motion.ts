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
  closePath(): void;
  translate(x: number, y: number): void;
  rotate(angle: number): void;
  scale(x: number, y: number): void;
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
  /** lines 是一行一条的多行文字；code 是代码，保留缩进；choice 是几个里选一个；multi 是几个里选几个（存成逗号隔开）。 */
  type: "text" | "lines" | "number" | "code" | "choice" | "multi";
  default: string | number;
  hint?: string;
  /** choice、multi 的选项：[值, 给人看的名字]。 */
  options?: Array<[string, string]>;
  /** 数字的范围。 */
  min?: number;
  max?: number;
}

/** 块里能单独控制的一层：藏起来、晚一点出来、换一种入场。text 表示这一层是字，能换入场风格。 */
export interface MotionLayer {
  id: string;
  label: string;
  text?: boolean;
}

/** 设计稿上的分类。“转场”这里是盖在两个镜头之间的图形，时间线上的转场还在时间线里。 */
export const MOTION_GROUPS = ["标题与片名", "动态字幕", "转场", "图表与数据", "地图路线", "3D 与运镜", "叠层与贴纸", "界面演示", "片头片尾", "专项"] as const;
export type MotionGroup = (typeof MOTION_GROUPS)[number];

export interface MotionBlock {
  id: string;
  label: string;
  group: MotionGroup;
  description: string;
  /** 默认多长（秒）。 */
  seconds: number;
  fields: MotionField[];
  layers?: MotionLayer[];
}

export type MotionParams = Record<string, string | number>;

/** 字的入场风格。升起是原来的样子。 */
export const TEXT_STYLES: Array<[string, string]> = [
  ["rise", "升起"],
  ["type", "逐字打出"],
  ["ink", "墨迹晕开"],
  ["parallax", "层次视差"],
  ["metal", "金属辉光"],
  ["paper", "剪纸拼贴"],
];
const style = (fallback = "rise"): MotionField => ({ key: "style", label: "入场", type: "choice", default: fallback, options: TEXT_STYLES });
const choice = (key: string, label: string, options: Array<[string, string]>, fallback = options[0]![0]): MotionField => ({ key, label, type: "choice", default: fallback, options });
const num = (key: string, label: string, fallback: number, min: number, max: number, hint?: string): MotionField => ({ key, label, type: "number", default: fallback, min, max, ...(hint ? { hint } : {}) });

export const THEATER_PROPS: Array<[string, string]> = [
  ["crank", "曲柄"],
  ["gauge", "仪表"],
  ["funnel", "漏斗"],
  ["slot", "投币口"],
  ["lever", "拉杆"],
  ["box", "箱子"],
];

export const MOTION_BLOCKS: MotionBlock[] = [
  { id: "title", label: "大标题", group: "标题与片名", description: "一条线划开，标题从线下面升上来。", seconds: 4, fields: [{ key: "title", label: "标题", type: "text", default: "冬天露营指南" }, { key: "subtitle", label: "副标题", type: "text", default: "零下十度也睡得暖" }, style()], layers: [{ id: "rule", label: "下划线" }, { id: "title", label: "主标题", text: true }, { id: "subtitle", label: "副标题", text: true }] },
  { id: "chapter", label: "章节卡", group: "标题与片名", description: "大号的序号加章节名，适合分段。", seconds: 3, fields: [{ key: "number", label: "序号", type: "text", default: "01" }, { key: "title", label: "章节名", type: "text", default: "先说保暖" }, style()], layers: [{ id: "band", label: "色带" }, { id: "number", label: "序号", text: true }, { id: "title", label: "章节名", text: true }] },
  { id: "captions", label: "跟读字幕", group: "动态字幕", description: "一句一句出来，读到哪个字哪个字变色。", seconds: 6, fields: [{ key: "lines", label: "字幕", type: "lines", default: "清晨五点出发\n山脊上的风很大\n终于看到了日出", hint: "一行一句，最多 6 句，平均分这段时间" }, style("type"), choice("position", "放在", [["bottom", "下面"], ["middle", "中间"]])] },
  { id: "quote", label: "引用", group: "动态字幕", description: "一句话放大，下面是出处。", seconds: 5, fields: [{ key: "text", label: "这句话", type: "lines", default: "冷不是问题，\n湿才是。" }, { key: "author", label: "出处", type: "text", default: "老营员的话" }, style()], layers: [{ id: "mark", label: "引号" }, { id: "text", label: "这句话", text: true }, { id: "author", label: "出处", text: true }] },
  { id: "wipe", label: "色块划过", group: "转场", description: "品牌色的色块盖过画面再让开，放在两个镜头的接口上。", seconds: 1.2, fields: [choice("direction", "方向", [["right", "从左往右"], ["up", "从下往上"], ["center", "从中间打开"]]), { key: "label", label: "盖满时的字", type: "text", default: "", hint: "可以不写" }] },
  { id: "counter", label: "数字滚动", group: "图表与数据", description: "一个数字从小滚到大。", seconds: 4, fields: [{ key: "from", label: "从", type: "number", default: 0 }, { key: "to", label: "到", type: "number", default: 1280 }, { key: "unit", label: "单位", type: "text", default: "米" }, { key: "label", label: "说明", type: "text", default: "今晚营地的海拔" }] },
  { id: "bars", label: "柱状图", group: "图表与数据", description: "几根柱子长出来，带数值。", seconds: 5, fields: [{ key: "title", label: "标题", type: "text", default: "睡袋舒适温标" }, { key: "items", label: "数据", type: "lines", default: "夏季款:10\n三季款:0\n冬季款:-12", hint: "一行一条，写成 名字:数值，最多 6 条" }] },
  { id: "bullets", label: "要点列表", group: "图表与数据", description: "几条要点一条接一条出来。", seconds: 6, fields: [{ key: "title", label: "标题", type: "text", default: "出发前检查" }, { key: "items", label: "要点", type: "lines", default: "睡袋温标\n防潮垫\n一壶热水", hint: "一行一条，最多 5 条" }] },
  { id: "route", label: "路线", group: "地图路线", description: "几个地方连成一条路，一个点沿着走过去，走到哪亮哪。没有底图，是示意。", seconds: 6, fields: [{ key: "title", label: "标题", type: "text", default: "去雪山的路" }, { key: "places", label: "地方", type: "lines", default: "成都:104.07,30.67\n雅安:103.04,30.01\n康定:101.96,30.05\n新都桥:101.49,30.05", hint: "一行一个，最多 6 个。写成 名字:经度,纬度 会按真实方位摆、算直线距离；只写名字就自动排开" }] },
  { id: "depth", label: "纵深穿梭", group: "3D 与运镜", description: "几个词摆在不同远近，镜头推进、横移或绕着转。", seconds: 5, fields: [{ key: "words", label: "词", type: "lines", default: "雪山\n星空\n日出\n和你", hint: "一行一个，最多 6 个，最后一个停在正中间" }, choice("move", "运镜", [["push", "推进"], ["truck", "横移"], ["orbit", "环绕"]])] },
  { id: "lower-third", label: "人名条", group: "叠层与贴纸", description: "左下角滑出来的名字和身份。", seconds: 4, fields: [{ key: "name", label: "名字", type: "text", default: "小满" }, { key: "role", label: "身份", type: "text", default: "户外领队" }], layers: [{ id: "bar", label: "底条" }, { id: "name", label: "名字", text: true }, { id: "role", label: "身份", text: true }] },
  { id: "callout", label: "圈注", group: "叠层与贴纸", description: "在画面上圈出一个地方，拉一根箭头写上说明。", seconds: 4, fields: [{ key: "label", label: "说明", type: "text", default: "日出从这里出来" }, num("x", "横向位置 %", 62, 5, 95), num("y", "纵向位置 %", 38, 5, 95), choice("shape", "形状", [["circle", "圈"], ["box", "框"], ["arrow", "只要箭头"]])] },
  { id: "sticker", label: "贴纸", group: "叠层与贴纸", description: "一张贴纸弹出来，轻轻晃。", seconds: 4, fields: [{ key: "text", label: "大字", type: "text", default: "必去" }, { key: "sub", label: "小字", type: "text", default: "海拔 4298 米" }, choice("shape", "样子", [["badge", "圆章"], ["bubble", "对话框"], ["tag", "标签"]]), num("x", "横向位置 %", 76, 5, 95), num("y", "纵向位置 %", 28, 5, 95)] },
  { id: "ui-clicks", label: "点击演示", group: "界面演示", description: "一个软件窗口，光标照着步骤输入、点按钮。界面是画出来的示意，不是录屏。", seconds: 7, fields: [{ key: "app", label: "窗口标题", type: "text", default: "订票" }, { key: "steps", label: "步骤", type: "lines", default: "输入 雪山\n点 搜索\n点 明早 5:30\n点 确认下单", hint: "一行一步，最多 6 步。“输入 什么”是在搜索框里打字，“点 什么”是点一个写着这几个字的按钮" }] },
  { id: "end-card", label: "片尾", group: "片头片尾", description: "一句结束语和一个行动按钮。", seconds: 4, fields: [{ key: "headline", label: "结束语", type: "text", default: "下期见" }, { key: "action", label: "按钮上的字", type: "text", default: "关注" }, { key: "handle", label: "账号", type: "text", default: "@小满去露营" }, style()], layers: [{ id: "headline", label: "结束语", text: true }, { id: "button", label: "按钮" }, { id: "handle", label: "账号", text: true }] },
  {
    id: "code",
    label: "代码",
    group: "专项",
    description: "一个编辑器窗口，代码敲出来或者一行行出来，能高亮某几行、做改动前后对比、滚动跟随。",
    seconds: 6,
    fields: [
      { key: "title", label: "文件名", type: "text", default: "pack.py" },
      { key: "code", label: "代码", type: "code", default: 'def pack(night_temp):\n    bag = "三季款"\n    if night_temp < 0:\n        bag = "冬季款"  # 留 5 度余量\n    return [bag, "防潮垫", "热水"]', hint: "一般最多 14 行；滚动跟随最多 80 行；改动前后对比贴 git diff 那种 +、- 开头的行，最多 40 行。每行 64 个字符" },
      choice("mode", "怎么动", [["type", "逐字敲出"], ["lines", "逐行打出"], ["highlight", "高亮这几行"], ["diff", "改动前后对比"], ["scroll", "滚动跟随"]]),
      { key: "focus", label: "高亮第几行", type: "text", default: "", hint: "比如 3 或 3,5；不写就一行一行轮着亮。只在“高亮这几行”时用" },
      choice("theme", "外观", [["dark", "深色"], ["light", "浅色"]]),
      num("size", "字号", 0, 0, 60, "0 是自动"),
      choice("chrome", "标题栏", [["on", "带"], ["off", "不带"]]),
    ],
  },
  { id: "plot", label: "函数图像", group: "专项", description: "坐标轴先出来，曲线从左画到右。", seconds: 5, fields: [{ key: "expr", label: "y =", type: "text", default: "sin(x) * x / 2", hint: "能用 x、数字、+ - * / ^、括号、pi、e，和 sin cos tan exp ln log sqrt abs" }, { key: "from", label: "x 从", type: "number", default: -8 }, { key: "to", label: "x 到", type: "number", default: 8 }, { key: "label", label: "说明", type: "text", default: "振幅随距离变大" }] },
  { id: "formula", label: "公式推导", group: "专项", description: "几行式子一行一行出来，最后一行划重点。", seconds: 6, fields: [{ key: "steps", label: "每一步", type: "lines", default: "热量 = 质量 × 比热 × 温差\n= 0.5 × 4.2 × 80\n= 168 千焦", hint: "一行一步，最多 6 行。上下标直接用 ² ₁ 这样的字符" }] },
  { id: "geometry", label: "勾股定理", group: "专项", description: "写出公式、画三角形、标出三边、在三条边上拼方块、最后结论变色。", seconds: 8, fields: [num("a", "直角边 a", 3, 1, 30), num("b", "直角边 b", 4, 1, 30), { key: "formula", label: "公式", type: "text", default: "a² + b² = c²" }] },
  { id: "theater", label: "手绘小剧场", group: "专项", description: "一个小人摆弄机关，把一个道理一步一步演出来。全是会轻轻抖的矢量线条，不用生成模型。", seconds: 9, fields: [{ key: "idea", label: "想讲的道理", type: "lines", default: "先投进去一点时间\n仪表慢慢往上走\n拉一下，就有收获", hint: "一行一步，最多 4 步，每一步小人去摆弄一样道具" }, { key: "props", label: "道具", type: "multi", default: "slot,gauge,lever", options: THEATER_PROPS, hint: "按顺序轮着用" }, choice("paper", "底", [["paper", "纸"], ["clear", "透明"]])] },
];

/** 层的参数存在 params 里，键是 L.层.hide / L.层.delay / L.层.style。 */
export const layerKey = (layer: string, what: "hide" | "delay" | "style") => `L.${layer}.${what}`;

/** 把参数收拾干净：只留这个块认识的字段，长度和范围都有上限。 */
export function readMotionParams(blockId: string, input: unknown): MotionParams {
  const block = MOTION_BLOCKS.find((b) => b.id === blockId);
  if (!block) throw new Error("没有这个动效块。");
  const o = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
  const out: MotionParams = {};
  const mode = String(o.mode ?? "");
  for (const field of block.fields) {
    const v = o[field.key];
    if (field.type === "number") {
      const lo = field.min ?? -1e9;
      const hi = field.max ?? 1e9;
      out[field.key] = typeof v === "number" && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : (field.default as number);
    } else if (field.type === "choice") out[field.key] = typeof v === "string" && field.options!.some(([value]) => value === v) ? v : (field.default as string);
    else if (field.type === "multi") {
      const picked = typeof v === "string" ? [...new Set(v.split(",").map((x) => x.trim()))].filter((x) => field.options!.some(([value]) => value === x)) : null;
      out[field.key] = picked ? picked.join(",") : (field.default as string);
    } else if (field.type === "code") {
      const most = mode === "scroll" ? 80 : mode === "diff" ? 40 : 14;
      out[field.key] = typeof v === "string" ? v.replace(/\r/g, "").replace(/\t/g, "    ").split("\n").map((l) => l.trimEnd().slice(0, 64)).slice(0, most).join("\n").replace(/\n+$/, "") : (field.default as string);
    } else if (field.type === "lines") out[field.key] = typeof v === "string" ? v.split("\n").map((l) => l.trim().slice(0, 40)).filter(Boolean).slice(0, 6).join("\n") : (field.default as string);
    else out[field.key] = typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, 60) : (field.default as string);
  }
  for (const layer of block.layers ?? []) {
    const hide = o[layerKey(layer.id, "hide")];
    if (hide === 1 || hide === true) out[layerKey(layer.id, "hide")] = 1;
    const delay = o[layerKey(layer.id, "delay")];
    if (typeof delay === "number" && Number.isFinite(delay) && Math.abs(delay) >= 0.01) out[layerKey(layer.id, "delay")] = Math.round(Math.max(-1, Math.min(3, delay)) * 100) / 100;
    const look = o[layerKey(layer.id, "style")];
    if (layer.text && typeof look === "string" && TEXT_STYLES.some(([value]) => value === look)) out[layerKey(layer.id, "style")] = look;
  }
  return out;
}

const escape = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const unescape = (v: string) => v.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");

/**
 * 把一个块写成一小段“网页”：每个字段一个元素，每一层一个 i 标签。给人和智能体看、直接改。
 * 它只是一种写法，程序读回来时只认 data-field、data-layer 这几样，别的写了也不会执行。
 */
export function motionMarkup(blockId: string, params: MotionParams, seconds: number): string {
  const block = MOTION_BLOCKS.find((b) => b.id === blockId);
  if (!block) throw new Error("没有这个动效块。");
  const lines = [`<section data-block="${block.id}" data-duration="${Math.round(seconds * 100) / 100}">`];
  for (const field of block.fields) {
    const value = String(params[field.key] ?? field.default);
    if (field.type === "lines" || field.type === "code") lines.push(`  <pre data-field="${field.key}">${escape(value)}</pre>`);
    else lines.push(`  <p data-field="${field.key}">${escape(value)}</p>`);
  }
  for (const layer of block.layers ?? []) {
    const delay = Number(params[layerKey(layer.id, "delay")]) || 0;
    const look = params[layerKey(layer.id, "style")];
    lines.push(`  <i data-layer="${layer.id}"${delay ? ` data-delay="${delay}"` : ""}${look ? ` data-style="${look}"` : ""}${params[layerKey(layer.id, "hide")] === 1 ? " hidden" : ""}></i>`);
  }
  lines.push("</section>");
  return lines.join("\n");
}

/** 把上面那种写法读回来。没写到的字段保持原样；认不出的标签和属性一律不管。 */
export function readMotionMarkup(blockId: string, text: string, current: MotionParams, currentSeconds: number): { params: MotionParams; seconds: number } {
  const block = MOTION_BLOCKS.find((b) => b.id === blockId);
  if (!block) throw new Error("没有这个动效块。");
  const section = /<section\b([^>]*)>/.exec(text);
  if (!section) throw new Error("没找到 <section> 开头的那一行。");
  const other = /data-block="([^"]*)"/.exec(section[1]!)?.[1];
  if (other && other !== block.id) throw new Error(`这段写的是另一个块（${other}），先在上面选那个块。`);
  const duration = Number(/data-duration="([\d.]+)"/.exec(section[1]!)?.[1]);
  const next: Record<string, unknown> = { ...current };
  for (const match of text.matchAll(/<(p|pre)\s+data-field="([\w-]+)"\s*>([\s\S]*?)<\/\1>/g)) {
    const field = block.fields.find((f) => f.key === match[2]);
    if (!field) continue;
    const raw = unescape(match[3]!);
    next[field.key] = field.type === "number" ? Number(raw.trim()) : raw;
  }
  for (const layer of block.layers ?? []) {
    delete next[layerKey(layer.id, "hide")];
    delete next[layerKey(layer.id, "delay")];
    delete next[layerKey(layer.id, "style")];
  }
  for (const match of text.matchAll(/<i\s+([^>]*)>/g)) {
    const attrs = match[1]!;
    const id = /data-layer="([\w-]+)"/.exec(attrs)?.[1];
    if (!id || !block.layers?.some((l) => l.id === id)) continue;
    if (/(^|\s)hidden(\s|=|$)/.test(attrs)) next[layerKey(id, "hide")] = 1;
    const delay = Number(/data-delay="(-?[\d.]+)"/.exec(attrs)?.[1]);
    if (Number.isFinite(delay)) next[layerKey(id, "delay")] = delay;
    const look = /data-style="([\w-]+)"/.exec(attrs)?.[1];
    if (look) next[layerKey(id, "style")] = look;
  }
  return { params: readMotionParams(block.id, next), seconds: Number.isFinite(duration) && duration >= 0.5 && duration <= 60 ? Math.round(duration * 100) / 100 : currentSeconds };
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
/** 先快后慢。 */
const ease = (v: number) => 1 - (1 - clamp01(v)) ** 3;
/** 冲过头一点再回来，贴纸弹出来用。 */
const back = (v: number) => {
  const x = clamp01(v);
  return 1 + 2.4 * (x - 1) ** 3 + 1.4 * (x - 1) ** 2;
};
/** 从 start 秒开始、用 len 秒走完的进度（0 到 1，带缓动）。 */
const span = (t: number, start: number, len: number) => ease((t - start) / len);
const OUT = 0.4;
/** 逐字类的入场要慢一点，不然字多了看不清。 */
const slower = (look: string, len: number) => (look === "type" || look === "ink" || look === "paper" ? len * 2 : len);

/** 不用随机数的“随机”：同一个整数永远得到同一个 0 到 1 之间的值。手绘线条的抖动、贴纸歪的角度都靠它。 */
export function hash01(n: number): number {
  let x = Math.imul((n | 0) ^ 0x9e3779b9, 0x85ebca6b);
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35);
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}

type Row = { text: string; kind: "ctx" | "add" | "del" };
/** 读 git diff 那种文字：+ 开头是加的，- 开头是删的，空格开头是没动的；文件头和 @@ 那几行跳过。 */
export function diffRows(code: string): Row[] {
  const rows: Row[] = [];
  for (const line of code.split("\n")) {
    if (/^(diff |index |@@|--- |\+\+\+ |new file|deleted file)/.test(line)) continue;
    if (line.startsWith("+")) rows.push({ text: line.slice(1), kind: "add" });
    else if (line.startsWith("-")) rows.push({ text: line.slice(1), kind: "del" });
    else rows.push({ text: line.startsWith(" ") ? line.slice(1) : line, kind: "ctx" });
  }
  return rows.length ? rows : [{ text: "", kind: "ctx" }];
}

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
  /** 一层：藏没藏、这一层自己的时间（晚出来几秒）、用哪种入场。 */
  const layer = (id: string, fallback?: string) => ({
    on: params[layerKey(id, "hide")] !== 1,
    t: t - (Number(params[layerKey(id, "delay")]) || 0),
    look: String(params[layerKey(id, "style")] || fallback || params.style || "rise"),
  });
  /** 一段字按某种风格进场。progress 是 0 到 1。 */
  const enter = (text: string, x: number, baseline: number, size: number, progress: number, color: string, align = "left", look = "rise", weight = 700) => {
    if (progress <= 0 || !text) return;
    const base = pen.globalAlpha;
    pen.save();
    pen.font = font(size, weight);
    pen.textBaseline = "alphabetic";
    const whole = pen.measureText(text).width;
    const left = align === "center" ? x - whole / 2 : align === "right" ? x - whole : x;
    const chars = [...text];
    const at = (i: number) => left + pen.measureText(chars.slice(0, i).join("")).width;
    const px = size * u;
    if (look === "fade") {
      pen.globalAlpha = base * progress;
      pen.textAlign = "left";
      shadowed(text, left, baseline, color);
    } else if (look === "type") {
      const shown = Math.ceil(chars.length * clamp01(progress * 1.1));
      pen.textAlign = "left";
      shadowed(chars.slice(0, shown).join(""), left, baseline, color);
      if (shown < chars.length) {
        pen.fillStyle = brand.accent;
        pen.fillRect(at(shown) + 3 * u, baseline - px * 0.82, Math.max(3, 5 * u), px * 0.95);
      }
    } else if (look === "ink") {
      // 墨迹晕开：每个字先是一团散开的淡影子，慢慢收拢成清楚的字。
      pen.textAlign = "left";
      chars.forEach((c, i) => {
        const q = clamp01((progress - (i / Math.max(1, chars.length)) * 0.5) / 0.5);
        if (q <= 0) return;
        const spread = (1 - q) * px * 0.16;
        const cx = at(i);
        pen.fillStyle = color;
        for (let k = 0; k < 6; k += 1) {
          pen.globalAlpha = base * q * 0.16;
          pen.fillText(c, cx + spread * Math.cos((k * Math.PI) / 3), baseline + spread * Math.sin((k * Math.PI) / 3));
        }
        pen.globalAlpha = base * q * q;
        shadowed(c, cx, baseline, color);
      });
    } else if (look === "parallax") {
      // 层次视差：后面一层点缀色的影子和前面的字以不同的速度滑进来。
      pen.textAlign = "left";
      pen.globalAlpha = base * 0.4 * progress;
      pen.fillStyle = brand.accent;
      pen.fillText(text, left + (1 - progress) * px * 0.5 + px * 0.07, baseline + px * 0.07);
      pen.globalAlpha = base * progress;
      shadowed(text, left + (1 - progress) * px * 1.4, baseline, color);
    } else if (look === "metal") {
      // 金属辉光：银色的字，外面一圈点缀色的光，一道高光从左扫到右。
      pen.textAlign = "left";
      pen.globalAlpha = base * progress * 0.22;
      pen.fillStyle = brand.accent;
      for (const [dx, dy] of [[-3, 0], [3, 0], [0, -3], [0, 3]] as const) pen.fillText(text, left + dx * u, baseline + dy * u);
      pen.globalAlpha = base * progress;
      shadowed(text, left, baseline, "#c3c9cf");
      const band = px * 0.9;
      const sweep = clamp01(progress * 1.25 - 0.15);
      if (sweep > 0 && sweep < 1) {
        pen.save();
        pen.beginPath();
        pen.rect(left - band + (whole + band) * sweep, baseline - px * 1.1, band * 0.6, px * 1.5);
        pen.clip();
        pen.fillStyle = "#ffffff";
        pen.fillText(text, left, baseline);
        pen.restore();
      }
    } else if (look === "paper") {
      // 剪纸拼贴：每个字贴在一小块歪着的彩纸上，一块一块弹出来。
      const papers = [brand.primary, brand.accent, "#f3ede2"];
      const inks = [brand.onPrimary, brand.primary, "#1d1d1d"];
      const pad = px * 0.12;
      chars.forEach((c, i) => {
        if (c === " ") return;
        const q = clamp01((progress - (i / Math.max(1, chars.length)) * 0.55) / 0.45);
        if (q <= 0) return;
        const cw = pen.measureText(c).width;
        pen.save();
        pen.translate(at(i) + cw / 2, baseline - px * 0.36);
        pen.rotate((hash01(i * 31 + chars.length) - 0.5) * 0.18);
        const s = Math.max(0.01, 0.5 + 0.5 * back(q));
        pen.scale(s, s);
        pen.globalAlpha = base * Math.min(1, q * 2);
        pen.fillStyle = "rgba(0,0,0,0.35)";
        pen.fillRect(-cw / 2 - pad + 4 * u, -px * 0.58 + 5 * u, cw + pad * 2, px * 1.16);
        pen.fillStyle = papers[i % 3]!;
        pen.fillRect(-cw / 2 - pad, -px * 0.58, cw + pad * 2, px * 1.16);
        pen.fillStyle = inks[i % 3]!;
        pen.textAlign = "center";
        pen.textBaseline = "middle";
        pen.fillText(c, 0, 0);
        pen.restore();
      });
    } else {
      // 升起：从一条看不见的线下面升上来。
      pen.beginPath();
      pen.rect(0, baseline - px * 1.25, width, px * 1.55);
      pen.clip();
      pen.textAlign = align;
      shadowed(text, x, baseline + (1 - progress) * px * 1.3, color);
    }
    pen.restore();
  };
  const poly = (points: Array<readonly [number, number]>) => {
    pen.beginPath();
    points.forEach(([x, y], i) => (i ? pen.lineTo(x, y) : pen.moveTo(x, y)));
    pen.closePath();
  };
  const dot = (x: number, y: number, r: number, color: string) => {
    pen.fillStyle = color;
    pen.beginPath();
    pen.arc(x, y, r, 0, Math.PI * 2);
    pen.fill();
  };

  pen.save();
  pen.globalAlpha = leave;

  if (blockId === "title") {
    const cx = width / 2;
    const cy = height * 0.5;
    const rule = layer("rule");
    const title = layer("title");
    const sub = layer("subtitle", "fade");
    if (rule.on) {
      const line = span(rule.t, 0, 0.6);
      pen.fillStyle = brand.accent;
      pen.fillRect(cx - (line * 360 * u) / 2, cy + 18 * u, line * 360 * u, 6 * u);
    }
    if (title.on) enter(str("title"), cx, cy - 10 * u, 112, span(title.t, 0.25, slower(title.look, 0.7)), brand.text, "center", title.look);
    if (sub.on) enter(str("subtitle"), cx, cy + 92 * u, 44, span(sub.t, 0.8, slower(sub.look, 0.6)), brand.text, "center", sub.look, 500);
  } else if (blockId === "chapter") {
    const x = width * 0.1;
    const cy = height * 0.5;
    const band = layer("band");
    const number = layer("number");
    const title = layer("title");
    if (band.on) {
      pen.fillStyle = brand.primary;
      pen.fillRect(0, cy - 130 * u, width * span(band.t, 0, 0.6), 260 * u);
    }
    pen.font = font(170);
    const numberWidth = pen.measureText(str("number")).width;
    if (number.on) enter(str("number"), x, cy + 58 * u, 170, span(number.t, 0.2, slower(number.look, 0.6)), brand.accent, "left", number.look);
    if (title.on) enter(str("title"), x + numberWidth + 44 * u, cy + 30 * u, 84, span(title.t, 0.4, slower(title.look, 0.6)), brand.onPrimary, "left", title.look);
  } else if (blockId === "captions") {
    const rows = lines("lines").slice(0, 6);
    if (rows.length) {
      const slot = Math.max(0.6, (duration - 0.3) / rows.length);
      const i = Math.min(rows.length - 1, Math.floor(t / slot));
      const lt = t - i * slot;
      const row = rows[i]!;
      const look = String(params.style || "type");
      const size = 64;
      const y = params.position === "middle" ? height * 0.5 + 22 * u : height * 0.86;
      const p = span(lt, 0, look === "type" || look === "ink" || look === "paper" ? Math.min(slot * 0.5, 0.25 + row.length * 0.06) : 0.45);
      const out = i < rows.length - 1 ? clamp01((slot - lt) / 0.18) : 1;
      pen.font = font(size);
      const w = pen.measureText(row).width;
      pen.globalAlpha = leave * out * clamp01(p * 2);
      pen.fillStyle = "rgba(0,0,0,0.38)";
      pen.fillRect(width / 2 - w / 2 - 28 * u, y - size * u * 1.02, w + 56 * u, size * u * 1.42);
      pen.globalAlpha = leave * out;
      enter(row, width / 2, y, size, p, brand.text, "center", look);
      // 进场完了以后，读到哪个字哪个字变成点缀色。
      if (look !== "paper" && p >= 1) {
        const chars = [...row];
        const k = Math.floor(chars.length * clamp01((lt - 0.2) / (slot * 0.8)));
        if (k > 0) {
          pen.font = font(size);
          pen.textAlign = "left";
          pen.textBaseline = "alphabetic";
          pen.fillStyle = brand.accent;
          pen.fillText(chars.slice(0, k).join(""), width / 2 - w / 2, y);
        }
      }
    }
  } else if (blockId === "lower-third") {
    const x = width * 0.06;
    const y = height * 0.8;
    const bar = layer("bar");
    const name = layer("name");
    const role = layer("role", "fade");
    pen.font = font(56);
    const nameWidth = pen.measureText(str("name")).width;
    pen.font = font(34, 500);
    const roleWidth = pen.measureText(str("role")).width;
    const w = Math.max(nameWidth, roleWidth) + 76 * u;
    const slide = span(bar.on ? bar.t : name.t, 0, 0.5);
    pen.save();
    pen.beginPath();
    pen.rect(x, y - 96 * u, w * slide, 170 * u);
    pen.clip();
    if (bar.on) {
      pen.fillStyle = brand.primary;
      pen.fillRect(x, y - 96 * u, w, 170 * u);
      pen.fillStyle = brand.accent;
      pen.fillRect(x, y - 96 * u, 10 * u, 170 * u);
    }
    if (name.on) enter(str("name"), x + 38 * u, y - 14 * u, 56, name.look === "rise" ? 1 : span(name.t, 0.1, slower(name.look, 0.5)), brand.onPrimary, "left", name.look === "rise" ? "fade" : name.look);
    if (role.on) enter(str("role"), x + 38 * u, y + 42 * u, 34, span(role.t, 0.35, slower(role.look, 0.5)), brand.onPrimary, "left", role.look, 500);
    pen.restore();
  } else if (blockId === "bullets") {
    const x = width * 0.1;
    const items = lines("items").slice(0, 5);
    const top = height * 0.5 - (items.length * 92 * u) / 2;
    enter(str("title"), x, top - 30 * u, 72, span(t, 0, 0.6), brand.text);
    pen.fillStyle = brand.accent;
    pen.fillRect(x, top - 6 * u, span(t, 0.2, 0.5) * 160 * u, 6 * u);
    items.forEach((item, i) => {
      const p = span(t, 0.6 + i * 0.45, 0.5);
      const y = top + 86 * u + i * 92 * u;
      pen.globalAlpha = leave * p;
      dot(x + 14 * u, y - 16 * u, 10 * u, brand.accent);
      pen.font = font(50, 500);
      pen.textAlign = "left";
      pen.textBaseline = "alphabetic";
      shadowed(item, x + 52 * u + (1 - p) * 40 * u, y, brand.text);
    });
  } else if (blockId === "quote") {
    const cx = width / 2;
    const rows = lines("text").slice(0, 4);
    const top = height * 0.5 - (rows.length * 104 * u) / 2;
    const mark = layer("mark");
    const text = layer("text");
    const author = layer("author", "fade");
    if (mark.on) {
      pen.globalAlpha = leave * span(mark.t, 0, 0.5);
      pen.font = font(220);
      pen.textAlign = "center";
      pen.textBaseline = "alphabetic";
      pen.fillStyle = brand.accent;
      pen.fillText("“", cx, top + 20 * u);
      pen.globalAlpha = leave;
    }
    if (text.on) rows.forEach((row, i) => enter(row, cx, top + 110 * u + i * 104 * u, 80, span(text.t, 0.3 + i * 0.3, slower(text.look, 0.6)), brand.text, "center", text.look));
    if (author.on) enter(`— ${str("author")}`, cx, top + 110 * u + rows.length * 104 * u + 10 * u, 38, span(author.t, 0.6 + rows.length * 0.3, 0.6), brand.text, "center", author.look, 500);
  } else if (blockId === "wipe") {
    const half = duration / 2;
    const dir = String(params.direction);
    const cover = (k: number) => ease(clamp01((t / half) * k));
    const reveal = (k: number) => (t < half ? 0 : ease(clamp01(((t - half) / half) * k)));
    const paint = (color: string, k: number) => {
      pen.fillStyle = color;
      if (dir === "center") {
        // 从中间打开：两扇“门”先从两边合上，再从中间分开。
        const reach = t < half ? cover(k) / 2 : (1 - reveal(k)) / 2;
        if (reach <= 0) return;
        pen.fillRect(0, 0, width * reach, height);
        pen.fillRect(width * (1 - reach), 0, width * reach, height);
        return;
      }
      const a = reveal(k);
      const b = cover(k);
      if (b <= a) return;
      if (dir === "up") pen.fillRect(0, height * (1 - b), width, height * (b - a));
      else pen.fillRect(width * a, 0, width * (b - a), height);
    };
    paint(brand.accent, 1.18);
    paint(brand.primary, 1);
    if (str("label")) {
      pen.globalAlpha = leave * clamp01(1 - Math.abs(t - half) / (half * 0.7));
      pen.font = font(72);
      pen.textAlign = "center";
      pen.textBaseline = "middle";
      pen.fillStyle = brand.onPrimary;
      pen.fillText(str("label"), width / 2, height / 2);
    }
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
    enter(str("title"), x, top - 36 * u, 64, span(t, 0, 0.6), brand.text);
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
  } else if (blockId === "route") {
    drawRoute();
  } else if (blockId === "depth") {
    drawDepth();
  } else if (blockId === "callout") {
    drawCallout();
  } else if (blockId === "sticker") {
    drawSticker();
  } else if (blockId === "ui-clicks") {
    drawClicks();
  } else if (blockId === "end-card") {
    const cx = width / 2;
    const cy = height * 0.5;
    const headline = layer("headline");
    const button = layer("button");
    const handle = layer("handle", "fade");
    if (headline.on) enter(str("headline"), cx, cy - 60 * u, 120, span(headline.t, 0, slower(headline.look, 0.7)), brand.text, "center", headline.look);
    if (button.on) {
      const pop = span(button.t, 0.5, 0.5);
      pen.font = font(48);
      const w = pen.measureText(str("action")).width + 110 * u;
      pen.globalAlpha = leave * pop;
      pen.fillStyle = brand.accent;
      pen.fillRect(cx - (w * (0.8 + 0.2 * pop)) / 2, cy + 10 * u, w * (0.8 + 0.2 * pop), 96 * u);
      pen.fillStyle = brand.primary;
      pen.textAlign = "center";
      pen.textBaseline = "middle";
      pen.fillText(str("action"), cx, cy + 60 * u);
      pen.globalAlpha = leave;
    }
    if (handle.on) enter(str("handle"), cx, cy + 180 * u, 40, span(handle.t, 0.9, slower(handle.look, 0.5)), brand.text, "center", handle.look, 500);
  } else if (blockId === "code") {
    drawCode();
  } else if (blockId === "plot") {
    drawPlot();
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
  } else if (blockId === "geometry") {
    drawGeometry();
  } else if (blockId === "theater") {
    drawTheater();
  } else {
    pen.restore();
    throw new Error("没有这个动效块。");
  }
  pen.restore();

  function drawRoute() {
    const places = lines("places").slice(0, 6).map((row) => {
      const m = /^(.*?)[:：]\s*(-?[\d.]+)\s*[,，]\s*(-?[\d.]+)\s*$/.exec(row);
      return m ? { name: m[1]!.trim(), lon: Number(m[2]), lat: Number(m[3]) } : { name: row.trim(), lon: NaN, lat: NaN };
    });
    const x0 = width * 0.1;
    const y0 = height * 0.26;
    const w = width * 0.8;
    const h = height * 0.58;
    const real = places.length >= 2 && places.every((p) => Number.isFinite(p.lon) && Number.isFinite(p.lat) && Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180);
    let pts: Array<[number, number]>;
    if (real) {
      // 按经纬度摆：经度按纬度压一下，大致保住方位和比例。
      const k = Math.cos(((places.reduce((s, p) => s + p.lat, 0) / places.length) * Math.PI) / 180);
      const xs = places.map((p) => p.lon * k);
      const ys = places.map((p) => -p.lat);
      const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
      const scale = Math.min((w * 0.84) / Math.max(1e-6, maxX - minX), (h * 0.8) / Math.max(1e-6, maxY - minY));
      pts = xs.map((x, i) => [x0 + w / 2 + (x - (minX + maxX) / 2) * scale, y0 + h / 2 + (ys[i]! - (minY + maxY) / 2) * scale]);
    } else pts = places.map((_, i) => [x0 + w * (places.length === 1 ? 0.5 : 0.08 + (0.84 * i) / (places.length - 1)), y0 + h * (0.5 + 0.28 * Math.sin(i * 1.9 + 0.6))]);
    const appear = span(t, 0, 0.5);
    pen.globalAlpha = leave * appear;
    pen.fillStyle = "rgba(0,0,0,0.35)";
    pen.fillRect(x0 - 30 * u, y0 - 130 * u, w + 60 * u, h + 190 * u);
    // 几条等高线一样的弯线当底，只是示意，不是真的地形。
    pen.strokeStyle = "rgba(255,255,255,0.12)";
    pen.lineWidth = 2 * u;
    for (let j = 0; j < 4; j += 1) {
      pen.beginPath();
      for (let k = 0; k <= 24; k += 1) {
        const x = x0 + (w * k) / 24;
        const y = y0 + h * (0.18 + 0.22 * j) + Math.sin((k / 24) * 6 + j * 1.3) * 18 * u;
        if (k) pen.lineTo(x, y);
        else pen.moveTo(x, y);
      }
      pen.stroke();
    }
    pen.globalAlpha = leave;
    enter(str("title"), x0, y0 - 60 * u, 56, span(t, 0, 0.6), brand.text);
    if (!pts.length) return;
    const seg = pts.slice(1).map((p, i) => Math.hypot(p[0] - pts[i]![0], p[1] - pts[i]![1]));
    const total = seg.reduce((s, v) => s + v, 0) || 1;
    const cum = [0];
    seg.forEach((v) => cum.push(cum[cum.length - 1]! + v));
    // 多走一小段再停，最后一个地方的名字才有时间亮起来。
    const reach = total * 1.06 * span(t, 0.6, Math.max(0.5, duration - 1.8));
    const travelled = Math.min(total, reach);
    pen.globalAlpha = leave * appear * 0.35;
    pen.strokeStyle = "#ffffff";
    pen.lineWidth = 3 * u;
    pen.beginPath();
    pts.forEach(([x, y], i) => (i ? pen.lineTo(x, y) : pen.moveTo(x, y)));
    pen.stroke();
    pen.globalAlpha = leave;
    pen.strokeStyle = brand.accent;
    pen.lineWidth = 7 * u;
    pen.beginPath();
    pen.moveTo(pts[0]![0], pts[0]![1]);
    let head: [number, number] = pts[0]!;
    for (let i = 1; i < pts.length; i += 1) {
      if (cum[i]! <= travelled) {
        pen.lineTo(pts[i]![0], pts[i]![1]);
        head = pts[i]!;
      } else {
        const f = (travelled - cum[i - 1]!) / (seg[i - 1]! || 1);
        if (f > 0) {
          head = [pts[i - 1]![0] + (pts[i]![0] - pts[i - 1]![0]) * f, pts[i - 1]![1] + (pts[i]![1] - pts[i - 1]![1]) * f];
          pen.lineTo(head[0], head[1]);
        }
        break;
      }
    }
    pen.stroke();
    pts.forEach(([x, y], i) => {
      const reached = clamp01((reach - cum[i]!) / (total * 0.05) + (i === 0 ? 1 : 0));
      pen.globalAlpha = leave * appear;
      dot(x, y, 12 * u, reached > 0 ? brand.accent : "rgba(255,255,255,0.6)");
      if (reached <= 0) return;
      pen.globalAlpha = leave * reached;
      pen.font = font(34, 600);
      pen.textAlign = "center";
      pen.textBaseline = "alphabetic";
      shadowed(places[i]!.name, x, y - 28 * u, brand.text);
    });
    pen.globalAlpha = leave;
    dot(head[0], head[1], 20 * u, "#ffffff");
    dot(head[0], head[1], 13 * u, brand.accent);
    if (real) {
      // 直线距离（大圆），不是路程。
      let km = 0;
      for (let i = 1; i < places.length; i += 1) {
        const [a, b] = [places[i - 1]!, places[i]!];
        const r = Math.PI / 180;
        const s = Math.sin(((b.lat - a.lat) * r) / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lon - a.lon) * r) / 2) ** 2;
        km += 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(s)));
      }
      pen.globalAlpha = leave * span(t, duration - 1.4, 0.5);
      pen.font = font(32, 500);
      pen.textAlign = "right";
      pen.textBaseline = "alphabetic";
      shadowed(`直线连起来约 ${Math.round(km)} 公里`, x0 + w, y0 + h + 40 * u, brand.text);
    }
  }

  function drawDepth() {
    const words = lines("words").slice(0, 6);
    const n = words.length;
    const move = String(params.move);
    const cx = width / 2;
    const cy = height / 2;
    const items: Array<{ text: string; x: number; y: number; s: number; a: number; z: number; last: boolean }> = [];
    // 镜头匀着起步、匀着停下，不像字那样一下冲出去。
    const glide = clamp01(t / Math.max(0.5, duration - 0.6));
    const run = glide * glide * (3 - 2 * glide);
    if (move === "truck") {
      // 横移：词在不同远近，镜头往右走，近的跑得快、远的跑得慢。
      const cam = -0.5 + run;
      words.forEach((text, i) => {
        const z = 1 + hash01(i * 7 + 3) * 2.2;
        const wx = (i - (n - 1) / 2) * 0.55;
        const wy = (hash01(i * 13 + 5) - 0.5) * 0.6;
        items.push({ text, x: cx + ((wx - cam * 1.4) / z) * width * 0.5, y: cy + (wy / z) * height * 0.5, s: 1 / z, a: 1, z, last: false });
      });
    } else if (move === "orbit") {
      // 环绕：词围成一圈，镜头绕着转，转到前面的大、亮。
      const turn = run * Math.PI * 1.1;
      words.forEach((text, i) => {
        const a = (i / Math.max(1, n)) * Math.PI * 2 + turn;
        const z = 3 + Math.cos(a) * 1.25;
        const s = 2.2 / z;
        items.push({ text, x: cx + ((Math.sin(a) * 1.25) / z) * width * 0.55, y: cy + (hash01(i * 5 + 1) - 0.5) * 120 * u * s, s, a: clamp01(1.4 - (z - 1.75) / 2.5), z, last: false });
      });
    } else {
      // 推进：词一个比一个远，镜头往前走，最后停在最后一个词跟前。
      const gap = 1.6;
      const cam = run * (1 + (n - 1) * gap);
      pen.strokeStyle = "rgba(255,255,255,0.14)";
      pen.lineWidth = 3 * u;
      pen.beginPath();
      for (let k = 0; k < 12; k += 1) {
        const ang = (k * Math.PI) / 6 + 0.2;
        const phase = (cam * 0.8 + hash01(k) ) % 1;
        const r1 = (0.15 + phase * 0.85) * Math.hypot(width, height) * 0.5;
        const r2 = r1 + 80 * u * (0.4 + phase);
        pen.moveTo(cx + Math.cos(ang) * r1, cy + Math.sin(ang) * r1);
        pen.lineTo(cx + Math.cos(ang) * r2, cy + Math.sin(ang) * r2);
      }
      pen.stroke();
      words.forEach((text, i) => {
        const d = 2 + i * gap - cam;
        if (d < 0.3) return;
        const s = 1 / d;
        const last = i === n - 1;
        const ox = last ? 0 : (hash01(i * 11 + 2) - 0.5) * 1.6;
        const oy = last ? 0 : (hash01(i * 17 + 9) - 0.5) * 1.2;
        items.push({ text, x: cx + ox * width * 0.45 * s, y: cy + oy * height * 0.35 * s, s, a: clamp01((d - 0.3) / 0.5) * clamp01((7 - d) / 3), z: d, last });
      });
    }
    items.sort((p, q) => q.z - p.z);
    for (const item of items) {
      const px = Math.max(8, Math.min(700, 130 * item.s));
      pen.globalAlpha = leave * item.a * span(t, 0, 0.3);
      pen.font = font(px);
      pen.textAlign = "center";
      pen.textBaseline = "middle";
      shadowed(item.text, item.x, item.y, item.last ? brand.accent : brand.text);
    }
  }

  function drawCallout() {
    const tx = (width * Number(params.x)) / 100;
    const ty = (height * Number(params.y)) / 100;
    const r = 110 * u;
    const shape = String(params.shape);
    const draw = span(t, 0, 0.7);
    pen.strokeStyle = brand.accent;
    pen.lineWidth = 8 * u;
    if (shape === "circle") {
      pen.beginPath();
      pen.arc(tx, ty, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * draw);
      pen.stroke();
    } else if (shape === "box") {
      const corners: Array<[number, number]> = [[tx - r, ty - r * 0.75], [tx + r, ty - r * 0.75], [tx + r, ty + r * 0.75], [tx - r, ty + r * 0.75], [tx - r, ty - r * 0.75]];
      let left = draw * (r * 2 * 2 + r * 1.5 * 2);
      pen.beginPath();
      pen.moveTo(corners[0]![0], corners[0]![1]);
      for (let i = 1; i < corners.length && left > 0; i += 1) {
        const [ax, ay] = corners[i - 1]!;
        const [bx, by] = corners[i]!;
        const len = Math.hypot(bx - ax, by - ay);
        const f = Math.min(1, left / len);
        pen.lineTo(ax + (bx - ax) * f, ay + (by - ay) * f);
        left -= len;
      }
      pen.stroke();
    } else {
      pen.globalAlpha = leave * draw;
      dot(tx, ty, 12 * u, brand.accent);
      pen.globalAlpha = leave;
    }
    // 说明放在空的那一边。
    const right = tx < width * 0.55;
    const down = ty < height * 0.5;
    pen.font = font(44, 600);
    const lw = pen.measureText(str("label")).width + 56 * u;
    const lx = Math.max(30 * u, Math.min(width - lw - 30 * u, right ? tx + r + 120 * u : tx - r - 120 * u - lw));
    const ly = Math.max(30 * u, Math.min(height - 110 * u, down ? ty + r + 60 * u : ty - r - 140 * u));
    const fromX = right ? lx : lx + lw;
    const fromY = ly + 40 * u;
    const ang = Math.atan2(ty - fromY, tx - fromX);
    const gapToTarget = shape === "arrow" ? 22 * u : r + 14 * u;
    const toX = tx - Math.cos(ang) * gapToTarget;
    const toY = ty - Math.sin(ang) * gapToTarget;
    const a = span(t, 0.45, 0.5);
    if (a > 0) {
      const ex = fromX + (toX - fromX) * a;
      const ey = fromY + (toY - fromY) * a;
      pen.lineWidth = 6 * u;
      pen.beginPath();
      pen.moveTo(fromX, fromY);
      pen.lineTo(ex, ey);
      pen.moveTo(ex - Math.cos(ang - 0.45) * 28 * u, ey - Math.sin(ang - 0.45) * 28 * u);
      pen.lineTo(ex, ey);
      pen.lineTo(ex - Math.cos(ang + 0.45) * 28 * u, ey - Math.sin(ang + 0.45) * 28 * u);
      pen.stroke();
    }
    const p = span(t, 0.8, 0.5);
    pen.globalAlpha = leave * p;
    pen.fillStyle = brand.primary;
    pen.fillRect(lx, ly + (1 - p) * 20 * u, lw, 80 * u);
    pen.fillStyle = brand.onPrimary;
    pen.textAlign = "left";
    pen.textBaseline = "middle";
    pen.fillText(str("label"), lx + 28 * u, ly + 40 * u + (1 - p) * 20 * u);
  }

  function drawSticker() {
    const x = (width * Number(params.x)) / 100;
    const y = (height * Number(params.y)) / 100;
    const pop = Math.max(0.01, back(t / 0.5));
    const shape = String(params.shape);
    const big = str("text");
    const small = str("sub");
    pen.save();
    pen.translate(x, y);
    pen.rotate(-0.08 + Math.sin(t * 2.6) * 0.05 * clamp01(t / 0.5));
    pen.scale(pop, pop);
    pen.globalAlpha = leave * clamp01(t / 0.2);
    if (shape === "badge") {
      const R = 150 * u;
      dot(6 * u, 9 * u, R, "rgba(0,0,0,0.3)");
      dot(0, 0, R, brand.accent);
      pen.strokeStyle = brand.primary;
      pen.lineWidth = 4 * u;
      for (let k = 0; k < 24; k += 1) {
        pen.beginPath();
        pen.arc(0, 0, R * 0.86, (k * Math.PI) / 12, (k * Math.PI) / 12 + Math.PI / 20);
        pen.stroke();
      }
      pen.fillStyle = brand.primary;
      pen.textAlign = "center";
      pen.textBaseline = "middle";
      pen.font = font(small ? 76 : 88, 900);
      pen.fillText(big, 0, small ? -14 * u : 0);
      if (small) {
        pen.font = font(28, 600);
        pen.fillText(small, 0, 56 * u);
      }
    } else {
      pen.font = font(64, 800);
      const bw = pen.measureText(big).width;
      pen.font = font(30, 600);
      const sw = pen.measureText(small).width;
      const w = Math.max(bw, sw) + (shape === "tag" ? 130 : 90) * u;
      const h = (small ? 170 : 120) * u;
      const shapeAt = (dx: number, dy: number) => {
        if (shape === "tag") poly([[-w / 2 + dx, dy], [-w / 2 + 46 * u + dx, -h / 2 + dy], [w / 2 + dx, -h / 2 + dy], [w / 2 + dx, h / 2 + dy], [-w / 2 + 46 * u + dx, h / 2 + dy]]);
        else poly([[-w / 2 + dx, -h / 2 + dy], [w / 2 + dx, -h / 2 + dy], [w / 2 + dx, h / 2 + dy], [-w / 2 + 96 * u + dx, h / 2 + dy], [-w / 2 + 30 * u + dx, h / 2 + 54 * u + dy], [-w / 2 + 44 * u + dx, h / 2 + dy], [-w / 2 + dx, h / 2 + dy]]);
      };
      pen.fillStyle = "rgba(0,0,0,0.3)";
      shapeAt(6 * u, 9 * u);
      pen.fill();
      pen.fillStyle = shape === "tag" ? brand.primary : "#ffffff";
      shapeAt(0, 0);
      pen.fill();
      if (shape === "tag") dot(-w / 2 + 40 * u, 0, 12 * u, "rgba(0,0,0,0.35)");
      const ink = shape === "tag" ? brand.onPrimary : "#1d1d1d";
      const cx = shape === "tag" ? 24 * u : 0;
      pen.fillStyle = ink;
      pen.textAlign = "center";
      pen.textBaseline = "middle";
      pen.font = font(64, 800);
      pen.fillText(big, cx, small ? -24 * u : 0);
      if (small) {
        pen.font = font(30, 600);
        pen.fillText(small, cx, 44 * u);
      }
    }
    pen.restore();
  }

  function drawClicks() {
    const steps = lines("steps").slice(0, 6).map((row) => {
      const typed = /^(输入|打字|搜索)\s*[:：]?\s*(.+)$/.exec(row);
      if (typed) return { kind: "type" as const, text: typed[2]!.trim(), row };
      const click = /^(点击|点一下|点|按)\s*[:：]?\s*(.+)$/.exec(row);
      return { kind: "click" as const, text: (click ? click[2]! : row).trim(), row };
    });
    const buttons = [...new Set(steps.filter((s) => s.kind === "click").map((s) => s.text))].slice(0, 5);
    const search = steps.some((s) => s.kind === "type");
    const appear = span(t, 0, 0.4);
    const ww = Math.min(width * 0.62, 1180 * u);
    const wh = 64 * u + 40 * u + (search ? 100 * u : 0) + buttons.length * 92 * u + 20 * u;
    const wx = (width - ww) / 2;
    const wy = Math.max(30 * u, (height - wh) / 2 - 60 * u) + (1 - appear) * 30 * u;
    const boxY = wy + 64 * u + 30 * u;
    const buttonY = (i: number) => wy + 64 * u + 30 * u + (search ? 100 * u : 0) + i * 92 * u;
    const begin = 0.6;
    const slot = Math.max(0.6, (duration - 1.2) / Math.max(1, steps.length));
    const cur = Math.min(steps.length - 1, Math.floor((t - begin) / slot));
    const lt = t - begin - cur * slot;
    const targetOf = (i: number): [number, number] => {
      if (i < 0) return [wx + ww * 0.85, wy + wh + 80 * u];
      const s = steps[i]!;
      if (s.kind === "type") return [wx + 90 * u, boxY + 40 * u];
      const b = Math.max(0, buttons.indexOf(s.text));
      return [wx + ww / 2, buttonY(b) + 36 * u];
    };
    // 打到搜索框里的字、最后点中的按钮。
    let typed = "";
    let chosen = -1;
    steps.forEach((s, j) => {
      if (j > cur || t < begin) return;
      const local = j < cur ? slot : lt;
      if (s.kind === "type") typed = [...s.text].slice(0, Math.floor(s.text.length * clamp01((local - slot * 0.4) / (slot * 0.5)))).join("");
      else if (local >= slot * 0.45) chosen = buttons.indexOf(s.text);
    });
    pen.globalAlpha = leave * appear;
    pen.fillStyle = "rgba(0,0,0,0.3)";
    pen.fillRect(wx + 8 * u, wy + 12 * u, ww, wh);
    pen.fillStyle = "#f7f7f5";
    pen.fillRect(wx, wy, ww, wh);
    pen.fillStyle = "#e9e8e4";
    pen.fillRect(wx, wy, ww, 64 * u);
    ["#ff5f57", "#febc2e", "#28c840"].forEach((color, i) => dot(wx + 34 * u + i * 30 * u, wy + 32 * u, 9 * u, color));
    pen.font = font(28, 600);
    pen.textAlign = "center";
    pen.textBaseline = "middle";
    pen.fillStyle = "#55554f";
    pen.fillText(str("app"), wx + ww / 2, wy + 32 * u);
    if (search) {
      pen.fillStyle = "#ffffff";
      pen.fillRect(wx + 40 * u, boxY, ww - 80 * u, 80 * u);
      pen.strokeStyle = "#c9c8c2";
      pen.lineWidth = 2 * u;
      pen.beginPath();
      pen.rect(wx + 40 * u, boxY, ww - 80 * u, 80 * u);
      pen.stroke();
      pen.font = font(36, 500);
      pen.textAlign = "left";
      pen.fillStyle = typed ? "#1f2328" : "#9a9a94";
      pen.fillText(typed || "搜索", wx + 70 * u, boxY + 40 * u);
    }
    buttons.forEach((label, i) => {
      const on = i === chosen;
      pen.fillStyle = on ? brand.primary : "#ffffff";
      pen.fillRect(wx + 40 * u, buttonY(i), ww - 80 * u, 72 * u);
      pen.strokeStyle = "#d6d5cf";
      pen.lineWidth = 2 * u;
      pen.beginPath();
      pen.rect(wx + 40 * u, buttonY(i), ww - 80 * u, 72 * u);
      pen.stroke();
      pen.font = font(34, 600);
      pen.textAlign = "center";
      pen.fillStyle = on ? brand.onPrimary : "#1f2328";
      pen.fillText(label, wx + ww / 2, buttonY(i) + 36 * u);
    });
    // 光标：从上一步的位置挪到这一步要点的地方，点下去冒一圈。
    const [fx, fy] = targetOf(t < begin ? -1 : cur - 1);
    const [gx, gy] = targetOf(t < begin ? -1 : cur);
    const m = t < begin ? 0 : ease(lt / (slot * 0.4));
    const kx = fx + (gx - fx) * m;
    const ky = fy + (gy - fy) * m;
    if (t >= begin && steps[cur]?.kind === "click") {
      const q = clamp01((lt - slot * 0.42) / (slot * 0.25));
      if (q > 0 && q < 1) {
        pen.globalAlpha = leave * (1 - q) * 0.55;
        dot(kx, ky, (14 + 46 * q) * u, brand.accent);
      }
    }
    pen.globalAlpha = leave * appear;
    const arrow = [[0, 0], [0, 34], [9, 26], [16, 41], [22, 38], [15, 24], [27, 24]] as const;
    poly(arrow.map(([ax, ay]) => [kx + ax * 1.3 * u, ky + ay * 1.3 * u] as const));
    pen.fillStyle = "#ffffff";
    pen.fill();
    pen.strokeStyle = "#111111";
    pen.lineWidth = 2 * u;
    pen.stroke();
    if (t >= begin && steps[cur]) {
      pen.globalAlpha = leave * span(lt, 0, 0.3);
      pen.font = font(40, 600);
      pen.textAlign = "center";
      pen.textBaseline = "alphabetic";
      shadowed(`${cur + 1}. ${steps[cur]!.row}`, width / 2, Math.min(height - 40 * u, wy + wh + 90 * u), brand.text);
    }
  }

  function drawCode() {
    const mode = String(params.mode || "type");
    const dark = params.theme !== "light";
    const chrome = params.chrome !== "off";
    const pal = dark
      ? { bg: "#15191b", bar: "#23292c", word: "#e6e9e7", gutter: "#59615e", title: "#9aa3a0", text: "#f2a65a", note: "#6f7a76", num: "#7fc8f8", key: brand.accent, add: "rgba(46,160,67,0.3)", del: "rgba(248,81,73,0.3)", mark: "rgba(255,197,61,0.18)" }
      : { bg: "#fbfaf7", bar: "#ecebe6", word: "#1f2328", gutter: "#a3a39d", title: "#6b6b66", text: "#b35c00", note: "#8a8f8c", num: "#0b69a3", key: "#8250df", add: "rgba(46,160,67,0.2)", del: "rgba(207,34,46,0.16)", mark: "rgba(255,197,61,0.3)" };
    const rows: Row[] = mode === "diff" ? diffRows(str("code")) : str("code").split("\n").map((text) => ({ text, kind: "ctx" as const }));
    const mono = (px: number, weight = 500) => `${weight} ${Math.round(px * u)}px ${FONT_STACK.mono}`;
    const before = rows.filter((r) => r.kind !== "add").length;
    const after = rows.filter((r) => r.kind !== "del").length;
    const visible = mode === "scroll" ? Math.min(rows.length, 12) : mode === "diff" ? Math.max(before, after) : rows.length;
    // 汉字在等宽字体里占两格。
    const cols = Math.max(...rows.map((r) => [...r.text].reduce((n, ch) => n + ((ch.codePointAt(0) ?? 0) >= 0x2e80 ? 2 : 1), 0)), 24);
    const bar = chrome ? 64 * u : 0;
    // 字号跟着代码走：尽量把窗口撑到画面的八成宽，行数多了再往回缩，别顶出画面。
    const auto = Math.max(22, Math.min(60, (width * 0.8) / u / (cols * 0.62 + 4), ((height * 0.84) / u - 150) / (visible * 1.5)));
    const size = Number(params.size) > 0 ? Math.max(14, Math.min(60, Number(params.size))) : auto;
    const lineHeight = size * 1.5 * u;
    pen.font = mono(size);
    // 宽度按真的量出来的算，汉字、全角符号比字母宽。
    const w = Math.min(width * 0.9, Math.max(pen.measureText("m".repeat(24)).width, ...rows.map((r) => pen.measureText(r.text).width)) + 150 * u);
    const h = visible * lineHeight + bar + 86 * u;
    const x = (width - w) / 2;
    const y = (height - h) / 2 + (1 - span(t, 0, 0.5)) * 40 * u;
    const appear = span(t, 0, 0.4);
    pen.globalAlpha = leave * appear;
    pen.fillStyle = pal.bg;
    pen.fillRect(x, y, w, h);
    if (chrome) {
      pen.fillStyle = pal.bar;
      pen.fillRect(x, y, w, bar);
      ["#ff5f57", "#febc2e", "#28c840"].forEach((color, i) => dot(x + 34 * u + i * 30 * u, y + 32 * u, 9 * u, color));
      pen.font = mono(26);
      pen.textAlign = "center";
      pen.textBaseline = "middle";
      pen.fillStyle = pal.title;
      pen.fillText(str("title"), x + w / 2, y + 32 * u);
    }
    const baselineAt = (slotRow: number) => y + bar + (slotRow + 1) * lineHeight + 4 * u;
    const textX = x + 96 * u;
    /** 画一行，最多画 chars 个字，返回画了多宽。 */
    const drawRow = (row: Row, baseline: number, gutter: string, chars = Infinity, alpha = 1, shift = 0): number => {
      pen.globalAlpha = leave * appear * alpha;
      if (row.kind !== "ctx") {
        pen.fillStyle = row.kind === "add" ? pal.add : pal.del;
        pen.fillRect(x, baseline - lineHeight * 0.78, w, lineHeight);
      }
      pen.font = mono(size);
      pen.textBaseline = "alphabetic";
      pen.textAlign = "right";
      pen.fillStyle = pal.gutter;
      pen.fillText(gutter, x + 70 * u, baseline);
      pen.textAlign = "left";
      let drawn = 0;
      let budget = chars;
      for (const token of tokenize(row.text)) {
        if (budget <= 0) break;
        const shown = token.text.slice(0, budget);
        budget -= shown.length;
        pen.fillStyle = { word: pal.word, key: pal.key, text: pal.text, note: pal.note, num: pal.num }[token.kind];
        pen.fillText(shown, textX + shift + drawn, baseline);
        drawn += pen.measureText(shown).width;
      }
      return drawn;
    };
    pen.save();
    pen.beginPath();
    pen.rect(x, y + bar, w, h - bar);
    pen.clip();
    let caret: [number, number] | null = null;
    if (mode === "lines") {
      const each = Math.max(0.15, (duration - 1.7) / rows.length);
      rows.forEach((row, i) => {
        const p = span(t, 0.5 + i * each, 0.35);
        if (p > 0) drawRow(row, baselineAt(i), String(i + 1), Infinity, p, (1 - p) * 30 * u);
      });
    } else if (mode === "highlight") {
      const wanted = str("focus").split(/[,，\s]+/).map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= rows.length);
      const focus = wanted.length ? wanted.map((n) => n - 1) : rows.map((_, i) => i);
      const start = 0.8;
      const each = Math.max(0.3, (duration - 1.6) / focus.length);
      const k = Math.max(-1, Math.min(focus.length - 1, Math.floor((t - start) / each)));
      if (k >= 0) {
        const from = focus[Math.max(0, k - 1)]!;
        const to = focus[k]!;
        const at = from + (to - from) * span(t - (start + k * each), 0, 0.3);
        pen.globalAlpha = leave * appear;
        pen.fillStyle = pal.mark;
        pen.fillRect(x, baselineAt(at) - lineHeight * 0.78, w, lineHeight);
        pen.fillStyle = brand.accent;
        pen.fillRect(x, baselineAt(at) - lineHeight * 0.78, 6 * u, lineHeight);
      }
      rows.forEach((row, i) => drawRow(row, baselineAt(i), String(i + 1), Infinity, k >= 0 && i !== focus[k] ? 0.45 : 1));
    } else if (mode === "diff") {
      // 先看改之前的样子，然后删掉的行变红收起来、加的行变绿展开并一个字一个字敲出来。
      const usable = Math.max(1, duration - 1.2);
      const q = span(t, 0.4 + usable * 0.3, usable * 0.35);
      let slotRow = 0;
      let oldNo = 0;
      let newNo = 0;
      for (const row of rows) {
        const grow = row.kind === "del" ? 1 - q : row.kind === "add" ? q : 1;
        if (row.kind !== "add") oldNo += 1;
        if (row.kind !== "del") newNo += 1;
        if (grow > 0.02) {
          const tint = row.kind === "ctx" ? row : q > 0 ? row : { ...row, kind: "ctx" as const };
          const gutter = row.kind === "add" ? "+" : row.kind === "del" ? (q > 0 ? "-" : String(oldNo)) : String(q >= 1 ? newNo : oldNo);
          drawRow(tint, baselineAt(slotRow + grow - 1), gutter, row.kind === "add" ? Math.ceil(row.text.length * q) : Infinity, row.kind === "ctx" ? 1 : grow);
        }
        slotRow += grow;
      }
    } else {
      // 逐字敲出（滚动跟随也是）：从 0.5 秒开始，到结尾前 1.2 秒打完，中间匀速。
      const total = rows.reduce((n, r) => n + r.text.length, 0);
      const typed = Math.floor(total * clamp01((t - 0.5) / Math.max(0.5, duration - 1.7)));
      // 光标停在哪一行：一行打满了还没开始下一行时，光标留在行尾。
      let caretRow = 0;
      let rest = typed;
      for (const [i, row] of rows.entries()) {
        caretRow = i;
        if (rest <= row.text.length) break;
        rest -= row.text.length;
      }
      // 滚动跟随：光标走到倒数第三行以下就往上滚。
      const offset = mode === "scroll" ? Math.max(0, caretRow - (visible - 3)) : 0;
      let left = typed;
      rows.forEach((row, i) => {
        if (i > caretRow) return;
        const chars = Math.min(left, row.text.length);
        left -= chars;
        const baseline = baselineAt(i - offset);
        if (baseline < y + bar || baseline > y + h + lineHeight) return;
        const col = drawRow(row, baseline, String(i + 1), chars);
        if (i === caretRow) caret = [textX + col, baseline];
      });
    }
    pen.restore();
    // 光标每半秒闪一下。闪不闪只看 t，不看时钟。
    if (caret && Math.floor(t * 2) % 2 === 0) {
      pen.globalAlpha = leave * appear;
      pen.fillStyle = brand.accent;
      pen.fillRect(caret[0] + 2 * u, caret[1] - size * u * 0.85, 4 * u, size * u);
    }
  }

  function drawPlot() {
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
      if (drawn < N && Number.isFinite(points[drawn]!)) dot(px(drawn), py(points[drawn]!), 12 * u, brand.accent);
    }
    pen.globalAlpha = leave * span(t, 0.2, 0.6);
    pen.font = font(52);
    pen.textAlign = "left";
    shadowed(`y = ${str("expr")}`, x0, y0 - 40 * u, brand.text);
    pen.globalAlpha = leave * span(t, duration - 1.6, 0.6);
    pen.font = font(38, 500);
    pen.textAlign = "right";
    shadowed(str("label"), x0 + w, y0 - 44 * u, brand.text);
  }

  function drawGeometry() {
    const a = Number(params.a) || 3;
    const b = Number(params.b) || 4;
    const c = Math.sqrt(a * a + b * b);
    const D = duration;
    const r2 = (v: number) => Math.round(v * 100) / 100;
    // 直角在原点，a 沿着向右，b 沿着向上。三个方块各往三角形外面长。
    type P = readonly [number, number];
    const squares: Array<{ base: [P, P]; out: P; color: string; area: number; at: number }> = [
      { base: [[0, 0], [a, 0]], out: [0, -a], color: "#7fc8f8", area: a * a, at: 0.42 },
      { base: [[0, 0], [0, b]], out: [-b, 0], color: "#f2a65a", area: b * b, at: 0.5 },
      { base: [[a, 0], [0, b]], out: [b, a], color: brand.accent, area: a * a + b * b, at: 0.6 },
    ];
    const [minX, maxX, minY, maxY] = [-b, a + b, -a, a + b];
    const left = width * 0.12;
    const right = width * 0.88;
    const top = height * 0.27;
    const bottom = height * 0.95;
    const sc = Math.min((right - left) / (maxX - minX), (bottom - top) / (maxY - minY));
    const sx = (X: number) => (left + right) / 2 + (X - (minX + maxX) / 2) * sc;
    const sy = (Y: number) => (top + bottom) / 2 - (Y - (minY + maxY) / 2) * sc;
    const S = (p: P): [number, number] => [sx(p[0]), sy(p[1])];
    // 第一步：写出公式。
    const formula = str("formula");
    enter(formula, width / 2, height * 0.12, 72, span(t, 0.1, D * 0.16), brand.text, "center", "type");
    // 第四步：拼方块（先画，压在三角形下面）。
    for (const sq of squares) {
      const g = span(t, D * sq.at, D * 0.13);
      if (g <= 0) continue;
      const [p0, p1] = sq.base;
      const p2: P = [p1[0] + sq.out[0] * g, p1[1] + sq.out[1] * g];
      const p3: P = [p0[0] + sq.out[0] * g, p0[1] + sq.out[1] * g];
      pen.globalAlpha = leave * 0.45;
      pen.fillStyle = sq.color;
      poly([S(p0), S(p1), S(p2), S(p3)]);
      pen.fill();
      pen.globalAlpha = leave;
      pen.strokeStyle = sq.color;
      pen.lineWidth = 4 * u;
      pen.stroke();
      if (g >= 1) {
        const [cx, cy] = S([(p0[0] + p1[0] + p2[0] + p3[0]) / 4, (p0[1] + p1[1] + p2[1] + p3[1]) / 4]);
        pen.globalAlpha = leave * span(t, D * sq.at + D * 0.13, 0.4);
        pen.font = font(44);
        pen.textAlign = "center";
        pen.textBaseline = "middle";
        shadowed(String(r2(sq.area)), cx, cy, brand.text);
      }
    }
    // 第二步：画三角形，三条边一笔画下来。
    pen.globalAlpha = leave;
    const corners: P[] = [[0, 0], [a, 0], [0, b], [0, 0]];
    const lens = [a, c, b];
    let budget = span(t, D * 0.14, D * 0.18) * (a + b + c);
    pen.strokeStyle = brand.text;
    pen.lineWidth = 6 * u;
    pen.beginPath();
    pen.moveTo(...S(corners[0]!));
    for (let i = 1; i < corners.length && budget > 0; i += 1) {
      const f = Math.min(1, budget / lens[i - 1]!);
      const [ax, ay] = corners[i - 1]!;
      const [bx, by] = corners[i]!;
      pen.lineTo(...S([ax + (bx - ax) * f, ay + (by - ay) * f]));
      budget -= lens[i - 1]!;
    }
    pen.stroke();
    if (t > D * 0.32) {
      const m = Math.min(a, b) * 0.14;
      pen.lineWidth = 3 * u;
      pen.beginPath();
      pen.moveTo(...S([m, 0]));
      pen.lineTo(...S([m, m]));
      pen.lineTo(...S([0, m]));
      pen.stroke();
    }
    // 第三步：标出三边。
    const label = span(t, D * 0.3, D * 0.12);
    if (label > 0) {
      pen.globalAlpha = leave * label;
      pen.font = font(38, 600);
      pen.textBaseline = "middle";
      const [ax, ay] = S([a / 2, 0]);
      pen.textAlign = "center";
      shadowed(`a = ${r2(a)}`, ax, ay - 34 * u, brand.text);
      const [bx, by] = S([0, b / 2]);
      pen.textAlign = "left";
      shadowed(`b = ${r2(b)}`, bx + 22 * u, by, brand.text);
      const [mx, my] = S([a / 2, b / 2]);
      const [ox, oy] = S([0, 0]);
      const k = 46 * u / Math.max(1, Math.hypot(mx - ox, my - oy));
      pen.textAlign = "center";
      shadowed(`c = ${r2(c)}`, mx - (mx - ox) * k, my - (my - oy) * k, brand.text);
    }
    // 第五步：结论变色。
    const done = span(t, D * 0.76, D * 0.12);
    if (done > 0) {
      pen.globalAlpha = leave;
      enter(formula, width / 2, height * 0.12, 72, done, brand.accent, "center", "fade");
      enter(`${r2(a * a)} + ${r2(b * b)} = ${r2(a * a + b * b)}`, width / 2, height * 0.2, 48, done, brand.text, "center", "fade", 600);
    }
  }

  function drawTheater() {
    const beats = lines("idea").slice(0, 4);
    const chosen = str("props").split(",").filter((p) => THEATER_PROPS.some(([v]) => v === p));
    const props = chosen.length ? chosen : ["gauge"];
    const paper = params.paper !== "clear";
    const ink = paper ? "#2b2b2b" : brand.text;
    // 线条每秒抖 8 次。抖多少只看第几帧，所以同一刻永远一样。
    const frame = Math.floor(t * 8);
    const jit = (seed: number, amp: number) => (hash01(seed * 7919 + frame * 104729) - 0.5) * 2 * amp * u;
    const wline = (x1: number, y1: number, x2: number, y2: number, seed: number) => {
      const len = Math.hypot(x2 - x1, y2 - y1) || 1;
      const nx = -(y2 - y1) / len;
      const ny = (x2 - x1) / len;
      pen.moveTo(x1 + jit(seed, 1.5), y1 + jit(seed + 1, 1.5));
      for (let k = 1; k <= 3; k += 1) {
        const off = jit(seed + k * 3, k < 3 ? 2.5 : 1.5);
        pen.lineTo(x1 + ((x2 - x1) * k) / 3 + nx * off, y1 + ((y2 - y1) * k) / 3 + ny * off);
      }
    };
    const wcircle = (cx: number, cy: number, r: number, seed: number) => {
      for (let k = 0; k <= 14; k += 1) {
        const a = (k / 14) * Math.PI * 2;
        const rr = r + (k === 14 ? jit(seed, 2) : jit(seed + k, 2));
        if (k) pen.lineTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr);
        else pen.moveTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr);
      }
    };
    const stroke = (color = ink, lw = 5) => {
      pen.strokeStyle = color;
      pen.lineWidth = lw * u * 1.2;
      pen.stroke();
    };
    const v = u * 1.45;
    const ground = height * 0.86;
    if (paper) {
      pen.fillStyle = "#f6f1e7";
      pen.fillRect(0, 0, width, height);
    }
    pen.beginPath();
    wline(width * 0.05, ground, width * 0.95, ground, 1);
    stroke();
    const unique = [...new Set(props)].slice(0, 4);
    const propX = (kind: string) => width * (unique.length === 1 ? 0.62 : 0.32 + (0.58 * unique.indexOf(kind)) / (unique.length - 1));
    const n = Math.max(1, beats.length);
    const begin = 0.3;
    const slot = Math.max(0.8, (duration - 0.7) / n);
    const cur = Math.max(-1, Math.min(n - 1, Math.floor((t - begin) / slot)));
    const lt = t - begin - cur * slot;
    const kindOf = (i: number) => props[i % props.length]!;
    // 每样道具动到哪了：轮到过的就停在做完的样子。
    const progress = new Map<string, number>();
    for (let i = 0; i <= cur; i += 1) progress.set(kindOf(i), i < cur ? 1 : clamp01((lt - slot * 0.35) / (slot * 0.5)));
    let hand: [number, number] | null = null;
    for (const kind of unique) {
      const px = propX(kind);
      const q = progress.get(kind) ?? 0;
      const acting = cur >= 0 && kindOf(cur) === kind && lt >= slot * 0.3;
      const seed = 100 + unique.indexOf(kind) * 50;
      let grip: [number, number];
      pen.beginPath();
      if (kind === "crank") {
        const cx = px;
        const cy = ground - 140 * v;
        const ang = q * Math.PI * 4;
        wcircle(cx, cy, 70 * v, seed);
        for (let k = 0; k < 4; k += 1) wline(cx, cy, cx + Math.cos(ang + (k * Math.PI) / 2) * 70 * v, cy + Math.sin(ang + (k * Math.PI) / 2) * 70 * v, seed + 20 + k * 4);
        wline(cx, cy, cx - 50 * v, ground, seed + 40);
        wline(cx, cy, cx + 50 * v, ground, seed + 44);
        grip = [cx + Math.cos(ang + Math.PI) * 70 * v, cy + Math.sin(ang + Math.PI) * 70 * v];
        stroke();
        dot(grip[0], grip[1], 10 * v, brand.accent);
      } else if (kind === "gauge") {
        const cx = px;
        const cy = ground - 150 * v;
        wline(cx, ground, cx, cy + 20 * v, seed);
        for (let k = 0; k <= 10; k += 1) {
          const a = Math.PI + (k / 10) * Math.PI;
          const x = cx + Math.cos(a) * (80 * v + jit(seed + k, 2));
          const y = cy + Math.sin(a) * (80 * v + jit(seed + k + 11, 2));
          if (k) pen.lineTo(x, y);
          else pen.moveTo(x, y);
        }
        wline(cx - 80 * v, cy, cx + 80 * v, cy, seed + 30);
        for (let k = 0; k <= 4; k += 1) {
          const a = Math.PI + (k / 4) * Math.PI;
          wline(cx + Math.cos(a) * 64 * v, cy + Math.sin(a) * 64 * v, cx + Math.cos(a) * 80 * v, cy + Math.sin(a) * 80 * v, seed + 40 + k * 4);
        }
        stroke();
        const a = Math.PI + (0.08 + q * 0.84) * Math.PI;
        pen.beginPath();
        wline(cx, cy, cx + Math.cos(a) * 66 * v, cy + Math.sin(a) * 66 * v, seed + 70);
        stroke(brand.accent === "#ffffff" ? ink : brand.accent, 7);
        grip = [cx - 92 * v, cy + 10 * v];
      } else if (kind === "funnel") {
        const top = ground - 270 * v;
        wline(px - 80 * v, top, px + 80 * v, top, seed);
        wline(px - 80 * v, top, px - 14 * v, ground - 170 * v, seed + 4);
        wline(px + 80 * v, top, px + 14 * v, ground - 170 * v, seed + 8);
        wline(px - 14 * v, ground - 170 * v, px - 14 * v, ground - 125 * v, seed + 12);
        wline(px + 14 * v, ground - 170 * v, px + 14 * v, ground - 125 * v, seed + 16);
        wline(px - 50 * v, ground - 80 * v, px - 40 * v, ground, seed + 20);
        wline(px + 50 * v, ground - 80 * v, px + 40 * v, ground, seed + 24);
        wline(px - 40 * v, ground, px + 40 * v, ground, seed + 28);
        stroke();
        if (q > 0 && q < 1) {
          for (let k = 0; k < 5; k += 1) {
            const phase = (q * 3 + k * 0.2) % 1;
            const yy = top - 60 * v + phase * 230 * v;
            const xx = px + (k - 2) * 14 * v * clamp01((ground - 170 * v - yy) / (100 * v));
            dot(xx, yy, 7 * v, brand.accent);
          }
        }
        grip = [px - 80 * v, top];
      } else if (kind === "slot") {
        wline(px - 70 * v, ground - 200 * v, px + 70 * v, ground - 200 * v, seed);
        wline(px + 70 * v, ground - 200 * v, px + 70 * v, ground, seed + 4);
        wline(px - 70 * v, ground - 200 * v, px - 70 * v, ground, seed + 8);
        stroke();
        pen.beginPath();
        wline(px - 26 * v, ground - 150 * v, px + 26 * v, ground - 150 * v, seed + 12);
        stroke(ink, 9);
        const lit = q > 0.85;
        if (lit) dot(px + 40 * v, ground - 60 * v, 13 * v, brand.accent);
        pen.beginPath();
        wcircle(px + 40 * v, ground - 60 * v, 13 * v, seed + 16);
        stroke(ink, 3);
        const f = clamp01(q / 0.8);
        if (q < 0.8) {
          const cx = px - 130 * v + 130 * v * ease(f);
          const cy = ground - 240 * v + 90 * v * f * f;
          dot(cx, cy, 18 * v, brand.accent);
          pen.beginPath();
          wcircle(cx, cy, 18 * v, seed + 30);
          stroke(ink, 3);
          grip = [cx - 14 * v, cy + 8 * v];
        } else grip = [px - 40 * v, ground - 160 * v];
      } else if (kind === "lever") {
        wline(px - 50 * v, ground - 40 * v, px + 50 * v, ground - 40 * v, seed);
        wline(px - 50 * v, ground - 40 * v, px - 50 * v, ground, seed + 4);
        wline(px + 50 * v, ground - 40 * v, px + 50 * v, ground, seed + 8);
        const a = -Math.PI / 2 - 0.7 + q * 1.4;
        const tip: [number, number] = [px + Math.cos(a) * 150 * v, ground - 40 * v + Math.sin(a) * 150 * v];
        wline(px, ground - 40 * v, tip[0], tip[1], seed + 12);
        stroke();
        dot(tip[0], tip[1], 14 * v, brand.accent);
        grip = tip;
      } else {
        wline(px - 80 * v, ground - 140 * v, px + 80 * v, ground - 140 * v, seed);
        wline(px - 80 * v, ground - 140 * v, px - 80 * v, ground, seed + 4);
        wline(px + 80 * v, ground - 140 * v, px + 80 * v, ground, seed + 8);
        const a = Math.PI + q * 1.9;
        const lid: [number, number] = [px + 80 * v + Math.cos(a) * 160 * v, ground - 140 * v + Math.sin(a) * 160 * v];
        wline(px + 80 * v, ground - 140 * v, lid[0], lid[1], seed + 12);
        stroke();
        if (q > 0.5) {
          pen.beginPath();
          for (let k = 0; k < 7; k += 1) {
            const ang = -Math.PI / 2 + (k - 3) * 0.32;
            const r1 = 40 * v;
            const r2 = r1 + (30 + 120 * (q - 0.5)) * v;
            wline(px + Math.cos(ang) * r1, ground - 150 * v + Math.sin(ang) * r1, px + Math.cos(ang) * r2, ground - 150 * v + Math.sin(ang) * r2, seed + 30 + k * 4);
          }
          stroke(brand.accent === "#ffffff" ? ink : brand.accent, 6);
        }
        grip = lid;
      }
      if (acting) hand = grip;
    }
    // 小人：从左边走到这一步要摆弄的道具跟前。
    const standAt = (i: number) => (i < 0 ? width * 0.1 : propX(kindOf(i)) - 150 * v);
    const walk = cur < 0 ? 0 : ease(lt / (slot * 0.35));
    const fx = standAt(cur - 1) + (standAt(cur) - standAt(cur - 1)) * walk;
    const moving = cur >= 0 && walk < 1 && Math.abs(standAt(cur) - standAt(cur - 1)) > 1;
    const swing = moving ? Math.sin(t * 12) * 22 * v : 0;
    pen.beginPath();
    wcircle(fx, ground - 204 * v, 26 * v, 900);
    wline(fx, ground - 178 * v, fx, ground - 90 * v, 910);
    wline(fx, ground - 90 * v, fx - 24 * v + swing, ground, 920);
    wline(fx, ground - 90 * v, fx + 24 * v - swing, ground, 930);
    wline(fx, ground - 160 * v, fx - 34 * v - swing * 0.6, ground - 104 * v, 940);
    const [hx, hy] = hand ?? [fx + 34 * v + swing * 0.6, ground - 104 * v];
    const ex = (fx + hx) / 2;
    const ey = (ground - 160 * v + hy) / 2 + 18 * v;
    wline(fx, ground - 160 * v, ex, ey, 950);
    wline(ex, ey, hx, hy, 960);
    stroke(ink, 6);
    // 这一步想讲的道理写在上面，下面一道抖动的线。
    if (cur >= 0 && beats[cur]) {
      const row = beats[cur]!;
      pen.globalAlpha = leave * (cur < n - 1 ? clamp01((slot - lt) / 0.2) : 1);
      enter(row, width / 2, height * 0.2, 60, span(lt, 0.05, 0.25 + row.length * 0.05), ink, "center", "type", 600);
      pen.font = font(60, 600);
      const w = pen.measureText(row).width * span(lt, 0.3, 0.5);
      pen.beginPath();
      wline(width / 2 - pen.measureText(row).width / 2, height * 0.2 + 22 * u, width / 2 - pen.measureText(row).width / 2 + w, height * 0.2 + 22 * u, 990);
      stroke(brand.accent === "#ffffff" ? ink : brand.accent, 5);
      pen.globalAlpha = leave;
    }
  }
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
