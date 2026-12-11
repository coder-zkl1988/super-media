/**
 * 图片工具：对一张已有的图做处理。
 *
 * 每个工具写明它靠什么实现：
 * - local：在浏览器里直接算，不调模型，不花钱；
 * - edit：调图片模型的“改图”接口（需要模型有 image-edit 这个用法）；
 * - model：通用的改图接口做不了，要专门的模型（放大、抠图等）。接了标有对应用法的模型才能用，
 *   没接时界面上照实显示为不可用并说明缺什么，不做假按钮。
 */
import { MODE_LABEL } from "./models";
import type { Mode, ModelRecord } from "./types";

export type ImageToolInput = "crop" | "grid" | "mask" | "expand" | "preset" | "prompt";

export interface ImageToolPreset {
  id: string;
  label: string;
  /** 拼进提示词的英文说法。 */
  phrase: string;
}

export interface ImageTool {
  id: string;
  label: string;
  group: "修图" | "变化" | "拆解" | "应用";
  how: "local" | "edit" | "model";
  /** 需要模型支持哪种用法。edit 类的都是“图片编辑”。 */
  mode?: Mode;
  /** 界面上要用户给什么。 */
  input?: ImageToolInput;
  hint: string;
  /** 涂抹区域是必需的。 */
  needsMask?: boolean;
  /** 用户还要写一句话。 */
  needsPrompt?: boolean;
  presets?: ImageToolPreset[];
}

const KEEP = "Keep everything else exactly as in the input image: same subject identity, composition, framing and style.";

export const IMAGE_TOOLS: ImageTool[] = [
  { id: "inpaint", label: "重绘", group: "修图", how: "edit", input: "mask", needsMask: true, needsPrompt: true, hint: "涂出要改的地方，写上想改成什么" },
  { id: "erase", label: "擦除", group: "修图", how: "edit", input: "mask", needsMask: true, hint: "涂掉不要的东西，按周围的画面补上" },
  { id: "expand", label: "扩图", group: "修图", how: "edit", input: "expand", hint: "把画面向外延伸到新的比例" },
  { id: "crop", label: "裁剪", group: "修图", how: "local", input: "crop", hint: "按比例裁一块出来，不调模型" },
  { id: "upscale", label: "高清", group: "修图", how: "model", mode: "upscale", hint: "放大并补细节" },
  { id: "cutout", label: "抠图", group: "修图", how: "model", mode: "cutout", hint: "去掉背景，留下主体" },

  { id: "vary", label: "变化", group: "变化", how: "edit", input: "prompt", hint: "照这张的感觉再出几张不一样的" },
  {
    id: "angle",
    label: "多角度",
    group: "变化",
    how: "edit",
    input: "preset",
    hint: "同一个主体换一个机位",
    presets: [
      { id: "front", label: "正面", phrase: "a straight-on front view" },
      { id: "side", label: "侧面", phrase: "a 90-degree side profile view" },
      { id: "three-quarter", label: "四分之三", phrase: "a three-quarter view" },
      { id: "back", label: "背面", phrase: "a view from directly behind" },
      { id: "top", label: "俯视", phrase: "a high-angle top-down view" },
      { id: "low", label: "仰视", phrase: "a low-angle view looking up" },
    ],
  },
  {
    id: "relight",
    label: "打光",
    group: "变化",
    how: "edit",
    input: "preset",
    hint: "换光位，不动构图",
    presets: [
      { id: "backlight", label: "逆光", phrase: "strong backlight from behind the subject with a glowing rim" },
      { id: "side", label: "侧光", phrase: "hard side light from the left with deep shadows on the right" },
      { id: "top", label: "顶光", phrase: "overhead top light" },
      { id: "soft", label: "柔光", phrase: "large soft diffused light with gentle shadows" },
      { id: "rim", label: "轮廓光", phrase: "a thin bright rim light outlining the subject against a darker background" },
    ],
  },
  {
    id: "expression",
    label: "表情调节",
    group: "变化",
    how: "edit",
    input: "preset",
    hint: "同一个人换一个表情",
    presets: [
      { id: "smile", label: "微笑", phrase: "a gentle closed-mouth smile" },
      { id: "laugh", label: "大笑", phrase: "an open, genuine laugh" },
      { id: "serious", label: "严肃", phrase: "a serious, focused expression" },
      { id: "surprised", label: "惊讶", phrase: "a surprised expression with raised eyebrows" },
      { id: "sad", label: "难过", phrase: "a quiet, sad expression" },
    ],
  },
  { id: "grid9", label: "九宫格", group: "变化", how: "edit", input: "prompt", hint: "一张图里出九个不同景别和角度" },
  { id: "sheet", label: "设定图", group: "变化", how: "edit", input: "prompt", hint: "正面、侧面、背面排在一张图上，给后面保持一致用" },

  { id: "element", label: "元素编辑", group: "拆解", how: "edit", input: "prompt", needsPrompt: true, hint: "说一句话改画面里的某样东西，不用涂" },
  { id: "split", label: "宫格切分", group: "拆解", how: "local", input: "grid", hint: "把九宫格、四宫格切成单张，不调模型" },
  { id: "layers", label: "图层分离", group: "拆解", how: "model", mode: "layers", hint: "把主体、背景、文字拆成几层" },
  { id: "vector", label: "矢量化", group: "拆解", how: "model", mode: "vectorize", hint: "转成可以无限放大的矢量图" },

  {
    id: "mockup",
    label: "样机",
    group: "应用",
    how: "edit",
    input: "preset",
    hint: "把这张图放到实物上看效果",
    presets: [
      { id: "poster", label: "海报", phrase: "a framed poster hanging on a gallery wall" },
      { id: "phone", label: "手机屏幕", phrase: "the screen of a smartphone held in a hand" },
      { id: "billboard", label: "户外广告牌", phrase: "a large outdoor billboard on a city street" },
      { id: "package", label: "包装盒", phrase: "the front panel of a product packaging box on a table" },
      { id: "tee", label: "T 恤", phrase: "a print on the chest of a plain t-shirt worn by a person" },
    ],
  },
  { id: "panorama", label: "全景", group: "应用", how: "model", mode: "panorama", hint: "生成可以环视的 360° 全景" },
];

