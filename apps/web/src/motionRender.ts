import { drawMotion, type Brand, type MotionParams, type Pen } from "@super-media/core";

/**
 * 把一个动效块一帧一帧画出来，交给本地服务存成带透明通道的视频。
 * 第几帧就是第几秒，不看时钟：同样的参数每次渲染出来的帧都一样。剪辑的“动效”和镜头表里的动效块镜头共用这一段。
 */
/**
 * format 是 gif 时存成动图（最多每秒 15 帧、最宽 960），用来发给别人看；放进时间线的都是带透明通道的视频。
 */
export async function renderMotion(input: { block: string; params: MotionParams; brand: Brand; width: number; height: number; fps: number; seconds: number; format?: "webm" | "gif"; onProgress?: (text: string) => void }): Promise<{ url: string; seconds: number }> {
  await document.fonts.ready;
  const work = document.createElement("canvas");
  work.width = input.width;
  work.height = input.height;
  const ctx = work.getContext("2d")!;
  const total = Math.round(input.seconds * input.fps);
  const frames: Blob[] = [];
  for (let i = 0; i < total; i += 1) {
    ctx.clearRect(0, 0, work.width, work.height);
    drawMotion(ctx as unknown as Pen, input.block, input.params, input.brand, work.width, work.height, i / input.fps, input.seconds);
    frames.push(await new Promise<Blob>((resolve, reject) => work.toBlob((b) => (b ? resolve(b) : reject(new Error("浏览器没能画出这一帧。"))), "image/png")));
    if (i % 6 === 0) input.onProgress?.(`正在画第 ${i + 1} / ${total} 帧`);
  }
  input.onProgress?.("正在存成视频…");
  const res = await fetch(`/api/motion/render?fps=${input.fps}${input.format === "gif" ? "&format=gif" : ""}`, { method: "POST", body: new Blob(frames) });
  const data = (await res.json()) as { url?: string; seconds?: number; error?: string };
  if (!res.ok || !data.url) throw new Error(data.error ?? "动效没能存成视频。");
  return { url: data.url, seconds: data.seconds! };
}
