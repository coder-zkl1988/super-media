import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import {
  GRADE_KEYS,
  TONE_KEYS,
  CURVE_CHANNELS,
  CURVE_LABEL,
  WHEEL_KEYS,
  WHEEL_LABEL,
  curveAt,
  gradeTables,
  type CurveChannel,
  type CurvePoint,
  type WheelShift,
  type Bus,
  GRADE_LABEL,
  LOOKS,
  LOUDNESS_TARGETS,
  NO_FX,
  NO_GRADE,
  findFillers,
  findPauses,
  adjustmentsAt,
  analyzeFrame,
  whiteBalance,
  VOICE_PRESETS,
  REVERB_LABEL,
  FX_LABEL,
  fxOrder,
  type FxStep,
  karaokeSteps,
  parseSrt,
  popChunks,
  searchWords,
  isGraded,
  speedOf,
  subtitleLines,
  timelineDuration,
  toSrt,
  toTimeline,
  visibleAt,
  wordsInClip,
  type Clip,
  type Grade,
  type Highlight,
  type Transcript,
  type Timeline,
  type Track,
  type TrackFx,
  type Word,
} from "@super-media/core";
import { call, upload, useAction, type AppState, type ExportRecord } from "../api";
import { ErrorNote, Num, Seg, Sticker } from "../ui";
import { Preview, compareView, fmt, gradeMatrix, pickView, renderText, usePlayback, useShared, useTimelinePick } from "./Edit";

export type Playback = ReturnType<typeof usePlayback>;

/** 文字剪辑、调色、混音共用的外壳：选时间线，左边预览，右边是各自的面板。 */
export function Stage({ title, lead, children, below }: { title: string; lead: string; children: (ctx: { timeline: Timeline; state: AppState; play: Playback }) => ReactNode; below?: (ctx: { timeline: Timeline; state: AppState; play: Playback }) => ReactNode }) {
  const { state, project, timelines, timeline, pick } = useTimelinePick();
  if (!state || !project) return <main className="lab" aria-busy="true" />;
  if (!timeline) {
    return (
      <main className="page">
        <section className="card" style={{ flex: 1, alignItems: "flex-start" }}>
          <h1 className="title-xl">{title}</h1>
          <p className="muted">{lead} 先去时间线里排一条片子。</p>
          <Link className="btn primary" to="/edit">
            去时间线
          </Link>
        </section>
      </main>
    );
  }
  return (
    <StageBody key={timeline.id} timeline={timeline} timelines={timelines} state={state} onPick={pick} below={below}>
      {children}
    </StageBody>
  );
}

function StageBody({ timeline, timelines, state, onPick, children, below }: { timeline: Timeline; timelines: Timeline[]; state: AppState; onPick: (id: string) => void; children: (ctx: { timeline: Timeline; state: AppState; play: Playback }) => ReactNode; below?: (ctx: { timeline: Timeline; state: AppState; play: Playback }) => ReactNode }) {
  const total = timelineDuration(timeline);
  const play = usePlayback(total);
  const ctx = { timeline, state, play };
  return (
    <main className="lab edit-page">
      <div className="col" style={{ flex: "999 1 520px", gap: 10, minWidth: 0 }}>
        <section className="card" aria-label="预览">
          <Preview timeline={timeline} time={play.time} playing={play.playing} />
          <input className="scrub" type="range" aria-label="播放头" min={0} max={Math.max(total, 0.01)} step={0.01} value={play.time} onChange={(e) => play.seek(Number(e.target.value))} />
          <div className="row between">
            <div className="row">
              <button type="button" className="btn primary sm" disabled={total === 0} onClick={() => (play.time >= total ? (play.setTime(0), play.setPlaying(true)) : play.setPlaying(!play.playing))}>
                {play.playing ? "暂停" : "播放"}
              </button>
              <span className="num">
                {fmt(play.time)} / {fmt(total)}
              </span>
            </div>
            <div className="row">
              <label className="pill">
                时间线
                <select value={timeline.id} onChange={(e) => onPick(e.target.value)}>
                  {timelines.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.title}
                    </option>
                  ))}
                </select>
              </label>
              <button type="button" className="btn sm" disabled={!state.timelineUndo.includes(timeline.id)} onClick={() => void call("POST", `/api/timelines/${timeline.id}/undo`)}>
                撤销
              </button>
            </div>
          </div>
        </section>
        {below?.(ctx)}
      </div>
      <aside className="card side-panel wide" aria-label="面板">
        {children(ctx)}
      </aside>
    </main>
  );
}

/* ───────────────────────── 文字剪辑 ───────────────────────── */

type CaptionStyle = "plain" | "karaoke" | "pop";
const CAPTION_STYLES: Array<{ value: CaptionStyle; label: string; hint: string }> = [
  { value: "plain", label: "普通字幕", hint: "一行一行，放在下面" },
  { value: "karaoke", label: "卡拉 OK", hint: "整行显示，说到哪个词哪个词变黄" },
  { value: "pop", label: "大字弹出", hint: "每次几个大字，一块一块蹦到画面中间" },
];

/**
 * 卡拉 OK 和大字弹出的字幕：每一块是一个文字片段（在浏览器里画成透明图）。卡拉 OK 每个词一块，高亮到这个词；
 * 大字弹出每块几个字、放在中间、用缩放的关键帧蹦出来（缓出）。
 */
async function styledCaptionOps(style: Exclude<CaptionStyle, "plain">, words: Array<{ piece: Clip; words: Word[] }>, width: number, height: number): Promise<unknown[]> {
  const narrow = width < height;
  type Item = { text: string; start: number; end: number; chars?: number };
  const items: Item[] = [];
  for (const { piece, words: list } of words) {
    if (style === "karaoke") {
      for (const line of subtitleLines(list, narrow ? 11 : 16)) {
        const inLine = list.filter((w) => w.start >= line.start - 1e-3 && w.end <= line.end + 1e-3);
        for (const step of karaokeSteps(inLine)) items.push({ text: step.text, start: toTimeline(piece, step.start), end: toTimeline(piece, step.end), chars: step.chars });
      }
    } else for (const chunk of popChunks(list, narrow ? 5 : 6)) items.push({ text: chunk.text, start: toTimeline(piece, chunk.start), end: toTimeline(piece, chunk.end) });
  }
  if (items.length > 400) throw new Error(`这样要做 ${items.length} 块字幕，太多了（最多 400）。先把片子切短，或者换成普通字幕。`);
  const trackId = `v-sub-${Math.random().toString(36).slice(2, 8)}`;
  const ops: unknown[] = [{ type: "add_track", kind: "video", id: trackId, name: style === "karaoke" ? "字幕 · 卡拉 OK" : "字幕 · 大字" }];
  const size = Math.round(Math.min(width, height) / (style === "pop" ? 10 : 22));
  for (const [i, item] of items.entries()) {
    const text = { content: item.text, size, color: "#ffffff", position: style === "pop" ? ("middle" as const) : ("bottom" as const), ...(item.chars !== undefined ? { highlight: { chars: item.chars, color: "#ffd84d" } } : {}) };
    const saved = await upload(await renderText(text, width, height));
    const end = Math.min(item.end, items[i + 1]?.start ?? Infinity);
    const duration = Math.max(0.2, Math.round((end - item.start) * 1000) / 1000);
    const pop = style === "pop" ? { keys: { scale: [{ t: 0, v: 0.6, ease: "out" }, { t: Math.min(0.12, duration / 2), v: 1.08, ease: "inout" }, { t: Math.min(0.22, duration), v: 1 }] } } : {};
    ops.push({ type: "add_clip", kind: "text", src: saved.url, trackId, start: item.start, duration, name: item.text.slice(0, 12), text, ...pop });
  }
  return ops;
}

/** 字幕行变成时间线操作：一条新的“字幕”轨，每行在浏览器里画成一张透明图再传上去。 */
export async function subtitleOps(lines: Array<{ text: string; start: number; end: number }>, width: number, height: number): Promise<unknown[]> {
  if (lines.length > 200) throw new Error("字幕超过 200 行了。先把片子切短一点再加。");
  const trackId = `v-sub-${Math.random().toString(36).slice(2, 8)}`;
  const ops: unknown[] = [{ type: "add_track", kind: "video", id: trackId, name: "字幕" }];
  // 竖屏的画面窄，字放大一点、行短一点（行长在断行时就定了）。
  const size = Math.round(Math.min(width, height) / 22);
  for (const [i, line] of lines.entries()) {
    const text = { content: line.text, size, color: "#ffffff", position: "bottom" as const };
    const saved = await upload(await renderText(text, width, height));
    // 一行字幕最晚显示到下一行开始，免得两行叠在一起。
    const end = Math.min(line.end, lines[i + 1]?.start ?? Infinity);
    ops.push({ type: "add_clip", kind: "text", src: saved.url, trackId, start: line.start, duration: Math.max(0.2, Math.round((end - line.start) * 1000) / 1000), name: line.text.slice(0, 12), text });
  }
  return ops;
}

export function TranscriptPage() {
  return (
    <Stage title="对着文字剪片子" lead="识别出每个词在哪一秒，删掉词，画面跟着剪掉。">
      {(ctx) => <TranscriptPanel {...ctx} />}
    </Stage>
  );
}

