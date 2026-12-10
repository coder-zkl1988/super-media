import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type PointerEvent as ReactPointerEvent } from "react";
import { Link } from "react-router";
import { BLEND_MODES, EASES, GRADE_KEYS, GRADE_LABEL, KEY_LABEL, KEY_PROPS, NO_GRADE, RAMP_PRESETS, TONE_KEYS, TRANSITION_LABEL, beatTimes, closeGapsOps, findGaps, mainTrackId, type BlendMode, gradeTables, adjustmentsAt, isGraded, maskCenterAt, maskSizeAt, sourceAt, sourceUsed, speedAt, speedAtSource, speedOf, timelineDuration, valueAt, visibleAt, type ChatSession, type Grade, type Clip, type KeyProp, type Marker, type Timeline, type Track } from "@super-media/core";
import { call, upload, useAction, useApp, type AppState, type ExportRecord } from "../api";
import { ErrorNote, Icon, Num, Seg, Sticker } from "../ui";
import { Thread } from "./Lab";

const TIMELINE_KEY = "super-media.timeline";

/** 下次打开剪辑时先显示这条时间线（新做出来一条时用）。 */
export function rememberTimeline(id: string): void {
  try {
    localStorage.setItem(TIMELINE_KEY, id);
  } catch {
    // 记不住就算了。
  }
}
const ROUGH_CUT =
  "做一版粗剪：先看看这条时间线上已有的片段和资产库里这个项目的视频、图片、配音（有剧本和镜头表的话按镜头顺序），把画面按顺序排到主轨上，每个镜头剪到合适的长度（一般 2 到 5 秒），配音放到对应镜头下面的配音轨，有音乐就铺在音乐轨。先列出你打算怎么排，再提交改动。";
export const fmt = (s: number) => `${String(Math.floor(s / 60)).padStart(2, "0")}:${(s % 60).toFixed(2).padStart(5, "0")}`;
type Ops = (list: unknown[]) => Promise<boolean>;
/** 修剪工具。选择：各动各的；波纹：后面的跟着挪；滚动：挪两个片段之间的剪辑点；滑移：夹在中间的片段挪位置，前后跟着伸缩。 */
type Tool = "select" | "ripple" | "roll" | "slide";
const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];
const CHROMA_PRESETS = [
  { color: "#00ff00", label: "绿幕" },
  { color: "#0000ff", label: "蓝幕" },
];
const TOOL_HINT: Record<Tool, string> = {
  select: "拖片段挪位置，拖两头修剪，各动各的。",
  ripple: "拖片段的头或尾：它变长变短，同一条轨后面的片段跟着挪，不留空。",
  roll: "拖两个片段挨着的那条边：剪辑点左右挪，一个变长一个变短，总长不变。",
  slide: "拖夹在中间的片段：它自己不变，前一个和后一个跟着伸缩。",
};

