/**
 * 交付：一条时间线按几个平台的常用规格各导一份，导完逐个核对。
 *
 * 这里的规格只是各平台常用的画幅和清晰度，不是平台的官方限制——平台的上传要求会变，
 * 时长、大小这类上限以平台当时的说明为准，这里不替用户把关。
 */
import type { CustomPreset } from "./types";
import type { Timeline } from "./timeline";

export interface DeliveryPreset {
  id: string;
  label: string;
  /** 输出的宽高。null 表示跟时间线一样。 */
  width: number | null;
  height: number | null;
  /** 画质：数字越小越清楚、文件越大。 */
  crf: number;
  /** 声音码率（kbps）。 */
  audioKbps: number;
  /** 这类平台播放时常用的响度（LUFS）。只在用户选了“按平台的响度导出”时才用。 */
  loudness: number;
  note: string;
}

export const DELIVERY_PRESETS: DeliveryPreset[] = [
  { id: "master", label: "母版", width: null, height: null, crf: 16, audioKbps: 320, loudness: -16, note: "和时间线一样的尺寸，高画质，留着以后再转" },
  { id: "landscape", label: "横屏 16:9", width: 1920, height: 1080, crf: 18, audioKbps: 256, loudness: -14, note: "B 站、YouTube、西瓜视频这类横屏平台" },
  { id: "portrait", label: "竖屏 9:16", width: 1080, height: 1920, crf: 19, audioKbps: 256, loudness: -14, note: "抖音、快手、视频号、Shorts、Reels" },
  { id: "tall", label: "竖屏 3:4", width: 1080, height: 1440, crf: 19, audioKbps: 256, loudness: -14, note: "小红书常用的竖版" },
  { id: "square", label: "方形 1:1", width: 1080, height: 1080, crf: 19, audioKbps: 192, loudness: -14, note: "信息流和朋友圈" },
  { id: "web", label: "网页小文件", width: 1280, height: 720, crf: 24, audioKbps: 128, loudness: -16, note: "体积小，到处都能放" },
];

/** 交付时一个规格：内置的，或者自己存的（多了编码、码率、帧率）。 */
export type AnyPreset = DeliveryPreset & { codec?: "h264" | "h265"; videoKbps?: number; fps?: number | null; custom?: boolean };

/** 内置规格加上自己存的。 */
export function presetList(custom: CustomPreset[] = []): AnyPreset[] {
  return [...DELIVERY_PRESETS, ...custom.map((c) => ({ ...c, custom: true, note: customNote(c) }))];
}

function customNote(c: CustomPreset): string {
  return [c.width && c.height ? `${c.width}×${c.height}` : "和时间线一样大", c.codec === "h265" ? "H.265" : "H.264", c.videoKbps ? `${c.videoKbps} kbps` : `画质 ${c.crf}`, c.fps ? `${c.fps} 帧` : "帧率跟时间线", `声音 ${c.audioKbps} kbps`, `响度 ${c.loudness} LUFS`].join(" · ");
}

