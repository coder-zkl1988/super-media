/**
 * 把一条时间线写成一条 ffmpeg 命令。
 *
 * 这里只拼参数，不执行，所以可以直接测。画面从下往上一层层叠（靠上的轨盖住靠下的），
 * 声音全部混在一起。导出的结果和预览用的是同一份时间线数据，但预览是浏览器实时摆的，
 * 两边不保证逐像素一样，以导出为准。
 */
import { timelineDuration, type Clip, type Keyframe, type Timeline } from "./timeline";

export interface RenderOptions {
  width: number;
  height: number;
  fps: number;
}

export interface RenderPlan {
  args: string[];
  duration: number;
  /** 需要告诉用户的事：哪个转场没法照做、哪条轨被跳过了。 */
  notes: string[];
}

const n = (value: number) => String(Math.round(value * 1000) / 1000);

/** 把一组关键帧写成 ffmpeg 表达式。T 是代表“片段里的第几秒”的那段表达式。 */
export function keyExpr(keys: Keyframe[] | undefined, fallback: number, T: string): string {
  if (!keys?.length) return n(fallback);
  if (keys.length === 1) return n(keys[0]!.v);
  let expr = n(keys[keys.length - 1]!.v);
  for (let i = keys.length - 1; i >= 1; i -= 1) {
    const a = keys[i - 1]!;
    const b = keys[i]!;
    const span = Math.max(0.001, b.t - a.t);
    expr = `if(lt(${T},${n(b.t)}),${n(a.v)}+(${n(b.v - a.v)})*(${T}-${n(a.t)})/${n(span)},${expr})`;
  }
  return `if(lt(${T},${n(keys[0]!.t)}),${n(keys[0]!.v)},${expr})`;
}

/** 这个片段前面紧挨着的那个片段（同一条轨）。 */
function previous(timeline: Timeline, clip: Clip): Clip | undefined {
  return timeline.clips.find((c) => c.trackId === clip.trackId && c.id !== clip.id && Math.abs(c.start + c.duration - clip.start) < 0.02);
}