/** 把一段文字画成一张透明底的图。文字片段就是这张图，预览和导出用的是同一张，所以两边一定一样。 */
export async function renderText(text: NonNullable<Clip["text"]>, width: number, height: number): Promise<Blob> {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;
  const size = (text.size * height) / 1080;
  ctx.font = `700 ${size}px "PingFang SC", "Noto Sans SC", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";
  const lines = text.content.split("\n");
  const centre = text.position === "top" ? height * 0.14 : text.position === "middle" ? height / 2 : height * 0.86;
  // 卡拉 OK：前 highlight.chars 个字（不算换行）换一个颜色。
  let lit = text.highlight?.chars ?? 0;
  lines.forEach((line, i) => {
    const y = centre + (i - (lines.length - 1) / 2) * size * 1.3;
    // 先描一圈深色的边，放在亮的画面上也看得清。
    ctx.strokeStyle = "rgba(0,0,0,0.75)";
    ctx.lineWidth = size * 0.14;
    ctx.strokeText(line, width / 2, y);
    const k = Math.min(line.length, lit);
    lit -= k;
    if (!text.highlight || k === 0) {
      ctx.fillStyle = text.color;
      ctx.fillText(line, width / 2, y);
      return;
    }
    const left = width / 2 - ctx.measureText(line).width / 2;
    ctx.textAlign = "left";
    ctx.fillStyle = text.highlight.color;
    ctx.fillText(line.slice(0, k), left, y);
    ctx.fillStyle = text.color;
    ctx.fillText(line.slice(k), left + ctx.measureText(line.slice(0, k)).width, y);
    ctx.textAlign = "center";
  });
  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("浏览器没能画出这段文字。"))), "image/png"));
}

/**
 * 调色在预览里的近似：一个 4×5 的颜色矩阵（对比 → 曝光 → 饱和 → 色温色调）。
 * 导出用的是 ffmpeg 的滤镜，两边的算法不完全一样，预览只保证方向和大致的量是对的。
 */
export function gradeMatrix(grade: Grade): number[] {
  const c = 1 + grade.contrast * 0.5;
  const lift = 0.5 - 0.5 * c + grade.exposure * 0.3;
  const s = Math.max(0, 1 + grade.saturation);
  const [lr, lg, lb] = [0.299, 0.587, 0.114];
  const shift = [grade.temperature * 0.25 + grade.tint * 0.1, -grade.tint * 0.2, -grade.temperature * 0.25 + grade.tint * 0.1].map((v) => v * 0.6);
  const row = (i: number) => {
    const w = [lr * (1 - s), lg * (1 - s), lb * (1 - s)];
    w[i]! += s;
    return [...w.map((v) => v * c), 0, lift * (w[0]! + w[1]! + w[2]!) + shift[i]!];
  };
  return [...row(0), ...row(1), ...row(2), 0, 0, 0, 1, 0];
}

/** 这条时间线里用到的调色，做成 SVG 滤镜给预览用。 */
/**
 * 预览里的抠像，只是个近似：绿幕按“绿比红蓝多多少”算透明度，蓝幕同理。别的颜色预览里不抠（返回 null），导出时照常抠。
 * 导出用的是 ffmpeg 的 chromakey，边缘会比预览干净。
 */
function chromaMatrix(chroma: NonNullable<Clip["chroma"]>): number[] | null {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(chroma.color.slice(i, i + 2), 16)) as [number, number, number];
  const k = 1 / Math.max(0.05, chroma.similarity * 2);
  const keep = [1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0];
  if (g > r && g > b) return [...keep, k / 2, -k, k / 2, 0, 1];
  if (b > r && b > g) return [...keep, k / 2, k / 2, -k, 0, 1];
  return null;
}

/** 分区明暗、色轮、曲线在预览里是三张查找表（红绿蓝各一张），和导出用的是同一组数。 */
function Tone({ grade }: { grade: Grade }) {
  const tables = gradeTables(grade);
  if (!tables) return null;
  return (
    <feComponentTransfer>
      <feFuncR type="table" tableValues={tables.r.join(" ")} />
      <feFuncG type="table" tableValues={tables.g.join(" ")} />
      <feFuncB type="table" tableValues={tables.b.join(" ")} />
    </feComponentTransfer>
  );
}

function GradeDefs({ timeline }: { timeline: Timeline }) {
  const graded = timeline.clips.filter((c) => isGraded(c.color));
  const keyed = timeline.clips.filter((c) => c.chroma && chromaMatrix(c.chroma));
  if (!graded.length && !keyed.length && !isGraded(timeline.grade)) return null;
  return (
    <svg width="0" height="0" style={{ position: "absolute" }} aria-hidden="true">
      {graded.map((c) => (
        <filter key={c.id} id={`grade-${c.id}`} colorInterpolationFilters="sRGB">
          <feColorMatrix type="matrix" values={gradeMatrix(c.color!).join(" ")} />
          <Tone grade={c.color!} />
        </filter>
      ))}
      {keyed.map((c) => (
        <filter key={c.id} id={`chroma-${c.id}`} colorInterpolationFilters="sRGB">
          <feColorMatrix type="matrix" values={chromaMatrix(c.chroma!)!.join(" ")} />
        </filter>
      ))}
      {isGraded(timeline.grade) && (
        <filter id={`grade-all-${timeline.id}`} colorInterpolationFilters="sRGB">
          <feColorMatrix type="matrix" values={gradeMatrix(timeline.grade).join(" ")} />
          <Tone grade={timeline.grade} />
        </filter>
      )}
    </svg>
  );
}

/** 这个项目的时间线，和现在选的是哪一条。剪辑下面的几个页面共用同一个选择。 */
export function useTimelinePick() {
  const { state, project } = useApp();
  const [picked, setPicked] = useState<string | null>(() => {
    try {
      return localStorage.getItem(TIMELINE_KEY);
    } catch {
      return null;
    }
  });
  const timelines = state && project ? state.timelines.filter((t) => t.projectId === project.id) : [];
  const timeline = timelines.find((t) => t.id === picked) ?? timelines[0] ?? null;
  const pick = (id: string) => {
    setPicked(id);
    try {
      localStorage.setItem(TIMELINE_KEY, id);
    } catch {
      // 记不住就算了。
    }
  };
  return { state, project, timelines, timeline, pick };
}

/** 播放头：按真实时间往前走，到头就停。 */
export function usePlayback(total: number) {
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    if (!playing) return;
    let last = performance.now();
    let frame = requestAnimationFrame(function tick(now) {
      const delta = (now - last) / 1000;
      last = now;
      setTime((t) => {
        const next = t + delta;
        if (next >= total) {
          setPlaying(false);
          return total;
        }
        return next;
      });
      frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [playing, total]);
  return { time, setTime, playing, setPlaying, seek: (t: number) => (setPlaying(false), setTime(Math.max(0, Math.min(total, t)))) };
}

/** 剪辑：多轨时间线、预览、导出、版本。 */
export function Edit() {
  const { state, project, timelines, timeline, pick } = useTimelinePick();
  const action = useAction();
  if (!state || !project) return <main className="lab" aria-busy="true" />;
  const create = () => action.run(async () => pick((await call<Timeline>("POST", "/api/timelines", { projectId: project.id, title: "" })).id));

  if (!timeline) {
    return (
      <main className="page">
        <section className="card" style={{ flex: 1, alignItems: "flex-start" }}>
          <h1 className="title-xl">把素材剪成一条片子</h1>
          <p className="muted">新建一条时间线，把生成的视频、图片、配音和音乐排上去。也可以在镜头表里点“排成一条时间线”，按镜头顺序自动排好。</p>
          <div className="row">
            <button type="button" className="btn primary" onClick={() => void create()} disabled={action.busy}>
              <Icon name="plus" size={14} />
              新建时间线
            </button>
            <Link className="btn" to="/story">
              去镜头表
            </Link>
          </div>
          <ErrorNote error={action.error} />
        </section>
      </main>
    );
  }
  return <Workspace key={timeline.id} timeline={timeline} timelines={timelines} state={state} onPick={pick} onCreate={() => void create()} />;
}

function Workspace({ timeline, timelines, state, onPick, onCreate }: { timeline: Timeline; timelines: Timeline[]; state: AppState; onPick: (id: string) => void; onCreate: () => void }) {
  const total = timelineDuration(timeline);
  const { time, setTime, playing, setPlaying } = usePlayback(total);
  const [selected, setSelected] = useState<string[]>([]);
  const [pps, setPps] = useState(60);
  // 从“版本与审片”交给助手后跳过来，直接打开助手。
  const [side, setSide] = useState<"clip" | "export" | "versions" | "assistant">(() => (new URLSearchParams(window.location.search).get("side") === "assistant" ? "assistant" : "clip"));
  const [tool, setTool] = useState<Tool>("select");
  // 监视器：节目（时间线拼出来的）或者源素材（左边素材里点“看一下”的那个）。
  const [monitor, setMonitor] = useState<"program" | "source">("program");
  const [source, setSource] = useState<{ url: string; kind: string; name: string } | null>(null);
  const [gapAt, setGapAt] = useState(0);
  const action = useAction();
  const ops: Ops = (list) => action.run(() => call("POST", `/api/timelines/${timeline.id}/ops`, { ops: list }));

  useEffect(() => setSelected((ids) => ids.filter((id) => timeline.clips.some((c) => c.id === id))), [timeline.clips]);

  const clip = selected.length === 1 ? timeline.clips.find((c) => c.id === selected[0]) : undefined;
  const lockedTrack = (c: Clip) => timeline.tracks.find((t) => t.id === c.trackId)?.locked;
  const split = () => {
    const targets = (selected.length ? timeline.clips.filter((c) => selected.includes(c.id)) : timeline.clips).filter((c) => !lockedTrack(c) && time > c.start + 0.1 && time < c.start + c.duration - 0.1);
    if (targets.length) void ops(targets.map((c) => ({ type: "split_clip", id: c.id, at: Math.round(time * 100) / 100 })));
  };
  const range = timeline.range ?? null;
  const at = Math.round(time * 100) / 100;
  // 选了片段就动片段；没选、但圈了入点出点，就动圈出来的那一段。
  const remove = (ripple: boolean) => (selected.length ? void ops([{ type: "delete_clips", ids: selected, ripple }]) : range ? void ops([{ type: "remove_range", ripple }]) : undefined);
  const setIn = () => void ops([{ type: "set_range", in: at, out: range && range.out > at + 0.1 ? range.out : Math.max(total, at + 1) }]);
  const setOut = () => at > 0.1 && void ops([{ type: "set_range", in: range && range.in < at - 0.1 ? range.in : 0, out: at }]);
  const addMarker = () => void ops([{ type: "add_marker", t: at }]);
  /** 所有剪辑点（片段的头和尾），跳上一个、下一个用。 */
  const cuts = useMemo(() => [...new Set([0, ...timeline.clips.flatMap((c) => [c.start, Math.round((c.start + c.duration) * 1000) / 1000])])].sort((a, b) => a - b), [timeline.clips]);
  const jump = (dir: 1 | -1) => {
    const next = dir === 1 ? cuts.find((c) => c > time + 0.005) : [...cuts].reverse().find((c) => c < time - 0.005);
    if (next !== undefined) (setPlaying(false), setTime(next));
  };
  const addText = () =>
    action.run(async () => {
      const text = { content: "在右边改这段文字", size: 64, color: "#ffffff", position: "bottom" as const };
      const saved = await upload(await renderText(text, timeline.width, timeline.height));
      // 文字要盖在画面上面，所以放最上面那条画面轨；那条轨这段时间被占了就新开一条。
      const top = timeline.tracks.find((t) => t.kind === "video" && !t.locked);
      const busy = top && timeline.clips.some((c) => c.trackId === top.id && time < c.start + c.duration && time + 3 > c.start);
      const trackId = !top || busy ? `v-${Math.random().toString(36).slice(2, 8)}` : top.id;
      await call("POST", `/api/timelines/${timeline.id}/ops`, { ops: [...(!top || busy ? [{ type: "add_track", kind: "video", id: trackId, name: "文字" }] : []), { type: "add_clip", kind: "text", src: saved.url, trackId, start: Math.round(time * 100) / 100, duration: 3, name: "文字", text }] });
    });

  const gaps = useMemo(() => findGaps(timeline), [timeline.clips, timeline.tracks]); // eslint-disable-line react-hooks/exhaustive-deps
  const nextGap = () => {
    if (!gaps.length) return;
    const gap = gaps[gapAt % gaps.length]!;
    setGapAt(gapAt + 1);
    setPlaying(false);
    setTime(gap.from);
  };
  const closeGaps = () => {
    const { ops: list } = closeGapsOps(timeline);
    if (list.length) void ops(list);
  };
  /** 让智能体粗剪：叫出助手（没有就新建一段对话），把要求发过去。它要改时间线时会先给你看。 */
  const roughCut = () =>
    action.run(async () => {
      setSide("assistant");
      const session = state.chats.find((c) => c.timelineId === timeline.id) ?? (await call<ChatSession>("POST", "/api/chats", { projectId: timeline.projectId, timelineId: timeline.id }));
      await call("POST", `/api/chats/${session.id}/messages`, { text: ROUGH_CUT });
    });
  const pickSource = (item: { url: string; kind: string; name: string }) => {
    setSource(item);
    setMonitor("source");
    setPlaying(false);
  };

  const addAdjust = () => {
    // 调整层要压在画面上面：放最上面那条画面轨，那里这段时间有东西就新开一条。
    const top = timeline.tracks.find((t) => t.kind === "video" && !t.locked);
    const busy = top && timeline.clips.some((c) => c.trackId === top.id && time < c.start + c.duration && time + 3 > c.start);
    const trackId = !top || busy ? `v-${Math.random().toString(36).slice(2, 8)}` : top.id;
    void ops([...(!top || busy ? [{ type: "add_track", kind: "video", id: trackId, name: "调整层" }] : []), { type: "add_clip", kind: "adjust", trackId, start: at, duration: 3, color: { ...NO_GRADE, contrast: 0.2 } }]);
  };

  const onKey = (e: React.KeyboardEvent) => {
    const tag = (e.target as HTMLElement).tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if (e.key === " ") {
      e.preventDefault();
      setPlaying((p) => !p && total > 0);
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      remove(e.shiftKey);
    } else if (e.ctrlKey || e.metaKey || e.altKey) {
      if (e.key.toLowerCase() === "z") {
        e.preventDefault();
        void action.run(() => call("POST", `/api/timelines/${timeline.id}/undo`));
      }
    } else if (e.key.toLowerCase() === "s") split();
    else if (e.key.toLowerCase() === "i") e.shiftKey ? void ops([{ type: "set_range", range: null }]) : setIn();
    else if (e.key.toLowerCase() === "o") e.shiftKey ? void ops([{ type: "set_range", range: null }]) : setOut();
    else if (e.key.toLowerCase() === "m") addMarker();
    else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      jump(e.key === "ArrowDown" ? 1 : -1);
    } else if ("vbru".includes(e.key.toLowerCase()) && e.key.length === 1) setTool(({ v: "select", b: "ripple", r: "roll", u: "slide" } as const)[e.key.toLowerCase() as "v" | "b" | "r" | "u"]);
  };

  return (
    <main className="lab edit-page" onKeyDown={onKey}>
      <aside className="card sessions" aria-label="时间线和素材">
        <button type="button" className="btn" onClick={onCreate}>
          <Icon name="plus" size={14} />
          新时间线
        </button>
        <div className="navlist">
          {timelines.map((t) => (
            <button key={t.id} type="button" aria-pressed={t.id === timeline.id} onClick={() => onPick(t.id)}>
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{t.title}</span>
              <Num>{timelineDuration(t).toFixed(0)}s</Num>
            </button>
          ))}
        </div>
        <div className="hr" />
        <Bin timeline={timeline} state={state} time={time} onLook={pickSource} />
        {timelines.length > 1 && <NestPicker timeline={timeline} timelines={timelines} state={state} time={time} />}
      </aside>

      <div className="col" style={{ flex: "999 1 560px", gap: 10, minWidth: 0 }}>
        <section className="card" aria-label="预览">
          <div className="row between">
            <Seg
              label="监视器"
              value={monitor}
              onChange={(v) => (setMonitor(v), setPlaying(false))}
              small
              options={[
                { value: "program", label: "节目" },
                { value: "source", label: source ? `源素材 · ${source.name.slice(0, 10)}` : "源素材", disabled: !source },
              ]}
            />
            <SafeToggle />
          </div>
          {monitor === "source" && source ? (
            <SourceMonitor key={source.url} item={source} timeline={timeline} time={time} />
          ) : (
            <Preview timeline={timeline} time={time} playing={playing} />
          )}
          {!(monitor === "source" && source) && (
          <div className="row between">
            <div className="row">
              <button type="button" className="btn primary sm" disabled={total === 0} onClick={() => (time >= total ? (setTime(0), setPlaying(true)) : setPlaying(!playing))}>
                {playing ? "暂停" : "播放"}
              </button>
              <button type="button" className="btn sm" onClick={() => (setPlaying(false), setTime(0))}>
                回到开头
              </button>
              <span className="num">
                {fmt(time)} / {fmt(total)}
              </span>
            </div>
            <ProxyBar timeline={timeline} state={state} />
            <span className="meta">
              {timeline.width}×{timeline.height} · {timeline.fps} 帧。预览里转场显示成硬切，声音是各放各的；以导出的文件为准。
            </span>
          </div>
          )}
        </section>

        <section className="card" aria-label="时间线">
          <div className="row between">
            <div className="row" style={{ gap: 6 }}>
              <button type="button" className="btn sm" onClick={split} title="快捷键 S">
                切开
              </button>
              <button type="button" className="btn sm" disabled={!selected.length && !range} onClick={() => remove(false)} title={selected.length ? "去掉选中的片段，留下空隙。快捷键 Delete" : "去掉入点到出点之间的内容，留下空隙"}>
                提走
              </button>
              <button type="button" className="btn sm" disabled={!selected.length && !range} onClick={() => remove(true)} title={selected.length ? "去掉选中的片段，后面的往前合拢。快捷键 Shift + Delete" : "去掉入点到出点之间的内容，后面的往前合拢"}>
                抽掉并合拢
              </button>
              <button type="button" className="btn sm" onClick={setIn} title="把入点设在播放头。快捷键 I">
                设入点
              </button>
              <button type="button" className="btn sm" onClick={setOut} disabled={at <= 0.1} title="把出点设在播放头。快捷键 O">
                设出点
              </button>
              {range && (
                <button type="button" className="btn quiet sm" onClick={() => void ops([{ type: "set_range", range: null }])} title="快捷键 Shift + I">
                  取消入出点
                </button>
              )}
              <button type="button" className="btn sm" onClick={addMarker} title="在播放头加一个标记。快捷键 M">
                + 标记
              </button>
              <button type="button" className="btn sm" disabled={!state.timelineUndo.includes(timeline.id) || action.busy} onClick={() => void action.run(() => call("POST", `/api/timelines/${timeline.id}/undo`))}>
                撤销
              </button>
              <button type="button" className="btn sm" disabled={action.busy} onClick={() => void addText()}>
                + 文字
              </button>
              <button type="button" className="btn sm" onClick={addAdjust} title="加一个调整层：它的调色作用在它下面所有的画面上，只在它占的这段时间里生效">
                + 调整层
              </button>
              <button type="button" className="btn sm" onClick={() => void ops([{ type: "add_track", kind: "video" }])}>
                + 画面轨
              </button>
              <button type="button" className="btn sm" onClick={() => void ops([{ type: "add_track", kind: "audio" }])}>
                + 声音轨
              </button>
              <button type="button" className="btn sm" disabled={!gaps.length} title={gaps.length ? "主轨上的空隙：点一下跳到下一个" : "主轨上没有空隙"} onClick={nextGap}>
                找空隙{gaps.length ? ` ${gaps.length}` : ""}
              </button>
              {gaps.some((g) => !g.blocked) && (
                <button type="button" className="btn sm" title="把主轨上的空隙都抽掉，后面的往前合拢（跟着主轨的轨一起挪）" onClick={closeGaps}>
                  合拢空隙
                </button>
              )}
              <button type="button" className="btn sm" disabled={!state.assistantModelId || action.busy} title={state.assistantModelId ? "让助手按项目里的素材排一版粗剪，它会先给你看打算怎么改" : "要一个能调用工具的对话模型"} onClick={() => void roughCut()}>
                让智能体粗剪
              </button>
            </div>
            <Seg
              label="修剪工具"
              value={tool}
              onChange={setTool}
              small
              options={[
                { value: "select", label: "选择", title: `${TOOL_HINT.select} 快捷键 V` },
                { value: "ripple", label: "波纹", title: `${TOOL_HINT.ripple} 快捷键 B` },
                { value: "roll", label: "滚动", title: `${TOOL_HINT.roll} 快捷键 R` },
                { value: "slide", label: "滑移", title: `${TOOL_HINT.slide} 快捷键 U` },
              ]}
            />
            <label className="row" style={{ gap: 6 }}>
              <span className="meta">缩放</span>
              <input type="range" min={15} max={200} value={pps} onChange={(e) => setPps(Number(e.target.value))} />
            </label>
          </div>
          <ErrorNote error={action.error} />
          {gaps.some((g) => g.blocked) && <span className="meta">有 {gaps.filter((g) => g.blocked).length} 个空隙没法合拢：{gaps.filter((g) => g.blocked).map((g) => `${fmt(g.from)} 起（${g.blocked}）`).join("；")}。</span>}
          {(tool !== "select" || range) && (
            <span className="meta">
              {tool !== "select" && TOOL_HINT[tool]}
              {range && ` 入点 ${fmt(range.in)}，出点 ${fmt(range.out)}，圈了 ${(range.out - range.in).toFixed(2)} 秒。没选片段时，“提走”和“抽掉并合拢”动的是这一段（锁住的轨不动）。`}
            </span>
          )}
          <Tracks timeline={timeline} time={time} pps={pps} tool={tool} selected={selected} onSelect={setSelected} onSeek={(t) => (setPlaying(false), setTime(t))} ops={ops} missing={state.missingMedia} />
          {timeline.clips.length === 0 && <p className="muted">时间线是空的。从左边的素材里点“加到时间线”。</p>}
        </section>
      </div>

      <aside className="card side-panel" aria-label="属性、导出、版本、助手">
        <Seg
          label="右侧面板"
          value={side}
          onChange={setSide}
          small
          options={[
            { value: "clip", label: "片段" },
            { value: "export", label: "导出" },
            { value: "versions", label: `版本${timeline.versions.length ? ` ${timeline.versions.length}` : ""}` },
            { value: "assistant", label: "助手" },
          ]}
        />
        {side === "clip" && (clip ? <Inspector key={clip.id} clip={clip} timeline={timeline} time={time} ops={ops} state={state} /> : <Settings timeline={timeline} selected={selected.length} ops={ops} onSeek={(t) => (setPlaying(false), setTime(t))} />)}
        {side === "export" && <ExportPanel timeline={timeline} state={state} />}
        {side === "versions" && <Versions timeline={timeline} />}
        {side === "assistant" && <Assistant timeline={timeline} state={state} selected={selected} />}
      </aside>
    </main>
  );
}

/** 这个项目里能放上时间线的东西：生成的视频、图片、声音，加上传的文件。 */
/** 把这个项目里的另一条时间线当成一个片段放进来。 */
function NestPicker({ timeline, timelines, state, time }: { timeline: Timeline; timelines: Timeline[]; state: AppState; time: number }) {
  const others = timelines.filter((t) => t.id !== timeline.id && timelineDuration(t) > 0);
  const [pick, setPick] = useState("");
  const action = useAction();
  if (!others.length) return null;
  const chosen = others.find((t) => t.id === pick) ?? others[0]!;
  return (
    <div className="stack" style={{ gap: 6 }}>
      <div className="hr" />
      <span className="meta">嵌套：把另一条时间线整个当成一个片段放进来（片头、一段做好的包装）。放进来的是它现在的样子。</span>
      <div className="row">
        <label className="pill">
          <span className="sr">要嵌套的时间线</span>
          <select value={chosen.id} onChange={(e) => setPick(e.target.value)}>
            {others.map((t) => (
              <option key={t.id} value={t.id}>
                {t.title}
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="btn sm" disabled={action.busy || !state.ffmpeg.available} title={state.ffmpeg.available ? "先把那条时间线渲染一遍，再放到主轨的末尾" : "这台电脑上没有 ffmpeg，嵌套不了"} onClick={() => void action.run(() => call("POST", `/api/timelines/${timeline.id}/nest`, { timelineId: chosen.id, start: undefined, at: time }))}>
          {action.busy ? "正在渲染…" : "放进来"}
        </button>
      </div>
      <ErrorNote error={action.error} />
    </div>
  );
}

function Bin({ timeline, state, time, onLook }: { timeline: Timeline; state: AppState; time: number; onLook: (item: { url: string; kind: string; name: string }) => void }) {
  const [filter, setFilter] = useState<"video" | "image" | "audio">("video");
  const [uploaded, setUploaded] = useState<Array<{ url: string; kind: string; name: string }>>([]);
  const [address, setAddress] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const relinkInput = useRef<HTMLInputElement>(null);
  const [relinking, setRelinking] = useState<string | null>(null);
  const action = useAction();
  // 这条时间线上找不到的文件（被删了、挪走了）。
  const lost = [...new Set(timeline.clips.map((c) => c.src))].filter((src) => state.missingMedia.includes(src));
  const fromUrl = () =>
    action.run(async () => {
      const saved = await call<{ url: string; kind: string; name: string }>("POST", "/api/media/from-url", { url: address?.trim() ?? "" });
      if (saved.kind === "model") throw new Error("3D 模型放不进时间线，要用的话去 3D 导演台导入。");
      setUploaded((list) => [{ url: saved.url, kind: saved.kind, name: saved.name }, ...list]);
      setFilter(saved.kind as "video" | "image" | "audio");
      setAddress(null);
    });
  const used = new Set(timeline.clips.map((c) => c.src));
  const generated = state.tasks
    .filter((t) => t.projectId === timeline.projectId && t.status === "succeeded")
    .flatMap((t) => t.outputs.map((o, i) => ({ url: o.url, kind: o.kind ?? "image", name: `${t.request.prompt.slice(0, 14)}${t.outputs.length > 1 ? ` ${i + 1}` : ""}` })));
  const stock = state.footage.filter((f) => f.projectId === timeline.projectId).map((f) => ({ url: f.url, kind: f.kind ?? "video", name: f.title ? f.title.slice(0, 16) : `${f.query.slice(0, 12)}（${f.author}）` }));
  // 这条时间线上已经用到的文件也列出来（传上来的文件刷新页面后只剩这里能找到），可以在源素材监视器里再看、再放。
  const onTimeline = timeline.clips.filter((c) => (c.kind === "video" || c.kind === "image" || c.kind === "audio") && !c.motion && !c.nest && !state.missingMedia.includes(c.src)).map((c) => ({ url: c.src, kind: c.kind, name: c.name }));
  const items = [...uploaded, ...stock, ...generated, ...onTimeline].filter((item, i, all) => item.kind === filter && all.findIndex((x) => x.url === item.url) === i).slice(0, 40);
  const add = (item: { url: string; name: string }, atPlayhead: boolean) => action.run(() => call("POST", `/api/timelines/${timeline.id}/media`, { src: item.url, name: item.name, start: atPlayhead ? Math.round(time * 100) / 100 : undefined }));

  return (
    <>
      <div className="row between">
        <span className="meta">素材</span>
        <button type="button" className="btn sm" disabled={action.busy} onClick={() => input.current?.click()}>
          导入文件
        </button>
        <input
          ref={input}
          type="file"
          accept="video/*,audio/*,image/png,image/jpeg,image/webp"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (!file) return;
            void action.run(async () => {
              const saved = await upload(file);
              if (saved.kind === "model") throw new Error("3D 模型放不进时间线，要用的话去 3D 导演台导入。");
              setUploaded((list) => [{ url: saved.url, kind: saved.kind ?? "image", name: file.name.replace(/\.[^.]+$/, "").slice(0, 30) }, ...list]);
              setFilter((saved.kind ?? "image") as "video" | "image" | "audio");
            });
          }}
        />
      </div>
      <button type="button" className="btn quiet sm" onClick={() => setAddress(address === null ? "" : null)}>
        {address === null ? "从网址导入" : "不从网址导入了"}
      </button>
      {address !== null && (
        <div className="stack" style={{ gap: 6 }}>
          <input className="input" aria-label="文件的网址" placeholder="https://…/片子.mp4" value={address} onChange={(e) => setAddress(e.target.value)} />
          <button type="button" className="btn sm" disabled={action.busy || !address.trim()} onClick={() => void fromUrl()}>
            {action.busy ? "正在下载…" : "下载到本机"}
          </button>
          <span className="meta">要直接指向视频、图片、声音文件的地址（最多 500MB）。网页里嵌的视频导不进来。</span>
        </div>
      )}
      {lost.length > 0 && (
        <div className="notice warn stack" style={{ gap: 6 }}>
          <span>有 {lost.length} 个素材文件找不到了（被删了或挪走了），用到它们的片段导出会失败。</span>
          {lost.map((src) => (
            <div key={src} className="row between">
              <span className="meta" title={src}>
                {timeline.clips.find((c) => c.src === src)?.name ?? src}（{timeline.clips.filter((c) => c.src === src).length} 个片段）
              </span>
              <button type="button" className="btn sm" disabled={action.busy} onClick={() => (setRelinking(src), relinkInput.current?.click())}>
                重新链接
              </button>
            </div>
          ))}
          <input
            ref={relinkInput}
            type="file"
            accept="video/*,audio/*,image/png,image/jpeg,image/webp"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (!file || !relinking) return;
              void action.run(async () => {
                const saved = await upload(file);
                await call("POST", `/api/timelines/${timeline.id}/relink`, { from: relinking, to: saved.url });
                setRelinking(null);
              });
            }}
          />
        </div>
      )}
      <Seg
        label="素材类型"
        value={filter}
        onChange={setFilter}
        small
        options={[
          { value: "video", label: "视频" },
          { value: "image", label: "图片" },
          { value: "audio", label: "声音" },
        ]}
      />
      <ErrorNote error={action.error} />
      <div className="bin">
        {items.length === 0 && <p className="meta">这个项目里还没有这类素材。去生成，或者导入文件。</p>}
        {items.map((item) => (
          <div key={item.url} className="bin-item">
            {item.kind === "image" ? <img src={item.url} alt="" loading="lazy" /> : item.kind === "video" ? <video src={item.url} preload="metadata" muted /> : <audio src={item.url} controls preload="none" />}
            <span className="meta" title={item.name}>
              {item.name}
              {used.has(item.url) ? " · 用过" : ""}
            </span>
            <div className="row" style={{ gap: 4 }}>
              <button type="button" className="btn sm" disabled={action.busy} onClick={() => void add(item, false)} title="接在对应轨道的末尾">
                加到末尾
              </button>
              <button type="button" className="btn quiet sm" disabled={action.busy} onClick={() => void add(item, true)} title="放在播放头的位置；那里已经有片段的话会提示你">
                放到播放头
              </button>
              {item.kind !== "image" && (
                <button type="button" className="btn quiet sm" onClick={() => onLook(item)} title="在源素材监视器里看，设好入点出点再放上去">
                  看一下
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
    </>
  );
}

/** 预览：把这一刻该看见的片段按上下顺序摆出来。视频和声音各自播放，所以只是个大概，以导出为准。 */
/** “预览用不用轻量副本”这个开关。记在这台浏览器里，几个页面的预览共用。 */
const proxyPref = {
  listeners: new Set<() => void>(),
  get: () => {
    try {
      return localStorage.getItem("sm-proxy") !== "off";
    } catch {
      return true;
    }
  },
  set(on: boolean) {
    try {
      localStorage.setItem("sm-proxy", on ? "on" : "off");
    } catch {
      // 记不住就只在这一次生效。
    }
    proxyPref.listeners.forEach((l) => l());
  },
  subscribe(l: () => void) {
    proxyPref.listeners.add(l);
    return () => void proxyPref.listeners.delete(l);
  },
};
export const useProxyPref = () => useSyncExternalStore(proxyPref.subscribe, proxyPref.get);

/** 一个小的全局状态：调色面板和预览不在一个组件里，用它传“左右对比开着没有”“现在要不要在画面上吸颜色”。 */
function shared<T>(initial: T) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next: T) {
      value = next;
      listeners.forEach((l) => l());
    },
    subscribe(l: () => void) {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
  };
}
/** 左右对比：null 是关；数字是分界线在哪（0 到 1），左边是原片。 */
export const compareView = shared<number | null>(null);
/** 在预览上点一下吸颜色：吸到的是原片（没调色）那一点附近 5×5 的平均色。 */
export const pickView = shared<null | { hint: string; done: (rgb: [number, number, number]) => void }>(null);
export const useShared = <T,>(store: { get: () => T; subscribe: (l: () => void) => () => void }) => useSyncExternalStore(store.subscribe, store.get);

/** 调整层的效果在预览里怎么做：没有蒙版、不按颜色选的直接当滤镜加在下面的画面上；有蒙版的另外叠一层带蒙版的；按颜色选的预览里做不了。 */
const partial = (clip: Clip) => clip.mask.shape !== "none" || !!clip.color?.qualify;

export function Preview({ timeline, time, playing }: { timeline: Timeline; time: number; playing: boolean }) {
  const frame = useRef<HTMLDivElement>(null);
  const { state } = useApp();
  const useProxy = useProxyPref();
  const compare = useShared(compareView);
  const pick = useShared(pickView);
  /** 有做好的轻量副本、开关又开着，预览就放小的那份。 */
  const playable = (src: string) => (useProxy ? (state?.proxies.find((p) => p.src === src && p.status === "ready")?.url ?? src) : src);
  const visuals = visibleAt(timeline, time);
  const audioTracks = timeline.tracks.filter((t) => t.kind === "audio" && !t.off).map((t) => t.id);
  const sounds = timeline.clips.filter((c) => c.kind === "audio" && audioTracks.includes(c.trackId) && time >= c.start && time < c.start + c.duration);

  // 让每个视频和声音元素对上时间线的时间，并跟着播放或暂停。
  useEffect(() => {
    for (const el of frame.current?.querySelectorAll<HTMLMediaElement>("[data-clip]") ?? []) {
      const clip = timeline.clips.find((c) => c.id === el.dataset.clip);
      if (!clip) continue;
      // 变速曲线：素材放到哪、这一刻放多快，都按曲线算。
      const speed = Math.max(0.25, Math.min(4, speedAt(clip, time - clip.start)));
      const want = clip.offset + sourceAt(clip, time - clip.start);
      if (Math.abs(el.currentTime - want) > (playing ? 0.3 * speed : 0.04)) el.currentTime = want;
      if (el.playbackRate !== speed) el.playbackRate = speed;
      // 预览里只管音量。降噪、压缩这些效果要导出才听得到。对比用的那一份永远静音。
      el.volume = Math.max(0, Math.min(1, clip.volume * valueAt(clip, "volume", time - clip.start) * (timeline.tracks.find((t) => t.id === clip.trackId)?.volume ?? 1)));
      if (playing && el.paused) void el.play().catch(() => {});
      if (!playing && !el.paused) el.pause();
    }
  });

  const order = timeline.tracks.filter((t) => t.kind === "video" && !t.off).map((t) => t.id);
  const adjusts = adjustmentsAt(timeline, time);
  const masked = adjusts.filter((a) => a.clip.mask.shape !== "none" && !a.clip.color?.qualify);
  /** 蒙版（片段自己的，或者调整层的）在这一刻的样子：椭圆用遮罩渐变，矩形用裁切。 */
  const maskStyle = (clip: Clip, t: number) => {
    const size = maskSizeAt(clip, t);
    const c = maskCenterAt(clip, t);
    const mask = clip.mask.shape === "ellipse" ? `radial-gradient(ellipse ${size * 50}% ${size * 50}% at ${c.x * 100}% ${c.y * 100}%, #000 ${(1 - clip.mask.feather) * 100}%, transparent 100%)` : undefined;
    const inset = clip.mask.shape === "rect" ? `inset(${(c.y - size / 2) * 100}% ${(1 - c.x - size / 2) * 100}% ${(1 - c.y - size / 2) * 100}% ${(c.x - size / 2) * 100}%)` : undefined;
    return { maskImage: mask, WebkitMaskImage: mask, clipPath: inset };
  };
  /** 一个画面元素。graded 为假时是对比用的原片：不过任何调色。extra 是额外加的滤镜（带蒙版的调整层）。 */
  const visual = (clip: Clip, key: string, graded: boolean, extra: string[] = [], outer?: Clip) => {
    const t = time - clip.start;
    // 先抠像，再过片段自己的调色，最后过压在它上面的调整层（预览里是一层层分别调，导出是叠好了一起调，不透明的画面两者一样）。
    const level = order.indexOf(clip.trackId);
    const filters = [clip.chroma && chromaMatrix(clip.chroma) ? `url(#chroma-${clip.id})` : "", ...(graded ? [isGraded(clip.color) ? `url(#grade-${clip.id})` : "", ...adjusts.filter((a) => a.level < level && !partial(a.clip)).map((a) => `url(#grade-${a.clip.id})`), ...extra] : [])].filter(Boolean);
    const own = maskStyle(clip, t);
    const style = {
      transform: `translate(${valueAt(clip, "x", t) * 100}%, ${valueAt(clip, "y", t) * 100}%) scale(${valueAt(clip, "scale", t)})`,
      opacity: valueAt(clip, "opacity", t),
      ...own,
      filter: filters.length ? filters.join(" ") : undefined,
      mixBlendMode: clip.blend && clip.blend !== "normal" ? (clip.blend === "add" ? "plus-lighter" : clip.blend) : undefined,
    } as React.CSSProperties;
    const element = clip.kind === "video" ? <video key={key} data-clip={clip.id} src={clip.motion ? clip.src : playable(clip.src)} style={style} muted={!graded || !!outer || !clip.hasAudio || clip.volume === 0} playsInline preload="auto" /> : <img key={key} data-still={graded && !outer ? clip.id : undefined} src={clip.src} alt={clip.name} style={style} />;
    if (!outer) return element;
    // 带蒙版的调整层：把下面的画面再叠一份调过色的，只露出蒙版那一块。
    return (
      <div key={key} className="preview-mask" style={maskStyle(outer, time - outer.start)}>
        {element}
      </div>
    );
  };
  // 按从下往上画；碰到压在带蒙版调整层上面的第一个画面之前，先插那一层调过色的副本。
  const layers: React.ReactNode[] = [];
  const pending = [...masked].sort((a, b) => b.level - a.level);
  for (const clip of visuals) {
    const level = order.indexOf(clip.trackId);
    while (pending.length && pending[0]!.level >= level) {
      const adj = pending.shift()!;
      for (const below of visuals.filter((v) => order.indexOf(v.trackId) > adj.level)) layers.push(visual(below, `${adj.clip.id}-${below.id}`, true, [`url(#grade-${adj.clip.id})`], adj.clip));
    }
    layers.push(visual(clip, clip.id, true));
  }
  for (const adj of pending) for (const below of visuals.filter((v) => order.indexOf(v.trackId) > adj.level)) layers.push(visual(below, `${adj.clip.id}-${below.id}`, true, [`url(#grade-${adj.clip.id})`], adj.clip));
  // 颗粒和暗角：取整条片子、这一刻的画面、没带蒙版的调整层里最重的那个，盖在整个画面上。
  const looks = [timeline.grade, ...visuals.map((c) => c.color), ...adjusts.filter((a) => !partial(a.clip)).map((a) => a.clip.color)];
  const grain = Math.max(0, ...looks.map((g) => g?.grain ?? 0));
  const vignette = Math.max(0, ...looks.map((g) => g?.vignette ?? 0));

  /** 吸颜色：在最上面那个画面（不算文字）的原片上取点击那一点附近 5×5 的平均色。位置按“缩放到放得下、居中”算，不算挪动和缩放的关键帧。 */
  const sample = (e: React.MouseEvent) => {
    const box = frame.current!.getBoundingClientRect();
    const fx = (e.clientX - box.left) / box.width;
    const fy = (e.clientY - box.top) / box.height;
    const top = visuals.filter((c) => c.kind !== "text").at(-1);
    const el = top && frame.current!.querySelector<HTMLVideoElement | HTMLImageElement>(top.kind === "video" ? `video[data-clip="${top.id}"]` : `img[data-still="${top.id}"]`);
    if (!el || !pick) return;
    const [w, h] = el instanceof HTMLVideoElement ? [el.videoWidth, el.videoHeight] : [el.naturalWidth, el.naturalHeight];
    if (!w || !h) return;
    const scale = Math.min(box.width / w, box.height / h);
    const sx = (fx * box.width - (box.width - w * scale) / 2) / scale;
    const sy = (fy * box.height - (box.height - h * scale) / 2) / scale;
    if (sx < 0 || sy < 0 || sx >= w || sy >= h) return;
    const canvas = document.createElement("canvas");
    canvas.width = 5;
    canvas.height = 5;
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    ctx.drawImage(el, Math.max(0, sx - 2), Math.max(0, sy - 2), 5, 5, 0, 0, 5, 5);
    const data = ctx.getImageData(0, 0, 5, 5).data;
    const avg = [0, 1, 2].map((k) => Math.round(Array.from({ length: 25 }, (_, i) => data[i * 4 + k]!).reduce((a, b) => a + b, 0) / 25)) as [number, number, number];
    pickView.set(null);
    pick.done(avg);
  };

  return (
    <div ref={frame} className={`preview${pick ? " picking" : ""}`} style={{ aspectRatio: `${timeline.width} / ${timeline.height}` }}>
      <GradeDefs timeline={timeline} />
      <div className="preview-layer" style={{ filter: isGraded(timeline.grade) ? `url(#grade-all-${timeline.id})` : undefined }}>
        {layers}
        {vignette > 0 && <span className="preview-vignette" style={{ background: `radial-gradient(ellipse at center, transparent ${70 - vignette * 30}%, rgba(0,0,0,${0.35 + vignette * 0.5}) 100%)` }} />}
        {grain > 0 && <span className="preview-grain" style={{ opacity: Math.min(0.5, grain * 0.45) }} />}
      </div>
      {compare !== null && (
        <>
          <div className="preview-layer" style={{ clipPath: `inset(0 ${(1 - compare) * 100}% 0 0)` }} aria-hidden="true">
            {visuals.map((clip) => visual(clip, `orig-${clip.id}`, false))}
          </div>
          <span className="compare-line" style={{ left: `${compare * 100}%` }} />
          <span className="compare-tag left">原片</span>
          <span className="compare-tag right">调色后</span>
        </>
      )}
      {sounds.map((clip) => (
        <audio key={clip.id} data-clip={clip.id} src={clip.src} preload="auto" />
      ))}
      {visuals.length === 0 && <span className="preview-empty">{timeline.clips.length ? "这一刻没有画面" : "还没有内容"}</span>}
      <SafeFrame width={timeline.width} height={timeline.height} />
      {pick && (
        <button type="button" className="pick-layer" aria-label={pick.hint} title={pick.hint} onClick={sample}>
          <span>{pick.hint}</span>
        </button>
      )}
    </div>
  );
}

