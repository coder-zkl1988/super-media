/**
 * 把时间线交给别的剪辑软件：Premiere、达芬奇、Final Cut 认的 FCP7 XML，和剪映的草稿。
 *
 * 能带过去的只有“哪个素材、放在哪、用哪一段、多快、多响”。调色、关键帧、蒙版、转场、
 * 每轨效果链各家的做法都不一样，带不过去，调用的地方要把这一点告诉用户。
 */
import { sourceUsed, timelineDuration, type Clip, type Timeline } from "./timeline";

/** 交给别的剪辑软件时，变速曲线带不过去，按这个片段的平均速度算。没做曲线的片段，平均速度就是它的速度。 */
const speedOf = (clip: Clip) => sourceUsed(clip) / clip.duration;
/** 调整层没有素材，别的软件里也没有对应的东西，不带过去。 */
const portable = (timeline: Timeline): Timeline => ({ ...timeline, clips: timeline.clips.filter((c) => c.kind !== "adjust") });

export interface MediaFacts {
  /** 这个素材在磁盘上的绝对路径。 */
  path: string;
  width: number | null;
  height: number | null;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
const frames = (seconds: number, fps: number) => Math.round(seconds * fps);
const fileUrl = (path: string) => `file://localhost${path.startsWith("/") ? "" : "/"}${path.replace(/\\/g, "/").split("/").map(encodeURIComponent).join("/")}`;
const audible = (c: Clip) => c.kind === "audio" || (c.kind === "video" && c.hasAudio && !c.motion);

/** 哪些东西带不过去。按这条时间线实际用到的来说，没用到的不提。 */
export function handoffNotes(timeline: Timeline, target: "premiere" | "jianying"): string[] {
  const notes: string[] = [];
  const used = (test: (c: Clip) => boolean) => timeline.clips.some(test);
  if (used((c) => Object.keys(c.keys).length > 0)) notes.push("关键帧（位置、缩放、不透明度的变化）带不过去，片段会按原样铺满画面。");
  if (used((c) => c.transition.type !== "none")) notes.push("转场带不过去，要在那边重新加。");
  if (used((c) => c.mask.shape !== "none")) notes.push("蒙版带不过去。");
  if (used((c) => !!c.color) || timeline.grade) notes.push("调色带不过去。");
  if (timeline.tracks.some((t) => t.fx && (t.fx.highpass || t.fx.denoise || t.fx.compress || t.fx.duck)) || typeof timeline.loudness === "number") notes.push("每轨的效果（切低频、降噪、压缩、让路）和整片的响度目标带不过去。");
  if (used((c) => c.fadeIn > 0 || c.fadeOut > 0)) notes.push("声音的淡入淡出带不过去。");
  if (used((c) => !!c.motion)) notes.push(target === "premiere" ? "动效片段是带透明通道的 WebM，Premiere 一般读不了；达芬奇可以。要在 Premiere 里用，先在这里导出成片，或者把动效片段另外转成 ProRes 4444。" : "动效片段是带透明通道的 WebM，剪映不一定读得了。");
  if (used((c) => c.kind === "adjust")) notes.push("调整层带不过去。");
  if (used((c) => !!c.ramp)) notes.push("变速曲线带不过去，那几个片段按平均速度匀速播放，长度不变。");
  if (used((c) => !!c.chroma)) notes.push("抠像带不过去，要在那边重新抠。");
  if (used((c) => c.kind === "text")) notes.push("字幕和文字是作为透明底的图片带过去的，在那边不能改字。要能改的字幕，用一起导出的 SRT 文件。");
  return notes;
}

/**
 * FCP7 XML（xmeml）。Premiere、达芬奇、Final Cut 7 都能导入。
 * 素材用绝对路径引用，不打包：文件就在这台电脑上。
 */
export function premiereXml(timeline: Timeline, media: (src: string) => MediaFacts): string {
  timeline = portable(timeline);
  const fps = timeline.fps;
  const rate = (pad: string) => [`${pad}<rate>`, `${pad}  <timebase>${fps}</timebase>`, `${pad}  <ntsc>FALSE</ntsc>`, `${pad}</rate>`];
  const format = (w: number, h: number, pad: string) => [`${pad}<samplecharacteristics>`, ...rate(`${pad}  `), `${pad}  <width>${w}</width>`, `${pad}  <height>${h}</height>`, `${pad}  <anamorphic>FALSE</anamorphic>`, `${pad}  <pixelaspectratio>square</pixelaspectratio>`, `${pad}  <fielddominance>none</fielddominance>`, `${pad}</samplecharacteristics>`];
  const audioFormat = (pad: string) => [`${pad}<samplecharacteristics>`, `${pad}  <depth>16</depth>`, `${pad}  <samplerate>48000</samplerate>`, `${pad}</samplecharacteristics>`];

  // 同一个文件只完整写一次，后面再用到就只写编号。
  const files = new Map<string, { id: string; defined: boolean }>();
  const fileXml = (clip: Clip, pad: string) => {
    const known = files.get(clip.src) ?? { id: `file-${files.size + 1}`, defined: false };
    files.set(clip.src, known);
    if (known.defined) return [`${pad}<file id="${known.id}"/>`];
    known.defined = true;
    const facts = media(clip.src);
    const still = clip.kind === "image" || clip.kind === "text";
    return [
      `${pad}<file id="${known.id}">`,
      `${pad}  <name>${esc(facts.path.split(/[\\/]/).pop() ?? clip.name)}</name>`,
      `${pad}  <pathurl>${esc(fileUrl(facts.path))}</pathurl>`,
      ...rate(`${pad}  `),
      // 图片没有自己的长度，按惯例给一个很长的数。
      `${pad}  <duration>${still ? fps * 3600 : frames(clip.sourceDuration ?? clip.duration, fps)}</duration>`,
      `${pad}  <media>`,
      ...(clip.kind !== "audio" ? [`${pad}    <video>`, ...format(facts.width ?? timeline.width, facts.height ?? timeline.height, `${pad}      `), `${pad}    </video>`] : []),
      ...(audible(clip) ? [`${pad}    <audio>`, ...audioFormat(`${pad}      `), `${pad}      <channelcount>2</channelcount>`, `${pad}    </audio>`] : []),
      `${pad}  </media>`,
      `${pad}</file>`,
    ];
  };

  let serial = 0;
  const clipitem = (clip: Clip, type: "video" | "audio", trackVolume: number) => {
    const speed = speedOf(clip);
    const start = frames(clip.start, fps);
    const end = Math.max(start + 1, frames(clip.start + clip.duration, fps));
    const still = clip.kind === "image" || clip.kind === "text";
    const inFrame = still ? 0 : frames(clip.offset, fps);
    const outFrame = still ? end - start : Math.max(inFrame + 1, frames(clip.offset + clip.duration * speed, fps));
    // 音量：FCP7 XML 里是线性增益，最大约 +12 分贝。
    const level = Math.max(0, Math.min(3.98109, clip.volume * trackVolume));
    serial += 1;
    return [
      `            <clipitem id="clip-${serial}">`,
      `              <name>${esc(clip.name)}</name>`,
      "              <enabled>TRUE</enabled>",
      `              <duration>${outFrame - inFrame}</duration>`,
      ...rate("              "),
      `              <start>${start}</start>`,
      `              <end>${end}</end>`,
      `              <in>${inFrame}</in>`,
      `              <out>${outFrame}</out>`,
      ...(still ? ["              <stillframe>TRUE</stillframe>"] : []),
      ...fileXml(clip, "              "),
      "              <sourcetrack>",
      `                <mediatype>${type}</mediatype>`,
      ...(type === "audio" ? ["                <trackindex>1</trackindex>"] : []),
      "              </sourcetrack>",
      ...(speed !== 1 && type === "video"
        ? ["              <filter>", "                <effect>", "                  <name>Time Remap</name>", "                  <effectid>timeremap</effectid>", "                  <effectcategory>motion</effectcategory>", "                  <effecttype>motion</effecttype>", "                  <mediatype>video</mediatype>", "                  <parameter>", "                    <parameterid>speed</parameterid>", "                    <name>speed</name>", `                    <value>${Number((speed * 100).toFixed(4))}</value>`, "                  </parameter>", "                </effect>", "              </filter>"]
        : []),
      ...(type === "audio"
        ? ["              <filter>", "                <effect>", "                  <name>Audio Levels</name>", "                  <effectid>audiolevels</effectid>", "                  <effectcategory>audiolevels</effectcategory>", "                  <effecttype>audiolevels</effecttype>", "                  <mediatype>audio</mediatype>", "                  <parameter>", "                    <parameterid>level</parameterid>", "                    <name>Level</name>", "                    <valuemin>0</valuemin>", "                    <valuemax>3.98109</valuemax>", `                    <value>${Number(level.toFixed(4))}</value>`, "                  </parameter>", "                </effect>", "              </filter>"]
        : []),
      "            </clipitem>",
    ];
  };
  const track = (clips: Clip[], type: "video" | "audio", enabled: boolean, locked: boolean, volume = 1) => ["          <track>", ...clips.sort((a, b) => a.start - b.start).flatMap((c) => clipitem(c, type, volume)), `            <enabled>${enabled ? "TRUE" : "FALSE"}</enabled>`, `            <locked>${locked ? "TRUE" : "FALSE"}</locked>`, "          </track>"];

  // 我们的轨道列表里靠上的盖住靠下的；xmeml 里先写的在下面，所以画面轨倒着写。
  const videoTracks = timeline.tracks.filter((t) => t.kind === "video");
  const video = [...videoTracks].reverse().flatMap((t) => track(timeline.clips.filter((c) => c.trackId === t.id && c.kind !== "audio"), "video", !t.off, !!t.locked));
  // 视频自带的声音单独放一条声音轨，和它所在的画面轨一一对应。
  const embedded = [...videoTracks].reverse().flatMap((t) => {
    const clips = timeline.clips.filter((c) => c.trackId === t.id && c.kind === "video" && audible(c) && c.volume > 0);
    return clips.length ? track(clips, "audio", !t.off, !!t.locked, t.volume ?? 1) : [];
  });
  const audio = timeline.tracks.filter((t) => t.kind === "audio").flatMap((t) => track(timeline.clips.filter((c) => c.trackId === t.id && c.kind === "audio"), "audio", !t.off, !!t.locked, t.volume ?? 1));

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<!DOCTYPE xmeml>",
    '<xmeml version="5">',
    "  <project>",
    `    <name>${esc(timeline.title)}</name>`,
    "    <children>",
    '      <sequence id="sequence-1">',
    `        <name>${esc(timeline.title)}</name>`,
    `        <duration>${Math.max(1, frames(timelineDuration(timeline), fps))}</duration>`,
    ...rate("        "),
    "        <timecode>",
    ...rate("          "),
    "          <string>00:00:00:00</string>",
    "          <frame>0</frame>",
    "          <displayformat>NDF</displayformat>",
    "        </timecode>",
    "        <media>",
    "          <video>",
    "            <format>",
    ...format(timeline.width, timeline.height, "              "),
    "            </format>",
    ...video,
    "          </video>",
    "          <audio>",
    "            <format>",
    ...audioFormat("              "),
    "            </format>",
    ...embedded,
    ...audio,
    "          </audio>",
    "        </media>",
    "      </sequence>",
    "    </children>",
    "  </project>",
    "</xmeml>",
    "",
  ].join("\n");
}

