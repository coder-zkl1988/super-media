/**
 * 文字剪辑：把语音识别出的词和时间线对上，删词就是剪画面。
 *
 * 词的时间都是“素材里的第几秒”。同一段素材不管剪成几个片段、放在哪、变没变速，转写结果都能复用。
 */
import { localAt, sourceUsed, speedOf, type Clip, type Timeline } from "./timeline";

export interface Word {
  text: string;
  start: number;
  end: number;
  /** 谁说的：说话人的编号（比如 "A"），名字在 Transcript.speakers 里。 */
  speaker?: string;
}

export interface Transcript {
  id: string;
  /** 转写的是哪个素材文件。 */
  src: string;
  words: Word[];
  language?: string;
  modelId: string;
  at: string;
  /** 说话人编号到名字，比如 { A: "主持人", B: "嘉宾" }。 */
  speakers?: Record<string, string>;
}

export interface Range {
  from: number;
  to: number;
}

const round = (n: number) => Math.round(n * 1000) / 1000;

/** 说话人的写法各家不一样（SPEAKER_00、speaker_1、A、0……），统一成 A、B、C。 */
function speakerKey(raw: unknown, seen: Map<string, string>): string | undefined {
  if (typeof raw !== "string" && typeof raw !== "number") return undefined;
  const key = String(raw).trim();
  if (!key) return undefined;
  if (!seen.has(key)) seen.set(key, seen.size < 26 ? String.fromCharCode(65 + seen.size) : `S${seen.size + 1}`);
  return seen.get(key);
}

/**
 * 读语音识别接口的返回。必须带每个词的起止时间，不然没法对着词剪。
 * 能分说话人的接口会在词上（words[].speaker）或段落上（segments[].speaker）写是谁说的，有就带上；没有就不分。
 */
export function readTranscription(body: unknown): Word[] {
  const raw = (body as { words?: unknown } | null)?.words;
  if (!Array.isArray(raw) || raw.length === 0) throw new Error("这个模型没有给每个词的时间，做不了文字剪辑。换一个支持词级时间戳的语音识别模型（比如 whisper 系列）。");
  const seen = new Map<string, string>();
  const segments = ((body as { segments?: unknown }).segments ?? []) as Array<{ start?: unknown; end?: unknown; speaker?: unknown }>;
  const bySegment = Array.isArray(segments) ? segments.flatMap((seg) => (Number.isFinite(Number(seg?.start)) && Number.isFinite(Number(seg?.end)) && seg?.speaker !== undefined ? [{ start: Number(seg.start), end: Number(seg.end), speaker: seg.speaker }] : [])) : [];
  return raw.flatMap((w: { word?: unknown; text?: unknown; start?: unknown; end?: unknown; speaker?: unknown }): Word[] => {
    const text = (typeof w?.word === "string" ? w.word : typeof w?.text === "string" ? w.text : "").trim();
    const start = Number(w?.start);
    const end = Number(w?.end);
    if (!(text && Number.isFinite(start) && Number.isFinite(end) && end > start && start >= 0)) return [];
    const middle = (start + end) / 2;
    const speaker = speakerKey(w?.speaker ?? bySegment.find((seg) => middle >= seg.start && middle <= seg.end)?.speaker, seen);
    return [{ text, start: round(start), end: round(end), ...(speaker ? { speaker } : {}) }];
  });
}