/** 安全框的开关，记在这台浏览器里，几个页面的预览共用：none 不画；safe 画动作安全框（90%）和字幕安全框（80%）；其余是另一个画幅的裁切线。 */
const SAFE_KEY = "super-media.safe";
const safePref = {
  listeners: new Set<() => void>(),
  get: (): string => {
    try {
      return localStorage.getItem(SAFE_KEY) ?? "none";
    } catch {
      return "none";
    }
  },
  set(v: string) {
    try {
      localStorage.setItem(SAFE_KEY, v);
    } catch {
      // 记不住就只在这一次生效。
    }
    safePref.listeners.forEach((l) => l());
  },
  subscribe(l: () => void) {
    safePref.listeners.add(l);
    return () => void safePref.listeners.delete(l);
  },
};
const useSafePref = () => useSyncExternalStore(safePref.subscribe, safePref.get);

function SafeToggle() {
  const value = useSafePref();
  return (
    <label className="pill">
      安全框
      <select value={value} onChange={(e) => safePref.set(e.target.value)}>
        <option value="none">不显示</option>
        <option value="safe">动作 90% · 字幕 80%</option>
        <option value="9:16">再画 9:16 裁切线</option>
        <option value="1:1">再画 1:1 裁切线</option>
        <option value="4:5">再画 4:5 裁切线</option>
        <option value="2.39:1">再画 2.39:1 裁切线</option>
      </select>
    </label>
  );
}