function TranscriptPanel({ timeline, state, play }: { timeline: Timeline; state: AppState; play: Playback }) {
  // 同一条轨上、同一段素材的片段算一组：剪开以后是好几个片段，但文字还是连着看、连着剪。
  const groups = useMemo(() => {
    const map = new Map<string, Clip[]>();
    for (const c of timeline.clips) {
      if (!c.sourceDuration || !(c.kind === "audio" || (c.kind === "video" && c.hasAudio))) continue;
      const key = `${c.trackId}|${c.src}`;
      map.set(key, [...(map.get(key) ?? []), c]);
    }
    return [...map.entries()].map(([key, pieces]) => ({ key, pieces: pieces.sort((a, b) => a.start - b.start) })).sort((a, b) => Number(a.pieces[0]!.kind === "audio") - Number(b.pieces[0]!.kind === "audio") || a.pieces[0]!.start - b.pieces[0]!.start || a.key.localeCompare(b.key));
  }, [timeline.clips]);
  const [groupKey, setGroupKey] = useState<string | null>(null);
  const group = groups.find((g) => g.key === groupKey) ?? groups[0] ?? null;
  // 记住现在看的是哪一组：剪过以后片段的顺序会变，不能每次都重新挑第一个。
  useEffect(() => {
    if (group && group.key !== groupKey) setGroupKey(group.key);
  }, [group?.key]); // eslint-disable-line react-hooks/exhaustive-deps
  const src = group?.pieces[0]!.src;
  const transcript = src ? state.transcripts.find((t) => t.src === src) : undefined;
  const models = state.models.filter((m) => m.enabled && m.modes.includes("transcribe"));
  const [modelId, setModelId] = useState("");
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [anchor, setAnchor] = useState<number | null>(null);
  const [minPause, setMinPause] = useState(0.8);
  const [highlights, setHighlights] = useState<Highlight[] | null>(null);
  const [query, setQuery] = useState("");
  const [hitAt, setHitAt] = useState(0);
  const [style, setStyle] = useState<CaptionStyle>("plain");
  const [montageRatio, setMontageRatio] = useState("same");
  const [montage, setMontage] = useState<Timeline | null>(null);
  const srtInput = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();
  const action = useAction();
  const busy = src ? state.transcribing.includes(src) : false;
  useEffect(() => {
    setPicked(new Set());
    setAnchor(null);
    setHighlights(null);
  }, [group?.key]);
  // 片段一变（剪过、撤销过），挑出来的段落就对不上了。
  useEffect(() => setHighlights(null), [group?.pieces.map((p) => p.id).join()]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!group || !src) return <p className="muted">这条时间线上没有带声音的片段。把口播视频或者录音放上时间线，再来这里。</p>;

  const pieces = group.pieces;
  /** 每个词，和它现在落在哪个片段里。被剪掉的词不在任何片段里，就不出现了。 */
  const words: Array<Word & { piece: Clip }> = transcript ? pieces.flatMap((piece) => wordsInClip(piece, transcript.words).map((w) => ({ ...w, piece }))) : [];
  const fillers = new Set(findFillers(words));
  const pauses = pieces.flatMap((piece) => findPauses(words.filter((w) => w.piece === piece), minPause).map((p) => ({ ...p, piece })));
  // 搜一句话：命中的词标出来，上一处、下一处跳过去。
  const hits = query.trim() ? searchWords(words, query) : [];
  const hitWords = new Set(hits.flatMap((h) => Array.from({ length: h.to - h.from + 1 }, (_, k) => h.from + k)));
  const current = hits.length ? hits[((hitAt % hits.length) + hits.length) % hits.length]! : null;
  const goHit = (step: number) => {
    if (!hits.length) return;
    const next = (((hitAt + step) % hits.length) + hits.length) % hits.length;
    setHitAt(next);
    const word = words[hits[next]!.from]!;
    play.seek(toTimeline(word.piece, word.start));
  };
  const speakers = transcript?.speakers ?? {};
  const speakerName = (key?: string) => (key ? (speakers[key] ?? `说话人 ${key}`) : "");
  const sourceTime = (piece: Clip) => (play.time >= piece.start && play.time < piece.start + piece.duration ? piece.offset + (play.time - piece.start) * speedOf(piece) : -1);
  const longest = [...pieces].sort((a, b) => b.duration - a.duration)[0]!;

  const toggle = (i: number, shift: boolean) => {
    const next = new Set(picked);
    if (shift && anchor !== null) for (let k = Math.min(anchor, i); k <= Math.max(anchor, i); k += 1) next.add(k);
    else if (next.has(i)) next.delete(i);
    else next.add(i);
    setPicked(next);
    setAnchor(i);
    play.seek(toTimeline(words[i]!.piece, words[i]!.start));
  };
  /** 把要剪掉的素材时间按片段分好。 */
  const byPiece = (list: Array<{ from: number; to: number; piece: Clip }>) => pieces.map((piece) => ({ clipId: piece.id, ranges: list.filter((r) => r.piece === piece).map(({ from, to }) => ({ from, to })) })).filter((c) => c.ranges.length);
  /** 选中的词连成一段段。同一个片段里连着选的词，中间的空隙一起剪。 */
  const ranges = () => {
    const out: Array<{ from: number; to: number; piece: Clip }> = [];
    [...picked].sort((a, b) => a - b).forEach((i) => {
      const last = out[out.length - 1];
      const word = words[i]!;
      if (last && picked.has(i - 1) && last.piece === word.piece) last.to = word.end;
      else out.push({ from: word.start, to: word.end, piece: word.piece });
    });
    return out;
  };
  const cut = (list: Array<{ from: number; to: number; piece: Clip }>) =>
    action.run(async () => {
      await call("POST", `/api/timelines/${timeline.id}/cut`, { cuts: byPiece(list) });
      setPicked(new Set());
    });
  /** 字幕按片段各自断行，时间换成时间线上的时间。 */
  const lines = pieces.flatMap((piece) => subtitleLines(words.filter((w) => w.piece === piece)).map((l) => ({ text: l.text, start: toTimeline(piece, l.start), end: toTimeline(piece, l.end) })));
  const addSubtitles = () =>
    action.run(async () => {
      const ops = style === "plain" ? await subtitleOps(lines, timeline.width, timeline.height) : await styledCaptionOps(style, pieces.map((piece) => ({ piece, words: words.filter((w) => w.piece === piece) })), timeline.width, timeline.height);
      await call("POST", `/api/timelines/${timeline.id}/ops`, { ops });
    });
  /** 导入 SRT：按 SRT 里的时间（从时间线开头算）加一条字幕轨。 */
  const importSrt = (file: File) =>
    action.run(async () => {
      const parsed = parseSrt(await file.text());
      if (!parsed.length) throw new Error("这个文件里没有读出字幕。要 SRT 或 WebVTT 格式，时间写成 00:00:01,000 --> 00:00:02,500。");
      await call("POST", `/api/timelines/${timeline.id}/ops`, { ops: await subtitleOps(parsed, timeline.width, timeline.height) });
    });
  /** 把选中的词标成某个说话人。 */
  const assignSpeaker = (speaker: string) =>
    action.run(async () => {
      const chosen = [...picked].map((i) => words[i]!).filter(Boolean);
      if (!chosen.length || !transcript) return;
      await call("PATCH", `/api/transcripts/${transcript.id}`, { assign: { from: Math.min(...chosen.map((w) => w.start)), to: Math.max(...chosen.map((w) => w.end)), speaker } });
    });
  const downloadSrt = () => {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([toSrt(lines)], { type: "application/x-subrip" }));
    link.download = `${timeline.title}.srt`;
    link.click();
    URL.revokeObjectURL(link.href);
  };

  return (
    <div className="stack" style={{ gap: 12 }}>
      <div className="row">
        <label className="pill">
          素材
          <select value={group.key} onChange={(e) => setGroupKey(e.target.value)}>
            {groups.map((g) => (
              <option key={g.key} value={g.key}>
                {g.pieces[0]!.name}
                {g.pieces.length > 1 ? `（剪成了 ${g.pieces.length} 段）` : ""}
              </option>
            ))}
          </select>
        </label>
        {models.length > 1 && (
          <label className="pill">
            识别用
            <select value={modelId} onChange={(e) => setModelId(e.target.value)}>
              <option value="">自动选</option>
              {models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      <div className="row">
        <button type="button" className="btn sm" disabled={action.busy} title="把一个 SRT（或 WebVTT）文件按里面的时间加成一条字幕轨，从时间线开头算" onClick={() => srtInput.current?.click()}>
          导入 SRT
        </button>
        <input
          ref={srtInput}
          type="file"
          accept=".srt,.vtt,text/plain"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void importSrt(file);
          }}
        />
      </div>
      {models.length === 0 && (
        <div className="notice warn">
          还没有能做语音识别的模型。去<Link to="/settings/models">模型与接口</Link>接一个带词级时间戳的（名字里通常有 whisper 或 transcribe）。这一步不在本机做，声音会发给你接的那个服务。
        </div>
      )}
      {!transcript && (
        <div className="stack">
          <p className="muted">这段素材还没有识别过。识别一次就存下来，同一段素材以后剪成几段都不用再识别。</p>
          <button type="button" className="btn primary" disabled={busy || action.busy || models.length === 0} onClick={() => void action.run(() => call("POST", "/api/transcripts", { src, ...(modelId ? { modelId } : {}) }))}>
            {busy ? "正在识别…" : "识别这段声音"}
          </button>
          {busy && (
            <div className="bar busy" aria-hidden="true">
              <div />
            </div>
          )}
        </div>
      )}
      <ErrorNote error={action.error} />

      {transcript && (
        <>
          <div className="row">
            <input className="input" style={{ flex: 1, minWidth: 140 }} aria-label="找一句话" placeholder="找一句话，比如：炉子点不着" value={query} onChange={(e) => (setQuery(e.target.value), setHitAt(0))} onKeyDown={(e) => e.key === "Enter" && goHit(e.shiftKey ? -1 : 1)} />
            <span className="meta">{query.trim() ? (hits.length ? `${(((hitAt % hits.length) + hits.length) % hits.length) + 1} / ${hits.length} 处` : "没找到") : ""}</span>
            <button type="button" className="btn sm" disabled={!hits.length} onClick={() => goHit(-1)}>
              上一处
            </button>
            <button type="button" className="btn sm" disabled={!hits.length} onClick={() => goHit(1)}>
              下一处
            </button>
            <button type="button" className="btn quiet sm" disabled={!hits.length} title="把找到的这些都选中，可以一起剪掉" onClick={() => setPicked(new Set(hitWords))}>
              全选中
            </button>
          </div>
          <div className="row">
            <button type="button" className="btn primary sm" disabled={picked.size === 0 || action.busy} onClick={() => void cut(ranges())}>
              剪掉选中的 <Num>{picked.size}</Num> 个词
            </button>
            <button type="button" className="btn sm" disabled={fillers.size === 0} onClick={() => setPicked(new Set(words.flatMap((w, i) => (fillers.has(w) ? [i] : []))))}>
              选中口头禅 <Num>{fillers.size}</Num>
            </button>
            <button type="button" className="btn quiet sm" disabled={picked.size === 0} onClick={() => setPicked(new Set())}>
              不选了
            </button>
          </div>
          <div className="row">
            <label className="pill">
              停顿超过
              <select value={minPause} onChange={(e) => setMinPause(Number(e.target.value))}>
                {[0.5, 0.8, 1, 1.5, 2].map((v) => (
                  <option key={v} value={v}>
                    {v} 秒
                  </option>
                ))}
              </select>
            </label>
            {/* 每个停顿两头各留 0.15 秒，剪完不会吃字。 */}
            <button type="button" className="btn sm" disabled={pauses.length === 0 || action.busy} onClick={() => void cut(pauses.map((p) => ({ ...p, from: p.from + 0.15, to: p.to - 0.15 })))}>
              剪掉 <Num>{pauses.length}</Num> 处停顿
            </button>
          </div>
          <p className="meta">点一个词选中它并跳到那一刻，按住 Shift 再点是连选。剪掉以后后面的内容往前合拢，剪错了点“撤销”。</p>
          <details>
            <summary>说话人{Object.keys(speakers).length ? `（${Object.keys(speakers).length} 个）` : ""}</summary>
            <div className="stack" style={{ gap: 6, marginTop: 6 }}>
              <span className="meta">
                {Object.keys(speakers).length ? "识别时分好的说话人，名字可以改。" : "这次识别没有分说话人（要识别接口同时给出词的时间和说话人才能自动分）。"}
                选中几个词，再点下面的字母，就把这一段标成那个人说的。
              </span>
              {Object.entries(speakers).map(([key, name]) => (
                <label key={key} className="row" style={{ flexWrap: "nowrap" }}>
                  <span className="tag">{key}</span>
                  <input className="input" defaultValue={name} key={name} aria-label={`说话人 ${key} 的名字`} onBlur={(e) => e.target.value.trim() && e.target.value !== name && void action.run(() => call("PATCH", `/api/transcripts/${transcript.id}`, { names: { [key]: e.target.value } }))} />
                </label>
              ))}
              <div className="row">
                <span className="meta">选中的 {picked.size} 个词是</span>
                {[...new Set([...Object.keys(speakers), ..."ABCD".split("")])].slice(0, 6).map((key) => (
                  <button key={key} type="button" className="btn sm" disabled={!picked.size || action.busy} onClick={() => void assignSpeaker(key)}>
                    {speakers[key] ?? key}
                  </button>
                ))}
              </div>
            </div>
          </details>
          <div className="words" aria-label="识别出的文字">
            {words.length === 0 && <span className="muted">时间线上用到的这段素材里没有识别出话。</span>}
            {words.map((word, i) => {
              const before = words[i - 1];
              const joined = before && before.piece !== word.piece;
              const gap = before && !joined ? word.start - before.end : 0;
              const here = sourceTime(word.piece);
              const turn = word.speaker && word.speaker !== before?.speaker;
              const isHit = hitWords.has(i);
              const isCurrent = !!current && i >= current.from && i <= current.to;
              return (
                <Fragment key={`${word.start}-${i}`}>
                  {turn && (
                    <span className="speaker">
                      {speakerName(word.speaker)} <Num>{fmt(toTimeline(word.piece, word.start))}</Num>
                    </span>
                  )}
                  <span>
                  {joined && <span className="pause" title="这里剪过一刀">｜</span>}
                  {gap >= minPause && <span className="pause" title={`停了 ${gap.toFixed(1)} 秒`}>{`· ${gap.toFixed(1)}s ·`}</span>}
                  <button type="button" className={`word${picked.has(i) ? " cut" : ""}${fillers.has(word) ? " filler" : ""}${here >= word.start && here < word.end ? " now" : ""}${isHit ? " hit" : ""}${isCurrent ? " current" : ""}`} aria-pressed={picked.has(i)} onClick={(e) => toggle(i, e.shiftKey)}>
                    {word.text}
                  </button>
                  </span>
                </Fragment>
              );
            })}
          </div>

          <div className="hr" />
          <div className="stack">
            <span className="name">字幕</span>
            <span className="meta">
              按停顿和标点断成 <Num>{lines.length}</Num> 行。加到时间线上是一条新的“字幕”轨，每行是一个文字片段，可以单独改。
            </span>
            <Seg label="字幕样式" value={style} onChange={setStyle} small options={CAPTION_STYLES.map((c) => ({ value: c.value, label: c.label, title: c.hint }))} />
            <span className="meta">{CAPTION_STYLES.find((c) => c.value === style)!.hint}。{style !== "plain" && "每一块都是一个文字片段，加上去以后可以单独改。"}</span>
            <div className="row">
              <button type="button" className="btn sm" disabled={lines.length === 0 || action.busy} onClick={() => void addSubtitles()}>
                {action.busy ? "正在处理…" : "生成字幕，加到时间线"}
              </button>
              <button type="button" className="btn sm" disabled={lines.length === 0} onClick={downloadSrt}>
                导出 SRT
              </button>
            </div>
          </div>

          <div className="hr" />
          <div className="stack">
            <span className="name">切成短片</span>
            <span className="meta">让对话模型从{pieces.length > 1 ? "最长的那一段" : "这段话"}里挑几段适合单独发的。它只挑是哪几句，时间和文字取自上面的识别结果。挑中的另存成新的时间线，这一条不动。</span>
            <button type="button" className="btn sm" disabled={action.busy || lines.length < 4} onClick={() => void action.run(async () => setHighlights(await call<Highlight[]>("POST", `/api/timelines/${timeline.id}/highlights`, { clipId: longest.id })))}>
              {action.busy ? "正在处理…" : "挑几段出来"}
            </button>
            {highlights && highlights.length >= 2 && (
              <div className="row">
                <Seg label="混剪的画幅" value={montageRatio} onChange={setMontageRatio} small options={[{ value: "same", label: "和原来一样" }, { value: "9:16", label: "竖屏 9:16" }]} />
                <button type="button" className="btn primary sm" disabled={action.busy} title="这几段按先后接成一条新时间线，这一条不动" onClick={() => void action.run(async () => setMontage(await call<Timeline>("POST", `/api/timelines/${timeline.id}/montage`, { clipId: longest.id, ratio: montageRatio, picks: highlights.map((h) => ({ from: h.from, to: h.to })) })))}>
                  只要高光，混剪成一条（{highlights.length} 段）
                </button>
              </div>
            )}
            {montage && (
              <div className="row between" style={{ padding: "6px 10px", borderRadius: 8, background: "var(--surface)" }}>
                <span className="name">{montage.title}</span>
                <button
                  type="button"
                  className="btn sm"
                  onClick={() => {
                    try {
                      localStorage.setItem("super-media.timeline", montage.id);
                    } catch {
                      // 记不住就让剪辑页自己挑最新的那条。
                    }
                    navigate("/edit");
                  }}
                >
                  去剪辑里看
                </button>
              </div>
            )}
            {highlights?.map((h) => (
              <article key={h.from} className="stack" style={{ padding: 10, borderRadius: 10, background: "var(--surface)" }}>
                <div className="row between">
                  <span className="name">{h.title}</span>
                  <Num>{(h.to - h.from).toFixed(0)}s</Num>
                </div>
                {h.why && <span className="meta">{h.why}</span>}
                <span className="muted" style={{ fontSize: 12 }}>
                  {h.text.length > 90 ? `${h.text.slice(0, 90)}…` : h.text}
                </span>
                <div className="row">
                  <button type="button" className="btn sm" onClick={() => play.seek(toTimeline(longest, h.from))}>
                    跳到这一段
                  </button>
                  <button type="button" className="btn sm" disabled={action.busy} onClick={() => void action.run(() => call("POST", `/api/timelines/${timeline.id}/short`, { clipId: longest.id, from: h.from, to: h.to, title: h.title }))}>
                    另存成新时间线
                  </button>
                </div>
              </article>
            ))}
          </div>
        </>
      )}
      <div className="hr" />
      <ShortsFlow timeline={timeline} state={state} src={src} clip={longest} modelId={modelId} canTranscribe={models.length > 0} />
    </div>
  );
}