/** 这个工具现在能不能用；不能用时说明缺什么。 */
export function imageToolBlocked(tool: ImageTool, models: ModelRecord[]): string | null {
  if (tool.how === "local") return null;
  const mode = tool.mode ?? "image-edit";
  if (models.some((m) => m.category === "image" && m.enabled && m.modes.includes(mode))) return null;
  return tool.how === "model"
    ? `通用的改图接口做不了“${tool.label}”，要接一个专门的模型：在“设置 · 模型与接口”里把它的类别设成图片、勾上“${MODE_LABEL[mode]}”，并写好它的接口格式。`
    : "还没有能改图的模型。如果你接的图片模型支持改图，去“设置 · 模型与接口”里给它勾上“图片编辑”。";
}

export function imageTool(id: string): ImageTool | undefined {
  return IMAGE_TOOLS.find((t) => t.id === id);
}

export interface ImageToolParams {
  /** 用户写的话。 */
  prompt?: string;
  /** 选的预设。 */
  preset?: string;
  /** 0 到 100。打光用。 */
  strength?: number;
  /** 打光的色温。 */
  tone?: "warm" | "neutral" | "cool";
  /** 打光时拖的光源位置：x 是左右（−1 最左，1 最右），y 是上下（−1 最上，1 最下），都是 0 就是正面。 */
  light?: { x: number; y: number };
}

/** 光源位置写成一句话：从哪边来、高低。 */
export function lightPhrase(light: { x: number; y: number }): string {
  const x = Math.max(-1, Math.min(1, light.x));
  const y = Math.max(-1, Math.min(1, light.y));
  const side = x < -0.66 ? "the far left" : x < -0.2 ? "the front left" : x > 0.66 ? "the far right" : x > 0.2 ? "the front right" : "straight in front";
  const height = y < -0.5 ? "high above" : y < -0.15 ? "slightly above" : y > 0.5 ? "low, from below" : y > 0.15 ? "slightly below eye level" : "at eye level";
  return `the main light coming from ${side}, ${height}`;
}

