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

export const CAMERA_MOVES: Array<{ id: string; label: string; phrase: string; hint: string }> = [
  { id: "static", label: "固定", phrase: "locked-off static camera", hint: "机器不动，让画面里的东西动" },
  { id: "push", label: "推镜", phrase: "slow push-in toward the subject", hint: "慢慢推近，把注意力收到主体上" },
  { id: "pull", label: "拉镜", phrase: "slow pull-back revealing the surroundings", hint: "往后拉开，交代主体在哪" },
  { id: "pan-left", label: "左摇", phrase: "smooth pan to the left", hint: "机位不动，镜头往左转" },
  { id: "pan-right", label: "右摇", phrase: "smooth pan to the right", hint: "机位不动，镜头往右转" },
  { id: "orbit", label: "环绕", phrase: "orbiting around the subject", hint: "绕着主体转半圈，适合亮相" },
  { id: "follow", label: "跟拍", phrase: "tracking shot following the subject", hint: "跟着主体走，保持距离" },
  { id: "crane", label: "升降", phrase: "crane shot rising upward", hint: "机器升起来，从近处到全景" },
  { id: "handheld", label: "手持", phrase: "handheld camera with natural shake", hint: "带一点晃，像人拿着拍的纪实感" },
];

/**
 * 运镜广场里的特效：不是单纯的机位运动，是一种拍法。
 * 和运镜一样，只是拼进提示词的一句话，模型做不做得出来看模型本身。
 */
export const CAMERA_EFFECTS: Array<{ id: string; label: string; phrase: string; hint: string }> = [
  { id: "bullet-time", label: "子弹时间", phrase: "bullet-time effect: time freezes mid-action while the camera orbits around the frozen subject", hint: "动作定住，镜头绕着转一圈" },
  { id: "whip-pan", label: "甩镜转场", phrase: "fast whip pan with strong motion blur, used as a transition", hint: "快速甩过去带动态模糊，常用来接下一个镜头" },
  { id: "dolly-zoom", label: "希区柯克变焦", phrase: "dolly zoom (vertigo effect): the camera moves back while zooming in, the background stretches", hint: "主体大小不变、背景被拉伸，表现惊觉" },
  { id: "slow-motion", label: "升格慢动作", phrase: "high-frame-rate slow motion", hint: "动作放慢，看清每个细节" },
  { id: "fpv", label: "穿越机", phrase: "fast FPV drone flight weaving through the scene", hint: "像无人机穿过场景，速度感强" },
  { id: "rack-focus", label: "焦点转移", phrase: "rack focus shifting from the foreground to the background", hint: "焦点从前景移到后景" },
  { id: "timelapse", label: "延时", phrase: "time-lapse, clouds and light move quickly", hint: "时间加速，云和光快速流动" },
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

/** 把运镜和特效拼进提示词。 */
export function withCamera(prompt: string, camera: string | undefined, effect?: string): string {
  const move = CAMERA_MOVES.find((c) => c.id === camera);
  const fx = CAMERA_EFFECTS.find((c) => c.id === effect);
  const lines = [move ? `Camera: ${move.phrase}.` : "", fx ? `Effect: ${fx.phrase}.` : ""].filter(Boolean);
  return lines.length ? `${prompt.trim()}\n\n${lines.join("\n")}` : prompt.trim();
}