/**
 * 长视频切条，一步做完：没识别过的先识别，让对话模型挑几段，每段另存成一条新时间线（可以换成竖屏），
 * 配上字幕，再一条条导出。字幕在浏览器里画，所以做到“导出”之前要停在这个页面；导出是在后台做的。
 */
function ShortsFlow({ timeline, state, src, clip, modelId, canTranscribe }: { timeline: Timeline; state: AppState; src: string; clip: Clip; modelId: string; canTranscribe: boolean }) {
  const [count, setCount] = useState(3);
  const [ratio, setRatio] = useState("9:16");
  const [captions, setCaptions] = useState(true);
  const [step, setStep] = useState("");
  const [made, setMade] = useState<Array<{ id: string; title: string; exportId?: string }>>([]);
  const action = useAction();
  const navigate = useNavigate();
  const hasChat = state.models.some((m) => m.category === "chat" && m.enabled);
  const known = state.transcripts.find((t) => t.src === src);
  const blocked = !hasChat ? "挑段落要一个对话模型。" : !known && !canTranscribe ? "还没有能做语音识别的模型。" : null;

  const go = () =>
    action.run(async () => {
      setMade([]);
      try {
        const transcript = known ?? (setStep("1/5 正在识别这段声音…"), await call<Transcript>("POST", "/api/transcripts", { src, ...(modelId ? { modelId } : {}) }));
        setStep("2/5 正在让对话模型挑段落…");
        const picks = (await call<Highlight[]>("POST", `/api/timelines/${timeline.id}/highlights`, { clipId: clip.id })).slice(0, count);
        setStep(`3/5 正在另存成 ${picks.length} 条时间线…`);
        const shorts = await call<Timeline[]>("POST", `/api/timelines/${timeline.id}/shorts`, { clipId: clip.id, ratio, picks: picks.map((h) => ({ from: h.from, to: h.to, title: h.title })) });
        const list: Array<{ id: string; title: string; exportId?: string }> = shorts.map((t) => ({ id: t.id, title: t.title }));
        setMade([...list]);
        if (captions) {
          for (const [i, short] of shorts.entries()) {
            setStep(`4/5 正在配字幕（${i + 1}/${shorts.length}）…`);
            const piece = short.clips[0]!;
            // 竖屏的画面窄，一行少放几个字。
            const narrow = short.width < short.height;
            const lines = subtitleLines(wordsInClip(piece, transcript.words), narrow ? 11 : 16).map((l) => ({ text: l.text, start: toTimeline(piece, l.start), end: toTimeline(piece, l.end) }));
            if (lines.length) await call("POST", `/api/timelines/${short.id}/ops`, { ops: await subtitleOps(lines, short.width, short.height) });
          }
        }
        for (const [i, short] of shorts.entries()) {
          setStep(`5/5 正在交给后台导出（${i + 1}/${shorts.length}）…`);
          const record = await call<ExportRecord>("POST", `/api/timelines/${short.id}/export`, {});
          list[i] = { ...list[i]!, exportId: record.id };
          setMade([...list]);
        }
        setStep("");
      } catch (error) {
        setStep("");
        throw error;
      }
    });

  return (
    <div className="stack">
      <span className="name">长视频切条，一步做完</span>
      <span className="meta">
        识别（识别过的不再识别）→ 让对话模型从{clip.name}里挑几段 → 每段另存成一条新时间线{ratio === "same" ? "" : `、换成 ${ratio}（画面取中间放大铺满，两边会裁掉）`}
        {captions ? " → 按识别出的字配上字幕" : ""} → 交给后台导出。配字幕时要停在这个页面；交给后台以后可以走开。这一条时间线不动。
      </span>
      <div className="row">
        <label className="pill">
          做几条
          <select value={count} onChange={(e) => setCount(Number(e.target.value))}>
            {[1, 2, 3, 4, 5].map((n) => (
              <option key={n} value={n}>
                {n} 条
              </option>
            ))}
          </select>
        </label>
        <Seg label="画幅" value={ratio} onChange={setRatio} small options={[{ value: "9:16", label: "竖屏 9:16" }, { value: "3:4", label: "3:4" }, { value: "1:1", label: "1:1" }, { value: "same", label: "和原来一样" }]} />
        <label className="pill">
          <input type="checkbox" checked={captions} onChange={(e) => setCaptions(e.target.checked)} />
          配字幕
        </label>
        <button type="button" className="btn primary sm" disabled={action.busy || !!blocked} onClick={() => void go()}>
          {action.busy ? "正在做…" : "开始切条"}
        </button>
      </div>
      {blocked && <span className="meta">{blocked}</span>}
      {step && <span className="meta">{step}</span>}
      <ErrorNote error={action.error} />
      {made.map((m) => {
        const record = state.exports.find((e) => e.id === m.exportId);
        return (
          <div key={m.id} className="row between" style={{ padding: "6px 10px", borderRadius: 8, background: "var(--surface)" }}>
            <span className="name">{m.title}</span>
            <span className="row" style={{ gap: 6 }}>
              {!record ? (
                <span className="meta">{m.exportId ? "排队导出" : "还没导出"}</span>
              ) : record.status === "succeeded" && record.url ? (
                <a className="btn sm" href={record.url} download={`${m.title}.mp4`}>
                  下载
                </a>
              ) : (
                <span className="meta">{record.status === "failed" ? `导出没成：${record.error?.message ?? ""}` : record.status === "cancelled" ? "导出取消了" : `导出 ${record.progress}%`}</span>
              )}
              <button
                type="button"
                className="btn quiet sm"
                onClick={() => {
                  try {
                    localStorage.setItem("super-media.timeline", m.id);
                  } catch {
                    // 记不住就让剪辑页自己挑最新的那条。
                  }
                  navigate("/edit");
                }}
              >
                去剪辑里看
              </button>
            </span>
          </div>
        );
      })}
    </div>
  );
}

