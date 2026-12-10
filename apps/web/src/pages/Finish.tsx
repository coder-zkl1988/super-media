import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";
import {
  GRADE_KEYS,
  GRADE_LABEL,
  LOOKS,
  LOUDNESS_TARGETS,
  NO_FX,
  NO_GRADE,
  findFillers,
  findPauses,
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
  type Timeline,
  type Track,
  type TrackFx,
  type Word,
} from "@super-media/core";
import { call, upload, useAction, type AppState } from "../api";
import { ErrorNote, Num, Seg, Sticker } from "../ui";
import { Preview, fmt, gradeMatrix, renderText, usePlayback, useTimelinePick } from "./Edit";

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
      if (lines.length > 200) throw new Error("字幕超过 200 行了。先把片子切短一点再加。");
      const trackId = `v-sub-${Math.random().toString(36).slice(2, 8)}`;
      const ops: unknown[] = [{ type: "add_track", kind: "video", id: trackId, name: "字幕" }];
      for (const [i, line] of lines.entries()) {
        const text = { content: line.text, size: 48, color: "#ffffff", position: "bottom" as const };
        const saved = await upload(await renderText(text, timeline.width, timeline.height));
        // 一行字幕最晚显示到下一行开始，免得两行叠在一起。
        const end = Math.min(line.end, lines[i + 1]?.start ?? Infinity);
        ops.push({ type: "add_clip", kind: "text", src: saved.url, trackId, start: line.start, duration: Math.max(0.2, Math.round((end - line.start) * 1000) / 1000), name: line.text.slice(0, 12), text });
      }
      await call("POST", `/api/timelines/${timeline.id}/ops`, { ops });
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
          <div className="words" aria-label="识别出的文字">
            {words.length === 0 && <span className="muted">时间线上用到的这段素材里没有识别出话。</span>}
            {words.map((word, i) => {
              const before = words[i - 1];
              const joined = before && before.piece !== word.piece;
              const gap = before && !joined ? word.start - before.end : 0;
              const here = sourceTime(word.piece);
              return (
                <span key={`${word.start}-${i}`}>
                  {joined && <span className="pause" title="这里剪过一刀">｜</span>}
                  {gap >= minPause && <span className="pause" title={`停了 ${gap.toFixed(1)} 秒`}>{`· ${gap.toFixed(1)}s ·`}</span>}
                  <button type="button" className={`word${picked.has(i) ? " cut" : ""}${fillers.has(word) ? " filler" : ""}${here >= word.start && here < word.end ? " now" : ""}`} aria-pressed={picked.has(i)} onClick={(e) => toggle(i, e.shiftKey)}>
                    {word.text}
                  </button>
                </span>
              );
            })}
          </div>

          <div className="hr" />
          <div className="stack">
            <span className="name">字幕</span>
            <span className="meta">
              按停顿和标点断成 <Num>{lines.length}</Num> 行。加到时间线上是一条新的“字幕”轨，每行是一个文字片段，可以单独改。
            </span>
            <div className="row">
              <button type="button" className="btn sm" disabled={lines.length === 0 || action.busy} onClick={() => void addSubtitles()}>
                {action.busy ? "正在处理…" : "加到时间线"}
              </button>
              <button type="button" className="btn sm" disabled={lines.length === 0} onClick={downloadSrt}>
                下载 SRT 文件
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
  const [scope, setScope] = useState<"clip" | "all">("clip");
  const action = useAction();
  const target = scope === "clip" ? top : undefined;
  const saved: Grade = scope === "all" ? { ...NO_GRADE, ...timeline.grade } : { ...NO_GRADE, ...top?.color };
  // 拖动的时候先只改本地的值，松手才存，免得每动一下都算一步撤销。
  const [draft, setDraft] = useState<Grade>(saved);
  const key = `${scope}:${target?.id}:${JSON.stringify(saved)}`;
  useEffect(() => setDraft(saved), [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = (grade: Grade) => {
    setDraft(grade);
    return action.run(() => call("POST", `/api/timelines/${timeline.id}/ops`, { ops: [scope === "all" ? { type: "set_master", grade } : { type: "update_clip", id: target!.id, color: grade }] }));
  };
  const disabled = scope === "clip" && !target;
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
          { value: "all", label: "整条片子" },
        ]}
      />
      {scope === "clip" && <span className="meta">{target ? `正在调：${target.name}（播放头这一刻最上面的画面）` : "播放头这一刻没有画面。把播放头拖到一个片段上。"}</span>}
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
        {GRADE_KEYS.map((k) => (
          <label key={k} className="slider">
            <span>{GRADE_LABEL[k]}</span>
            <input
              type="range"
              min={-1}
              max={1}
              step={0.01}
              value={draft[k]}
              disabled={disabled || !!locked}
              onChange={(e) => setDraft({ ...draft, [k]: Number(e.target.value) })}
              onPointerUp={() => draft[k] !== saved[k] && void save(draft)}
              onKeyUp={() => draft[k] !== saved[k] && void save(draft)}
              onDoubleClick={() => void save({ ...draft, [k]: 0 })}
            />
            <Num>{draft[k] > 0 ? `+${draft[k].toFixed(2)}` : draft[k].toFixed(2)}</Num>
          </label>
        ))}
        <span className="meta">双击一个滑块归零。</span>
      </div>
      <ErrorNote error={action.error} />
      <div className="notice">预览和下面的示波器是近似的：浏览器里用颜色矩阵模拟，导出时用 ffmpeg 的滤镜算，方向和大致的量一样，细节以导出的文件为准。</div>
    </div>
  );
}

