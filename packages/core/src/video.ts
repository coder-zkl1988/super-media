import type { Mode, ModelRecord } from "./types";

export type VideoModeId = "text" | "image" | "first-last" | "reference" | "lip-sync" | "multi-shot" | "keyframes" | "long";

export interface VideoMode {
  id: VideoModeId;
  label: string;
  /** 需要模型支持哪种用法。 */
  needs: Mode;
  hint: string;
  /** 界面上要用户给哪些素材。 */
  inputs: Array<"first" | "last" | "references" | "audio">;
}

/** 八种生成方式。能不能用，看接的模型里有没有标了对应用法的。 */
export const VIDEO_MODES: VideoMode[] = [
  { id: "text", label: "文生视频", needs: "text-to-video", hint: "只写一段话", inputs: [] },
  { id: "image", label: "图生视频", needs: "first-frame", hint: "给一张图当开头，写它接下来怎么动", inputs: ["first"] },
  { id: "first-last", label: "首尾帧", needs: "first-last-frame", hint: "给开头和结尾两张图，中间由模型补", inputs: ["first", "last"] },
  { id: "reference", label: "全能参考", needs: "subject-reference", hint: "给几张人物、物品、场景的参考图，画面里保持它们的样子", inputs: ["references"] },
  { id: "lip-sync", label: "音频驱动口型", needs: "lip-sync", hint: "给一张人像和一段声音，让他照着说", inputs: ["first", "audio"] },
  { id: "multi-shot", label: "多镜头", needs: "multi-shot", hint: "一次生成几个连着的镜头，每个镜头写一行", inputs: ["references"] },
  { id: "keyframes", label: "关键帧", needs: "keyframes", hint: "给三张以上的图，按顺序经过它们", inputs: ["references"] },
  { id: "long", label: "超长视频", needs: "long-video", hint: "超过单段上限的长视频", inputs: ["first"] },
];

export const CAMERA_MOVES: Array<{ id: string; label: string; phrase: string }> = [
  { id: "static", label: "固定", phrase: "locked-off static camera" },
  { id: "push", label: "推镜", phrase: "slow push-in toward the subject" },
  { id: "pull", label: "拉镜", phrase: "slow pull-back revealing the surroundings" },
  { id: "pan-left", label: "左摇", phrase: "smooth pan to the left" },
  { id: "pan-right", label: "右摇", phrase: "smooth pan to the right" },
  { id: "orbit", label: "环绕", phrase: "orbiting around the subject" },
  { id: "follow", label: "跟拍", phrase: "tracking shot following the subject" },
  { id: "crane", label: "升降", phrase: "crane shot rising upward" },
  { id: "handheld", label: "手持", phrase: "handheld camera with natural shake" },
];

export function videoMode(id: string): VideoMode | undefined {
  return VIDEO_MODES.find((m) => m.id === id);
}

/** 这种生成方式现在能不能用；不能用时说明缺什么。 */
export function videoModeBlocked(mode: VideoMode, models: ModelRecord[]): string | null {
  const video = models.filter((m) => m.category === "video" && m.enabled);
  if (video.length === 0) return "还没有接视频模型。";
  if (video.some((m) => m.modes.includes(mode.needs))) return null;
  return `接的视频模型里没有标“${mode.label}”这种用法的。如果你的模型支持，去“设置 · 模型与接口”里给它勾上。`;
}

/** 把运镜拼进提示词。 */
export function withCamera(prompt: string, camera: string | undefined): string {
  const move = CAMERA_MOVES.find((c) => c.id === camera);
  return move ? `${prompt.trim()}\n\nCamera: ${move.phrase}.` : prompt.trim();
}