/* ───────────────────────── 调色 ───────────────────────── */

export function ColorPage() {
  return (
    <Stage title="调色" lead="给单个片段或者整条片子调曝光、对比、饱和、色温。" below={(ctx) => <Scopes timeline={ctx.timeline} time={ctx.play.time} />}>
      {(ctx) => <ColorPanel {...ctx} />}
    </Stage>
  );
}

function ColorPanel({ timeline, play }: { timeline: Timeline; state: AppState; play: Playback }) {
  const visible = visibleAt(timeline, play.time);
  // 调的是画面，不是盖在上面的字幕和文字。
  const top = visible.filter((c) => c.kind !== "text").at(-1) as Clip | undefined;
  // 这一刻起作用的调整层，最上面那个排第一。
  const adjust = [...adjustmentsAt(timeline, play.time)].sort((a, b) => a.level - b.level)[0]?.clip;
  const [scope, setScope] = useState<"clip" | "all" | "adjust">("clip");
  const action = useAction();
  const compare = useShared(compareView);
  const picking = useShared(pickView);
  // 离开调色页时把对比和吸颜色都关掉，别的页面的预览不受影响。
  useEffect(() => () => (compareView.set(null), pickView.set(null)), []);
  const target = scope === "clip" ? top : scope === "adjust" ? adjust : undefined;
  const saved: Grade = scope === "all" ? { ...NO_GRADE, ...timeline.grade } : { ...NO_GRADE, ...target?.color };
  // 拖动的时候先只改本地的值，松手才存，免得每动一下都算一步撤销。
  const [draft, setDraft] = useState<Grade>(saved);
  const key = `${scope}:${target?.id}:${JSON.stringify(saved)}`;
  useEffect(() => setDraft(saved), [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = (grade: Grade) => {
    setDraft(grade);
    return action.run(() => call("POST", `/api/timelines/${timeline.id}/ops`, { ops: [scope === "all" ? { type: "set_master", grade } : { type: "update_clip", id: target!.id, color: grade }] }));
  };
  const disabled = scope !== "all" && !target;
  const hex = (rgb: [number, number, number]) => `#${rgb.map((v) => v.toString(16).padStart(2, "0")).join("")}`;
  /** 只调一部分：在播放头这个片段（没有就是从播放头开始 3 秒）上面加一个调整层，选中它接着调。 */
  const addPartial = (extra: Record<string, unknown>, color: Partial<Grade>) =>
    action.run(async () => {
      const from = top ? top.start : Math.round(play.time * 100) / 100;
      const length = top ? top.duration : 3;
      const free = timeline.tracks.find((t) => t.kind === "video" && !t.locked && !timeline.clips.some((c) => c.trackId === t.id && c.start < from + length && c.start + c.duration > from));
      const trackId = free && timeline.tracks.indexOf(free) < timeline.tracks.findIndex((t) => t.id === top?.trackId) ? free.id : `v-${Math.random().toString(36).slice(2, 8)}`;
      await call("POST", `/api/timelines/${timeline.id}/ops`, { ops: [...(trackId === free?.id ? [] : [{ type: "add_track", kind: "video", id: trackId, name: "局部调色" }]), { type: "add_clip", kind: "adjust", trackId, start: from, duration: length, name: "局部调色", color: { ...NO_GRADE, ...color }, ...extra }] });
      setScope("adjust");
    });
  const byColor = () => pickView.set({ hint: "在画面上点一下要调的那种颜色（比如天空、衣服、皮肤）", done: (rgb) => void addPartial({}, { saturation: 0.25, qualify: { color: hex(rgb), range: 0.25 } }) });
  const byMask = () => void addPartial({ mask: { shape: "ellipse", size: 0.5, feather: 0.2, x: 0.5, y: 0.5 } }, { exposure: 0.15 });
  const track = (id: string, from: number) =>
    action.run(async () => {
      const r = await call<{ seconds: number; lostAt?: number; flat?: boolean }>("POST", `/api/timelines/${timeline.id}/clips/${id}/track`, { from });
      setTracked(r.flat ? "蒙版下面那块太平了，没法跟。把蒙版挪到要跟的东西上再试。" : `跟了 ${r.seconds} 秒${r.lostAt !== undefined ? `，到第 ${r.lostAt} 秒跟丢了` : ""}。`);
    });
  const [tracked, setTracked] = useState("");
  const others = timeline.clips.filter((c) => (c.kind === "video" || c.kind === "image") && c.id !== target?.id && !timeline.tracks.find((t) => t.id === c.trackId)?.locked);
  const [copyTo, setCopyTo] = useState<Set<string>>(new Set());
  const locked = target && timeline.tracks.find((t) => t.id === target.trackId)?.locked;

  return (
    <div className="stack" style={{ gap: 12 }}>
      <Seg
        label="调哪里"
        value={scope}
        onChange={setScope}
        small
        options={[
          { value: "clip", label: "这个片段" },
          { value: "adjust", label: "调整层", disabled: !adjust, title: adjust ? undefined : "播放头这一刻没有调整层" },
          { value: "all", label: "整条片子" },
        ]}
      />
      {scope === "clip" && <span className="meta">{target ? `正在调：${target.name}（播放头这一刻最上面的画面）` : "播放头这一刻没有画面。把播放头拖到一个片段上。"}</span>}
      {scope === "adjust" && <span className="meta">{target ? `正在调：${target.name}（压在下面所有画面上，只在它占的那段时间里起作用）` : "播放头这一刻没有调整层。"}</span>}
      <div className="row">
        <button type="button" className={`pill${compare !== null ? " on" : ""}`} aria-pressed={compare !== null} onClick={() => compareView.set(compare === null ? 0.5 : null)} title="预览左边是原片、右边是调色后的">
          左右对比
        </button>
        {compare !== null && <input type="range" min={0.05} max={0.95} step={0.01} value={compare} aria-label="对比的分界线" onChange={(e) => compareView.set(Number(e.target.value))} style={{ flex: 1 }} />}
      </div>
      {scope === "all" && <span className="meta">整条片子的调色叠在每个片段自己的调色后面，适合最后统一一下色调。</span>}
      {locked && <div className="notice warn">这个片段所在的轨锁住了，改不了。</div>}

      <div className="stack">
        <span className="name">一键风格</span>
        <div className="row">
          {LOOKS.map((look) => (
            <button key={look.id} type="button" className={`btn sm look${JSON.stringify(saved) === JSON.stringify(look.grade) ? " on" : ""}`} disabled={disabled || !!locked} onClick={() => void save(look.grade)}>
              {look.label}
            </button>
          ))}
          <button type="button" className="btn quiet sm" disabled={disabled || !!locked || !isGraded(saved)} onClick={() => void save(NO_GRADE)}>
            还原
          </button>
        </div>
      </div>

      <div className="stack" style={{ gap: 10 }}>
        {[...GRADE_KEYS, ...TONE_KEYS].map((k) => (
          <label key={k} className="slider" style={k === "shadows" ? { marginTop: 8 } : undefined}>
            <span>{GRADE_LABEL[k]}</span>
            <input
              type="range"
              min={-1}
              max={1}
              step={0.01}
              value={draft[k] ?? 0}
              disabled={disabled || !!locked}
              onChange={(e) => setDraft({ ...draft, [k]: Number(e.target.value) })}
              onPointerUp={() => (draft[k] ?? 0) !== (saved[k] ?? 0) && void save(draft)}
              onKeyUp={() => (draft[k] ?? 0) !== (saved[k] ?? 0) && void save(draft)}
              onDoubleClick={() => void save({ ...draft, [k]: 0 })}
            />
            <Num>{(draft[k] ?? 0) > 0 ? `+${(draft[k] ?? 0).toFixed(2)}` : (draft[k] ?? 0).toFixed(2)}</Num>
          </label>
        ))}
        <span className="meta">上面五项动整个画面；暗部、中间调、亮部只提亮或压暗那一段亮度。双击一个滑块归零。</span>
        <div className="row">
          <button type="button" className={`btn sm${picking ? " primary" : ""}`} disabled={disabled || !!locked || scope === "adjust"} onClick={() => (picking ? pickView.set(null) : pickView.set({ hint: "在画面上点一下本该是白色或灰色的地方", done: (rgb) => void save({ ...draft, ...whiteBalance(rgb) }) }))}>
            {picking ? "不吸了" : "吸一下白色"}
          </button>
          <span className="meta">吸的是原片的颜色，算出色温和色调把它拉回中性（会替换现在的色温和色调）。</span>
        </div>
        {(["grain", "vignette"] as const).map((k) => (
          <label key={k} className="slider">
            <span>{k === "grain" ? "颗粒" : "暗角"}</span>
            <input type="range" min={0} max={1} step={0.01} value={draft[k] ?? 0} disabled={disabled || !!locked} onChange={(e) => setDraft({ ...draft, [k]: Number(e.target.value) })} onPointerUp={() => (draft[k] ?? 0) !== (saved[k] ?? 0) && void save(draft)} onKeyUp={() => (draft[k] ?? 0) !== (saved[k] ?? 0) && void save(draft)} onDoubleClick={() => void save({ ...draft, [k]: 0 })} />
            <Num>{Math.round((draft[k] ?? 0) * 100)}</Num>
          </label>
        ))}
      </div>

      <div className="stack">
        <span className="name">色轮</span>
        <div className="row" style={{ gap: 16, alignItems: "flex-start" }}>
          {WHEEL_KEYS.map((k) => (
            <Wheel key={k} label={WHEEL_LABEL[k]} value={draft.wheels?.[k]} disabled={disabled || !!locked} onChange={(w) => setDraft({ ...draft, wheels: { ...draft.wheels, [k]: w } })} onCommit={(w) => void save({ ...draft, wheels: { ...draft.wheels, [k]: w } })} />
          ))}
        </div>
        <span className="meta">在圈里点一下或者拖：往哪个颜色拖，那一段亮度就往哪个颜色偏，离圆心越远偏得越多。暗部轮多动暗的地方，亮部轮多动亮的地方，中间调轮两头不动。双击圈归零。</span>
      </div>

      <CurveEditor curves={draft.curves} disabled={disabled || !!locked} onChange={(curves) => setDraft({ ...draft, curves })} onCommit={(curves) => void save({ ...draft, curves })} />

      <div className="stack">
        <span className="name">只调一部分</span>
        <span className="meta">在这个片段上面加一个调整层，它的调色只作用在选中的那一块，加好后在上面“调整层”里接着调。</span>
        <div className="row">
          <button type="button" className="btn sm" disabled={action.busy || !!picking} onClick={byColor}>
            按颜色选区
          </button>
          <button type="button" className="btn sm" disabled={action.busy} onClick={byMask}>
            画一个蒙版
          </button>
          <button type="button" className="btn sm" disabled={action.busy || scope !== "adjust" || !target || target.mask.shape === "none"} title={scope === "adjust" && target?.mask.shape !== "none" ? "让蒙版跟着下面视频里的东西走" : "先“画一个蒙版”，把它挪到要跟的东西上"} onClick={() => target && void track(target.id, Math.max(0, play.time - target.start))}>
            跟着主体走
          </button>
        </div>
        {scope === "adjust" && target?.color?.qualify && (
          <div className="stack" style={{ gap: 6 }}>
            <div className="row">
              <span className="light-dot" style={{ background: target.color.qualify.color, width: 16, height: 16 }} />
              <span className="meta">只调和这个颜色接近的地方</span>
              <button type="button" className="btn quiet sm" onClick={() => pickView.set({ hint: "再点一下要调的那种颜色", done: (rgb) => void save({ ...draft, qualify: { color: hex(rgb), range: target.color!.qualify!.range } }) })}>
                重新吸
              </button>
            </div>
            <label className="slider">
              <span>范围</span>
              <input type="range" min={0.02} max={1} step={0.01} defaultValue={target.color.qualify.range} key={target.color.qualify.range} onPointerUp={(e) => void save({ ...draft, qualify: { ...target.color!.qualify!, range: Number((e.target as HTMLInputElement).value) } })} />
              <Num>{Math.round(target.color.qualify.range * 100)}</Num>
            </label>
            <span className="meta">按颜色选的效果预览里看不到（浏览器里做不了逐像素选颜色），导出时才有。</span>
          </div>
        )}
        {scope === "adjust" && target && target.mask.shape !== "none" && (
          <div className="stack" style={{ gap: 6 }}>
            {(["size", "feather", "x", "y"] as const).map((k) => (
              <label key={k} className="slider">
                <span>{{ size: "大小", feather: "羽化", x: "左右", y: "上下" }[k]}</span>
                <input type="range" min={k === "size" ? 0.05 : 0} max={k === "feather" ? 0.5 : 1} step={0.01} defaultValue={target.mask[k] ?? 0.5} key={`${k}${target.mask[k]}`} onPointerUp={(e) => void action.run(() => call("POST", `/api/timelines/${timeline.id}/ops`, { ops: [{ type: "update_clip", id: target.id, mask: { ...target.mask, [k]: Number((e.target as HTMLInputElement).value) } }] }))} />
                <Num>{Math.round((target.mask[k] ?? 0.5) * 100)}</Num>
              </label>
            ))}
            {(target.keys.maskX?.length ?? 0) > 0 && <span className="meta">蒙版位置有 {target.keys.maskX!.length} 个关键帧（跟踪出来的），上面的“左右、上下”改的是没有关键帧时的位置。</span>}
            {tracked && <span className="meta">{tracked}</span>}
          </div>
        )}
      </div>

      {scope === "clip" && target && others.length > 0 && (
        <details>
          <summary>把调色复制到其他镜头</summary>
          <div className="stack" style={{ gap: 6, marginTop: 6 }}>
            <span className="meta">把“{target.name}”现在的调色原样贴到选中的镜头上（会替换它们原来的调色）。</span>
            <div className="row">
              <button type="button" className="btn quiet sm" onClick={() => setCopyTo(new Set(others.filter((c) => c.trackId === target.trackId).map((c) => c.id)))}>
                选同一条轨上的
              </button>
              <button type="button" className="btn quiet sm" onClick={() => setCopyTo(new Set())}>
                都不选
              </button>
            </div>
            {others.map((c) => (
              <label key={c.id} className="row" style={{ gap: 6 }}>
                <input type="checkbox" checked={copyTo.has(c.id)} onChange={(e) => setCopyTo((set) => (e.target.checked ? new Set([...set, c.id]) : new Set([...set].filter((x) => x !== c.id))))} />
                <span>{c.name}</span>
                <span className="meta">{fmt(c.start)}</span>
              </label>
            ))}
            <button type="button" className="btn sm" disabled={!copyTo.size || action.busy} onClick={() => void action.run(async () => (await call("POST", `/api/timelines/${timeline.id}/ops`, { ops: [...copyTo].map((id) => ({ type: "update_clip", id, color: { ...saved, qualify: undefined } })) }), setCopyTo(new Set())))}>
              贴到选中的 {copyTo.size} 个镜头
            </button>
          </div>
        </details>
      )}
      <ErrorNote error={action.error} />
      <div className="notice">预览和下面的示波器是近似的：浏览器里用颜色矩阵模拟，导出时用 ffmpeg 的滤镜算，方向和大致的量一样，细节以导出的文件为准。</div>
    </div>
  );
}

/** 一个色轮：点的方向是往哪个颜色偏，离圆心多远是偏多少。 */
function Wheel({ label, value, disabled, onChange, onCommit }: { label: string; value?: WheelShift; disabled: boolean; onChange: (w: WheelShift) => void; onCommit: (w: WheelShift) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const size = 96;
  const at = (e: { clientX: number; clientY: number }): WheelShift => {
    const r = ref.current!.getBoundingClientRect();
    const dx = (e.clientX - r.left - r.width / 2) / (r.width / 2);
    const dy = -(e.clientY - r.top - r.height / 2) / (r.height / 2);
    const amount = Math.min(1, Math.hypot(dx, dy));
    return { hue: Math.round((((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360) * 10) / 10, amount: amount < 0.04 ? 0 : Math.round(amount * 1000) / 1000 };
  };
  const w = value ?? { hue: 0, amount: 0 };
  const rad = (w.hue * Math.PI) / 180;
  // 背景的色环：CSS 的锥形渐变从正上方顺时针走，色轮上的方向是从正右方逆时针量的。
  const stops = Array.from({ length: 13 }, (_, i) => `hsl(${(90 - i * 30 + 720) % 360} 75% 58%) ${i * 30}deg`).join(",");
  return (
    <div className="stack" style={{ gap: 4, alignItems: "center", opacity: disabled ? 0.5 : 1 }}>
      <div
        ref={ref}
        role="slider"
        aria-label={`${label}色轮`}
        aria-valuetext={w.amount ? `往色相 ${Math.round(w.hue)} 度偏 ${Math.round(w.amount * 100)}%` : "没偏"}
        tabIndex={disabled ? -1 : 0}
        style={{ width: size, height: size, borderRadius: "50%", position: "relative", cursor: disabled ? "default" : "crosshair", background: `radial-gradient(circle, rgba(255,255,255,0.92) 0%, rgba(255,255,255,0) 70%), conic-gradient(${stops})`, touchAction: "none" }}
        onPointerDown={(e) => {
          if (disabled) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          onChange(at(e));
        }}
        onPointerMove={(e) => !disabled && e.buttons === 1 && onChange(at(e))}
        onPointerUp={(e) => !disabled && onCommit(at(e))}
        onDoubleClick={() => !disabled && onCommit({ hue: 0, amount: 0 })}
      >
        <span style={{ position: "absolute", left: `${50 + Math.cos(rad) * w.amount * 50}%`, top: `${50 - Math.sin(rad) * w.amount * 50}%`, width: 10, height: 10, marginLeft: -5, marginTop: -5, borderRadius: "50%", border: "2px solid #171717", background: "#fff" }} />
      </div>
      <span className="meta">
        {label}
        {w.amount ? ` · ${Math.round(w.amount * 100)}%` : ""}
      </span>
    </div>
  );
}

/** 曲线：点一下空白处加点，拖点改，双击点删掉（两头的点删不掉，只能拖）。一条管亮度，另外三条分别管红绿蓝。 */
function CurveEditor({ curves, disabled, onChange, onCommit }: { curves?: Partial<Record<CurveChannel, CurvePoint[]>>; disabled: boolean; onChange: (c: Partial<Record<CurveChannel, CurvePoint[]>>) => void; onCommit: (c: Partial<Record<CurveChannel, CurvePoint[]>>) => void }) {
  const [channel, setChannel] = useState<CurveChannel>("all");
  const [dragging, setDragging] = useState<number | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  const points = curves?.[channel] ?? [{ x: 0, y: 0 }, { x: 1, y: 1 }];
  const S = 200;
  const color = { all: "#171717", r: "#e5484d", g: "#30a46c", b: "#3e63dd" }[channel];
  const pos = (e: { clientX: number; clientY: number }): CurvePoint => {
    const r = svg.current!.getBoundingClientRect();
    const clamp = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 1000) / 1000;
    return { x: clamp((e.clientX - r.left) / r.width), y: clamp(1 - (e.clientY - r.top) / r.height) };
  };
  const put = (next: CurvePoint[]) => ({ ...curves, [channel]: next });
  const line = Array.from({ length: 65 }, (_, i) => `${(i / 64) * S},${(1 - curveAt(points, i / 64)) * S}`).join(" ");
  return (
    <div className="stack">
      <div className="row between">
        <span className="name">曲线</span>
        <Seg label="哪条曲线" value={channel} onChange={setChannel} small options={CURVE_CHANNELS.map((c) => ({ value: c, label: CURVE_LABEL[c] }))} />
      </div>
      <svg
        ref={svg}
        viewBox={`0 0 ${S} ${S}`}
        style={{ width: "100%", maxWidth: 260, aspectRatio: "1", background: "var(--surface)", borderRadius: 8, touchAction: "none", opacity: disabled ? 0.5 : 1 }}
        role="img"
        aria-label={`${CURVE_LABEL[channel]}曲线，${points.length} 个点`}
        onPointerDown={(e) => {
          if (disabled) return;
          const p = pos(e);
          // 点在已有的点附近就拖它，不然加一个点。
          const near = points.findIndex((q) => Math.hypot(q.x - p.x, q.y - p.y) < 0.05);
          e.currentTarget.setPointerCapture(e.pointerId);
          if (near >= 0) return setDragging(near);
          if (points.length >= 12) return;
          const next = [...points, p].sort((a, b) => a.x - b.x);
          setDragging(next.indexOf(p));
          onChange(put(next));
        }}
        onPointerMove={(e) => {
          if (dragging === null) return;
          const p = pos(e);
          // 中间的点不能拖过两边的点；两头的点只能上下拖。
          const lo = dragging === 0 ? 0 : points[dragging - 1]!.x + 0.02;
          const hi = dragging === points.length - 1 ? 1 : points[dragging + 1]!.x - 0.02;
          const x = dragging === 0 ? 0 : dragging === points.length - 1 ? 1 : Math.min(hi, Math.max(lo, p.x));
          onChange(put(points.map((q, i) => (i === dragging ? { x, y: p.y } : q))));
        }}
        onPointerUp={() => {
          if (dragging === null) return;
          setDragging(null);
          onCommit(put(points));
        }}
        onDoubleClick={(e) => {
          if (disabled) return;
          const p = pos(e);
          const near = points.findIndex((q, i) => i > 0 && i < points.length - 1 && Math.hypot(q.x - p.x, q.y - p.y) < 0.05);
          if (near >= 0) onCommit(put(points.filter((_, i) => i !== near)));
        }}
      >
        {[0.25, 0.5, 0.75].map((g) => (
          <g key={g} stroke="var(--divider)" strokeWidth="1">
            <line x1={g * S} x2={g * S} y1="0" y2={S} />
            <line y1={g * S} y2={g * S} x1="0" x2={S} />
          </g>
        ))}
        <line x1="0" y1={S} x2={S} y2="0" stroke="var(--divider)" strokeDasharray="4 4" />
        <polyline points={line} fill="none" stroke={color} strokeWidth="2" />
        {points.map((q, i) => (
          <circle key={i} cx={q.x * S} cy={(1 - q.y) * S} r={i === dragging ? 6 : 5} fill="#fff" stroke={color} strokeWidth="2" />
        ))}
      </svg>
      <div className="row">
        <button type="button" className="btn quiet sm" disabled={disabled || points.length <= 2 && points.every((q) => q.x === q.y)} onClick={() => onCommit(put([{ x: 0, y: 0 }, { x: 1, y: 1 }]))}>
          还原{CURVE_LABEL[channel]}曲线
        </button>
      </div>
      <span className="meta">点一下空白处加点，拖点改，双击一个点删掉。往上拖是提亮，往下拖是压暗；红绿蓝三条分别管一个颜色。曲线在色轮和分区明暗之后算。</span>
    </div>
  );
}

/** 示波器：亮度波形和三个通道的分布。从预览这一刻的画面算出来，带上调色的近似。 */
function Scopes({ timeline, time }: { timeline: Timeline; time: number }) {
  const wave = useRef<HTMLCanvasElement>(null);
  const hist = useRef<HTMLCanvasElement>(null);
  const parade = useRef<HTMLCanvasElement>(null);
  const vector = useRef<HTMLCanvasElement>(null);
  const [note, setNote] = useState("");
  const [report, setReport] = useState<ReturnType<typeof analyzeFrame> | null>(null);
  const action = useAction();
  const top = visibleAt(timeline, time).filter((c) => c.kind !== "text").at(-1);
  const visible = visibleAt(timeline, time);
  const signature = `${time.toFixed(2)}|${JSON.stringify(timeline.grade ?? null)}|${visible.map((c) => `${c.id}${JSON.stringify(c.color ?? null)}`).join()}`;

  useEffect(() => {
    let cancelled = false;
    // 等画面元素跳到这一刻再取样。
    const timer = setTimeout(() => {
      if (cancelled) return;
      const W = 256;
      const H = 144;
      const frame = document.createElement("canvas");
      frame.width = W;
      frame.height = H;
      const ctx = frame.getContext("2d", { willReadFrequently: true })!;
      // 底下留成透明的：画面没盖到的黑边不算进自动分析（示波器里它们还是按黑色画）。
      for (const clip of visible) {
        const el = document.querySelector<HTMLVideoElement | HTMLImageElement>(clip.kind === "video" ? `.preview video[data-clip="${clip.id}"]` : `.preview img[data-still="${clip.id}"]`);
        if (!el) continue;
        const [w, h] = el instanceof HTMLVideoElement ? [el.videoWidth, el.videoHeight] : [el.naturalWidth, el.naturalHeight];
        if (!w || !h) continue;
        const scale = Math.min(W / w, H / h);
        const layer = document.createElement("canvas");
        layer.width = W;
        layer.height = H;
        const lctx = layer.getContext("2d", { willReadFrequently: true })!;
        lctx.drawImage(el, (W - w * scale) / 2, (H - h * scale) / 2, w * scale, h * scale);
        if (isGraded(clip.color)) applyMatrix(lctx, W, H, gradeMatrix(clip.color), gradeTables(clip.color));
        ctx.drawImage(layer, 0, 0);
      }
      if (isGraded(timeline.grade)) applyMatrix(ctx, W, H, gradeMatrix(timeline.grade), gradeTables(timeline.grade));
      let data: Uint8ClampedArray;
      try {
        data = ctx.getImageData(0, 0, W, H).data;
      } catch {
        return setNote("读不到这一刻的画面。");
      }
      setNote(visible.length ? "" : "这一刻没有画面。");
      drawWave(wave.current, data, W, H);
      drawHist(hist.current, data);
      drawParade(parade.current, data, W, H);
      drawVector(vector.current, data);
      setReport(visible.length ? analyzeFrame(data, W, H) : null);
    }, 120);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [signature]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <section className="card" aria-label="示波器">
      <div className="row between">
        <span className="name">示波器</span>
        <span className="meta">{note || "亮度波形（横向对应画面从左到右，越高越亮）、红绿蓝各自的波形（三个并排，看偏色）、三个通道的分布（直方图）、矢量示波器（离圆心越远越饱和，斜线是肤色线）。调整层的效果没有算进来。"}</span>
      </div>
      <div className="scopes">
        <canvas ref={wave} width={256} height={128} aria-label="亮度波形" />
        <canvas ref={parade} width={384} height={128} aria-label="红绿蓝分量波形" />
        <canvas ref={hist} width={256} height={128} aria-label="红绿蓝分布" />
        <canvas ref={vector} className="vector" width={128} height={128} aria-label="矢量示波器" />
      </div>
      {report && (
        <div className="analysis" aria-label="自动分析">
          <span className="meta">看了一眼这一刻：</span>
          {report.notes.map((n) => (
            <span key={n} className="tag">
              {n}
            </span>
          ))}
          {top && Object.keys(report.fix).length > 0 && !timeline.tracks.find((t) => t.id === top.trackId)?.locked && (
            <button
              type="button"
              className="btn sm"
              disabled={action.busy}
              title="把建议的改动加在这个片段现在的调色上"
              onClick={() =>
                void action.run(() => {
                  const now: Grade = { ...NO_GRADE, ...top.color };
                  const next = { ...now } as Grade & Record<string, number>;
                  for (const [k, v] of Object.entries(report.fix)) next[k] = Math.max(-1, Math.min(1, ((now as unknown as Record<string, number>)[k] ?? 0) + (v as number)));
                  return call("POST", `/api/timelines/${timeline.id}/ops`, { ops: [{ type: "update_clip", id: top.id, color: next }] });
                })
              }
            >
              照建议调“{top.name}”
            </button>
          )}
          <ErrorNote error={action.error} />
        </div>
      )}
    </section>
  );
}

/** 矢量示波器：每个像素按它的色相和饱和度点在圆里，离圆心越远越饱和。斜线是肤色线，人的皮肤应该落在它附近。 */
function drawVector(canvas: HTMLCanvasElement | null, data: Uint8ClampedArray) {
  const ctx = canvas?.getContext("2d");
  if (!canvas || !ctx) return;
  const size = canvas.width;
  const c = size / 2;
  ctx.fillStyle = "#0a0a0a";
  ctx.fillRect(0, 0, size, size);
  ctx.strokeStyle = "rgba(255,255,255,0.18)";
  ctx.beginPath();
  ctx.arc(c, c, c - 2, 0, Math.PI * 2);
  ctx.moveTo(c, 2);
  ctx.lineTo(c, size - 2);
  ctx.moveTo(2, c);
  ctx.lineTo(size - 2, c);
  ctx.stroke();
  // 肤色线：从圆心往左上 123°。
  ctx.strokeStyle = "rgba(255,200,150,0.55)";
  ctx.beginPath();
  ctx.moveTo(c, c);
  ctx.lineTo(c + Math.cos((123 * Math.PI) / 180) * (c - 4), c - Math.sin((123 * Math.PI) / 180) * (c - 4));
  ctx.stroke();
  // 六个标准色块的位置（75% 彩条）。
  const uv = (r: number, g: number, b: number) => [-0.169 * r - 0.331 * g + 0.5 * b, 0.5 * r - 0.419 * g - 0.081 * b] as const;
  const scale = (c - 4) / 128;
  ctx.font = "9px sans-serif";
  ctx.fillStyle = "rgba(255,255,255,0.45)";
  const marks: Array<[string, number, number, number]> = [["红", 191, 0, 0], ["黄", 191, 191, 0], ["绿", 0, 191, 0], ["青", 0, 191, 191], ["蓝", 0, 0, 191], ["品", 191, 0, 191]];
  for (const [label, r, g, b] of marks) {
    const [u, v] = uv(r, g, b);
    ctx.fillText(label, c + u * scale - 4, c - v * scale + 3);
  }
  ctx.globalCompositeOperation = "lighter";
  ctx.fillStyle = "rgba(120,220,140,0.12)";
  for (let i = 0; i < data.length; i += 8) {
    const [u, v] = uv(data[i]!, data[i + 1]!, data[i + 2]!);
    ctx.fillRect(c + u * scale, c - v * scale, 1.5, 1.5);
  }
  ctx.globalCompositeOperation = "source-over";
}

/** 分量图：红、绿、蓝各画一张波形，并排放。哪个通道整体偏高，画面就偏那个颜色。 */
function drawParade(canvas: HTMLCanvasElement | null, data: Uint8ClampedArray, w: number, h: number) {
  const ctx = canvas?.getContext("2d");
  if (!canvas || !ctx) return;
  ctx.fillStyle = "#0a0a0a";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "rgba(255,255,255,0.14)";
  for (const level of [0.1, 0.5, 0.9]) ctx.fillRect(0, Math.round((1 - level) * (canvas.height - 1)), canvas.width, 1);
  const third = canvas.width / 3;
  const colors = ["rgba(255,90,90,0.25)", "rgba(90,255,120,0.25)", "rgba(110,150,255,0.3)"];
  for (let ch = 0; ch < 3; ch += 1) {
    ctx.fillStyle = colors[ch]!;
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const v = data[(y * w + x) * 4 + ch]! / 255;
        ctx.fillRect(Math.floor(ch * third + (x / w) * (third - 4)), Math.round((1 - v) * (canvas.height - 1)), 1, 1);
      }
    }
  }
}

/** 查找表，点之间直线过渡。 */
function lookup(table: number[], v: number): number {
  const p = Math.min(0.99999, Math.max(0, v)) * (table.length - 1);
  const i = Math.floor(p);
  return table[i]! + (table[i + 1]! - table[i]!) * (p - i);
}

function applyMatrix(ctx: CanvasRenderingContext2D, w: number, h: number, m: number[], tables: { r: number[]; g: number[]; b: number[] } | null = null) {
  const tone = tables ? [tables.r, tables.g, tables.b] : null;
  const image = ctx.getImageData(0, 0, w, h);
  const d = image.data;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] === 0) continue;
    const r = d[i]! / 255;
    const g = d[i + 1]! / 255;
    const b = d[i + 2]! / 255;
    const out = [m[0]! * r + m[1]! * g + m[2]! * b + m[4]!, m[5]! * r + m[6]! * g + m[7]! * b + m[9]!, m[10]! * r + m[11]! * g + m[12]! * b + m[14]!];
    for (let ch = 0; ch < 3; ch += 1) d[i + ch] = (tone ? lookup(tone[ch]!, out[ch]!) : out[ch]!) * 255;
  }
  ctx.putImageData(image, 0, 0);
}