/** 盖在预览上的安全框和裁切线，只是辅助线，不进导出。 */
function SafeFrame({ width, height }: { width: number; height: number }) {
  const value = useSafePref();
  if (value === "none") return null;
  const [a, b] = value === "safe" ? [0, 0] : value.split(":").map(Number);
  let crop: { w: number; h: number } | null = null;
  if (a && b) {
    const want = a / b;
    const have = width / height;
    crop = want < have ? { w: (want / have) * 100, h: 100 } : { w: 100, h: (have / want) * 100 };
  }
  return (
    <div className="safe-frame" aria-hidden="true">
      <span className="safe action" />
      <span className="safe title" />
      <span className="safe cross" />
      {crop && <span className="safe crop" style={{ width: `${crop.w}%`, height: `${crop.h}%` }} data-label={value} />}
    </div>
  );
}

/**
 * 源素材监视器：先在这里看素材、设入点出点，再把这一段放上时间线（放到播放头，或接到对应轨道的末尾）。
 * 不动时间线，所以随便拖、随便放。
 */
function SourceMonitor({ item, timeline, time }: { item: { url: string; kind: string; name: string }; timeline: Timeline; time: number }) {
  const media = useRef<HTMLVideoElement & HTMLAudioElement>(null);
  const [now, setNow] = useState(0);
  const [length, setLength] = useState(0);
  const [mark, setMark] = useState<{ in: number; out: number | null }>({ in: 0, out: null });
  const action = useAction();
  const out = mark.out ?? length;
  const place = (atPlayhead: boolean) =>
    action.run(() => call("POST", `/api/timelines/${timeline.id}/media`, { src: item.url, name: item.name, offset: Math.round(mark.in * 100) / 100, duration: Math.max(0.1, Math.round((out - mark.in) * 100) / 100), start: atPlayhead ? Math.round(time * 100) / 100 : undefined }));
  const props = { ref: media, src: item.url, controls: true, preload: "auto" as const, onTimeUpdate: () => setNow(media.current?.currentTime ?? 0), onLoadedMetadata: () => setLength(media.current?.duration ?? 0) };
  return (
    <div className="stack" style={{ gap: 8 }}>
      {item.kind === "audio" ? <audio {...props} style={{ width: "100%" }} /> : <video {...props} className="source-view" style={{ aspectRatio: `${timeline.width} / ${timeline.height}` }} />}
      <div className="row between">
        <div className="row">
          <button type="button" className="btn sm" onClick={() => setMark({ in: Math.min(now, out - 0.1), out: mark.out })} title="快捷键在源素材里不起作用，用这两个按钮">
            设入点
          </button>
          <button type="button" className="btn sm" disabled={now <= mark.in + 0.1} onClick={() => setMark({ in: mark.in, out: now })}>
            设出点
          </button>
          <span className="num">
            {fmt(mark.in)} → {fmt(out)}（{(out - mark.in).toFixed(2)} 秒）
          </span>
        </div>
        <div className="row">
          <button type="button" className="btn primary sm" disabled={action.busy || out - mark.in < 0.1} onClick={() => void place(true)}>
            放到播放头
          </button>
          <button type="button" className="btn sm" disabled={action.busy || out - mark.in < 0.1} onClick={() => void place(false)}>
            接到末尾
          </button>
        </div>
      </div>
      <ErrorNote error={action.error} />
    </div>
  );
}