/** 收拾一个自己存的预设：尺寸成双数、范围都有上下限。名字不能和内置的、已有的重。 */
export function readCustomPreset(input: unknown, taken: string[], makeId: () => string): CustomPreset {
  const o = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : NaN);
  const label = typeof o.label === "string" ? o.label.replace(/\s+/g, " ").trim().slice(0, 30) : "";
  if (!label) throw new Error("给这个预设起个名字。");
  if ([...DELIVERY_PRESETS.map((p) => p.label), ...taken].includes(label)) throw new Error(`已经有叫“${label}”的规格了，换个名字。`);
  const sized = o.width !== null && o.width !== undefined && o.height !== null && o.height !== undefined;
  const width = sized ? Math.round(num(o.width) / 2) * 2 : null;
  const height = sized ? Math.round(num(o.height) / 2) * 2 : null;
  if (sized && (!(width! >= 160 && width! <= 7680) || !(height! >= 160 && height! <= 7680))) throw new Error("宽和高都在 160 到 7680 之间。");
  const codec = o.codec === "h265" ? "h265" : "h264";
  const crf = Number.isFinite(num(o.crf)) ? Math.round(Math.min(40, Math.max(0, num(o.crf)))) : 20;
  const videoKbps = Number.isFinite(num(o.videoKbps)) && num(o.videoKbps) > 0 ? Math.round(Math.min(200_000, Math.max(200, num(o.videoKbps)))) : undefined;
  const fps = o.fps === null || o.fps === undefined ? null : num(o.fps);
  if (fps !== null && ![23.976, 24, 25, 29.97, 30, 50, 59.94, 60].includes(fps)) throw new Error("帧率只能选 24、25、30、50、60（或者 23.976、29.97、59.94），或者跟时间线一样。");
  const audioKbps = [96, 128, 160, 192, 256, 320].includes(num(o.audioKbps)) ? num(o.audioKbps) : 192;
  const loudness = Number.isFinite(num(o.loudness)) ? Math.round(Math.min(-8, Math.max(-30, num(o.loudness))) * 10) / 10 : -14;
  return { id: `my-${makeId()}`, label, width, height, codec, crf, ...(videoKbps ? { videoKbps } : {}), fps, audioKbps, loudness };
}

export type Reframe = "fill" | "fit";
export const REFRAME_LABEL: Record<Reframe, string> = { fill: "裁满（裁掉多出来的边）", fit: "放全（上下或左右留黑边）" };

export interface DeliveryFrame {
  /** 先按这个尺寸把时间线合成出来。 */
  canvas: { width: number; height: number };
  /** 再裁或者垫成这个尺寸。 */
  out: { width: number; height: number };
  /** 画幅和时间线不一样，画面被裁了或者留了边。 */
  reframed: boolean;
  /** 给用户看的一句话：裁掉了多少，或者留了多大的边。 */
  note: string | null;
}

const even = (v: number) => Math.max(2, Math.round(v / 2) * 2);

/** 算出一个规格要怎么取景。 */
export function deliveryFrame(timeline: Pick<Timeline, "width" | "height">, preset: Pick<DeliveryPreset, "width" | "height">, mode: Reframe): DeliveryFrame {
  const out = { width: even(preset.width ?? timeline.width), height: even(preset.height ?? timeline.height) };
  const have = timeline.width / timeline.height;
  const want = out.width / out.height;
  if (Math.abs(have - want) < 0.01) return { canvas: out, out, reframed: false, note: null };
  const scale = mode === "fill" ? Math.max(out.width / timeline.width, out.height / timeline.height) : Math.min(out.width / timeline.width, out.height / timeline.height);
  const canvas = { width: even(timeline.width * scale), height: even(timeline.height * scale) };
  const wide = have > want;
  if (mode === "fill") {
    const lost = Math.round((1 - (wide ? out.width / canvas.width : out.height / canvas.height)) * 100);
    return { canvas, out, reframed: true, note: `画幅不一样，取中间裁满：${wide ? "左右" : "上下"}一共裁掉 ${lost}%。贴边的字幕和文字可能被裁到。` };
  }
  const bar = Math.round(((wide ? out.height - canvas.height : out.width - canvas.width) / 2 / (wide ? out.height : out.width)) * 100);
  return { canvas, out, reframed: true, note: `画幅不一样，整个画面放全：${wide ? "上下" : "左右"}各留 ${bar}% 的黑边。` };
}

/** 把合成好的画面裁或者垫成输出尺寸的滤镜。画幅一样时不用动。 */
export function reframeFilters(frame: DeliveryFrame, mode: Reframe): string[] {
  if (!frame.reframed) return [];
  const { width: W, height: H } = frame.out;
  return mode === "fill" ? [`crop=${W}:${H}:(iw-${W})/2:(ih-${H})/2`] : [`pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:black`];
}