export function renderPlan(timeline: Timeline, resolve: (src: string) => string, output: string, options: RenderOptions): RenderPlan {
  const duration = timelineDuration(timeline);
  if (duration <= 0) throw new Error("时间线是空的，没有可以导出的东西。");
  const { width: W, height: H, fps } = options;
  const notes: string[] = [];
  const inputs: string[] = ["-f", "lavfi", "-i", `color=c=black:s=${W}x${H}:r=${fps}:d=${n(duration)}`];
  const filters: string[] = [];
  let inputCount = 1;
  let base = "0:v";
  const sounds: string[] = [];

  const videoTracks = timeline.tracks.filter((t) => t.kind === "video" && !t.off).map((t) => t.id);
  const audioTracks = timeline.tracks.filter((t) => t.kind === "audio" && !t.off).map((t) => t.id);
  // 轨道列表里靠后的画面轨在下面，先画。
  const visuals = timeline.clips.filter((c) => c.kind !== "audio" && videoTracks.includes(c.trackId)).sort((a, b) => videoTracks.indexOf(b.trackId) - videoTracks.indexOf(a.trackId) || a.start - b.start);

  for (const clip of visuals) {
    const index = inputCount;
    inputCount += 1;
    const still = clip.kind !== "video";
    const type = clip.transition.type;
    const d = Math.min(clip.transition.duration, clip.duration / 2);
    const before = previous(timeline, clip);
    // 交叉溶解要让新片段提前一点进来、盖在上一个片段的尾巴上，所以新片段开头前面得有多余的素材。
    let lead = 0;
    if (type === "dissolve") {
      if (!before) notes.push(`“${clip.name}”前面没有紧挨着的片段，交叉溶解改成了淡入。`);
      else if (still || clip.offset >= d) lead = Math.min(d, clip.start);
      else notes.push(`“${clip.name}”开头前面没有多余的素材，做不了交叉溶解，改成了淡入。把它的开头往后剪一点就可以了。`);
    }
    const start = clip.start - lead;
    const length = clip.duration + lead;
    if (still) inputs.push("-loop", "1", "-framerate", String(fps), "-t", n(length), "-i", resolve(clip.src));
    else inputs.push("-ss", n(clip.offset - lead), "-t", n(length), "-i", resolve(clip.src));

    // 片段里的第几秒：滤镜里的 t 从这一路输入的 0 开始，要减掉提前进来的那一段。
    const local = lead ? `(t-${n(lead)})` : "t";
    const chain = [`fps=${fps}`, `scale=${W}:${H}:force_original_aspect_ratio=decrease`, "setsar=1", "format=rgba"];
    // 不透明度和蒙版要在缩放动画之前做：缩放动画会让每一帧的尺寸都不一样，逐像素的滤镜接在它后面会把 ffmpeg 弄崩。
    const hasOpacity = !!clip.keys.opacity?.length;
    if (hasOpacity || clip.mask.shape !== "none") {
      const opacity = hasOpacity ? keyExpr(clip.keys.opacity, 1, lead ? `(T-${n(lead)})` : "T") : "1";
      const f = Math.max(0.002, clip.mask.feather);
      const size = clip.mask.size;
      const mask =
        clip.mask.shape === "ellipse"
          ? `clip((1-hypot((X-W/2)/(${n(size)}*W/2),(Y-H/2)/(${n(size)}*H/2)))/${n(f)},0,1)`
          : clip.mask.shape === "rect"
            ? `clip(min(${n(size)}*W/2-abs(X-W/2),${n(size)}*H/2-abs(Y-H/2))/(${n(f)}*min(W,H)),0,1)`
            : "1";
      chain.push(`geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='alpha(X,Y)*(${opacity})*${mask}'`);
    }
    const scaleKeys = clip.keys.scale;
    if (scaleKeys?.length) {
      const s = keyExpr(scaleKeys, 1, local);
      chain.push(`scale=w='max(2,trunc(iw*(${s})/2)*2)':h='max(2,trunc(ih*(${s})/2)*2)':eval=frame`);
    }
    if (type === "dissolve") chain.push(`fade=t=in:st=0:d=${n(lead || d)}:alpha=1`);
    if (type === "dip") chain.push(`fade=t=in:st=0:d=${n(d)}`);
    // 后面紧跟着的片段是“闪黑”入场时，这个片段的结尾也要黑下去。
    const after = timeline.clips.find((c) => c.trackId === clip.trackId && c.transition.type === "dip" && Math.abs(c.start - (clip.start + clip.duration)) < 0.02);
    if (after) {
      const out = Math.min(after.transition.duration, clip.duration / 2);
      chain.push(`fade=t=out:st=${n(length - out)}:d=${n(out)}`);
    }
    chain.push(`setpts=PTS-STARTPTS+${n(start)}/TB`);
    filters.push(`[${index}:v]${chain.join(",")}[v${index}]`);

    const T = `(t-${n(clip.start)})`;
    const x = `(W-w)/2+W*(${keyExpr(clip.keys.x, 0, T)})`;
    const y = `(H-h)/2+H*(${keyExpr(clip.keys.y, 0, T)})`;
    filters.push(`[${base}][v${index}]overlay=x='${x}':y='${y}':eval=frame:eof_action=pass:enable='between(t,${n(start)},${n(clip.start + clip.duration)})'[b${index}]`);
    base = `b${index}`;

    if (clip.kind === "video" && clip.hasAudio && clip.volume > 0) {
      const trim = lead ? `atrim=start=${n(lead)},asetpts=PTS-STARTPTS,` : "";
      filters.push(`[${index}:a]${trim}${soundChain(clip)}[a${index}]`);
      sounds.push(`[a${index}]`);
    }
  }

  for (const clip of timeline.clips.filter((c) => c.kind === "audio" && audioTracks.includes(c.trackId) && c.volume > 0)) {
    const index = inputCount;
    inputCount += 1;
    inputs.push("-ss", n(clip.offset), "-t", n(clip.duration), "-i", resolve(clip.src));
    filters.push(`[${index}:a]${soundChain(clip)}[a${index}]`);
    sounds.push(`[a${index}]`);
  }

  filters.push(`[${base}]format=yuv420p[vout]`);
  if (sounds.length) {
    filters.push(`${sounds.join("")}amix=inputs=${sounds.length}:normalize=0:duration=longest,apad,atrim=0:${n(duration)}[aout]`);
  } else {
    // 没有任何声音时也放一条静音的音轨，免得有的播放器和平台不认没有声音的文件。
    inputs.push("-f", "lavfi", "-t", n(duration), "-i", "anullsrc=r=48000:cl=stereo");
    filters.push(`[${inputCount}:a]anull[aout]`);
  }

  const off = timeline.tracks.filter((t) => t.off && timeline.clips.some((c) => c.trackId === t.id));
  if (off.length) notes.push(`${off.map((t) => `“${t.name}”`).join("、")}停用了，没有导出。`);

  return {
    duration,
    notes,
    args: ["-hide_banner", "-nostdin", ...inputs, "-filter_complex", filters.join(";"), "-map", "[vout]", "-map", "[aout]", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-r", String(fps), "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-t", n(duration), "-movflags", "+faststart", "-progress", "pipe:1", "-y", output],
  };
}

function soundChain(clip: Clip): string {
  const chain = ["aresample=48000", "aformat=channel_layouts=stereo"];
  if (clip.volume !== 1) chain.push(`volume=${n(clip.volume)}`);
  if (clip.fadeIn > 0) chain.push(`afade=t=in:st=0:d=${n(Math.min(clip.fadeIn, clip.duration))}`);
  if (clip.fadeOut > 0) {
    const d = Math.min(clip.fadeOut, clip.duration);
    chain.push(`afade=t=out:st=${n(clip.duration - d)}:d=${n(d)}`);
  }
  const ms = Math.round(clip.start * 1000);
  if (ms > 0) chain.push(`adelay=${ms}:all=1`);
  return chain.join(",");
}

/** 导出的清晰度：按时间线的画幅，短边取这个数。 */
export function renderSize(timeline: Pick<Timeline, "width" | "height">, short: number): { width: number; height: number } {
  const even = (v: number) => Math.max(2, Math.round(v / 2) * 2);
  return timeline.width >= timeline.height ? { width: even((short * timeline.width) / timeline.height), height: even(short) } : { width: even(short), height: even((short * timeline.height) / timeline.width) };
}