function drawWave(canvas: HTMLCanvasElement | null, data: Uint8ClampedArray, w: number, h: number) {
  const ctx = canvas?.getContext("2d");
  if (!canvas || !ctx) return;
  ctx.fillStyle = "#0a0a0a";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  // 10% 和 90% 两条参考线：压在线外的就是死黑和过曝。
  ctx.fillStyle = "rgba(255,255,255,0.14)";
  for (const level of [0.1, 0.5, 0.9]) ctx.fillRect(0, Math.round((1 - level) * (canvas.height - 1)), canvas.width, 1);
  ctx.fillStyle = "rgba(255,255,255,0.22)";
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = (y * w + x) * 4;
      const luma = (0.299 * data[i]! + 0.587 * data[i + 1]! + 0.114 * data[i + 2]!) / 255;
      ctx.fillRect(Math.floor((x / w) * canvas.width), Math.round((1 - luma) * (canvas.height - 1)), 1, 1);
    }
  }
}

function drawHist(canvas: HTMLCanvasElement | null, data: Uint8ClampedArray) {
  const ctx = canvas?.getContext("2d");
  if (!canvas || !ctx) return;
  ctx.globalCompositeOperation = "source-over";
  ctx.fillStyle = "#0a0a0a";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const bins = [new Uint32Array(64), new Uint32Array(64), new Uint32Array(64)];
  for (let i = 0; i < data.length; i += 4) for (let c = 0; c < 3; c += 1) bins[c]![data[i + c]! >> 2]! += 1;
  // 最两头的格子常常被黑边占满，定高度时不算它们。
  const peak = Math.max(1, ...bins.flatMap((b) => [...b.slice(1, 63)]));
  ctx.globalCompositeOperation = "lighter";
  ["#e0563f", "#4fbf7a", "#4a8fe0"].forEach((color, c) => {
    ctx.fillStyle = color;
    bins[c]!.forEach((count, i) => {
      const height = Math.min(canvas.height, (count / peak) * canvas.height);
      ctx.fillRect(i * 4, canvas.height - height, 4, height);
    });
  });
  ctx.globalCompositeOperation = "source-over";
}