/** 文件名：片名加规格，去掉文件名里不能用的字符。 */
export function deliveryName(title: string, preset: Pick<DeliveryPreset, "label">, out: { width: number; height: number }): string {
  const clean = (s: string) => s.replace(/[\\/:*?"<>|\s]+/g, "-").replace(/^-+|-+$/g, "");
  return `${clean(title).slice(0, 40) || "未命名"}_${clean(preset.label)}_${out.width}x${out.height}.mp4`;
}

export interface FileFacts {
  width: number | null;
  height: number | null;
  seconds: number | null;
  fps: number | null;
  videoCodec: string | null;
  audioCodec: string | null;
  loudness?: number | null;
  peak?: number | null;
}

export interface Check {
  ok: boolean;
  text: string;
}

/** 导出来的文件和要的对不对。每一项都留下来给用户看，不只是报一个“通过”。 */
export function verifyDelivery(want: { width: number; height: number; fps: number; seconds: number; loudness: number | null; silent: boolean; codec?: "h264" | "h265" }, got: FileFacts): { ok: boolean; checks: Check[] } {
  const checks: Check[] = [];
  const add = (ok: boolean, text: string) => checks.push({ ok, text });
  const sized = got.width === want.width && got.height === want.height;
  add(sized, `${got.width ?? "?"}×${got.height ?? "?"}${sized ? "" : `（要的是 ${want.width}×${want.height}）`}`);
  const rate = got.fps !== null && Math.abs(got.fps - want.fps) < 0.01;
  add(rate, `${got.fps ?? "?"} 帧${rate ? "" : `（要的是 ${want.fps}）`}`);
  const long = got.seconds !== null && Math.abs(got.seconds - want.seconds) <= Math.max(0.1, 2 / want.fps);
  add(long, `${got.seconds?.toFixed(2) ?? "?"} 秒${long ? "" : `（时间线是 ${want.seconds.toFixed(2)} 秒）`}`);
  // ffprobe 把 H.265 叫 hevc。
  const codec = want.codec === "h265" ? "hevc" : "h264";
  add(got.videoCodec === codec, `画面编码 ${got.videoCodec ?? "没有"}${got.videoCodec === codec || !got.videoCodec ? "" : `（要的是 ${codec}）`}`);
  add(got.audioCodec === "aac", `声音编码 ${got.audioCodec ?? "没有"}`);
  if (typeof got.loudness === "number") {
    if (want.loudness !== null) {
      const near = Math.abs(got.loudness - want.loudness) <= 1;
      add(near, `响度 ${got.loudness.toFixed(1)} LUFS${near ? "" : `（目标 ${want.loudness}）`}`);
    } else add(true, `响度 ${got.loudness.toFixed(1)} LUFS（没设目标）`);
    if (typeof got.peak === "number") add(got.peak <= 0, `峰值 ${got.peak.toFixed(1)} dBFS${got.peak <= 0 ? "" : "（超过 0，会爆音）"}`);
  } else if (want.loudness !== null && !want.silent) add(false, "响度量不出来");
  else if (want.silent) add(true, "全程没有声音");
  return { ok: checks.every((c) => c.ok), checks };
}

/** 让对话模型翻译一批字幕。一行对一行，不许合并、拆开或者漏掉。 */
export function translateMessage(lines: string[], language: string): string {
  return [
    `把下面的视频字幕翻译成${language}。`,
    "要求：一行对一行，行数必须和原文一样，不要合并或拆开；口语化，短，适合当字幕；专有名词保持一致；不要加原文没有的话。",
    '只回一个 JSON：{"lines":[{"n":行号,"text":"译文"}]}',
    "",
    ...lines.map((line, i) => `${i + 1} ${line}`),
  ].join("\n");
}

/** 读译文。少一行、多一行、有空行都算失败——宁可让用户重试，也不能让字幕和画面对不上。 */
export function readTranslation(answer: unknown, count: number): string[] {
  const rows = (answer as { lines?: unknown } | null)?.lines;
  if (!Array.isArray(rows)) throw new Error("模型没有按要求回译文。");
  const out = new Map<number, string>();
  for (const row of rows) {
    const n = Number((row as { n?: unknown })?.n);
    const text = typeof (row as { text?: unknown })?.text === "string" ? (row as { text: string }).text.replace(/\s+/g, " ").trim().slice(0, 200) : "";
    if (Number.isInteger(n) && n >= 1 && n <= count && text && !out.has(n)) out.set(n, text);
  }
  if (out.size !== count) throw new Error(`原文有 ${count} 行，模型只给了 ${out.size} 行能用的译文。再试一次。`);
  return Array.from({ length: count }, (_, i) => out.get(i + 1)!);
}

// ---- 发布包 ----

/** 让对话模型写 3 版标题、3 版简介。只给它片子里有的信息，不让它编数据和卖点。 */
export function packMessages(input: { title: string; seconds: number; platforms: string[]; texts: string[]; clips: string[] }): Array<{ role: "user"; content: string }> {
  return [
    {
      role: "user",
      content: [
        `给一条要发出去的短片写 3 版标题和 3 版简介，让作者挑。片子会发到：${input.platforms.join("、") || "短视频平台"}。`,
        "规则：",
        "- 只根据下面给的信息写，不要编片子里没有的情节、数据、地名和人名，也不要写“全网最”“必看”这类夸大的话。",
        "- 3 版标题要真的不一样：一版直接说内容，一版用问题或悬念，一版用片子里的一句话或一个画面。每版不超过 30 个字。",
        "- 3 版简介：每版 1 到 3 句，可以带 2 到 4 个话题标签（#开头）。",
        '只回 JSON，不要别的话：{"titles":["...","...","..."],"descriptions":["...","...","..."]}',
        "",
        `片名：${input.title}`,
        `时长：${Math.round(input.seconds)} 秒`,
        input.texts.length ? `片子里的字幕和文字：\n${input.texts.slice(0, 60).join("\n")}` : "片子里没有字幕和文字。",
        input.clips.length ? `片段名：${input.clips.slice(0, 40).join("、")}` : "",
      ]
        .filter((l) => l !== "")
        .join("\n"),
    },
  ];
}

/** 读回标题和简介。不够 3 版也照收，一版都没有就算没写成。 */
export function readPack(reply: string): { titles: string[]; descriptions: string[] } {
  const start = reply.indexOf("{");
  const end = reply.lastIndexOf("}");
  let parsed: unknown = null;
  try {
    parsed = start >= 0 && end > start ? JSON.parse(reply.slice(start, end + 1)) : null;
  } catch {
    parsed = null;
  }
  const o = (typeof parsed === "object" && parsed !== null ? parsed : {}) as Record<string, unknown>;
  const lines = (v: unknown, max: number) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").map((x) => x.trim().slice(0, max)).filter(Boolean).slice(0, 3) : []);
  const out = { titles: lines(o.titles, 60), descriptions: lines(o.descriptions, 400) };
  if (!out.titles.length && !out.descriptions.length) throw new Error("模型没有按格式给出标题和简介。");
  return out;
}

/** 发布包里那份文字：几版标题、几版简介、署名，作者挑完直接复制。 */
export function packText(words: { titles: string[]; descriptions: string[] } | null, credits: string, note: string): string {
  return [
    ...(words
      ? [
          "标题（挑一版）",
          ...words.titles.map((t, i) => `${i + 1}. ${t}`),
          "",
          "简介（挑一版）",
          ...words.descriptions.map((d, i) => `${i + 1}. ${d}`),
          "",
        ]
      : [note, ""]),
    "署名清单（贴到简介里）",
    credits.trim() || "没有需要署名的内容。",
  ].join("\n");
}