/** 轻量副本：给这条时间线的视频做小文件，预览用小的，导出用原片。 */
function ProxyBar({ timeline, state }: { timeline: Timeline; state: AppState }) {
  const on = useProxyPref();
  const action = useAction();
  const sources = [...new Set(timeline.clips.filter((c) => c.kind === "video" && !c.motion).map((c) => c.src))];
  if (!sources.length) return null;
  const mine = state.proxies.filter((p) => sources.includes(p.src));
  const ready = mine.filter((p) => p.status === "ready").length;
  const running = mine.filter((p) => p.status === "running").length;
  const failed = mine.filter((p) => p.status === "failed").length;
  const missing = sources.length - ready - running;
  return (
    <div className="row" style={{ gap: 6 }}>
      {ready > 0 && (
        <button type="button" className={`pill${on ? " on" : ""}`} aria-pressed={on} title="预览时放小的那份，拖动和播放更顺。导出永远用原片。" onClick={() => proxyPref.set(!on)}>
          轻量副本 {on ? "开" : "关"}
        </button>
      )}
      {running > 0 && <span className="meta">正在做轻量副本，还剩 {running} 个…</span>}
      {running === 0 && missing > 0 && (
        <button type="button" className="btn sm" disabled={action.busy || !state.ffmpeg.available} title={state.ffmpeg.available ? "给这条时间线里的视频各转一份 360 高的小文件，后台做" : "这台电脑上没有 ffmpeg，做不了"} onClick={() => void action.run(() => call("POST", `/api/timelines/${timeline.id}/proxies`))}>
          {failed ? `重做轻量副本（${missing} 个）` : ready ? `再做 ${missing} 个` : "做轻量副本"}
        </button>
      )}
      <ErrorNote error={action.error} />
    </div>
  );
}