/**
 * 剪映的草稿（draft_content.json 和 draft_meta_info.json）。
 *
 * 剪映没有公开过草稿的格式，这里是照着 ComfyReel 对 5.9 版草稿的整理写的。
 * 没有在剪映里实际打开验证过；新版剪映会把草稿加密，很可能认不了。
 */
export function jianyingDraft(timeline: Timeline, media: (src: string) => MediaFacts, makeId: () => string, now: number): { content: unknown; meta: unknown } {
  timeline = portable(timeline);
  const us = (seconds: number) => Math.max(0, Math.round(seconds * 1e6));
  const guid = () => makeId().toUpperCase();
  const range = (start: number, duration: number) => ({ start: us(start), duration: us(duration) });
  const videos: unknown[] = [];
  const audios: unknown[] = [];
  const speeds: unknown[] = [];
  const materials = new Map<string, string>();
  const sources: Array<{ clip: Clip; path: string }> = [];
  const usable = timeline.clips.filter((c) => !timeline.tracks.find((t) => t.id === c.trackId)?.off);
  for (const clip of usable) {
    const key = `${clip.kind === "audio" ? "audio" : "video"}:${clip.src}`;
    if (materials.has(key)) continue;
    const id = guid();
    materials.set(key, id);
    const facts = media(clip.src);
    sources.push({ clip, path: facts.path });
    const still = clip.kind === "image" || clip.kind === "text";
    const duration = us(still ? 10800 : (clip.sourceDuration ?? clip.duration));
    if (clip.kind === "audio") audios.push({ id, type: "extract_music", path: facts.path, name: clip.name, duration, category_name: "local", check_flag: 1, local_material_id: id, music_id: id, wave_points: [] });
    else
      videos.push({
        id,
        type: still ? "photo" : "video",
        path: facts.path,
        material_name: clip.name,
        duration,
        width: facts.width ?? timeline.width,
        height: facts.height ?? timeline.height,
        category_name: "local",
        check_flag: 63487,
        crop_ratio: "free",
        crop_scale: 1,
        crop: { upper_left_x: 0, upper_left_y: 0, upper_right_x: 1, upper_right_y: 0, lower_left_x: 0, lower_left_y: 1, lower_right_x: 1, lower_right_y: 1 },
        local_material_id: "",
        media_path: "",
      });
  }
  const segment = (clip: Clip, render: number, trackVolume: number) => {
    const speed = { id: guid(), type: "speed", mode: 0, speed: speedOf(clip), curve_speed: null };
    speeds.push(speed);
    const visual = clip.kind !== "audio";
    const still = clip.kind === "image" || clip.kind === "text";
    return {
      id: guid(),
      material_id: materials.get(`${visual ? "video" : "audio"}:${clip.src}`),
      target_timerange: range(clip.start, clip.duration),
      source_timerange: range(still ? 0 : clip.offset, clip.duration * speedOf(clip)),
      render_index: render,
      track_render_index: render,
      track_attribute: 0,
      visible: true,
      reverse: false,
      common_keyframes: [],
      keyframe_refs: [],
      enable_adjust: true,
      enable_color_curves: true,
      enable_color_wheels: true,
      enable_lut: true,
      enable_color_correct_adjust: false,
      enable_color_match_adjust: false,
      enable_smart_color_adjust: false,
      speed: speedOf(clip),
      volume: Math.round(clip.volume * trackVolume * 1000) / 1000,
      last_nonzero_volume: 1,
      extra_material_refs: [speed.id],
      is_tone_modify: false,
      ...(visual ? { clip: { alpha: 1, flip: { horizontal: false, vertical: false }, rotation: 0, scale: { x: 1, y: 1 }, transform: { x: 0, y: 0 } }, uniform_scale: { on: true, value: 1 }, hdr_settings: { intensity: 1, mode: 1, nits: 1000 } } : { clip: null, uniform_scale: null, hdr_settings: null }),
    };
  };
  const live = timeline.tracks.filter((t) => !t.off);
  // 剪映里靠后的画面轨在上面，和我们相反。视频自带的声音跟着视频片段走，不另开声音轨。
  const tracks = [
    ...live.filter((t) => t.kind === "video").reverse().map((t, i) => ({ id: guid(), type: "video", attribute: 0, flag: 0, is_default_name: true, name: "", segments: usable.filter((c) => c.trackId === t.id && c.kind !== "audio").sort((a, b) => a.start - b.start).map((c) => segment(c, i, t.volume ?? 1)) })),
    ...live.filter((t) => t.kind === "audio").map((t) => ({ id: guid(), type: "audio", attribute: 0, flag: 0, is_default_name: true, name: "", segments: usable.filter((c) => c.trackId === t.id && c.kind === "audio").sort((a, b) => a.start - b.start).map((c) => segment(c, 0, t.volume ?? 1)) })),
  ].filter((t) => t.segments.length);
  const platform = { app_id: 3704, app_source: "lv", app_version: "5.9.0", os: "windows" };
  const duration = us(timelineDuration(timeline));
  const content = {
    id: guid(),
    name: timeline.title,
    duration,
    fps: timeline.fps,
    version: 360000,
    new_version: "110.0.0",
    source: "default",
    color_space: 0,
    canvas_config: { width: timeline.width, height: timeline.height, ratio: "original" },
    platform,
    last_modified_platform: platform,
    config: { maintrack_adsorb: true, video_mute: false, subtitle_sync: true, lyrics_sync: true, material_save_mode: 0, attachment_info: [] },
    keyframes: { adjusts: [], audios: [], effects: [], filters: [], handwrites: [], stickers: [], texts: [], videos: [] },
    keyframe_graph_list: [],
    relationships: [],
    free_render_index_mode_on: false,
    render_index_track_mode_on: false,
    create_time: 0,
    update_time: 0,
    materials: { videos, audios, texts: [], speeds, canvases: [], transitions: [], material_animations: [], sound_channel_mappings: [], audio_fades: [], effects: [], video_effects: [], beats: [], stickers: [], text_templates: [], placeholders: [], masks: [], images: [], tail_leaders: [], audio_effects: [], drafts: [], flowers: [], handwrites: [] },
    tracks,
  };
  const stamp = now * 1000;
  const meta = {
    draft_id: guid(),
    draft_name: timeline.title,
    draft_fold_path: "",
    draft_root_path: "",
    draft_removable_storage_device: "",
    draft_cover: "",
    tm_draft_create: stamp,
    tm_draft_modified: stamp,
    tm_duration: duration,
    draft_timeline_materials_size_: 0,
    draft_materials: [
      { type: 0, value: sources.map(({ clip, path }) => ({ id: guid(), file_Path: path, extra_info: clip.name, metetype: clip.kind === "audio" ? "music" : clip.kind === "video" ? "video" : "photo", duration: us(clip.sourceDuration ?? clip.duration), width: media(clip.src).width ?? timeline.width, height: media(clip.src).height ?? timeline.height, create_time: Math.floor(now / 1000), import_time: Math.floor(now / 1000) })) },
      ...[1, 2, 3, 6, 7, 8].map((type) => ({ type, value: [] })),
    ],
  };
  return { content, meta };
}

/** 时间线上的字幕（文字片段）导成 SRT 用的行。 */
export function subtitleRows(timeline: Timeline): Array<{ text: string; start: number; end: number }> {
  const live = new Set(timeline.tracks.filter((t) => !t.off).map((t) => t.id));
  return timeline.clips.filter((c) => c.kind === "text" && c.text?.content.trim() && live.has(c.trackId)).sort((a, b) => a.start - b.start).map((c) => ({ text: c.text!.content, start: c.start, end: c.start + c.duration }));
}