/** 示波器：亮度波形和三个通道的分布。从预览这一刻的画面算出来，带上调色的近似。 */
function Scopes({ timeline, time }: { timeline: Timeline; time: number }) {
  const wave = useRef<HTMLCanvasElement>(null);
  const hist = useRef<HTMLCanvasElement>(null);
  const [note, setNote] = useState("");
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
      ctx.fillStyle = "#000";
      ctx.fillRect(0, 0, W, H);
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
        if (isGraded(clip.color)) applyMatrix(lctx, W, H, gradeMatrix(clip.color));
        ctx.drawImage(layer, 0, 0);
      }
      if (isGraded(timeline.grade)) applyMatrix(ctx, W, H, gradeMatrix(timeline.grade));
      let data: Uint8ClampedArray;
      try {
        data = ctx.getImageData(0, 0, W, H).data;
      } catch {
        return setNote("读不到这一刻的画面。");
      }
      setNote(visible.length ? "" : "这一刻没有画面。");
      drawWave(wave.current, data, W, H);
      drawHist(hist.current, data);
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
        <span className="meta">{note || "左：亮度波形（横向对应画面从左到右，越高越亮）。右：红绿蓝三个通道的分布。"}</span>
      </div>
      <div className="scopes">
        <canvas ref={wave} width={256} height={128} aria-label="亮度波形" />
        <canvas ref={hist} width={256} height={128} aria-label="红绿蓝分布" />
      </div>
    </section>
  );
}

function applyMatrix(ctx: CanvasRenderingContext2D, w: number, h: number, m: number[]) {
  const image = ctx.getImageData(0, 0, w, h);
  const d = image.data;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] === 0) continue;
    const r = d[i]! / 255;
    const g = d[i + 1]! / 255;
    const b = d[i + 2]! / 255;
    d[i] = (m[0]! * r + m[1]! * g + m[2]! * b + m[4]!) * 255;
    d[i + 1] = (m[5]! * r + m[6]! * g + m[7]! * b + m[9]!) * 255;
    d[i + 2] = (m[10]! * r + m[11]! * g + m[12]! * b + m[14]!) * 255;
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
  return (
    <section className="card" aria-label="每条轨">
      <div className="row between">
        <span className="name">每条轨</span>
        <span className="meta">处理顺序：切低频 → 降噪 → 压缩 → 音量 → 让路。</span>
      </div>
      <div className="strips">
        {tracks.map((track) => (
          <Strip key={track.id} timeline={timeline} track={track} />
        ))}
      </div>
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
        <button type="button" className={`pill${fx.duck ? " on" : ""}`} aria-pressed={!!fx.duck} title="别的轨有声音时自动压低这条轨，常用在音乐上" onClick={() => void update({ fx: { ...fx, duck: !fx.duck } })}>
          给别的轨让路
        </button>
      </div>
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
      <div className="notice">预览里只听得到每条轨的音量。切低频、降噪、压缩、让路和响度都是导出时才处理的，要听效果得导出一版。</div>
    </div>
  );
}