/** 把工具和参数写成发给改图模型的提示词。写不出来（缺必填项）时抛出说明。 */
export function imageToolPrompt(tool: ImageTool, params: ImageToolParams): string {
  const said = params.prompt?.trim() ?? "";
  if (tool.needsPrompt && !said) throw new Error(`“${tool.label}”需要写一句想改成什么。`);
  const preset = tool.presets?.find((p) => p.id === params.preset);
  if (tool.presets && !preset) throw new Error(`“${tool.label}”要先选一个预设。`);
  const extra = said ? ` ${said}` : "";

  switch (tool.id) {
    case "inpaint":
      return `Edit only the masked region: ${said}. Blend it seamlessly with the surrounding lighting, perspective and texture. Leave everything outside the mask untouched.`;
    case "erase":
      return "Remove whatever is inside the masked region and fill it with a natural continuation of the surrounding background, matching lighting, perspective and texture. Add no new objects. Leave everything outside the mask untouched.";
    case "expand":
      return `Extend the image outward into the empty transparent area as a natural continuation of the existing scene, matching lighting, perspective, style and grain. Do not change or redraw the existing image content.${extra}`;
    case "vary":
      return `Create a new variation of this image: same subject, mood, palette and style, but a noticeably different composition and moment.${extra}`;
    case "angle":
      return `Show the same subject from ${preset!.phrase}. Keep the subject's identity, proportions, materials, colours and the lighting style consistent with the input image; only the camera position changes.${extra}`;
    case "relight": {
      const strength = params.strength === undefined ? "" : params.strength >= 70 ? " The effect is strong and dramatic." : params.strength <= 35 ? " The effect is subtle." : "";
      const tone = params.tone === "warm" ? " Warm colour temperature." : params.tone === "cool" ? " Cool colour temperature." : "";
      const from = params.light ? ` Place ${lightPhrase(params.light)}; shadows fall on the opposite side.` : "";
      return `Relight the scene with ${preset!.phrase}.${from}${strength}${tone} Change only the lighting and the shadows it casts. ${KEEP}${extra}`;
    }
    case "expression":
      return `Change the person's facial expression to ${preset!.phrase}. Keep the same person: identical face shape, features, hair, clothing, pose and lighting. ${KEEP}${extra}`;
    case "grid9":
      return `Create a 3×3 contact sheet of nine frames of the same subject and scene, each a different shot size or camera angle (wide, medium, close-up, detail, high angle, low angle, profile, over-the-shoulder, back view). Thin even gutters between frames, no text or numbers. Subject identity, wardrobe and style stay consistent across all nine.${extra}`;
    case "sheet":
      return `Create a character reference sheet of the same subject on a plain neutral background: front view, side profile and back view standing full-length side by side, same scale, plus one close-up of the face. Neutral even lighting, no text. Identity, proportions, clothing and colours identical to the input image.${extra}`;
    case "element":
      return `${said}. ${KEEP}`;
    case "mockup":
      return `Show this exact image applied to ${preset!.phrase}, photographed realistically with natural perspective, lighting and reflections. The artwork itself must stay unaltered, fully visible and not cropped.${extra}`;
    case "upscale":
      return "Upscale this image to a higher resolution, adding fine detail while keeping the content unchanged.";
    case "cutout":
      return "Remove the background and keep only the main subject on a transparent background.";
    case "layers":
      return "Separate this image into layers: subject, background and text.";
    case "vector":
      return "Convert this image to a clean vector graphic.";
    case "panorama":
      return `Generate a seamless 360-degree equirectangular panorama that continues this scene.${extra}`;
    default:
      throw new Error(`“${tool.label}”不是靠模型做的。`);
  }
}

/**
 * 一张图改过的版本：往上找它是从哪张图改来的（一直找到原图），往下找拿它改出来的。
 * 靠的是改图任务记着的“改的是哪张”（edit.source），所以只认在本程序里改出来的。
 */
export function imageVersions(tasks: Array<{ status: string; createdAt: string; outputs: Array<{ url: string }>; request: { edit?: { tool: string; source: string } } }>, url: string): Array<{ url: string; label: string; at?: string; current: boolean }> {
  const made = (u: string) => tasks.find((t) => t.outputs.some((o) => o.url === u));
  const label = (tool: string | undefined) => (tool ? (imageTool(tool)?.label ?? (tool === "reference" ? "参考生成" : tool === "copy-look" ? "复刻妆造" : tool)) : "原图");
  const chain: Array<{ url: string; label: string; at?: string; current: boolean }> = [];
  const seen = new Set<string>();
  let cursor: string | undefined = url;
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    const task = made(cursor);
    chain.unshift({ url: cursor, label: task?.request.edit ? label(task.request.edit.tool) : "原图", at: task?.createdAt, current: cursor === url });
    cursor = task?.request.edit?.source;
  }
  const children = tasks
    .filter((t) => t.status === "succeeded" && t.request.edit?.source === url)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .flatMap((t) => t.outputs.filter((o) => !seen.has(o.url)).map((o) => ({ url: o.url, label: `${label(t.request.edit!.tool)}（之后改的）`, at: t.createdAt, current: false })));
  return [...chain, ...children];
}