function Tracks({ timeline, time, pps, tool, selected, onSelect, onSeek, ops, missing }: { timeline: Timeline; time: number; pps: number; tool: Tool; selected: string[]; onSelect: (ids: string[]) => void; onSeek: (t: number) => void; ops: Ops; missing: string[] }) {
  const main = mainTrackId(timeline);
  const [drag, setDrag] = useState<{ id: string; start: number; duration: number; trackId: string } | null>(null);
  useEffect(() => setDrag(null), [timeline.revision]);
  const total = Math.max(10, timelineDuration(timeline) + 5);
  const width = total * pps;
  const step = pps >= 80 ? 1 : pps >= 30 ? 5 : 10;
  const beats = useMemo(() => beatTimes(timeline), [timeline.clips, timeline.beats]); // eslint-disable-line react-hooks/exhaustive-deps

  /** 吸附：靠近别的片段的头尾、播放头或者 0 的时候贴上去。 */
  const snap = (value: number, self: string) => {
    const points = [0, time, ...beats, ...(timeline.markers ?? []).map((m) => m.t), ...(timeline.range ? [timeline.range.in, timeline.range.out] : []), ...timeline.clips.filter((c) => c.id !== self).flatMap((c) => [c.start, c.start + c.duration])];
    const near = points.find((p) => Math.abs(p - value) * pps < 8);
    return Math.max(0, Math.round((near ?? value) * 100) / 100);
  };

  const startMove = (e: ReactPointerEvent, clip: Clip, mode: "move" | "start" | "end") => {
    if (e.button !== 0) return;
    e.stopPropagation();
    onSelect(e.shiftKey ? (selected.includes(clip.id) ? selected.filter((x) => x !== clip.id) : [...selected, clip.id]) : [clip.id]);
    if (e.shiftKey || timeline.tracks.find((t) => t.id === clip.trackId)?.locked) return;
    const from = e.clientX;
    let next = { id: clip.id, start: clip.start, duration: clip.duration, trackId: clip.trackId };
    let moved = false;
    const move = (m: PointerEvent) => {
      const delta = (m.clientX - from) / pps;
      if (Math.abs(m.clientX - from) > 3) moved = true;
      if (mode === "move") {
        const start = snap(clip.start + delta, clip.id);
        // 挪到别的轨：看指针落在哪条同类的轨上。
        const lane = (document.elementFromPoint(m.clientX, m.clientY) as HTMLElement | null)?.closest<HTMLElement>("[data-track]")?.dataset.track;
        const target = timeline.tracks.find((t) => t.id === lane);
        const sameKind = target && !target.locked && (target.kind === "audio") === (clip.kind === "audio");
        next = { ...next, start, trackId: sameKind ? target.id : next.trackId };
      } else if (mode === "end") {
        next = { ...next, duration: Math.max(0.1, snap(clip.start + clip.duration + delta, clip.id) - clip.start) };
      } else {
        const start = Math.min(snap(clip.start + delta, clip.id), clip.start + clip.duration - 0.1);
        next = { ...next, start, duration: clip.start + clip.duration - start };
      }
      if (moved) setDrag(next);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      if (!moved) return setDrag(null);
      const end = next.start + next.duration;
      /** 同一条轨上紧挨在前面的那个片段：滚动一个片段的开头，其实是滚动它和前一个之间的剪辑点。 */
      const before = timeline.clips.find((c) => c.trackId === clip.trackId && c.id !== clip.id && Math.abs(c.start + c.duration - clip.start) < 0.002);
      let op: Record<string, unknown>;
      if (mode === "move") op = tool === "slide" ? { type: "slide_clip", id: clip.id, start: next.start } : { type: "move_clip", id: clip.id, start: next.start, trackId: next.trackId };
      else if (tool === "roll") op = mode === "end" ? { type: "roll_edit", id: clip.id, to: end } : { type: "roll_edit", id: before?.id ?? clip.id, to: next.start };
      else op = { type: "trim_clip", id: clip.id, edge: mode, to: mode === "end" ? end : next.start, ...(tool === "ripple" ? { ripple: true } : {}) };
      void ops([op]).then((ok) => !ok && setDrag(null));
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const seek = (e: ReactPointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const at = (clientX: number) => onSeek(Math.max(0, Math.min(total, (clientX - box.left) / pps)));
    at(e.clientX);
    const move = (m: PointerEvent) => at(m.clientX);
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  return (
    <div className="tl">
      <div className="tl-heads">
        <div className="tl-ruler-head" />
        {timeline.tracks.map((track) => (
          <TrackHead key={track.id} track={track} main={track.id === main} empty={!timeline.clips.some((c) => c.trackId === track.id)} ops={ops} />
        ))}
      </div>
      <div className="tl-scroll">
        <div className="tl-body" style={{ width }}>
          <div className="tl-ruler" onPointerDown={seek} role="slider" aria-label="播放头" aria-valuemin={0} aria-valuemax={Math.round(total)} aria-valuenow={Math.round(time)} tabIndex={0} onKeyDown={(e) => (e.key === "ArrowRight" ? onSeek(Math.min(total, time + 1 / timeline.fps)) : e.key === "ArrowLeft" ? onSeek(Math.max(0, time - 1 / timeline.fps)) : undefined)}>
            {Array.from({ length: Math.floor(total / step) + 1 }, (_, i) => (
              <span key={i} className="tick" style={{ left: i * step * pps }}>
                {Math.floor((i * step) / 60)}:{String((i * step) % 60).padStart(2, "0")}
              </span>
            ))}
          </div>
          {pps >= 30 && beats.map((b) => <span key={b} className="tl-beat" style={{ left: b * pps }} aria-hidden="true" />)}
          {timeline.range && <div className="tl-range" style={{ left: timeline.range.in * pps, width: (timeline.range.out - timeline.range.in) * pps }} aria-hidden="true" />}
          {(timeline.markers ?? []).map((m) => (
            <button key={m.id} type="button" className="tl-marker" style={{ left: m.t * pps }} title={`${m.label} · ${fmt(m.t)}`} aria-label={`跳到标记 ${m.label}`} onPointerDown={(e) => e.stopPropagation()} onClick={() => onSeek(m.t)}>
              {m.label}
            </button>
          ))}
          {timeline.tracks.map((track) => (
            <div key={track.id} className={`tl-lane ${track.kind}${track.off ? " off" : ""}${track.locked ? " locked" : ""}`} data-track={track.id} onPointerDown={() => onSelect([])}>
              {timeline.clips
                .filter((c) => (drag?.id === c.id ? drag.trackId : c.trackId) === track.id)
                .map((c) => {
                  const shown = drag?.id === c.id ? { ...c, ...drag } : c;
                  return (
                    <div key={c.id} className={`tl-clip ${c.kind}${selected.includes(c.id) ? " on" : ""}${missing.includes(c.src) ? " lost" : ""}`} style={{ left: shown.start * pps, width: Math.max(6, shown.duration * pps) }} onPointerDown={(e) => startMove(e, c, "move")} title={`${c.name} · ${shown.duration.toFixed(2)} 秒${missing.includes(c.src) ? " · 文件找不到了" : ""}`}>
                      <span className="grip l" onPointerDown={(e) => startMove(e, c, "start")} />
                      <span className="label">
                        {c.transition.type !== "none" && <b>{TRANSITION_LABEL[c.transition.type]} · </b>}
                        {c.kind === "text" ? c.text?.content : c.name}
                        {c.ramp && ` · ${[speedOf(c), ...(c.ramp.mid ?? []).map((p) => p.speed), c.ramp.to].join("→")}×`}
                        {c.nest && " ⧉"}
                        {Object.keys(c.keys).length > 0 && " ◆"}
                        {c.blend && c.blend !== "normal" && ` · ${BLEND_MODES.find((b) => b.id === c.blend)?.label}`}
                      </span>
                      <span className="grip r" onPointerDown={(e) => startMove(e, c, "end")} />
                    </div>
                  );
                })}
            </div>
          ))}
          <div className="tl-playhead" style={{ left: time * pps }} aria-hidden="true" />
        </div>
      </div>
    </div>
  );
}

function TrackHead({ track, main, empty, ops }: { track: Track; main: boolean; empty: boolean; ops: Ops }) {
  const [name, setName] = useState(track.name);
  useEffect(() => setName(track.name), [track.name]);
  const patch = (body: Record<string, unknown>) => void ops([{ type: "update_track", id: track.id, ...body }]);
  return (
    <div className="tl-head">
      <input aria-label="轨道名字" value={name} onChange={(e) => setName(e.target.value)} onBlur={() => name.trim() && name !== track.name && patch({ name })} />
      <button type="button" className={`mini${track.locked ? " on" : ""}`} aria-pressed={track.locked} title="锁住后这条轨上的片段不能改，助手也改不了" aria-label={`锁住轨道 ${track.name}`} onClick={() => patch({ locked: !track.locked })}>
        <Sticker name="lock" size={22} off={!track.locked} />
      </button>
      <button type="button" className={`mini${track.off ? " on" : ""}`} aria-pressed={track.off} title={track.kind === "video" ? "隐藏：预览和导出都不算它" : "静音：预览和导出都不算它"} aria-label={`${track.kind === "video" ? "隐藏" : "静音"}轨道 ${track.name}`} onClick={() => patch({ off: !track.off })}>
        <Sticker name={track.kind === "video" ? "eye" : track.off ? "mute" : "sound"} size={22} off={track.kind === "video" && !!track.off} />
      </button>
      {main ? (
        <span className="mini main-mark" title="主轨：最下面那条画面轨。别的轨可以设成跟着它动" aria-label="主轨">
          主
        </span>
      ) : (
        <button type="button" className={`mini${track.follow ? " on" : ""}`} aria-pressed={!!track.follow} title={track.follow ? "跟着主轨：主轨上挪动、波纹删、波纹剪时这条轨一起动。点一下解开" : "点一下让这条轨跟着主轨：重剪画面时它一起挪（比如配音）"} aria-label={`轨道 ${track.name} 跟着主轨`} onClick={() => patch({ follow: !track.follow })}>
          {track.follow ? "连" : "断"}
        </button>
      )}
      {empty && (
        <button type="button" className="mini" title="删掉这条空轨" aria-label={`删掉轨道 ${track.name}`} onClick={() => void ops([{ type: "remove_track", id: track.id }])}>
          <Sticker name="trash" size={22} />
        </button>
      )}
    </div>
  );
}

/** 变速：开头、结尾的速度，中间可以加几个点；几种现成的曲线；下面画一条速度随时间变的线。 */
function SpeedCurve({ clip, ops }: { clip: Clip; ops: Ops }) {
  const a = speedOf(clip);
  const to = clip.ramp?.to ?? a;
  const mid = clip.ramp?.mid ?? [];
  const set = (speed: number, end: number, points: Array<{ at: number; speed: number }>) => void ops([{ type: "set_speed", id: clip.id, speed, ...(end !== speed || points.length ? { to: end } : {}), ...(points.length ? { mid: points } : {}) }]);
  const pick = (value: number, onPick: (v: number) => void, label: string) => (
    <label className="pill">
      {label}
      <select value={value} onChange={(e) => onPick(Number(e.target.value))}>
        {[...new Set([...SPEEDS, 0.3, value])].sort((x, y) => x - y).map((v) => (
          <option key={v} value={v}>
            {v}×
          </option>
        ))}
      </select>
    </label>
  );
  // 速度曲线：横轴是片段里的时间，纵轴是速度（0 到 4 倍）。
  const samples = Array.from({ length: 49 }, (_, i) => (clip.duration * i) / 48);
  const line = samples.map((t, i) => `${(i / 48) * 200},${48 - (speedAt(clip, t) / 4) * 44}`).join(" ");
  return (
    <div className="stack" style={{ gap: 6 }}>
      <div className="row">
        {pick(a, (v) => set(v, clip.ramp ? to : v, mid), clip.ramp ? "开头速度" : "速度")}
        {pick(to, (v) => set(a, v, mid), "结尾速度")}
        <label className="pill">
          现成的曲线
          <select
            value=""
            onChange={(e) => {
              const preset = RAMP_PRESETS.find((p) => p.id === e.target.value);
              if (preset) set(preset.speed, preset.to, preset.mid);
            }}
          >
            <option value="">选一个</option>
            {RAMP_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      {mid.map((p, i) => (
        <div key={`${p.at}-${i}`} className="row" style={{ gap: 6 }}>
          <Field label={`中间第 ${i + 1} 个点在`} value={Math.round(p.at * 100)} step={1} min={2} unit="%" onCommit={(v) => set(a, to, mid.map((q, k) => (k === i ? { ...q, at: Math.min(98, v) / 100 } : q)))} />
          {pick(p.speed, (v) => set(a, to, mid.map((q, k) => (k === i ? { ...q, speed: v } : q))), "速度")}
          <button type="button" className="btn quiet sm" onClick={() => set(a, to, mid.filter((_, k) => k !== i))}>
            去掉这个点
          </button>
        </div>
      ))}
      <div className="row" style={{ gap: 6 }}>
        <button
          type="button"
          className="btn sm"
          disabled={mid.length >= 6}
          onClick={() => {
            // 加在最大的空档中间，速度取那里现在的速度。
            const stops = [0, ...mid.map((p) => p.at), 1];
            let gap = 0;
            for (let k = 1; k < stops.length; k += 1) if (stops[k]! - stops[k - 1]! > stops[gap + 1]! - stops[gap]!) gap = k - 1;
            const at = Math.round(((stops[gap]! + stops[gap + 1]!) / 2) * 100) / 100;
            set(a, to, [...mid, { at, speed: Math.round(speedAtSource(clip, at * sourceUsed(clip)) * 100) / 100 }].sort((x, y) => x.at - y.at));
          }}
        >
          中间加一个点
        </button>
        {clip.ramp && (
          <button type="button" className="btn quiet sm" onClick={() => set(a, a, [])}>
            去掉变速曲线
          </button>
        )}
      </div>
      {clip.ramp && (
        <svg viewBox="0 0 200 50" style={{ width: "100%", maxWidth: 320, height: 60, background: "var(--surface)", borderRadius: 6 }} role="img" aria-label="速度随时间变化的曲线">
          <line x1="0" x2="200" y1={48 - 11} y2={48 - 11} stroke="var(--divider)" strokeDasharray="3 3" />
          <polyline points={line} fill="none" stroke="var(--ink)" strokeWidth="1.5" />
        </svg>
      )}
      {clip.ramp && <span className="meta">变速曲线：点和点之间速度匀着变（虚线是原速）。中间点的位置按用到的素材算。做了曲线的片段不能剪、不能切，要改长度先“去掉变速曲线”。声音是分段台阶式变速的，不是连续的。</span>}
    </div>
  );
}

/** 蒙版跟踪：从播放头那一刻开始，让蒙版跟着下面那块画面走。 */
function MaskTrack({ clip, timeline, local, inside }: { clip: Clip; timeline: Timeline; local: number; inside: boolean }) {
  const action = useAction();
  const [said, setSaid] = useState("");
  return (
    <div className="stack" style={{ gap: 4 }}>
      <button
        type="button"
        className="btn sm"
        style={{ alignSelf: "flex-start" }}
        disabled={action.busy}
        onClick={() =>
          void action.run(async () => {
            const r = await call<{ seconds: number; lostAt?: number; flat?: boolean }>("POST", `/api/timelines/${timeline.id}/clips/${clip.id}/track`, { from: inside ? local : 0 });
            setSaid(r.flat ? "蒙版下面那块太平了（没有花纹、没有边），没法跟。把蒙版挪到要跟的东西上再试。" : `跟了 ${r.seconds} 秒${r.lostAt !== undefined ? `，到片段第 ${r.lostAt} 秒跟丢了（可能被挡住、出画或者动太快）。后面的位置没有改，可以从那里手动打帧` : "，一直跟到片段结尾"}。`);
          })
        }
      >
        {action.busy ? "在跟踪…" : `从${inside ? `片段第 ${Math.round(local * 10) / 10} 秒` : "片段开头"}开始跟踪`}
      </button>
      <span className="meta">先把蒙版挪到要跟的东西上。程序逐帧找这一块画面去了哪，把蒙版的位置记成关键帧。只跟位置，不跟大小和转动；被挡住、出画、动太快、和背景很像时会跟丢。</span>
      {said && <span className="meta">{said}</span>}
      <ErrorNote error={action.error} />
    </div>
  );
}

function Field({ label, value, onCommit, step = 0.1, min = 0, unit = "秒" }: { label: string; value: number; onCommit: (v: number) => void; step?: number; min?: number; unit?: string }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = () => {
    const v = Number(text);
    if (Number.isFinite(v) && v >= min && v !== value) onCommit(v);
    else setText(String(value));
  };
  return (
    <label className="row" style={{ gap: 6, flexWrap: "nowrap" }}>
      <span className="meta" style={{ width: 56 }}>{label}</span>
      <input className="input sm" style={{ width: 84 }} type="number" step={step} min={min} value={text} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />
      <span className="meta">{unit}</span>
    </label>
  );
}

function Inspector({ clip, timeline, time, ops, state }: { clip: Clip; timeline: Timeline; time: number; ops: Ops; state: AppState }) {
  const [name, setName] = useState(clip.name);
  const [content, setContent] = useState(clip.text?.content ?? "");
  useEffect(() => setName(clip.name), [clip.name]);
  useEffect(() => setContent(clip.text?.content ?? ""), [clip.text?.content]);
  const action = useAction();
  const update = (patch: Record<string, unknown>) => void ops([{ type: "update_clip", id: clip.id, ...patch }]);
  const local = Math.max(0, Math.min(clip.duration, time - clip.start));
  const inside = time >= clip.start && time <= clip.start + clip.duration;
  const track = timeline.tracks.find((t) => t.id === clip.trackId)!;
  const retext = (text: NonNullable<Clip["text"]>) =>
    action.run(async () => {
      const saved = await upload(await renderText(text, timeline.width, timeline.height));
      await call("POST", `/api/timelines/${timeline.id}/ops`, { ops: [{ type: "update_clip", id: clip.id, text, src: saved.url }] });
    });

  return (
    <div className="stack" style={{ gap: 10 }}>
      {track.locked && <div className="notice warn">“{track.name}”这条轨锁住了，这个片段现在改不了。</div>}
      <div className="field">
        <label htmlFor="cl-name">片段的名字</label>
        <input id="cl-name" className="input" value={name} onChange={(e) => setName(e.target.value)} onBlur={() => name.trim() && name !== clip.name && update({ name })} />
      </div>
      {clip.nest && <NestNote clip={clip} timeline={timeline} />}
      {(clip.kind === "video" || clip.kind === "image" || clip.kind === "audio") && !clip.motion && !clip.nest && <Replace clip={clip} timeline={timeline} state={state} />}
      {clip.text && (
        <>
          <div className="field">
            <label htmlFor="cl-text">文字</label>
            <textarea id="cl-text" className="input" style={{ height: 64, padding: "8px 12px" }} value={content} onChange={(e) => setContent(e.target.value)} onBlur={() => content !== clip.text!.content && void retext({ ...clip.text!, content })} />
          </div>
          <div className="row">
            <label className="pill">
              位置
              <select value={clip.text.position} onChange={(e) => void retext({ ...clip.text!, position: e.target.value as "top" | "middle" | "bottom" })}>
                <option value="top">靠上</option>
                <option value="middle">中间</option>
                <option value="bottom">靠下</option>
              </select>
            </label>
            <label className="pill">
              字号
              <select value={clip.text.size} onChange={(e) => void retext({ ...clip.text!, size: Number(e.target.value) })}>
                {[36, 48, 64, 80, 96, 128].map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </label>
            <label className="pill">
              颜色
              <input type="color" value={clip.text.color} onChange={(e) => void retext({ ...clip.text!, color: e.target.value })} style={{ width: 28, height: 20, border: "none", background: "none", padding: 0 }} />
            </label>
          </div>
          <ErrorNote error={action.error} />
        </>
      )}

      <div className="stack">
        <Field label="开始" value={clip.start} onCommit={(v) => void ops([{ type: "move_clip", id: clip.id, start: v }])} />
        <Field label="长度" value={clip.duration} min={0.1} onCommit={(v) => void ops([{ type: "trim_clip", id: clip.id, edge: "end", to: clip.start + v }])} />
        {clip.sourceDuration !== undefined && (
          <>
            <Field label="素材起点" value={clip.offset} onCommit={(v) => void ops([{ type: "slip_clip", id: clip.id, offset: v }])} />
            <span className="meta">素材一共 {clip.sourceDuration} 秒。改“素材起点”是错位：片段的位置和长度不变，换一段内容。</span>
            <SpeedCurve clip={clip} ops={ops} />
            <span className="meta">变速不改用到哪段素材，片段在时间线上变长或变短。声音跟着变快变慢，音调不变。</span>
          </>
        )}
      </div>

      {clip.kind === "adjust" && (
        <div className="stack">
          <span className="meta">调整层：下面这几项作用在它下面所有的画面上，只在它占的这段时间里生效。想换作用的时间，拖它或者拖它的两头。</span>
          {[...GRADE_KEYS, ...TONE_KEYS].map((key) => (
            <label key={key} className="row" style={{ flexWrap: "nowrap" }}>
              <span className="meta" style={{ width: 56 }}>{GRADE_LABEL[key]}</span>
              <input type="range" min={-1} max={1} step={0.05} defaultValue={clip.color?.[key] ?? 0} key={clip.color?.[key] ?? 0} onPointerUp={(e) => update({ color: { ...NO_GRADE, ...clip.color, [key]: Number((e.target as HTMLInputElement).value) } })} onKeyUp={(e) => update({ color: { ...NO_GRADE, ...clip.color, [key]: Number((e.target as HTMLInputElement).value) } })} style={{ flex: 1 }} />
              <Num>{Math.round((clip.color?.[key] ?? 0) * 100)}</Num>
            </label>
          ))}
        </div>
      )}

      {clip.kind !== "audio" && clip.kind !== "adjust" && (
        <label className="pill">
          混合
          <select value={clip.blend ?? "normal"} onChange={(e) => update({ blend: e.target.value as BlendMode })}>
            {BLEND_MODES.map((b) => (
              <option key={b.id} value={b.id}>
                {b.label}
              </option>
            ))}
          </select>
        </label>
      )}
      {clip.kind !== "audio" && clip.kind !== "adjust" && (
        <>
          <div className="stack">
            <span className="meta">入场转场（和前面紧挨着的片段之间）</span>
            <div className="row">
              <label className="pill">
                <span className="sr">转场</span>
                <select value={clip.transition.type} onChange={(e) => update({ transition: { type: e.target.value, duration: clip.transition.duration } })}>
                  {Object.entries(TRANSITION_LABEL).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              {clip.transition.type !== "none" && <Field label="时长" value={clip.transition.duration} min={0.1} onCommit={(v) => update({ transition: { type: clip.transition.type, duration: v } })} />}
            </div>
            {clip.transition.type === "dissolve" && clip.sourceDuration !== undefined && clip.offset < clip.transition.duration && <span className="meta">交叉溶解要用到这个片段开头前面的素材，现在不够（素材起点要大于转场时长），导出时会改成淡入。</span>}
          </div>

          <div className="stack">
            <span className="meta">关键帧：把播放头停在片段里的某一刻，设一个值。两帧之间直线过渡。</span>
            {KEY_PROPS.filter((prop) => prop !== "volume" && (!prop.startsWith("mask") || clip.mask.shape !== "none")).map((prop) => (
              <KeyRow key={prop} prop={prop} clip={clip} local={local} inside={inside} ops={ops} />
            ))}
          </div>

          <div className="stack">
            <span className="meta">蒙版：只露出画面里的一块</span>
            <div className="row">
              <label className="pill">
                <span className="sr">蒙版形状</span>
                <select value={clip.mask.shape} onChange={(e) => update({ mask: { ...clip.mask, shape: e.target.value } })}>
                  <option value="none">不用</option>
                  <option value="ellipse">椭圆</option>
                  <option value="rect">矩形</option>
                </select>
              </label>
            </div>
            {clip.mask.shape !== "none" && (
              <>
                <Field label="大小" value={Math.round(clip.mask.size * 100)} step={5} min={5} unit="%" onCommit={(v) => update({ mask: { ...clip.mask, size: v / 100 } })} />
                <Field label="羽化" value={Math.round(clip.mask.feather * 100)} step={1} unit="%" onCommit={(v) => update({ mask: { ...clip.mask, feather: v / 100 } })} />
                <Field label="中心左右" value={Math.round((clip.mask.x ?? 0.5) * 100)} step={1} unit="%" onCommit={(v) => update({ mask: { ...clip.mask, x: Math.min(100, v) / 100 } })} />
                <Field label="中心上下" value={Math.round((clip.mask.y ?? 0.5) * 100)} step={1} unit="%" onCommit={(v) => update({ mask: { ...clip.mask, y: Math.min(100, v) / 100 } })} />
                <span className="meta">想让蒙版放大缩小、挪来挪去，在上面“关键帧”里给“蒙版大小”“蒙版左右”“蒙版上下”打帧（打了帧以后上面两个“中心”就不起作用了）。</span>
                {clip.kind === "video" && <MaskTrack clip={clip} timeline={timeline} local={local} inside={inside} />}
              </>
            )}
          </div>
        </>
      )}

      {(clip.kind === "video" || clip.kind === "image") && (
        <div className="stack">
          <span className="meta">抠像：把绿幕或蓝幕变透明，露出下面的画面</span>
          <div className="row">
            <label className="pill">
              <span className="sr">抠像</span>
              <select value={clip.chroma ? (CHROMA_PRESETS.find((p) => p.color === clip.chroma!.color)?.color ?? "custom") : "none"} onChange={(e) => update({ chroma: e.target.value === "none" ? null : { similarity: 0.15, blend: 0.08, ...clip.chroma, color: e.target.value === "custom" ? (clip.chroma?.color ?? "#00ff00") : e.target.value } })}>
                <option value="none">不抠</option>
                {CHROMA_PRESETS.map((p) => (
                  <option key={p.color} value={p.color}>
                    {p.label}
                  </option>
                ))}
                {clip.chroma && !CHROMA_PRESETS.some((p) => p.color === clip.chroma!.color) && <option value="custom">自选颜色</option>}
              </select>
            </label>
            {clip.chroma && (
              <label className="pill">
                颜色
                <input type="color" value={clip.chroma.color} onChange={(e) => update({ chroma: { ...clip.chroma, color: e.target.value } })} style={{ width: 28, height: 20, border: "none", background: "none", padding: 0 }} />
              </label>
            )}
          </div>
          {clip.chroma && (
            <>
              <Field label="抠多少" value={Math.round(clip.chroma.similarity * 100)} step={1} min={1} unit="%" onCommit={(v) => update({ chroma: { ...clip.chroma, similarity: v / 100 } })} />
              <Field label="边缘过渡" value={Math.round(clip.chroma.blend * 100)} step={1} unit="%" onCommit={(v) => update({ chroma: { ...clip.chroma, blend: v / 100 } })} />
              <span className="meta">预览里的抠像是近似的，只认绿和蓝；边缘和别的颜色以导出的文件为准。</span>
            </>
          )}
        </div>
      )}

      {(clip.kind === "audio" || clip.hasAudio) && (
        <div className="stack">
          <span className="meta">声音</span>
          <label className="row" style={{ flexWrap: "nowrap" }}>
            <span className="meta" style={{ width: 56 }}>音量</span>
            <input type="range" min={0} max={2} step={0.05} defaultValue={clip.volume} key={clip.volume} onPointerUp={(e) => update({ volume: Number((e.target as HTMLInputElement).value) })} onKeyUp={(e) => update({ volume: Number((e.target as HTMLInputElement).value) })} style={{ flex: 1 }} />
            <Num>{Math.round(clip.volume * 100)}%</Num>
          </label>
          <Field label="淡入" value={clip.fadeIn} onCommit={(v) => update({ fadeIn: v })} />
          <Field label="淡出" value={clip.fadeOut} onCommit={(v) => update({ fadeOut: v })} />
          <KeyRow prop="volume" clip={clip} local={local} inside={inside} ops={ops} />
          {clip.sourceDuration !== undefined && (
            <div className="row">
              {timeline.beats?.clipId === clip.id ? (
                <>
                  <span className="meta">
                    节拍：每分钟 <Num>{timeline.beats.bpm}</Num> 拍。标尺上的细线就是拍子，拖片段时会吸上去。
                  </span>
                  <button type="button" className="btn quiet sm" onClick={() => void ops([{ type: "set_beats", beats: null }])}>
                    去掉
                  </button>
                </>
              ) : (
                <button type="button" className="btn sm" disabled={action.busy} title="分析这段声音的节奏，在标尺上标出每一拍。鼓点清楚的音乐才找得准。" onClick={() => void action.run(() => call("POST", `/api/timelines/${timeline.id}/beats`, { clipId: clip.id }))}>
                  {action.busy ? "正在找…" : "找节拍"}
                </button>
              )}
            </div>
          )}
          <span className="meta">音量线：在片段里的不同时刻打帧，音量在两帧之间直线变化，乘在上面的音量上。100% 是不变，0 是没声音。</span>
        </div>
      )}
      <p className="meta">调色和每轨效果链在“调色”“混音”两页。倒放还没做。</p>
    </div>
  );
}

/** 嵌套进来的片段：说明它是哪条时间线渲染出来的，那边改过了就提醒，能一键更新。 */
function NestNote({ clip, timeline }: { clip: Clip; timeline: Timeline }) {
  const { state } = useApp();
  const action = useAction();
  const child = state?.timelines.find((t) => t.id === clip.nest!.timelineId);
  const stale = child && child.revision !== clip.nest!.revision;
  return (
    <div className={`notice${stale ? " warn" : ""}`}>
      <div>{child ? `这是把时间线“${child.title}”渲染出来放进来的。${stale ? "那边之后改过了，这里还是旧的样子。" : "和那边现在的样子一致。"}` : "这是把另一条时间线渲染出来放进来的，那条时间线已经删了。这个片段还能照常用。"}</div>
      {stale && (
        <button type="button" className="btn sm" style={{ marginTop: 6 }} disabled={action.busy} onClick={() => void action.run(() => call("POST", `/api/timelines/${timeline.id}/nest/${clip.id}/refresh`))}>
          {action.busy ? "正在重新渲染…" : "更新成那边现在的样子"}
        </button>
      )}
      <ErrorNote error={action.error} />
    </div>
  );
}

/** 换素材：换成这个项目里的另一个文件（或者传一个），位置、长度、效果、关键帧都留着。 */
function Replace({ clip, timeline, state }: { clip: Clip; timeline: Timeline; state: AppState }) {
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const action = useAction();
  const want = clip.kind === "audio" ? "audio" : clip.kind;
  const options = [
    ...state.tasks.filter((t) => t.projectId === timeline.projectId && t.status === "succeeded").flatMap((t) => t.outputs.map((o, i) => ({ url: o.url, kind: o.kind ?? "image", name: `${t.request.prompt.slice(0, 14)}${t.outputs.length > 1 ? ` ${i + 1}` : ""}` }))),
    ...state.footage.filter((f) => f.projectId === timeline.projectId).map((f) => ({ url: f.url, kind: f.kind ?? "video", name: f.title ?? f.query.slice(0, 14) })),
  ].filter((o) => o.kind === want && o.url !== clip.src).slice(0, 40);
  const swap = (src: string) => action.run(() => call("POST", `/api/timelines/${timeline.id}/clips/${clip.id}/replace`, { src }));
  if (!open)
    return (
      <button type="button" className="btn sm" onClick={() => setOpen(true)} title="换成另一个文件，位置、长度、效果、关键帧都留着">
        换素材
      </button>
    );
  return (
    <div className="stack" style={{ gap: 6, padding: 8, borderRadius: 8, background: "var(--surface)" }}>
      <span className="meta">换成另一个{want === "audio" ? "声音" : want === "image" ? "图片" : "视频"}：位置、长度、效果、关键帧都留着；新素材短了就从头用，还不够就把片段剪短。</span>
      <div className="row">
        <select className="btn sm" aria-label="换成哪个" value="" disabled={action.busy || !options.length} onChange={(e) => e.target.value && void swap(e.target.value)}>
          <option value="">{options.length ? "从这个项目里挑" : "这个项目里没有别的同类素材"}</option>
          {options.map((o) => (
            <option key={o.url} value={o.url}>
              {o.name}
            </option>
          ))}
        </select>
        <button type="button" className="btn sm" disabled={action.busy} onClick={() => input.current?.click()}>
          传一个
        </button>
        <button type="button" className="btn quiet sm" onClick={() => setOpen(false)}>
          不换了
        </button>
      </div>
      <input
        ref={input}
        type="file"
        accept={want === "audio" ? "audio/*" : want === "image" ? "image/png,image/jpeg,image/webp" : "video/*"}
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void action.run(async () => call("POST", `/api/timelines/${timeline.id}/clips/${clip.id}/replace`, { src: (await upload(file)).url }));
        }}
      />
      <ErrorNote error={action.error} />
    </div>
  );
}

function KeyRow({ prop, clip, local, inside, ops }: { prop: KeyProp; clip: Clip; local: number; inside: boolean; ops: Ops }) {
  const keys = clip.keys[prop] ?? [];
  const here = keys.find((k) => Math.abs(k.t - local) < 0.03);
  const current = valueAt(clip, prop, local);
  const percent = prop !== "x" && prop !== "y";
  const set = (v: number | null) => void ops([{ type: "set_key", id: clip.id, prop, t: Math.round(local * 100) / 100, v }]);
  const last = here && keys[keys.length - 1] === here;
  return (
    <div className="row between" style={{ flexWrap: "nowrap" }}>
      <Field label={KEY_LABEL[prop]} value={Math.round(current * 100)} step={5} min={-200} unit={percent ? "%" : "% 画面"} onCommit={(v) => inside && set(v / 100)} />
      <span className="row" style={{ gap: 4, flexWrap: "nowrap" }}>
        <span className="meta">{keys.length ? `${keys.length} 帧` : "没有"}</span>
        {here && !last && (
          <select className="btn sm" aria-label={`${KEY_LABEL[prop]}从这一帧到下一帧怎么变`} title="从这一帧到下一帧怎么变" value={here.ease ?? "linear"} onChange={(e) => void ops([{ type: "set_key", id: clip.id, prop, t: here.t, v: here.v, ease: e.target.value }])}>
            {EASES.map((e) => (
              <option key={e.id} value={e.id}>
                {e.label}
              </option>
            ))}
          </select>
        )}
        {here ? (
          <button type="button" className="btn quiet sm" onClick={() => set(null)}>
            删这一帧
          </button>
        ) : (
          <button type="button" className="btn sm" disabled={!inside} title={inside ? "在播放头这一刻记下现在的值" : "先把播放头移到这个片段里"} onClick={() => set(current)}>
            打一帧
          </button>
        )}
      </span>
    </div>
  );
}

function MarkerRow({ marker, ops, onSeek }: { marker: Marker; ops: Ops; onSeek: (t: number) => void }) {
  const [label, setLabel] = useState(marker.label);
  useEffect(() => setLabel(marker.label), [marker.label]);
  return (
    <div className="row" style={{ gap: 6, flexWrap: "nowrap" }}>
      <button type="button" className="btn quiet sm" onClick={() => onSeek(marker.t)} title="跳到这里">
        <Num>{fmt(marker.t)}</Num>
      </button>
      <input className="input sm" style={{ flex: 1, minWidth: 0 }} aria-label={`标记 ${fmt(marker.t)} 的名字`} value={label} onChange={(e) => setLabel(e.target.value)} onBlur={() => label.trim() && label !== marker.label && void ops([{ type: "update_marker", id: marker.id, label }])} onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />
      <button type="button" className="mini" title="删掉这个标记" aria-label={`删掉标记 ${marker.label}`} onClick={() => void ops([{ type: "remove_marker", id: marker.id }])}>
        <Sticker name="trash" size={22} />
      </button>
    </div>
  );
}

function Settings({ timeline, selected, ops, onSeek }: { timeline: Timeline; selected: number; ops: Ops; onSeek: (t: number) => void }) {
  const [title, setTitle] = useState(timeline.title);
  useEffect(() => setTitle(timeline.title), [timeline.title]);
  const action = useAction();
  const patch = (body: Record<string, unknown>) => void action.run(() => call("PATCH", `/api/timelines/${timeline.id}`, body));
  const ratio = ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"].find((r) => {
    const [w, h] = r.split(":").map(Number);
    return Math.abs(w! / h! - timeline.width / timeline.height) < 0.01;
  });
  return (
    <div className="stack" style={{ gap: 10 }}>
      <p className="muted">{selected > 1 ? `选中了 ${selected} 个片段，可以一起提走或抽掉。` : "点一个片段看它的属性。拖片段挪位置，拖两头修剪，按 S 在播放头切开。"}</p>
      <div className="field">
        <label htmlFor="tl-title">这条时间线的名字</label>
        <input id="tl-title" className="input" value={title} onChange={(e) => setTitle(e.target.value)} onBlur={() => title.trim() && title !== timeline.title && patch({ title })} />
      </div>
      <div className="row">
        <label className="pill">
          画幅
          <select value={ratio ?? ""} onChange={(e) => e.target.value && patch({ ratio: e.target.value })}>
            {!ratio && <option value="">自定义</option>}
            {["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"].map((r) => (
              <option key={r}>{r}</option>
            ))}
          </select>
        </label>
        <label className="pill">
          帧率
          <select value={timeline.fps} onChange={(e) => patch({ fps: Number(e.target.value) })}>
            {[24, 25, 30, 50, 60].map((f) => (
              <option key={f}>{f}</option>
            ))}
          </select>
        </label>
      </div>
      <span className="meta">换画幅不会重新构图：素材按原来的比例放进新画面，放不满的地方是黑的。</span>
      <div className="hr" />
      <span className="sec-title">标记</span>
      {(timeline.markers ?? []).length === 0 ? <span className="meta">还没有标记。把播放头挪到要记的地方，按 M。标记能吸附，助手也看得见。</span> : (timeline.markers ?? []).map((m) => <MarkerRow key={m.id} marker={m} ops={ops} onSeek={onSeek} />)}
      <button type="button" className="btn quiet sm" style={{ alignSelf: "flex-start" }} onClick={() => window.confirm(`删除时间线“${timeline.title}”？它的版本也会一起删掉，找不回来。素材和导出的文件不受影响。`) && void action.run(() => call("DELETE", `/api/timelines/${timeline.id}`))}>
        删除这条时间线
      </button>
      <ErrorNote error={action.error} />
    </div>
  );
}

function ExportPanel({ timeline, state }: { timeline: Timeline; state: AppState }) {
  const [short, setShort] = useState(1080);
  const action = useAction();
  const mine = state.exports.filter((e) => e.timelineId === timeline.id);
  const total = timelineDuration(timeline);
  return (
    <div className="stack" style={{ gap: 10 }}>
      {!state.ffmpeg.available && <div className="notice warn">这台电脑上没有找到 ffmpeg，导不出视频。装好 ffmpeg（在命令行里能直接运行 ffmpeg）后重启本程序。剪辑不受影响。</div>}
      <div className="row">
        <label className="pill">
          清晰度
          <select value={short} onChange={(e) => setShort(Number(e.target.value))}>
            {[480, 720, 1080, 1440, 2160].map((s) => (
              <option key={s} value={s}>
                {s === 2160 ? "4K" : `${s}p`}
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="btn primary" disabled={!state.ffmpeg.available || total === 0 || action.busy || mine.some((e) => e.status === "running")} onClick={() => void action.run(() => call("POST", `/api/timelines/${timeline.id}/export`, { short }))}>
          导出 MP4
        </button>
      </div>
      <span className="meta">
        {total > 0 ? `一共 ${total.toFixed(1)} 秒，${timeline.fps} 帧。在本机渲染，不花钱。` : "时间线是空的。"}
        {state.ffmpeg.version ? ` ffmpeg ${state.ffmpeg.version}` : ""}
      </span>
      <ErrorNote error={action.error} />
      {mine.map((record) => (
        <ExportRow key={record.id} record={record} />
      ))}
      <p className="meta">
        一次按几个平台各导一份、自己的编码预设、发布包、字幕和别的剪辑软件的工程文件，在<Link to="/edit/delivery">交付</Link>里。
      </p>
    </div>
  );
}

export function ExportRow({ record }: { record: ExportRecord }) {
  const action = useAction();
  return (
    <article className="stack" style={{ padding: 10, borderRadius: 10, background: "var(--surface)" }}>
      <div className="row between">
        <span className="name">
          {record.preset ? `${record.preset} · ` : ""}
          {record.width}×{record.height}
        </span>
        <span className={`tag ${record.status === "succeeded" ? "ok" : record.status === "failed" ? "bad" : record.status === "running" ? "ink" : ""}`}>{{ queued: "排队中", running: record.step ?? `导出中 ${record.progress}%`, succeeded: "导好了", failed: "没成功", cancelled: "已取消" }[record.status]}</span>
      </div>
      {record.status === "running" && (
        <div className="bar" aria-hidden="true">
          <div style={{ width: `${record.progress}%` }} />
        </div>
      )}
      {record.url && <video src={record.url} controls preload="metadata" style={{ width: "100%", maxHeight: 260, borderRadius: 8, background: "var(--ink)" }} aria-label="导出的视频" />}
      {record.check && (
        <span className="meta">
          核对过文件：{record.check.seconds.toFixed(2)} 秒，{record.check.width}×{record.check.height}，{record.check.hasAudio ? "有声音" : "没有声音"}
          {record.bytes ? `，${(record.bytes / 1e6).toFixed(1)} MB` : ""}
          {typeof record.check.loudness === "number" ? `，响度 ${record.check.loudness.toFixed(1)} LUFS` : ""}
          {record.check.problems.length === 0 ? "。和时间线对得上。" : ""}
        </span>
      )}
      {record.status === "succeeded" && !record.check && <span className="meta">没有 ffprobe，导出的文件没有核对。</span>}
      {[...(record.check?.problems ?? []), ...record.notes].map((note) => (
        <div key={note} className="notice warn" style={{ fontWeight: 400 }}>
          {note}
        </div>
      ))}
      {record.error && <ErrorNote error={record.error} />}
      <div className="row">
        {record.url && (
          <a className="btn sm primary" href={record.url} download={record.filename ?? `${record.title}.mp4`}>
            下载
          </a>
        )}
        {record.status === "running" || record.status === "queued" ? (
          <button type="button" className="btn sm" onClick={() => void action.run(() => call("POST", `/api/exports/${record.id}/cancel`))}>
            取消
          </button>
        ) : (
          <button type="button" className="btn quiet sm" onClick={() => void action.run(() => call("DELETE", `/api/exports/${record.id}`))}>
            删掉{record.url ? "这个文件" : "这条记录"}
          </button>
        )}
      </div>
      <ErrorNote error={action.error} />
    </article>
  );
}

export function Versions({ timeline }: { timeline: Timeline }) {
  const [name, setName] = useState("");
  const action = useAction();
  const base = `/api/timelines/${timeline.id}/versions`;
  return (
    <div className="stack" style={{ gap: 10 }}>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          void action.run(async () => {
            await call("POST", base, { name });
            setName("");
          });
        }}
      >
        <input className="input" style={{ flex: 1 }} aria-label="版本的名字" placeholder="给这一版起个名字，比如：粗剪完成" value={name} onChange={(e) => setName(e.target.value)} />
        <button type="submit" className="btn primary" disabled={action.busy}>
          存一版
        </button>
      </form>
      <span className="meta">助手动手改之前会自动留一版；恢复到某一版之前，也会先把当时的样子存下来。最多留 30 版，满了先挤掉最旧的自动留底。</span>
      <ErrorNote error={action.error} />
      {timeline.versions.length === 0 && <p className="muted">还没有存过版本。</p>}
      {timeline.versions.map((v) => (
        <div key={v.id} className="stack" style={{ padding: "8px 0", borderTop: "1px solid var(--divider)" }}>
          <div className="row between">
            <span className="name">{v.name}</span>
            <span className="tag">{v.kind === "auto" ? "自动" : "你存的"}</span>
          </div>
          <span className="meta">
            {new Date(v.at).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })} · {v.clips.length} 个片段，{timelineDuration(v).toFixed(1)} 秒
          </span>
          <div className="row">
            <button type="button" className="btn sm" disabled={action.busy} onClick={() => void action.run(() => call("POST", `${base}/${v.id}/restore`))}>
              恢复到这一版
            </button>
            <button type="button" className="btn quiet sm" disabled={action.busy} onClick={() => void action.run(() => call("DELETE", `${base}/${v.id}`))}>
              删掉
            </button>
          </div>
        </div>
      ))}
      <p className="meta">一直在改的话，每 10 分钟自动留一版（标着“自动”），留的是改之前的样子。</p>
    </div>
  );
}

function Assistant({ timeline, state, selected }: { timeline: Timeline; state: AppState; selected: string[] }) {
  const action = useAction();
  const session = state.chats.find((c) => c.timelineId === timeline.id);
  const names = useMemo(() => selected.flatMap((id) => timeline.clips.find((c) => c.id === id)?.name ?? []), [selected, timeline.clips]);
  if (!state.assistantModelId) {
    return (
      <div className="notice warn stack">
        <span>助手需要一个能调用工具的对话模型。接好后在模型列表里点“测一下”。</span>
        <Link to="/settings/models" className="btn primary sm">
          去接模型
        </Link>
      </div>
    );
  }
  if (!session) {
    return (
      <div className="stack" style={{ gap: 10 }}>
        <p className="muted">助手能看到每条轨上有哪些片段、多长、怎么接的，但它看不了画面、听不了声音。它要改时间线时会先把打算怎么改给你看；锁住的轨道它改不了。</p>
        <button type="button" className="btn primary" disabled={action.busy} onClick={() => void action.run(() => call<ChatSession>("POST", "/api/chats", { projectId: timeline.projectId, timelineId: timeline.id }))}>
          叫助手来
        </button>
        <ErrorNote error={action.error} />
      </div>
    );
  }
  return (
    <>
      <span className="meta">{names.length ? `正在看：${names.join("、")}` : "没选片段时，助手看的是整条时间线"}</span>
      <Thread session={session} state={state} selected={selected} compact hint="比如：把每个镜头都剪到 3 秒以内；或者选中一个片段说“给它加个交叉溶解”。" />
    </>
  );
}
