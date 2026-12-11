/**
 * 把一条时间线写成一条 ffmpeg 命令。
 *
 * 这里只拼参数，不执行，所以可以直接测。画面从下往上一层层叠（靠上的轨盖住靠下的），
 * 声音全部混在一起。导出的结果和预览用的是同一份时间线数据，但预览是浏览器实时摆的，
 * 两边不保证逐像素一样，以导出为准。
 */
import { fxOrder, gradeTables, isGraded, rampPoints, sourceUsed, speedAtSource, speedOf, timelineDuration, toneCurve, type Clip, type Grade, type Keyframe, type Timeline, type Track } from "./timeline";

export interface RenderOptions {
  /** 只量混好的声音有多响，不出文件。 */
  measure?: boolean;
  /** 量完之后算出来的整体增减（分贝）。 */
  gain?: number;
  /** 响度目标。不给就用时间线自己设的。 */
  loudness?: number | null;
  /** 合成完再接的画面滤镜，交付时用来裁成或者垫成别的画幅。 */
  finish?: string[];
  /** 画质（x264 的 crf），默认 20。 */
  crf?: number;
  /** 声音码率（kbps），默认 192。 */
  audioKbps?: number;
  /** 视频编码，默认 H.264。H.265 加 hvc1 标签，苹果的播放器才认。 */
  codec?: "h264" | "h265";
  /** 定码率（kbps）。有它就按码率出，不看 crf。 */
  videoKbps?: number;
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

/** 两帧之间的一段：a.v 到 b.v，按 a 的缓动走。 */
function segment(a: Keyframe, b: Keyframe, T: string): string {
  const u = `(${T}-${n(a.t)})/${n(Math.max(0.001, b.t - a.t))}`;
  const e = a.ease === "in" ? `(${u})*(${u})` : a.ease === "out" ? `(1-(1-(${u}))*(1-(${u})))` : a.ease === "inout" ? `(${u})*(${u})*(3-2*(${u}))` : u;
  return `${n(a.v)}+(${n(b.v - a.v)})*${e}`;
}

/** 把一组关键帧写成 ffmpeg 表达式。T 是代表“片段里的第几秒”的那段表达式。 */
export function keyExpr(keys: Keyframe[] | undefined, fallback: number, T: string): string {
  if (!keys?.length) return n(fallback);
  if (keys.length === 1) return n(keys[0]!.v);
  // 帧多的时候（比如跟踪出来的）按二分排成一棵树：每个像素、每一帧只比几次，不是从头比到尾。
  if (keys.length > 6) {
    const lerp = (i: number) => segment(keys[i - 1]!, keys[i]!, T);
    // 第 lo 到 hi 段（第 i 段在 keys[i-1] 和 keys[i] 之间）。
    const tree = (lo: number, hi: number): string => {
      if (lo === hi) return lerp(lo);
      const mid = Math.floor((lo + hi) / 2);
      return `if(lt(${T},${n(keys[mid]!.t)}),${tree(lo, mid)},${tree(mid + 1, hi)})`;
    };
    return `if(lt(${T},${n(keys[0]!.t)}),${n(keys[0]!.v)},if(gte(${T},${n(keys[keys.length - 1]!.t)}),${n(keys[keys.length - 1]!.v)},${tree(1, keys.length - 1)}))`;
  }
  let expr = n(keys[keys.length - 1]!.v);
  for (let i = keys.length - 1; i >= 1; i -= 1) {
    const a = keys[i - 1]!;
    const b = keys[i]!;
    expr = `if(lt(${T},${n(b.t)}),${segment(a, b, T)},${expr})`;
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
  /** 画面的滤镜单独放：只量声音的时候不需要它们。 */
  const pictures: string[] = [];
  let inputCount = 1;
  let base = "0:v";
  /** 每条轨上有哪些声音，先在轨内混好、过这条轨的效果链，再混到一起。 */
  const sounds = new Map<string, string[]>();
  const addSound = (trackId: string, label: string) => sounds.set(trackId, [...(sounds.get(trackId) ?? []), label]);

  const videoTracks = timeline.tracks.filter((t) => t.kind === "video" && !t.off).map((t) => t.id);
  const audioTracks = timeline.tracks.filter((t) => t.kind === "audio" && !t.off).map((t) => t.id);
  // 轨道列表里靠后的画面轨在下面，先画。
  const visuals = timeline.clips.filter((c) => c.kind !== "audio" && videoTracks.includes(c.trackId)).sort((a, b) => videoTracks.indexOf(b.trackId) - videoTracks.indexOf(a.trackId) || a.start - b.start);

  let adjustCount = 0;
  for (const clip of visuals) {
    if (clip.kind === "adjust") {
      // 调整层：到这里为止叠好的画面（它下面的所有轨），在它占的这段时间里过一遍调色。
      const grade = gradeFilters(clip.color);
      if (grade.length && !gradeNeedsSplit(clip)) {
        const label = `j${(adjustCount += 1)}`;
        pictures.push(`[${base}]${grade.map((f) => `${f}:enable='between(t,${n(clip.start)},${n(clip.start + clip.duration)})'`).join(",")}[${label}]`);
        base = label;
      } else if (grade.length) {
        // 只调一部分：下面的画面复制一份调好色，按颜色选的话只留和那个颜色接近的地方（别的地方用原样的盖回去），
        // 有蒙版的话再按蒙版留一块，最后在调整层占的这段时间里盖回原来的画面上。
        const j = (adjustCount += 1);
        const k = (label: string) => `[j${j}_${label}]`;
        const q = clip.color!.qualify;
        pictures.push(`[${base}]split=${q ? 3 : 2}${k("o1")}${k("o2")}${q ? k("o3") : ""}`);
        pictures.push(`${k("o1")}${grade.join(",")},format=rgba${k("g")}`);
        let graded = k("g");
        if (q) {
          pictures.push(`${k("o3")}format=rgba,colorkey=0x${q.color.slice(1)}:${n(Math.max(0.01, q.range * 0.6))}:${n(0.1 + q.range * 0.2)}${k("key")}`, `${graded}${k("key")}overlay=format=auto${k("q")}`);
          graded = k("q");
        }
        if (clip.mask.shape !== "none") {
          // 蒙版和片段的蒙版一样，在缩小 8 倍的画面上逐像素算；T 是这一路的时间（就是时间线上的时间），减掉开头就是调整层里的第几秒。
          const T = `(T-${n(clip.start)})`;
          const size = clip.keys.mask?.length ? `(${keyExpr(clip.keys.mask, clip.mask.size, T)})` : n(clip.mask.size);
          const cx = clip.keys.maskX?.length ? `(${keyExpr(clip.keys.maskX, clip.mask.x ?? 0.5, T)})*W` : `${n(clip.mask.x ?? 0.5)}*W`;
          const cy = clip.keys.maskY?.length ? `(${keyExpr(clip.keys.maskY, clip.mask.y ?? 0.5, T)})*H` : `${n(clip.mask.y ?? 0.5)}*H`;
          const f = Math.max(0.002, clip.mask.feather);
          const mask = clip.mask.shape === "ellipse" ? `clip((1-hypot((X-${cx})/(${size}*W/2),(Y-${cy})/(${size}*H/2)))/${n(f)},0,1)` : `clip(min(${size}*W/2-abs(X-${cx}),${size}*H/2-abs(Y-${cy}))/(${n(f)}*min(W,H)),0,1)`;
          // 缩小后再放大回到整幅的尺寸（不一定能被 8 整除，所以写死成 W×H）。
          pictures.push(`${graded}split=2${k("m1")}${k("m2")}`, `${k("m2")}scale=${Math.max(2, Math.round(W / 8))}:${Math.max(2, Math.round(H / 8))},format=gray,geq=lum='255*${mask}',scale=${W}:${H},format=gray${k("mm")}`, `${k("m1")}${k("mm")}alphamerge${k("ma")}`);
          graded = k("ma");
        }
        pictures.push(`${k("o2")}${graded}overlay=eof_action=pass:enable='between(t,${n(clip.start)},${n(clip.start + clip.duration)})'[j${j}]`);
        base = `j${j}`;
      }
      continue;
    }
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
    if (lead && clip.ramp) {
      lead = 0;
      notes.push(`“${clip.name}”做了变速曲线，交叉溶解改成了淡入。`);
    }
    const speed = speedOf(clip);
    // 变速的片段，提前进来的那一段在素材里要按速度算。
    if (lead && clip.offset < lead * speed) lead = clip.offset / speed;
    const start = clip.start - lead;
    const length = clip.duration + lead;
    if (still) inputs.push("-loop", "1", "-framerate", String(fps), "-t", n(length), "-i", resolve(clip.src));
    // 动效片段是带透明通道的 VP9，要点名用 libvpx 解码，不然透明的地方会变成黑的。
    else inputs.push("-ss", n(clip.offset - lead * speed), "-t", n(clip.ramp ? clip.ramp.used : length * speed), ...(clip.motion ? ["-c:v", "libvpx-vp9"] : []), "-i", resolve(clip.src));

    // 片段里的第几秒：滤镜里的 t 从这一路输入的 0 开始，要减掉提前进来的那一段。
    const local = lead ? `(t-${n(lead)})` : "t";
    const chain = [...(clip.ramp ? [rampPts(rampPoints(clip))] : speed !== 1 ? [`setpts=(PTS-STARTPTS)/${n(speed)}`] : []), `fps=${fps}`, `scale=${W}:${H}:force_original_aspect_ratio=decrease`, "setsar=1", ...chromaFilters(clip.chroma), ...gradeFilters(clip.color), "format=rgba"];
    // 不透明度和蒙版要在缩放动画之前做：缩放动画会让每一帧的尺寸都不一样，逐像素的滤镜接在它后面会把 ffmpeg 弄崩。
    const hasOpacity = !!clip.keys.opacity?.length;
    let source = `[${index}:v]`;
    if (hasOpacity || clip.mask.shape !== "none") {
      const opacity = hasOpacity ? keyExpr(clip.keys.opacity, 1, lead ? `(T-${n(lead)})` : "T") : "1";
      const f = Math.max(0.002, clip.mask.feather);
      // 蒙版大小做了关键帧就跟着时间变。
      const T = lead ? `(T-${n(lead)})` : "T";
      const size = clip.keys.mask?.length ? `(${keyExpr(clip.keys.mask, clip.mask.size, T)})` : n(clip.mask.size);
      // 蒙版中心：挪过或者做了关键帧（包括跟踪出来的）就跟着走，不然在正中。
      const cx = clip.keys.maskX?.length ? `(${keyExpr(clip.keys.maskX, clip.mask.x ?? 0.5, T)})*W` : clip.mask.x === undefined ? "W/2" : `${n(clip.mask.x)}*W`;
      const cy = clip.keys.maskY?.length ? `(${keyExpr(clip.keys.maskY, clip.mask.y ?? 0.5, T)})*H` : clip.mask.y === undefined ? "H/2" : `${n(clip.mask.y)}*H`;
      const mask =
        clip.mask.shape === "ellipse"
          ? `clip((1-hypot((X-${cx})/(${size}*W/2),(Y-${cy})/(${size}*H/2)))/${n(f)},0,1)`
          : clip.mask.shape === "rect"
            ? `clip(min(${size}*W/2-abs(X-${cx}),${size}*H/2-abs(Y-${cy}))/(${n(f)}*min(W,H)),0,1)`
            : "1";
      // 逐像素算的滤镜（geq）在大画面上很慢，所以蒙版在缩小 8 倍的画面上算，再放大回来，
      // 和原来的透明度（比如抠像抠出来的）相乘后换上去。画面尺寸要能被 8 整除，缩放时顺手对齐。
      const k = (label: string) => `[p${index}_${label}]`;
      const sized = chain.findIndex((f) => f.startsWith(`scale=${W}:${H}:`));
      chain[sized] = `${chain[sized]}:force_divisible_by=8`;
      pictures.push(
        `${source}${chain.join(",")},split=3${k("0")}${k("1")}${k("2")}`,
        `${k("1")}alphaextract${k("a")}`,
        `${k("2")}scale=iw/8:ih/8,format=gray,geq=lum='255*(${opacity})*${mask}',scale=iw*8:ih*8,format=gray${k("m")}`,
        `${k("a")}${k("m")}blend=all_mode=multiply${k("k")}`,
      );
      source = `${k("0")}${k("k")}`;
      chain.length = 0;
      chain.push("alphamerge", "format=rgba");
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
    pictures.push(`${source}${chain.join(",")}[v${index}]`);

    const T = `(t-${n(clip.start)})`;
    const x = `(W-w)/2+W*(${keyExpr(clip.keys.x, 0, T)})`;
    const y = `(H-h)/2+H*(${keyExpr(clip.keys.y, 0, T)})`;
    const enable = `enable='between(t,${n(start)},${n(clip.start + clip.duration)})'`;
    if (clip.blend && clip.blend !== "normal") {
      // 混合模式：先把这个画面摆到一块全透明的整幅画布上，和下面已经叠好的画面按模式混一遍（只混颜色），
      // 再用这个画面自己的透明度（蒙版、不透明度、抠像都在里面）把混好的结果盖回去。没盖到的地方还是下面的画面。
      const mode = { multiply: "multiply", screen: "screen", overlay: "overlay", lighten: "lighten", darken: "darken", add: "addition" }[clip.blend];
      const k = (label: string) => `[m${index}_${label}]`;
      pictures.push(
        `color=c=black@0:s=${W}x${H}:r=${fps}:d=${n(duration)},format=rgba${k("cv")}`,
        `${k("cv")}[v${index}]overlay=x='${x}':y='${y}':eval=frame:eof_action=pass:format=auto,split=2${k("l1")}${k("l2")}`,
        `${k("l2")}alphaextract${k("la")}`,
        `[${base}]split=2${k("b1")}${k("b2")}`,
        `${k("b1")}format=gbrp${k("bx")}`,
        `${k("l1")}format=gbrp${k("lx")}`,
        `${k("bx")}${k("lx")}blend=all_mode=${mode},format=rgba${k("mx")}`,
        `${k("mx")}${k("la")}alphamerge${k("ma")}`,
        `${k("b2")}${k("ma")}overlay=eof_action=pass:${enable}[b${index}]`,
      );
    } else pictures.push(`[${base}][v${index}]overlay=x='${x}':y='${y}':eval=frame:eof_action=pass:${enable}[b${index}]`);
    base = `b${index}`;

    if (clip.kind === "video" && clip.hasAudio && clip.volume > 0) {
      const trim = lead ? `atrim=start=${n(lead * speed)},asetpts=PTS-STARTPTS,` : "";
      filters.push(`[${index}:a]${trim}${soundChain(clip, index)}[a${index}]`);
      addSound(clip.trackId, `[a${index}]`);
    }
  }

  for (const clip of timeline.clips.filter((c) => c.kind === "audio" && audioTracks.includes(c.trackId) && c.volume > 0)) {
    const index = inputCount;
    inputCount += 1;
    inputs.push("-ss", n(clip.offset), "-t", n(sourceUsed(clip)), "-i", resolve(clip.src));
    filters.push(`[${index}:a]${soundChain(clip, index)}[a${index}]`);
    addSound(clip.trackId, `[a${index}]`);
  }

  pictures.push(`[${base}]${[...gradeFilters(timeline.grade), ...(options.finish ?? []), "format=yuv420p"].join(",")}[vout]`);
  const buses: string[] = [];
  /** buses 里每一路是哪条轨的，编组时要按轨找回来。 */
  const owners: Track[] = [];
  const ducked: number[] = [];
  for (const track of timeline.tracks) {
    const labels = sounds.get(track.id);
    if (!labels || (track.volume ?? 1) <= 0) continue;
    owners.push(track);
    const mix = labels.length > 1 ? `amix=inputs=${labels.length}:normalize=0:duration=longest` : "anull";
    filters.push(`${labels.join("")}${[mix, ...trackFilters(track)].join(",")}[t${buses.length}]`);
    if (track.fx?.duck) ducked.push(buses.length);
    buses.push(`[t${buses.length}]`);
  }
  // 自动让路：把其他轨的声音合成一路当“钥匙”，它一响，要让路的轨就被压下去。
  const leads = buses.map((_, i) => i).filter((i) => !ducked.includes(i));
  if (ducked.length && leads.length) {
    for (const i of leads) {
      filters.push(`[t${i}]asplit=2[t${i}m][t${i}k]`);
      buses[i] = `[t${i}m]`;
    }
    filters.push(`${leads.map((i) => `[t${i}k]`).join("")}${leads.length > 1 ? `amix=inputs=${leads.length}:normalize=0:duration=longest` : "anull"}${ducked.length > 1 ? `,asplit=${ducked.length}` : ""}${ducked.map((i) => `[key${i}]`).join("")}`);
    for (const i of ducked) {
      filters.push(`[t${i}][key${i}]sidechaincompress=threshold=0.025:ratio=4:attack=20:release=500[t${i}d]`);
      buses[i] = `[t${i}d]`;
    }
  }
  // 编组：送到同一个编组的几条轨先混在一起，过编组自己的效果和音量，再和别的一起去总输出。
  for (const [n2, group] of (timeline.buses ?? []).entries()) {
    const members = owners.map((t, i) => (t.bus === group.id ? i : -1)).filter((i) => i >= 0);
    if (!members.length) continue;
    const label = `[g${n2}]`;
    const chain = [members.length > 1 ? `amix=inputs=${members.length}:normalize=0:duration=longest` : "anull", ...trackFilters(group)];
    filters.push(`${members.map((i) => buses[i]).join("")}${chain.join(",")}${label}`);
    // 这几条轨不再单独去总输出，换成编组这一路。音量是 0 的编组等于整组静音。
    for (const i of [...members].reverse()) {
      buses.splice(i, 1);
      owners.splice(i, 1);
    }
    if (group.volume > 0) {
      buses.push(label);
      owners.push({ id: group.id, kind: "audio", name: group.name, locked: false, off: false });
    } else filters.push(`${label}anullsink`);
  }
  if (buses.length) {
    const master = [buses.length > 1 ? `amix=inputs=${buses.length}:normalize=0:duration=longest` : "anull"];
    // 响度。准的做法是两遍：先量一遍（measure），算出差多少，再整体加减这么多（gain），后面挂一个限幅器防止爆音。
    // 整体加减不会改变声音的起伏。没有量过就直接导出的话，退回一遍过的 loudnorm，它会偏一两个单位。
    const target = options.loudness !== undefined ? options.loudness : timeline.loudness;
    if (typeof target === "number" && !options.measure) {
      if (typeof options.gain === "number") master.push(`volume=${n(Math.max(-30, Math.min(30, options.gain)))}dB`, "alimiter=limit=0.841:level=false:attack=5:release=80");
      else master.push(`loudnorm=I=${target}:TP=-1.5:LRA=11`, "aresample=48000");
    }
    filters.push(`${buses.join("")}${master.join(",")},apad,atrim=0:${n(duration)}${options.measure ? ",ebur128=peak=true" : ""}[aout]`);
  } else {
    // 没有任何声音时也放一条静音的音轨，免得有的播放器和平台不认没有声音的文件。
    inputs.push("-f", "lavfi", "-t", n(duration), "-i", "anullsrc=r=48000:cl=stereo");
    filters.push(`[${inputCount}:a]anull[aout]`);
  }

  const off = timeline.tracks.filter((t) => t.off && timeline.clips.some((c) => c.trackId === t.id));
  if (off.length) notes.push(`${off.map((t) => `“${t.name}”`).join("、")}停用了，没有导出。`);

  // 只量声音：不画画面，结果不写文件，响度从 ffmpeg 的输出里读。
  if (options.measure) return { duration, notes, args: ["-hide_banner", "-nostdin", "-nostats", ...inputs, "-filter_complex", filters.join(";"), "-map", "[aout]", "-f", "null", "-"] };

  return {
    duration,
    notes,
    args: ["-hide_banner", "-nostdin", ...inputs, "-filter_complex", [...pictures, ...filters].join(";"), "-map", "[vout]", "-map", "[aout]", ...videoArgs(options), "-r", String(fps), "-c:a", "aac", "-b:a", `${options.audioKbps ?? 192}k`, "-ar", "48000", "-t", n(duration), "-movflags", "+faststart", "-progress", "pipe:1", "-y", output],
  };
}

/** 调色换成 ffmpeg 的滤镜。没调就是空的。 */
export function gradeFilters(grade: Grade | undefined): string[] {
  if (!isGraded(grade)) return [];
  const out: string[] = [];
  if (grade.exposure || grade.contrast || grade.saturation) out.push(`eq=brightness=${n(grade.exposure * 0.3)}:contrast=${n(1 + grade.contrast * 0.5)}:saturation=${n(Math.max(0, 1 + grade.saturation))}`);
  if (grade.temperature || grade.tint) {
    // 色温推红拉蓝，色调推品红拉绿。中间调和亮部一起动，暗部少动一点。
    const r = grade.temperature * 0.25 + grade.tint * 0.1;
    const g = -grade.tint * 0.2;
    const b = -grade.temperature * 0.25 + grade.tint * 0.1;
    out.push(`colorbalance=rs=${n(r * 0.5)}:gs=${n(g * 0.5)}:bs=${n(b * 0.5)}:rm=${n(r)}:gm=${n(g)}:bm=${n(b)}:rh=${n(r)}:gh=${n(g)}:bh=${n(b)}`);
  }
  // 只动了分区明暗：一条过五个点的曲线，三个颜色通道一起动。
  // 动了色轮或者自己拖了曲线：红绿蓝各一条 17 个点的曲线（分区明暗也算在里面），和预览用的是同一组数。
  const tone = toneCurve(grade);
  const tables = gradeTables(grade);
  const onlyTone = tone && !grade.wheels && !grade.curves;
  if (onlyTone) out.push(`curves=all='${tone.map((y, i) => `${n(i / 4)}/${n(y)}`).join(" ")}'`);
  else if (tables) out.push(`curves=${(["r", "g", "b"] as const).map((c) => `${c}='${tables[c].map((y, i) => `${n(i / 16)}/${n(y)}`).join(" ")}'`).join(":")}`);
  // 颗粒：每帧都变的噪点；暗角：四周压暗（ffmpeg 的 vignette 角度越大越暗，0.25 到 1.05 弧度）。
  if (grade.grain) out.push(`noise=alls=${Math.round(grade.grain * 28)}:allf=t+u`);
  if (grade.vignette) out.push(`vignette=angle=${n(0.25 + grade.vignette * 0.8)}`);
  return out;
}

/** 这个调色能不能直接接在一路画面后面按时间开关（enable）。暗角不支持 enable，按颜色选、带蒙版的要拆开做。 */
export function gradeNeedsSplit(clip: Pick<Clip, "color" | "mask">): boolean {
  return !!clip.color?.vignette || !!clip.color?.qualify || clip.mask.shape !== "none";
}

/** 一条轨（或一个编组）的效果链：切低频 → 降噪 → 压缩 → 均衡 → 音量 → 限幅。 */
/** 混响：用几次回声叠出来的近似（aecho），不是真的卷积混响。 */
const REVERBS = ["", "aecho=0.8:0.9:40|60:0.25|0.15", "aecho=0.8:0.88:60|120|180:0.35|0.25|0.15", "aecho=0.8:0.85:100|200|350|500:0.4|0.32|0.25|0.18"];

export function trackFilters(track: Pick<Track, "fx" | "volume">): string[] {
  const out: string[] = [];
  const fx = track.fx;
  // 效果链按用户排的顺序；音量和限幅总在最后。
  for (const step of fxOrder(fx)) {
    if (step === "highpass" && fx?.highpass) out.push(`highpass=f=${fx.highpass}`);
    if (step === "lowpass" && fx?.lowpass) out.push(`lowpass=f=${fx.lowpass}`);
    if (step === "denoise" && fx?.denoise) out.push(`afftdn=nr=${[0, 8, 14, 24][fx.denoise]}:nf=-40`);
    if (step === "compress" && fx?.compress) out.push("acompressor=threshold=-20dB:ratio=3:attack=5:release=120:makeup=2");
    if (step === "eq") {
      if (fx?.eq?.low) out.push(`bass=g=${n(fx.eq.low)}:f=100`);
      if (fx?.eq?.mid) out.push(`equalizer=f=1000:t=q:w=1:g=${n(fx.eq.mid)}`);
      if (fx?.eq?.high) out.push(`treble=g=${n(fx.eq.high)}:f=8000`);
    }
    if (step === "reverb" && fx?.reverb) out.push(REVERBS[fx.reverb]!);
  }
  const volume = track.volume ?? 1;
  if (volume !== 1) out.push(`volume=${n(volume)}`);
  // 限幅放最后：前面怎么推，出去的峰值都不超过 −1 分贝。
  if (fx?.limit) out.push("alimiter=limit=0.891:level=false:attack=5:release=80");
  return out;
}

/** 变速时声音跟着变快变慢但不变调。atempo 一次只能在 0.5 到 2 之间，超出的拆成两次。 */
function tempo(speed: number): string[] {
  if (speed === 1) return [];
  if (speed > 2) return [`atempo=2`, `atempo=${n(speed / 2)}`];
  if (speed < 0.5) return [`atempo=0.5`, `atempo=${n(speed / 0.5)}`];
  return [`atempo=${n(speed)}`];
}

/**
 * 变速曲线的画面：把每一帧的时间按曲线重排。曲线分成几段，每段里速度在素材时间上从 a 匀速变到 b，
 * 素材在这一段里走了 x 秒，就落在输出的 段起点 + L/(b−a)·ln(1+(b−a)·x/(a·L)) 秒。几段用 if 接起来。
 */
function rampPts(points: Array<{ u: number; s: number }>): string {
  const U = "(PTS-STARTPTS)*TB";
  let at = 0;
  const parts: string[] = [];
  for (let i = 1; i < points.length; i += 1) {
    const [p, q] = [points[i - 1]!, points[i]!];
    const L = q.u - p.u;
    const x = p.u === 0 ? U : `(${U}-${n(p.u)})`;
    const lead = at ? `${n(at)}+` : "";
    parts.push(Math.abs(q.s - p.s) < 1e-9 ? `${lead}${x}/${n(p.s)}` : `${lead}(${n(L)}/${n(q.s - p.s)})*log(1+${n(q.s - p.s)}*${x}/${n(p.s * L)})`);
    at += Math.abs(q.s - p.s) < 1e-9 ? L / p.s : (L / (q.s - p.s)) * Math.log(q.s / p.s);
  }
  // 从最后一段往前套：if(lt(U,第 2 个点), 第 1 段, if(lt(U,第 3 个点), 第 2 段, …最后一段))
  let expr = parts[parts.length - 1]!;
  for (let i = parts.length - 2; i >= 0; i -= 1) expr = `if(lt(${U},${n(points[i + 1]!.u)}),${parts[i]},${expr})`;
  return `setpts='${expr}/TB'`;
}

/**
 * 变速曲线的声音：atempo 不能连续变，所以按素材切成几段（至少 8 段，曲线越复杂段越多，最多 24 段），
 * 每段用那一段中间的速度，再接起来。听起来是台阶式地变快变慢。
 */
function rampSound(clip: Clip, id: number): string {
  const used = clip.ramp!.used;
  const steps = Math.min(24, Math.max(8, 4 * ((clip.ramp!.mid?.length ?? 0) + 1)));
  const step = used / steps;
  const split = Array.from({ length: steps }, (_, i) => `[r${id}_${i}]`).join("");
  const parts = Array.from({ length: steps }, (_, i) => `[r${id}_${i}]${[`atrim=start=${n(i * step)}:end=${n((i + 1) * step)}`, "asetpts=PTS-STARTPTS", ...tempo(Math.round(speedAtSource(clip, (i + 0.5) * step) * 1000) / 1000)].join(",")}[s${id}_${i}]`);
  const joined = Array.from({ length: steps }, (_, i) => `[s${id}_${i}]`).join("");
  // 分段取整后总长会差一点点，补上或截到和画面一样长。
  return `asplit=${steps}${split};${parts.join(";")};${joined}concat=n=${steps}:v=0:a=1,apad,atrim=end=${n(clip.duration)}`;
}

/** 抠像：先把接近那个颜色的地方变透明，再把边缘沾上的那点颜色压掉（只有绿和蓝有现成的去溢色）。 */
export function chromaFilters(chroma: Clip["chroma"]): string[] {
  if (!chroma) return [];
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(chroma.color.slice(i, i + 2), 16)) as [number, number, number];
  const spill = g > r && g > b ? ["despill=type=green"] : b > r && b > g ? ["despill=type=blue"] : [];
  return ["format=yuva444p", `chromakey=0x${chroma.color.slice(1)}:${n(chroma.similarity)}:${n(chroma.blend)}`, ...spill];
}

function soundChain(clip: Clip, id: number): string {
  const chain = ["aresample=48000", "aformat=channel_layouts=stereo", ...(clip.ramp ? [rampSound(clip, id)] : tempo(speedOf(clip)))];
  if (clip.volume !== 1) chain.push(`volume=${n(clip.volume)}`);
  // 音量线：片段里音量随时间变，乘在片段的音量上。
  if (clip.keys.volume?.length) chain.push(`volume='${keyExpr(clip.keys.volume, 1, "t")}':eval=frame`);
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

/** 视频编码那几个参数：编码器、画质或码率。 */
export function videoArgs(options: Pick<RenderOptions, "codec" | "crf" | "videoKbps">): string[] {
  const codec = options.codec === "h265" ? ["-c:v", "libx265", "-tag:v", "hvc1", "-preset", "fast"] : ["-c:v", "libx264", "-preset", "veryfast"];
  const rate = options.videoKbps ? ["-b:v", `${options.videoKbps}k`, "-maxrate", `${options.videoKbps}k`, "-bufsize", `${options.videoKbps * 2}k`] : ["-crf", String(options.crf ?? 20)];
  return [...codec, ...rate];
}