/** 去掉空格和标点、统一大小写，用来按意思找字。 */
const plain = (s: string) => s.replace(/[\s，。！？、；：,.!?;:…“”"'‘’「」（）()\-—]/g, "").toLowerCase();

/**
 * 在识别出的词里找一句话：不管它被拆成几个词、中间有没有标点。返回每处匹配从第几个词到第几个词（含）。
 * 最多 200 处。
 */
export function searchWords(words: Array<Pick<Word, "text">>, query: string): Array<{ from: number; to: number }> {
  const q = plain(query);
  if (!q) return [];
  let text = "";
  const owner: number[] = [];
  words.forEach((w, i) => {
    const part = plain(w.text);
    text += part;
    for (let k = 0; k < part.length; k += 1) owner.push(i);
  });
  const hits: Array<{ from: number; to: number }> = [];
  let at = text.indexOf(q);
  while (at >= 0 && hits.length < 200) {
    hits.push({ from: owner[at]!, to: owner[at + q.length - 1]! });
    at = text.indexOf(q, at + q.length);
  }
  return hits;
}

/** 一段段连着同一个人说的话：给文字剪辑按说话人分段显示用。 */
export function speakerRuns(words: Array<Pick<Word, "speaker">>): Array<{ from: number; to: number; speaker?: string }> {
  const runs: Array<{ from: number; to: number; speaker?: string }> = [];
  words.forEach((w, i) => {
    const last = runs[runs.length - 1];
    if (last && last.speaker === w.speaker) last.to = i;
    else runs.push({ from: i, to: i, speaker: w.speaker });
  });
  return runs;
}

/** 落在这个片段用到的那段素材里的词。 */
export function wordsInClip(clip: Pick<Clip, "offset" | "duration" | "speed" | "ramp">, words: Word[]): Word[] {
  const from = clip.offset;
  const to = clip.offset + sourceUsed(clip);
  return words.filter((w) => w.start >= from - 0.01 && w.end <= to + 0.01);
}

/** 素材里的时间换成时间线上的时间。 */
export function toTimeline(clip: Pick<Clip, "start" | "offset" | "speed" | "ramp" | "duration">, sourceTime: number): number {
  return round(clip.start + localAt(clip, sourceTime - clip.offset));
}

const FILLERS = ["嗯", "呃", "额", "啊", "那个", "这个", "就是", "然后呢", "怎么说", "就是说", "um", "uh", "er", "like", "you know"];

/** 口头禅。只认整个词就是口头禅的，不动句子里正常用到的“这个”“然后”。 */
export function findFillers(words: Word[]): Word[] {
  const strip = (s: string) => s.replace(/[，。！？、,.!?…\s]/g, "").toLowerCase();
  return words.filter((w) => FILLERS.includes(strip(w.text)));
}

/** 两个词之间超过 min 秒的停顿。 */
export function findPauses(words: Word[], min: number): Range[] {
  const out: Range[] = [];
  for (let i = 1; i < words.length; i += 1) {
    const gap = words[i]!.start - words[i - 1]!.end;
    if (gap >= min) out.push({ from: words[i - 1]!.end, to: words[i]!.start });
  }
  return out;
}

/**
 * 把“剪掉素材里的这几段”换成对时间线的操作：原片段换成留下来的几段，接在一起，
 * 同一条轨上后面的片段往前补上剪掉的时间。
 */
export function cutOps(timeline: Timeline, clipId: string, ranges: Range[], makeId: () => string): unknown[] {
  const clip = timeline.clips.find((c) => c.id === clipId);
  if (!clip) throw new Error("找不到这个片段。");
  if (!clip.sourceDuration) throw new Error("图片和文字片段没有可以按词剪的内容。");
  if (clip.ramp) throw new Error("这个片段做了变速曲线，不能按词剪。先把变速曲线去掉，剪完再加回来。");
  const speed = speedOf(clip);
  const from = clip.offset;
  const to = clip.offset + clip.duration * speed;
  // 剪掉的范围先收到片段里、按时间排好、叠在一起的并起来。
  const cuts = ranges
    .map((r) => ({ from: Math.max(from, r.from), to: Math.min(to, r.to) }))
    .filter((r) => r.to - r.from > 0.01)
    .sort((a, b) => a.from - b.from)
    .reduce<Range[]>((merged, r) => {
      const last = merged[merged.length - 1];
      if (last && r.from <= last.to + 0.001) last.to = Math.max(last.to, r.to);
      else merged.push({ ...r });
      return merged;
    }, []);
  if (cuts.length === 0) return [];
  const keep: Range[] = [];
  let cursor = from;
  for (const cut of cuts) {
    if (cut.from - cursor > 0.1 * speed) keep.push({ from: cursor, to: cut.from });
    cursor = cut.to;
  }
  if (to - cursor > 0.1 * speed) keep.push({ from: cursor, to });
  if (keep.length === 0) throw new Error("这样剪，整个片段都会被剪掉。要去掉它的话直接删片段。");

  const ops: unknown[] = [{ type: "delete_clips", ids: [clip.id] }];
  let at = clip.start;
  keep.forEach((piece, i) => {
    const duration = round((piece.to - piece.from) / speed);
    ops.push({
      type: "add_clip",
      clip: { ...clip, id: i === 0 ? `${clip.id}-${makeId()}` : `clip-${makeId()}`, start: round(at), duration, offset: round(piece.from), keys: {}, fadeIn: i === 0 ? clip.fadeIn : 0, fadeOut: i === keep.length - 1 ? clip.fadeOut : 0, transition: i === 0 ? clip.transition : { type: "none", duration: clip.transition.duration } },
    });
    at += duration;
  });
  const removed = round(clip.start + clip.duration - at);
  // 后面的片段从前往后依次往前挪，这样挪的过程中不会互相撞上。
  for (const later of timeline.clips.filter((c) => c.trackId === clip.trackId && c.start >= clip.start + clip.duration - 0.001).sort((a, b) => a.start - b.start)) {
    ops.push({ type: "move_clip", id: later.id, start: round(later.start - removed) });
  }
  return ops;
}

export interface SubtitleLine {
  text: string;
  start: number;
  end: number;
}

/** 把词拼成一行行字幕：遇到句读、长停顿、或者一行太长就断。标点不放进字幕。 */
export function subtitleLines(words: Word[], maxChars = 16, maxGap = 0.7): SubtitleLine[] {
  const lines: SubtitleLine[] = [];
  let current: Word[] = [];
  const strip = (s: string) => s.replace(/[，。！？、；：,.!?;:…“”"]/g, "");
  const cjk = (s: string) => /[㐀-鿿]/.test(s);
  const join = (list: Word[]) => list.map((w) => strip(w.text)).reduce((text, part) => (text && part && !cjk(text.slice(-1)) && !cjk(part[0]!) ? `${text} ${part}` : text + part), "");
  const flush = () => {
    const text = join(current);
    if (text) lines.push({ text, start: current[0]!.start, end: current[current.length - 1]!.end });
    current = [];
  };
  for (const word of words) {
    const last = current[current.length - 1];
    if (last && (word.start - last.end > maxGap || join([...current, word]).length > maxChars)) flush();
    current.push(word);
    if (/[，。！？；,.!?;]$/.test(word.text)) flush();
  }
  flush();
  return lines;
}

function stamp(seconds: number): string {
  const ms = Math.round(seconds * 1000);
  const pad = (v: number, len = 2) => String(v).padStart(len, "0");
  return `${pad(Math.floor(ms / 3_600_000))}:${pad(Math.floor(ms / 60_000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`;
}

export function toSrt(lines: SubtitleLine[]): string {
  return lines.map((line, i) => `${i + 1}\n${stamp(line.start)} --> ${stamp(line.end)}\n${line.text}\n`).join("\n");
}

/**
 * 读 SRT（也认 WebVTT）：时间写成 00:01:02,345 或 00:01:02.345，小时可以省。字幕里的几行用换行连着，
 * 去掉 <i> 这类标签。时间不对的条目跳过。最多 2000 条。
 */
export function parseSrt(text: string): SubtitleLine[] {
  const time = (s: string): number | null => {
    const m = /^(?:(\d+):)?(\d{1,2}):(\d{1,2})[,.](\d{1,3})$/.exec(s.trim());
    if (!m) return null;
    return round(Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]!.padEnd(3, "0")) / 1000);
  };
  const lines: SubtitleLine[] = [];
  for (const block of text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").split(/\n\s*\n/)) {
    const rows = block.split("\n").map((r) => r.trim()).filter(Boolean);
    const at = rows.findIndex((r) => r.includes("-->"));
    if (at < 0) continue;
    const [a, b] = rows[at]!.split("-->").map((x) => x.trim().split(/\s+/)[0]!);
    const start = time(a ?? "");
    const end = time(b ?? "");
    const content = rows.slice(at + 1).join("\n").replace(/<[^>]+>/g, "").trim();
    if (start === null || end === null || end <= start || !content) continue;
    lines.push({ text: content.slice(0, 200), start, end });
    if (lines.length >= 2000) break;
  }
  return lines.sort((x, y) => x.start - y.start);
}

/**
 * 卡拉 OK 字幕：一行里每个词一步，这一步从这个词开始到下一个词开始（最后一个到行尾），
 * chars 是这一步要高亮到第几个字（含这个词）。
 */
export function karaokeSteps(words: Array<Pick<Word, "text" | "start" | "end">>): Array<{ start: number; end: number; chars: number; text: string }> {
  const strip = (s: string) => s.replace(/[，。！？、；：,.!?;:…“”"]/g, "");
  const cjk = (s: string) => /[㐀-鿿]/.test(s);
  let text = "";
  const marks: number[] = [];
  for (const w of words) {
    const part = strip(w.text);
    if (text && part && !cjk(text.slice(-1)) && !cjk(part[0]!)) text += " ";
    text += part;
    marks.push(text.length);
  }
  return words.map((w, i) => ({ start: w.start, end: i + 1 < words.length ? words[i + 1]!.start : w.end, chars: marks[i]!, text }));
}

/** 大字弹出：每次只出一小块（最多 maxChars 个字，遇到标点或停顿就断），一块一块蹦出来。 */
export function popChunks(words: Array<Pick<Word, "text" | "start" | "end">>, maxChars = 6, maxGap = 0.4): SubtitleLine[] {
  return subtitleLines(words as Word[], maxChars, maxGap);
}

/** 从长内容里挑出来的一段，可以单独做成短片。时间是素材里的时间。 */
export interface Highlight {
  from: number;
  to: number;
  title: string;
  why: string;
  /** 这一段说了什么。取自识别结果，不是模型写的。 */
  text: string;
}

/** 让对话模型从一行行带编号的话里挑出适合单独成片的几段。只让它回行号，不让它复述原话。 */
export function highlightsMessage(lines: SubtitleLine[], count: number): string {
  return [
    `下面是一段口播的逐句文字，每句前面是编号和起止时间（秒）。从里面挑出最多 ${count} 段适合单独剪成短视频的内容。`,
    "每一段要求：是连续的几句；单独看能看懂，有头有尾；开头几秒就能抓住人；长度在 8 到 90 秒之间；各段之间不重叠。",
    "没有合适的就少挑，宁缺毋滥。",
    '只回一个 JSON：{"picks":[{"from":起始句编号,"to":结束句编号,"title":"不超过 16 个字的标题","why":"一句话说为什么这段值得单独发"}]}',
    "",
    ...lines.map((line, i) => `${i + 1} [${line.start.toFixed(1)}–${line.end.toFixed(1)}] ${line.text}`),
  ].join("\n");
}

/** 读模型挑的段落。行号不对、太短太长、互相重叠的都丢掉；内容文字从我们自己的识别结果里取。 */
export function readHighlights(answer: unknown, lines: SubtitleLine[]): Highlight[] {
  const picks = (answer as { picks?: unknown } | null)?.picks;
  const out: Highlight[] = [];
  for (const pick of Array.isArray(picks) ? picks : []) {
    const from = Number((pick as { from?: unknown })?.from);
    const to = Number((pick as { to?: unknown })?.to);
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from || to > lines.length) continue;
    const start = lines[from - 1]!.start;
    const end = lines[to - 1]!.end;
    if (end - start < 3 || end - start > 180) continue;
    if (out.some((h) => start < h.to && end > h.from)) continue;
    const title = typeof (pick as { title?: unknown }).title === "string" ? (pick as { title: string }).title.trim().slice(0, 40) : "";
    const why = typeof (pick as { why?: unknown }).why === "string" ? (pick as { why: string }).why.trim().slice(0, 200) : "";
    out.push({ from: start, to: end, title: title || `第 ${from} 到 ${to} 句`, why, text: lines.slice(from - 1, to).map((l) => l.text).join("，") });
  }
  return out.sort((a, b) => a.from - b.from);
}
