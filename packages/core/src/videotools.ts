import { MODE_LABEL } from "./models";
import type { Mode, ModelRecord } from "./types";

/**
 * 改已有的视频：给一段视频，让模型在它的基础上做点什么。
 *
 * 这类能力各家模型的接口都不一样，没有通用格式。所以这里只管三件事：
 * 每个工具要用户给什么、要模型标了哪种用法才能用、发给模型的那句话怎么写。
 * 真正怎么调，靠用户在“模型与接口”里给模型写的调用格式（里面可以用 {video}、{image}、{from}、{to}、{tool}）。
 *
 * 这些工具都没有用真的模型验证过，只核对过请求里该带的东西都带了。
 */
export interface VideoTool {
  id: string;
  label: string;
  group: "重做" | "清理" | "拆解";
  /** 要模型支持哪种用法。 */
  needs: Mode;
  hint: string;
  /** 除了那段视频，还要什么。prompt：一句话；image：一张图；range：只动其中一段。 */
  inputs: Array<"prompt" | "image" | "range">;
  /** 哪些是必须给的。 */
  required: Array<"prompt" | "image">;
}

export const VIDEO_TOOLS: VideoTool[] = [
  { id: "upgrade", label: "样片转正片", group: "重做", needs: "video-edit", hint: "先用便宜的档位出一条样片，满意了再照着它出一条高质量的，构图和动作不变", inputs: ["prompt"], required: [] },
  { id: "reshoot", label: "片段重拍", group: "重做", needs: "video-edit", hint: "只重做其中一段，前后不动", inputs: ["prompt", "range"], required: ["prompt"] },
  { id: "extend", label: "续写", group: "重做", needs: "video-extend", hint: "接着这段视频的结尾往下生成", inputs: ["prompt"], required: [] },
  { id: "restyle", label: "改一帧，套用整段", group: "重做", needs: "video-edit", hint: "先把其中一帧改成想要的样子，再让整段视频照着这一帧变", inputs: ["image", "prompt"], required: ["image"] },
  { id: "stylize", label: "视频转绘", group: "重做", needs: "video-edit", hint: "整段视频换一种画风（动画、油画、黏土……），动作和构图不变", inputs: ["prompt"], required: ["prompt"] },
  { id: "desub", label: "去字幕", group: "清理", needs: "video-edit", hint: "把烧在画面里的字幕和水印去掉", inputs: [], required: [] },
  { id: "erase", label: "消除主体", group: "清理", needs: "video-edit", hint: "把画面里的某个人或东西去掉，补上背景", inputs: ["prompt", "range"], required: ["prompt"] },
  { id: "matte", label: "抠像", group: "拆解", needs: "video-cutout", hint: "去掉背景，只留主体，得到一段带透明通道（或绿底）的视频", inputs: [], required: [] },
  { id: "motion", label: "动作迁移", group: "拆解", needs: "motion-transfer", hint: "让一张图里的角色照着这段视频里的动作动", inputs: ["image", "prompt"], required: ["image"] },
];

export function videoTool(id: string | undefined): VideoTool | undefined {
  return VIDEO_TOOLS.find((t) => t.id === id);
}

/** 这个工具现在能不能用；不能用时说清楚缺什么、怎么补。 */
export function videoToolBlocked(tool: VideoTool, models: ModelRecord[]): string | null {
  const video = models.filter((m) => m.category === "video" && m.enabled);
  if (video.some((m) => m.modes.includes(tool.needs))) return null;
  return `“${tool.label}”没有通用的接口格式，内置的几种视频协议都做不了。要用的话：在“设置 · 模型与接口”里找一个支持它的模型，勾上“${MODE_LABEL[tool.needs]}”，接口格式选“自己写格式”，把那段视频用 {video} 带上。`;
}

export interface VideoToolParams {
  prompt?: string;
  /** 只动第几秒到第几秒。 */
  range?: { from: number; to: number };
}

/** 发给模型的那句话。用户写的放在最后。 */
export function videoToolPrompt(tool: VideoTool, params: VideoToolParams): string {
  const said = params.prompt?.trim() ?? "";
  if (tool.required.includes("prompt") && !said) throw new Error(`“${tool.label}”需要写一句话说明要什么。`);
  const span = params.range ? ` Only change the part from ${params.range.from}s to ${params.range.to}s; keep everything before and after exactly as it is.` : "";
  const extra = said ? ` ${said}` : "";
  switch (tool.id) {
    case "upgrade":
      return `Re-render this draft video at final quality. Keep the composition, subjects, camera movement, timing and action exactly the same; improve detail, sharpness, lighting and temporal stability.${extra}`;
    case "reshoot":
      return `Redo part of this video: ${said}.${span || " Keep the rest of the video unchanged."}`;
    case "extend":
      return `Continue this video from its last frame, matching its subjects, style, lighting and camera movement.${extra}`;
    case "restyle":
      return `Apply the look of the reference image to the whole video. The reference image is one edited frame of this video: change every frame the same way, and keep the original motion, timing and composition.${extra}`;
    case "stylize":
      return `Re-render the whole video in this visual style: ${said}. Keep every subject, movement, timing, camera move and composition exactly the same; only the look changes, consistently on every frame.`;
    case "desub":
      return "Remove the burned-in subtitles, captions and watermarks from this video. Fill in what was behind them so the picture looks untouched. Change nothing else.";
    case "erase":
      return `Remove this from the video and fill in the background naturally: ${said}.${span} Change nothing else.`;
    case "matte":
      return "Remove the background and keep only the main subject, with clean edges on every frame.";
    case "motion":
      return `Animate the character in the reference image so it performs the same movements as the person in this video. Keep the character's appearance from the image.${extra}`;
    default:
      return said;
  }
}