/* ───────────────────────── 混音 ───────────────────────── */

export function MixerPage() {
  return (
    <Stage title="混音" lead="每条轨一个推子和一条效果链，整条片子拉到统一的响度。" below={(ctx) => <Strips timeline={ctx.timeline} />}>
      {(ctx) => <MasterPanel {...ctx} />}
    </Stage>
  );
}

/** 有声音的轨：声音轨，和上面有带声音视频的画面轨。 */
function soundTracks(timeline: Timeline): Track[] {
  return timeline.tracks.filter((t) => t.kind === "audio" || timeline.clips.some((c) => c.trackId === t.id && c.kind === "video" && c.hasAudio));
}

function Strips({ timeline }: { timeline: Timeline }) {
  const tracks = soundTracks(timeline);
  const action = useAction();
  return (
    <section className="card" aria-label="每条轨">
      <div className="row between">
        <span className="name">每条轨</span>
        <span className="meta">每条轨的效果链可以拖动换顺序；音量、限幅、让路、编组总在后面。</span>
      </div>
      <div className="strips">
        {tracks.map((track) => (
          <Strip key={track.id} timeline={timeline} track={track} />
        ))}
      </div>
      <div className="row between" style={{ marginTop: 6 }}>
        <span className="name">编组</span>
        <button type="button" className="btn sm" disabled={action.busy || (timeline.buses ?? []).length >= 8} onClick={() => void action.run(() => call("POST", `/api/timelines/${timeline.id}/ops`, { ops: [{ type: "add_bus", name: `编组 ${(timeline.buses ?? []).length + 1}` }] }))}>
          <Sticker name="plus" size={18} />
          加一个编组
        </button>
      </div>
      {(timeline.buses ?? []).length === 0 ? (
        <span className="meta">编组是把几条轨先混在一起，再一起过一遍效果和音量。比如两条人声轨编成一组，一起压缩、一起限幅。加了编组后，在上面每条轨的“送到”里选它。</span>
      ) : (
        <div className="strips">
          {(timeline.buses ?? []).map((bus) => (
            <BusStrip key={bus.id} timeline={timeline} bus={bus} />
          ))}
        </div>
      )}
      <ErrorNote error={action.error} />
    </section>
  );
}

function Strip({ timeline, track }: { timeline: Timeline; track: Track }) {
  const action = useAction();
  const fx: TrackFx = { ...NO_FX, ...track.fx };
  const [volume, setVolume] = useState(track.volume ?? 1);
  useEffect(() => setVolume(track.volume ?? 1), [track.volume]);
  const update = (patch: Record<string, unknown>) => action.run(() => call("POST", `/api/timelines/${timeline.id}/ops`, { ops: [{ type: "update_track", id: track.id, ...patch }] }));
  const count = timeline.clips.filter((c) => c.trackId === track.id && (c.kind === "audio" || (c.kind === "video" && c.hasAudio))).length;
  const db = volume <= 0 ? "静音" : `${20 * Math.log10(volume) >= 0 ? "+" : ""}${(20 * Math.log10(volume)).toFixed(1)} dB`;
  return (
    <article className={`strip${track.off ? " off" : ""}`}>
      <div className="row between">
        <span className="name">{track.name}</span>
        <button type="button" className={`mini${track.off ? " on" : ""}`} title={track.off ? "这条轨停用了，点一下恢复" : "停用这条轨"} aria-pressed={!!track.off} aria-label={`停用轨道 ${track.name}`} onClick={() => void update({ off: !track.off })}>
          <Sticker name="power" size={22} off={!!track.off} />
        </button>
      </div>
      <span className="meta">
        {track.kind === "video" ? "画面轨里的原声" : "声音轨"}，{count} 段
      </span>
      <label className="pill" style={{ alignSelf: "flex-start" }}>
        一键人声
        <select value="" onChange={(e) => {
          const preset = VOICE_PRESETS.find((p) => p.id === e.target.value);
          // 换成这一套效果；让路和效果链的顺序留着。
          if (preset) void update({ fx: { ...preset.fx, ...(fx.duck ? { duck: true } : {}), ...(fx.order ? { order: fx.order } : {}) } });
        }}>
          <option value="">选一套…</option>
          {VOICE_PRESETS.map((p) => (
            <option key={p.id} value={p.id} title={p.hint}>
              {p.label}
            </option>
          ))}
        </select>
      </label>
      <label className="slider">
        <span>音量</span>
        <input type="range" min={0} max={2} step={0.01} value={volume} onChange={(e) => setVolume(Number(e.target.value))} onPointerUp={() => volume !== (track.volume ?? 1) && void update({ volume })} onKeyUp={() => volume !== (track.volume ?? 1) && void update({ volume })} onDoubleClick={() => void update({ volume: 1 })} />
        <Num>{db}</Num>
      </label>
      <div className="row">
        <label className="pill">
          切低频
          <select value={fx.highpass} onChange={(e) => void update({ fx: { ...fx, highpass: Number(e.target.value) } })}>
            <option value={0}>不切</option>
            <option value={80}>80 Hz 以下</option>
            <option value={120}>120 Hz 以下</option>
            <option value={200}>200 Hz 以下</option>
          </select>
        </label>
        <label className="pill">
          降噪
          <select value={fx.denoise} onChange={(e) => void update({ fx: { ...fx, denoise: Number(e.target.value) } })}>
            <option value={0}>关</option>
            <option value={1}>轻</option>
            <option value={2}>中</option>
            <option value={3}>强</option>
          </select>
        </label>
      </div>
      <div className="row">
        <button type="button" className={`pill${fx.compress ? " on" : ""}`} aria-pressed={fx.compress} title="把忽大忽小的人声压平" onClick={() => void update({ fx: { ...fx, compress: !fx.compress } })}>
          压缩
        </button>
        <button type="button" className={`pill${fx.limit ? " on" : ""}`} aria-pressed={!!fx.limit} title="这条轨的峰值不超过 −1 分贝，防止爆音" onClick={() => void update({ fx: { ...fx, limit: !fx.limit } })}>
          限幅
        </button>
        <button type="button" className={`pill${fx.duck ? " on" : ""}`} aria-pressed={!!fx.duck} title="别的轨有声音时自动压低这条轨，常用在音乐上" onClick={() => void update({ fx: { ...fx, duck: !fx.duck } })}>
          给别的轨让路
        </button>
      </div>
      <EqRow fx={fx} onChange={(eq) => void update({ fx: { ...fx, eq } })} />
      <div className="row">
        <label className="pill">
          混响
          <select value={fx.reverb ?? 0} onChange={(e) => void update({ fx: { ...fx, reverb: Number(e.target.value) } })}>
            {REVERB_LABEL.map((label, i) => (
              <option key={label} value={i}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="pill">
          切高频
          <select value={fx.lowpass ?? 0} onChange={(e) => void update({ fx: { ...fx, lowpass: Number(e.target.value) } })}>
            <option value={0}>不切</option>
            <option value={3400}>3400 Hz 以上</option>
            <option value={8000}>8000 Hz 以上</option>
            <option value={12000}>12000 Hz 以上</option>
          </select>
        </label>
      </div>
      <FxChain fx={fx} onChange={(order) => void update({ fx: { ...fx, order } })} />
      {(timeline.buses ?? []).length > 0 && (
        <label className="pill" style={{ alignSelf: "flex-start" }}>
          送到
          <select value={track.bus ?? ""} onChange={(e) => void update({ bus: e.target.value || null })}>
            <option value="">总输出</option>
            {(timeline.buses ?? []).map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <ErrorNote error={action.error} />
    </article>
  );
}

/** 效果链：每一步一个格子，拖动或者用上下箭头换顺序。没打开的那几步也列出来（灰的），顺序照样记着。 */
function FxChain({ fx, onChange }: { fx: TrackFx; onChange: (order: FxStep[]) => void }) {
  const order = fxOrder(fx);
  const [dragging, setDragging] = useState<FxStep | null>(null);
  const [over, setOver] = useState<FxStep | null>(null);
  const on = (step: FxStep) => (step === "highpass" ? !!fx.highpass : step === "lowpass" ? !!fx.lowpass : step === "denoise" ? !!fx.denoise : step === "compress" ? fx.compress : step === "eq" ? !!(fx.eq && (fx.eq.low || fx.eq.mid || fx.eq.high)) : !!fx.reverb);
  const move = (step: FxStep, to: number) => {
    const rest = order.filter((s) => s !== step);
    rest.splice(Math.max(0, Math.min(rest.length, to)), 0, step);
    onChange(rest);
  };
  return (
    <details>
      <summary>效果链顺序</summary>
      <div className="fx-chain" aria-label="效果链，可以拖动顺序">
        {order.map((step, i) => (
          <div
            key={step}
            className={`fx-step${on(step) ? "" : " off"}${over === step ? " over" : ""}`}
            draggable
            onDragStart={() => setDragging(step)}
            onDragOver={(e) => (e.preventDefault(), setOver(step))}
            onDragLeave={() => setOver(null)}
            onDrop={(e) => {
              e.preventDefault();
              if (dragging && dragging !== step) move(dragging, order.indexOf(step));
              setDragging(null);
              setOver(null);
            }}
          >
            <span aria-hidden="true">⋮⋮</span>
            <span style={{ flex: 1 }}>
              {i + 1}. {FX_LABEL[step]}
              {!on(step) && "（没开）"}
            </span>
            <button type="button" className="mini" aria-label={`把${FX_LABEL[step]}往前挪`} disabled={i === 0} onClick={() => move(step, i - 1)}>
              ↑
            </button>
            <button type="button" className="mini" aria-label={`把${FX_LABEL[step]}往后挪`} disabled={i === order.length - 1} onClick={() => move(step, i + 1)}>
              ↓
            </button>
          </div>
        ))}
        <span className="meta">声音从上往下一步步过。比如先降噪再压缩，压缩不会把底噪一起推响。</span>
      </div>
    </details>
  );
}

const EQ_BANDS: Array<{ key: "low" | "mid" | "high"; label: string }> = [
  { key: "low", label: "低频" },
  { key: "mid", label: "中频" },
  { key: "high", label: "高频" },
];

/** 三段均衡。每段加减多少分贝，0 是不动。 */
function EqRow({ fx, onChange }: { fx: TrackFx; onChange: (eq: { low: number; mid: number; high: number }) => void }) {
  const eq = { low: 0, mid: 0, high: 0, ...fx.eq };
  return (
    <div className="row">
      {EQ_BANDS.map((band) => (
        <label key={band.key} className="pill">
          {band.label}
          <select value={eq[band.key]} onChange={(e) => onChange({ ...eq, [band.key]: Number(e.target.value) })}>
            {[...new Set([-12, -9, -6, -3, 0, 3, 6, 9, 12, eq[band.key]])].sort((a, b) => a - b).map((v) => (
              <option key={v} value={v}>
                {v > 0 ? `+${v}` : v} dB
              </option>
            ))}
          </select>
        </label>
      ))}
    </div>
  );
}

function BusStrip({ timeline, bus }: { timeline: Timeline; bus: Bus }) {
  const action = useAction();
  const fx: TrackFx = { ...NO_FX, ...bus.fx };
  const [volume, setVolume] = useState(bus.volume);
  const [name, setName] = useState(bus.name);
  useEffect(() => setVolume(bus.volume), [bus.volume]);
  useEffect(() => setName(bus.name), [bus.name]);
  const run = (op: Record<string, unknown>) => action.run(() => call("POST", `/api/timelines/${timeline.id}/ops`, { ops: [op] }));
  const update = (patch: Record<string, unknown>) => run({ type: "update_bus", id: bus.id, ...patch });
  const members = timeline.tracks.filter((t) => t.bus === bus.id);
  const db = volume <= 0 ? "静音" : `${20 * Math.log10(volume) >= 0 ? "+" : ""}${(20 * Math.log10(volume)).toFixed(1)} dB`;
  return (
    <article className="strip">
      <div className="row between" style={{ flexWrap: "nowrap" }}>
        <input className="input sm" style={{ flex: 1, minWidth: 0 }} aria-label="编组的名字" value={name} onChange={(e) => setName(e.target.value)} onBlur={() => name.trim() && name !== bus.name && void update({ name })} onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />
        <button type="button" className="mini" title="删掉这个编组，送到它的轨改回直接输出" aria-label={`删掉编组 ${bus.name}`} onClick={() => void run({ type: "remove_bus", id: bus.id })}>
          <Sticker name="trash" size={22} />
        </button>
      </div>
      <span className="meta">{members.length ? `里面有：${members.map((t) => t.name).join("、")}` : "还没有轨送到这里。在上面那条轨的“送到”里选它。"}</span>
      <label className="slider">
        <span>音量</span>
        <input type="range" min={0} max={2} step={0.01} value={volume} onChange={(e) => setVolume(Number(e.target.value))} onPointerUp={() => volume !== bus.volume && void update({ volume })} onKeyUp={() => volume !== bus.volume && void update({ volume })} />
        <Num>{db}</Num>
      </label>
      <div className="row">
        <button type="button" className={`pill${fx.compress ? " on" : ""}`} aria-pressed={fx.compress} onClick={() => void update({ fx: { ...fx, compress: !fx.compress } })}>
          压缩
        </button>
        <button type="button" className={`pill${fx.limit ? " on" : ""}`} aria-pressed={!!fx.limit} onClick={() => void update({ fx: { ...fx, limit: !fx.limit } })}>
          限幅
        </button>
      </div>
      <EqRow fx={fx} onChange={(eq) => void update({ fx: { ...fx, eq } })} />
      <ErrorNote error={action.error} />
    </article>
  );
}

function MasterPanel({ timeline, state }: { timeline: Timeline; state: AppState; play: Playback }) {
  const action = useAction();
  const last = state.exports.find((e) => e.timelineId === timeline.id && e.status === "succeeded" && typeof e.check?.loudness === "number");
  const running = state.exports.find((e) => e.timelineId === timeline.id && e.status === "running");
  const target = timeline.loudness ?? null;
  return (
    <div className="stack" style={{ gap: 12 }}>
      <span className="name">整条片子的响度</span>
      <div className="row">
        <button type="button" className={`pill${target === null ? " on" : ""}`} aria-pressed={target === null} onClick={() => void action.run(() => call("POST", `/api/timelines/${timeline.id}/ops`, { ops: [{ type: "set_master", loudness: null }] }))}>
          不处理
        </button>
        {LOUDNESS_TARGETS.map((t) => (
          <button key={t.value} type="button" className={`pill${target === t.value ? " on" : ""}`} aria-pressed={target === t.value} onClick={() => void action.run(() => call("POST", `/api/timelines/${timeline.id}/ops`, { ops: [{ type: "set_master", loudness: t.value }] }))}>
            {t.label}
          </button>
        ))}
      </div>
      <span className="meta">单位是 LUFS。导出时先把声音混一遍量出现在多响，再整体加减到目标，后面挂一个限幅器防止爆音。整体加减不改变声音原来的起伏。</span>
      <ErrorNote error={action.error} />

      <div className="hr" />
      <span className="name">实测</span>
      {last ? (
        <div className="measure">
          <div>
            <Num className="big">{last.check!.loudness!.toFixed(1)}</Num>
            <span className="meta">LUFS（整体响度）</span>
          </div>
          <div>
            <Num className="big">{(last.check!.peak ?? 0).toFixed(1)}</Num>
            <span className="meta">dBFS（峰值）</span>
          </div>
        </div>
      ) : (
        <p className="muted">还没有量过。导出一次，导出完会实测整体响度和峰值。</p>
      )}
      {last && <span className="meta">这是上一次导出的文件量出来的{target !== null && Math.abs(last.check!.loudness! - target) <= 1 ? "，和目标对得上" : ""}。改了混音要重新导出才会更新。</span>}
      {!state.ffmpeg.available && <div className="notice warn">这台电脑上没有找到 ffmpeg，导不出来，也量不了响度。</div>}
      <button type="button" className="btn primary" disabled={!state.ffmpeg.available || !!running || action.busy || timeline.clips.length === 0} onClick={() => void action.run(() => call("POST", `/api/timelines/${timeline.id}/export`, { short: 720 }))}>
        {running ? `导出中 ${running.progress}%` : "导出一版听听（720p）"}
      </button>
      {last?.url && <audio src={last.url} controls preload="metadata" style={{ width: "100%" }} aria-label="上一次导出的声音" />}
      <div className="hr" />
      <Normalize timeline={timeline} state={state} />
      <div className="notice">预览里只听得到每条轨的音量。切低频、降噪、压缩、混响、让路和响度都是导出时才处理的，要听效果得导出一版。</div>
    </div>
  );
}

/** 把选中的片段各自拉平到标准响度：量每一段有多响，改它的音量，让几段话（几个人、几次录音）一样响。 */
function Normalize({ timeline, state }: { timeline: Timeline; state: AppState }) {
  const sounds = timeline.clips.filter((c) => (c.kind === "audio" || (c.kind === "video" && c.hasAudio)) && c.sourceDuration);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [target, setTarget] = useState(-16);
  const [results, setResults] = useState<Array<{ clipId: string; name: string; measured: number | null; volume?: number }> | null>(null);
  const action = useAction();
  if (!sounds.length) return null;
  return (
    <div className="stack" style={{ gap: 6 }}>
      <span className="name">把选中的片段拉平到标准</span>
      <span className="meta">量每个片段用到的那段声音有多响，改它的音量，让几段话一样响。轨道音量、效果链和上面的整体响度照样在后面起作用。</span>
      <div className="row">
        <button type="button" className="btn quiet sm" onClick={() => setPicked(new Set(sounds.map((c) => c.id)))}>
          全选
        </button>
        <button type="button" className="btn quiet sm" onClick={() => setPicked(new Set())}>
          都不选
        </button>
      </div>
      <div className="stack" style={{ gap: 2, maxHeight: 180, overflowY: "auto" }}>
        {sounds.map((c) => {
          const r = results?.find((x) => x.clipId === c.id);
          return (
            <label key={c.id} className="row" style={{ gap: 6 }}>
              <input type="checkbox" checked={picked.has(c.id)} onChange={(e) => setPicked((set) => (e.target.checked ? new Set([...set, c.id]) : new Set([...set].filter((x) => x !== c.id))))} />
              <span>{c.name}</span>
              <span className="meta">
                {fmt(c.start)} · {timeline.tracks.find((t) => t.id === c.trackId)?.name}
                {r && (r.measured === null ? " · 太安静，没动" : ` · 原来 ${r.measured} LUFS，音量 ×${r.volume}`)}
              </span>
            </label>
          );
        })}
      </div>
      <div className="row">
        <label className="pill">
          拉到
          <select value={target} onChange={(e) => setTarget(Number(e.target.value))}>
            {[-14, -16, -18, -20, -23].map((v) => (
              <option key={v} value={v}>
                {v} LUFS
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="btn sm" disabled={!picked.size || action.busy || !state.ffmpeg.available} onClick={() => void action.run(async () => setResults((await call<{ results: Array<{ clipId: string; name: string; measured: number | null; volume?: number }> }>("POST", `/api/timelines/${timeline.id}/normalize`, { clipIds: [...picked], target })).results))}>
          {action.busy ? "正在量…" : `把选中的 ${picked.size} 段拉平`}
        </button>
      </div>
      <ErrorNote error={action.error} />
    </div>
  );
}
