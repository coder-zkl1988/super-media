import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router";
import {
  REFRAME_LABEL,
  presetList,
  deliveryFrame,
  diffItems,
  timelineDuration,
  type Clip,
  type Reframe,
  type Timeline,
} from "@super-media/core";
import { call, upload, useAction, useApp, type AppState, type ExportRecord } from "../api";
import { ErrorNote, Num, Seg } from "../ui";
import { voicesOf } from "./Audio";
import { ExportRow, Versions, fmt, rememberTimeline, renderText } from "./Edit";
import { Stage, type Playback } from "./Finish";

/* 动效在 Motion.tsx 里。 */
export { MotionPage } from "./Motion";

/* ───────────────────────── 版本与审片 ───────────────────────── */

export function VersionsPage() {
  return (
    <Stage title="版本与审片" lead="存版本、看两版之间差在哪、对着时间码记意见。" below={(ctx) => <Review timeline={ctx.timeline} play={ctx.play} />}>
      {(ctx) => <VersionsPanel timeline={ctx.timeline} />}
    </Stage>
  );
}

function Review({ timeline, play }: { timeline: Timeline; play: Playback }) {
  const [text, setText] = useState("");
  const [copied, setCopied] = useState(false);
  const action = useAction();
  const navigate = useNavigate();
  const { state } = useApp();
  const canEdit = state?.settings.agent?.timeline !== false;
  /** 把待处理的意见交给这条时间线的助手，然后去剪辑页看它怎么改。它要改时会先给你看。 */
  const fix = () =>
    action.run(async () => {
      await call("POST", `/api/timelines/${timeline.id}/review-fix`);
      rememberTimeline(timeline.id);
      navigate("/edit?side=assistant");
    });
  const comments = timeline.comments ?? [];
  const base = `/api/timelines/${timeline.id}/comments`;
  const open = comments.filter((c) => !c.done).length;
  const copy = async () => {
    await navigator.clipboard.writeText(comments.map((c) => `${c.done ? "[已处理]" : "[待处理]"} ${fmt(c.t)} ${c.text}`).join("\n"));
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <section className="card" aria-label="审片意见">
      <div className="row between">
        <span className="name">
          审片意见 {comments.length > 0 && <Num>{open}</Num>}
          {comments.length > 0 && <span className="meta"> 条待处理，共 {comments.length} 条</span>}
        </span>
        {comments.length > 0 && (
          <div className="row" style={{ gap: 4 }}>
            <button type="button" className="btn sm" disabled={action.busy || open === 0 || !canEdit} title={canEdit ? "把待处理的意见交给剪辑助手，它改之前会先给你看" : "你在设置里关掉了“可以改时间线”"} onClick={() => void fix()}>
              让智能体按意见改
            </button>
            <button type="button" className="btn quiet sm" onClick={() => void copy()}>
              {copied ? "已复制" : "复制成文字"}
            </button>
          </div>
        )}
      </div>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          void action.run(async () => {
            await call("POST", base, { t: play.time, text });
            setText("");
          });
        }}
      >
        <span className="tag ink">{fmt(play.time)}</span>
        <input className="input" style={{ flex: 1 }} aria-label="意见" placeholder="把播放头停在有问题的地方，写下意见" value={text} onChange={(e) => setText(e.target.value)} />
        <button type="submit" className="btn primary" disabled={action.busy || !text.trim()}>
          记一条
        </button>
      </form>
      <ErrorNote error={action.error} />
      {comments.map((c) => (
        <div key={c.id} className={`review-row${c.done ? " done" : ""}`}>
          <input type="checkbox" checked={c.done} aria-label={`“${c.text}”处理完了`} onChange={(e) => void action.run(() => call("PATCH", `${base}/${c.id}`, { done: e.target.checked }))} />
          <button type="button" className="tag" onClick={() => play.seek(c.t)} title="跳到这一刻">
            {fmt(c.t)}
          </button>
          <span className="review-text">{c.text}</span>
          <button type="button" className="btn quiet sm" onClick={() => void action.run(() => call("DELETE", `${base}/${c.id}`))}>
            删掉
          </button>
        </div>
      ))}
      <span className="meta">意见存在这条时间线上，撤销和恢复版本都不会动它。本程序只在这台电脑上运行，没有做发给别人看的审片链接；要给别人看，先导出一版发过去，再把他们的意见记在这里。</span>
    </section>
  );
}

function VersionsPanel({ timeline }: { timeline: Timeline }) {
  const action = useAction();
  const options = [{ id: "now", name: "现在" }, ...timeline.versions.map((v) => ({ id: v.id, name: `${v.name}（${new Date(v.at).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}）` }))];
  const [from, setFrom] = useState(timeline.versions[0]?.id ?? "now");
  const [to, setTo] = useState("now");
  const state = (id: string) => (id === "now" ? timeline : timeline.versions.find((v) => v.id === id));
  const a = state(from);
  const b = state(to);
  const diff = useMemo(() => (a && b && a !== b ? diffItems(a, b) : null), [a, b]);
  // 只有“从某一版到现在”时，才能把现在的某一处撤回成那一版的样子。
  const revertable = from !== "now" && to === "now";
  return (
    <div className="stack" style={{ gap: 12 }}>
      <Versions timeline={timeline} />
      <div className="hr" />
      <span className="name">两版之间差在哪</span>
      <div className="row">
        <label className="pill">
          从
          <select value={from} onChange={(e) => setFrom(e.target.value)}>
            {options.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </select>
        </label>
        <label className="pill">
          到
          <select value={to} onChange={(e) => setTo(e.target.value)}>
            {options.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      {timeline.versions.length === 0 && <p className="muted">先存一版，才有得比。</p>}
      {diff && diff.length === 0 && <p className="muted">这两版的片段和轨道完全一样。</p>}
      {diff && diff.length > 0 && (
        <ul className="diff">
          {diff.map((item) => (
            <li key={item.key} className={revertable ? "diff-row" : undefined}>
              <span>{item.text}</span>
              {revertable && (
                <button type="button" className="btn quiet sm" disabled={action.busy} title="只把这一处改回那一版的样子，别的不动" onClick={() => void action.run(() => call("POST", `/api/timelines/${timeline.id}/versions/${from}/revert`, { key: item.key }))}>
                  撤回这一条
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {diff && diff.length > 0 && !revertable && <span className="meta">把“到”选成“现在”，就能一条一条撤回。</span>}
      <span className="meta">比的是片段和轨道。整条片子的调色和响度设置不在版本里。撤回一条也能用“撤销”退回来。</span>
      <div className="hr" />
      <span className="name">另一种剪法</span>
      <span className="meta">复制成一条新的时间线去试，这一条不动。两条都留着，哪条好用哪条。</span>
      <button type="button" className="btn sm" style={{ alignSelf: "flex-start" }} disabled={action.busy} onClick={() => void action.run(() => call("POST", `/api/timelines/${timeline.id}/duplicate`))}>
        复制这条时间线
      </button>
      <ErrorNote error={action.error} />
    </div>
  );
}

/* ───────────────────────── 交付 ───────────────────────── */

export function DeliveryPage() {
  return (
    <Stage title="交付" lead="一条片子按几个平台的规格各导一份，导完逐个核对。" below={(ctx) => <Batches timeline={ctx.timeline} state={ctx.state} />}>
      {(ctx) => <DeliveryPanel timeline={ctx.timeline} state={ctx.state} />}
    </Stage>
  );
}

function Batches({ timeline, state }: { timeline: Timeline; state: AppState }) {
  const mine = state.exports.filter((e) => e.timelineId === timeline.id);
  if (!mine.length) return null;
  return (
    <section className="card" aria-label="导出的文件">
      <span className="name">导出的文件</span>
      <div className="grid results">
        {mine.map((record) => (
          <div key={record.id} className="stack">
            <ExportRow record={record} />
            {record.check?.checks && <Checks record={record} />}
          </div>
        ))}
      </div>
    </section>
  );
}

function Checks({ record }: { record: ExportRecord }) {
  return (
    <ul className="checks" aria-label="读回文件核对的结果">
      {record.check!.checks!.map((c) => (
        <li key={c.text} className={c.ok ? "ok" : "bad"}>
          <span aria-hidden="true">{c.ok ? "✓" : "✕"}</span> {c.text}
        </li>
      ))}
    </ul>
  );
}

function DeliveryPanel({ timeline, state }: { timeline: Timeline; state: AppState }) {
  const [tab, setTab] = useState<"export" | "subtitles" | "credits" | "handoff">("export");
  return (
    <div className="stack" style={{ gap: 12 }}>
      <Seg
        label="交付"
        value={tab}
        onChange={setTab}
        small
        options={[
          { value: "export", label: "批量导出" },
          { value: "subtitles", label: "翻译和配音" },
          { value: "credits", label: "清单" },
          { value: "handoff", label: "工程文件" },
        ]}
      />
      {tab === "export" && <BatchExport timeline={timeline} state={state} />}
      {tab === "subtitles" && <Localize timeline={timeline} state={state} />}
      {tab === "credits" && <Credits timeline={timeline} />}
      {tab === "handoff" && <Handoff timeline={timeline} />}
    </div>
  );
}

function BatchExport({ timeline, state }: { timeline: Timeline; state: AppState }) {
  const [picked, setPicked] = useState<string[]>(["landscape", "portrait"]);
  const [reframe, setReframe] = useState<Reframe>("fill");
  const [platformLoudness, setPlatformLoudness] = useState(true);
  const action = useAction();
  const waiting = state.exports.filter((e) => e.timelineId === timeline.id && (e.status === "queued" || e.status === "running")).length;
  const empty = timelineDuration(timeline) <= 0;
  const presets = presetList(state.settings.deliveryPresets);
  return (
    <>
      <span className="meta">时间线是 {timeline.width}×{timeline.height}。选几个就导几个文件，排队一个一个来。</span>
      <div className="stack" style={{ gap: 6 }}>
        {presets.map((p) => {
          const frame = deliveryFrame(timeline, p, reframe);
          const on = picked.includes(p.id);
          return (
            <label key={p.id} className={`preset${on ? " on" : ""}`}>
              <input type="checkbox" checked={on} onChange={() => setPicked(on ? picked.filter((id) => id !== p.id) : [...picked, p.id])} />
              <span className="stack" style={{ gap: 1 }}>
                <span className="name">
                  {p.label} <Num>{`${frame.out.width}×${frame.out.height}`}</Num>
                </span>
                <span className="meta">{p.note}</span>
                {on && frame.note && <span className="meta warn-text">{frame.note}</span>}
              </span>
              {p.custom && (
                <button
                  type="button"
                  className="btn quiet sm"
                  style={{ marginLeft: "auto" }}
                  onClick={(e) => {
                    e.preventDefault();
                    setPicked(picked.filter((id) => id !== p.id));
                    void action.run(() => call("DELETE", `/api/settings/delivery-presets/${p.id}`));
                  }}
                >
                  删掉
                </button>
              )}
            </label>
          );
        })}
      </div>
      <Seg label="画幅不一样时" value={reframe} onChange={setReframe} small options={(Object.keys(REFRAME_LABEL) as Reframe[]).map((value) => ({ value, label: REFRAME_LABEL[value].split("（")[0]! }))} />
      <span className="meta">{REFRAME_LABEL[reframe]}。裁满时取的是画面正中间，不会跟着人走。</span>
      <label className="preset" style={{ background: "none", padding: 0 }}>
        <input type="checkbox" checked={platformLoudness} onChange={(e) => setPlatformLoudness(e.target.checked)} />
        <span className="muted">按各规格常用的响度导出（短视频 −14，母版和网页 −16）</span>
      </label>
      {!platformLoudness && <span className="meta">不勾就用混音页里给整条片子设的响度{typeof timeline.loudness === "number" ? `（现在是 ${timeline.loudness}）` : "（现在没设，声音原样导出）"}。</span>}
      {!state.ffmpeg.available && <div className="notice warn">这台电脑上没有找到 ffmpeg，导不出来。</div>}
      <ErrorNote error={action.error} />
      <button type="button" className="btn primary" disabled={!state.ffmpeg.available || action.busy || picked.length === 0 || empty} onClick={() => void action.run(() => call("POST", `/api/timelines/${timeline.id}/deliver`, { presets: presets.filter((p) => picked.includes(p.id)).map((p) => p.id), reframe, platformLoudness }))}>
        导出这 <Num>{picked.filter((id) => presets.some((p) => p.id === id)).length}</Num> 个文件
      </button>
      {waiting > 0 && <span className="meta">还有 {waiting} 个在排队或者正在导。进度在左边。</span>}
      <div className="notice">这些是常用的画幅和清晰度，不是平台的官方要求。各平台对时长、文件大小的上限会变，上传前以平台当时的说明为准。要在别的剪辑软件里接着改，用“工程文件”那一栏。</div>
      <CustomPreset timeline={timeline} state={state} />
      <div className="hr" />
      <PublishPack timeline={timeline} state={state} />
    </>
  );
}

/** 自定义：编码、码率、帧率都能调，存成自己的预设，以后和内置的一起勾。 */
function CustomPreset({ timeline, state }: { timeline: Timeline; state: AppState }) {
  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState("");
  const [sized, setSized] = useState(false);
  const [width, setWidth] = useState(timeline.width);
  const [height, setHeight] = useState(timeline.height);
  const [codec, setCodec] = useState<"h264" | "h265">("h264");
  const [rate, setRate] = useState<"crf" | "kbps">("crf");
  const [crf, setCrf] = useState(20);
  const [kbps, setKbps] = useState(8000);
  const [fps, setFps] = useState("same");
  const [audio, setAudio] = useState(192);
  const [loudness, setLoudness] = useState(-14);
  const action = useAction();
  const noH265 = state.ffmpeg.h265 === false;
  if (!open) {
    return (
      <button type="button" className="preset" style={{ textAlign: "left" }} onClick={() => setOpen(true)}>
        <span className="stack" style={{ gap: 1 }}>
          <span className="name">自定义</span>
          <span className="meta">编码、码率、帧率都能调，存成你的预设</span>
        </span>
      </button>
    );
  }
  return (
    <form
      className="card stack"
      style={{ gap: 10 }}
      aria-label="自定义导出预设"
      onSubmit={(e) => {
        e.preventDefault();
        void action.run(async () => {
          await call("POST", "/api/settings/delivery-presets", { label, width: sized ? width : null, height: sized ? height : null, codec, crf, ...(rate === "kbps" ? { videoKbps: kbps } : {}), fps: fps === "same" ? null : Number(fps), audioKbps: audio, loudness });
          setOpen(false);
          setLabel("");
        });
      }}
    >
      <span className="name">自定义</span>
      <label className="field">
        <span>名字</span>
        <input className="input" value={label} placeholder="比如：客户审片用" onChange={(e) => setLabel(e.target.value)} />
      </label>
      <Seg small label="尺寸" value={sized ? "own" : "same"} onChange={(v) => setSized(v === "own")} options={[{ value: "same", label: `跟时间线（${timeline.width}×${timeline.height}）` }, { value: "own", label: "自己定" }]} />
      {sized && (
        <div className="row">
          <label className="field">
            <span>宽</span>
            <input className="input sm" type="number" min={160} max={7680} step={2} value={width} onChange={(e) => setWidth(Number(e.target.value))} />
          </label>
          <label className="field">
            <span>高</span>
            <input className="input sm" type="number" min={160} max={7680} step={2} value={height} onChange={(e) => setHeight(Number(e.target.value))} />
          </label>
        </div>
      )}
      <Seg small label="编码" value={codec} onChange={setCodec} options={[{ value: "h264", label: "H.264（哪都能放）" }, { value: "h265", label: "H.265（同画质更小）" }]} />
      {codec === "h265" && <span className={`meta${noH265 ? " warn-text" : ""}`}>{noH265 ? "这台电脑上的 ffmpeg 没带 H.265 编码器，存不了。" : "有些老电脑和网页播放器放不了 H.265。"}</span>}
      <Seg small label="控制方式" value={rate} onChange={setRate} options={[{ value: "crf", label: "按画质" }, { value: "kbps", label: "按码率" }]} />
      {rate === "crf" ? (
        <label className="field">
          <span>画质（数越小越清楚、文件越大；18 几乎看不出损失，28 明显变糊）</span>
          <input className="input sm" type="number" min={0} max={40} value={crf} onChange={(e) => setCrf(Number(e.target.value))} />
        </label>
      ) : (
        <label className="field">
          <span>视频码率（kbps，1080p 常用 6000 到 12000）</span>
          <input className="input sm" type="number" min={200} max={200000} step={100} value={kbps} onChange={(e) => setKbps(Number(e.target.value))} />
        </label>
      )}
      <div className="row">
        <label className="field">
          <span>帧率</span>
          <select className="input sm" value={fps} onChange={(e) => setFps(e.target.value)}>
            <option value="same">跟时间线（{timeline.fps}）</option>
            {[23.976, 24, 25, 29.97, 30, 50, 59.94, 60].map((f) => (
              <option key={f} value={f}>
                {f}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>声音码率</span>
          <select className="input sm" value={audio} onChange={(e) => setAudio(Number(e.target.value))}>
            {[96, 128, 160, 192, 256, 320].map((k) => (
              <option key={k} value={k}>
                {k} kbps
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>响度（LUFS）</span>
          <input className="input sm" type="number" min={-30} max={-8} step={0.5} value={loudness} onChange={(e) => setLoudness(Number(e.target.value))} />
        </label>
      </div>
      <ErrorNote error={action.error} />
      <div className="row">
        <button type="submit" className="btn primary sm" disabled={action.busy || !label.trim() || (codec === "h265" && noH265)}>
          把现在的设置存成我的预设
        </button>
        <button type="button" className="btn quiet sm" onClick={() => setOpen(false)}>
          收起
        </button>
      </div>
    </form>
  );
}

interface Pack {
  url: string;
  name: string;
  files: string[];
  size: number;
  titles: string[];
  descriptions: string[];
  note: string;
  model: string | null;
}

/** 发布包：最近一批成片、按各自尺寸截的封面、几版标题简介和署名，打成一个包。 */
function PublishPack({ timeline, state }: { timeline: Timeline; state: AppState }) {
  const [pack, setPack] = useState<Pack | null>(null);
  const action = useAction();
  const done = state.exports.filter((e) => e.timelineId === timeline.id && e.status === "succeeded" && e.batch);
  const batch = done.filter((e) => e.batch === done[0]?.batch);
  const hasChat = state.models.some((m) => m.enabled && m.category === "chat");
  const copy = (value: string) => void navigator.clipboard.writeText(value);
  return (
    <div className="stack" style={{ gap: 8 }}>
      <span className="name">发布包</span>
      {batch.length === 0 ? (
        <span className="meta">先按平台导出一批，导成功了这里才能打包。</span>
      ) : (
        <>
          <span className="meta">
            最近一批：成片 <Num>{batch.length}</Num> 个，封面 <Num>{batch.length}</Num> 张（按各自的尺寸），
            {hasChat ? "标题和简介各 3 版，等你挑" : "没接对话模型，标题和简介不会写"}，再加一份署名清单。
          </span>
          <button type="button" className="btn sm" style={{ alignSelf: "flex-start" }} disabled={action.busy || !state.ffmpeg.available} onClick={() => void action.run(async () => setPack(await call<Pack>("POST", `/api/timelines/${timeline.id}/pack`, { batch: batch[0]!.batch })))}>
            {action.busy ? "正在打包…" : "打包"}
          </button>
        </>
      )}
      <ErrorNote error={action.error} />
      {pack && (
        <div className="stack" style={{ gap: 8 }}>
          <a className="btn primary sm" style={{ alignSelf: "flex-start" }} href={pack.url} download={pack.name}>
            下载 {pack.name}（{(pack.size / 1024 / 1024).toFixed(1)} MB）
          </a>
          {pack.note && <span className="meta">{pack.note}</span>}
          {pack.titles.length > 0 && (
            <div className="stack" style={{ gap: 4 }}>
              <span className="meta">标题（{pack.model} 写的，挑一版，点一下复制）</span>
              {pack.titles.map((t) => (
                <button key={t} type="button" className="pick-line" onClick={() => copy(t)}>
                  {t}
                </button>
              ))}
            </div>
          )}
          {pack.descriptions.length > 0 && (
            <div className="stack" style={{ gap: 4 }}>
              <span className="meta">简介</span>
              {pack.descriptions.map((d) => (
                <button key={d} type="button" className="pick-line" onClick={() => copy(d)}>
                  {d}
                </button>
              ))}
            </div>
          )}
          <span className="meta">封面取的是片子三分之一处的那一帧，不合适就自己换。标题简介是模型照着片子里的字幕和片段名写的，发之前自己再看一遍。</span>
        </div>
      )}
    </div>
  );
}

function Localize({ timeline, state }: { timeline: Timeline; state: AppState }) {
  const tracks = timeline.tracks.filter((t) => t.kind === "video" && timeline.clips.some((c) => c.trackId === t.id && c.kind === "text"));
  const [trackId, setTrackId] = useState("");
  const track = tracks.find((t) => t.id === trackId) ?? tracks[0];
  const [language, setLanguage] = useState("英文");
  const [progress, setProgress] = useState<string | null>(null);
  const action = useAction();
  const speech = state.models.filter((m) => m.enabled && m.category === "speech" && m.modes.includes("tts"));
  const [modelId, setModelId] = useState("");
  const model = speech.find((m) => m.id === modelId) ?? speech[0];
  const voices = [...voicesOf(model).map((v) => ({ value: v, label: v })), ...state.assets.filter((a) => a.kind === "voice" && !a.deletedAt).map((a) => ({ value: a.id, label: `${a.name}（克隆）` }))];
  const [voice, setVoice] = useState("");
  const chosen = voices.find((v) => v.value === voice)?.value ?? voices[0]?.value ?? "";
  const dub = state.dubbing.find((d) => d.timelineId === timeline.id);

  if (!track) {
    return (
      <p className="muted">
        这条时间线上还没有字幕。先去<Link to="/edit/transcript">文字剪辑</Link>识别并把字幕加到时间线。
      </p>
    );
  }
  const lines = timeline.clips.filter((c) => c.trackId === track.id && c.kind === "text").length;
  const translate = () =>
    action.run(async () => {
      try {
        setProgress("正在翻译…");
        const rows = await call<Array<{ clipId: string; start: number; duration: number; text: string }>>("POST", `/api/timelines/${timeline.id}/translate`, { trackId: track.id, language });
        const newTrack = `v-sub-${Math.random().toString(36).slice(2, 8)}`;
        const ops: unknown[] = [{ type: "add_track", kind: "video", id: newTrack, name: `字幕（${language}）` }];
        for (const [i, row] of rows.entries()) {
          setProgress(`正在画第 ${i + 1} / ${rows.length} 行`);
          const source = timeline.clips.find((c) => c.id === row.clipId) as Clip | undefined;
          // 样式跟原来那一行一样，只换文字。拉丁字母比汉字窄，字号不用动。
          const text = { ...(source?.text ?? { size: 48, color: "#ffffff", position: "bottom" as const }), content: row.text };
          const saved = await upload(await renderText(text, timeline.width, timeline.height));
          ops.push({ type: "add_clip", kind: "text", src: saved.url, trackId: newTrack, start: row.start, duration: row.duration, name: row.text.slice(0, 12), text });
        }
        // 两种语言的字幕叠在同一个位置会糊在一起：加上译文后把原文那条轨先停用。
        ops.push({ type: "update_track", id: track.id, off: true });
        await call("POST", `/api/timelines/${timeline.id}/ops`, { ops });
      } finally {
        setProgress(null);
      }
    });

  return (
    <>
      <label className="pill" style={{ alignSelf: "flex-start" }}>
        字幕轨
        <select value={track.id} onChange={(e) => setTrackId(e.target.value)}>
          {tracks.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
              {t.off ? "（已停用）" : ""}
            </option>
          ))}
        </select>
      </label>
      <span className="meta">
        这条轨上有 <Num>{lines}</Num> 行字幕。
      </span>

      <span className="name">翻译</span>
      <div className="row">
        <label className="pill">
          翻译成
          <select value={language} onChange={(e) => setLanguage(e.target.value)}>
            {["英文", "日文", "韩文", "西班牙文", "法文", "德文", "繁体中文", "简体中文"].map((l) => (
              <option key={l}>{l}</option>
            ))}
          </select>
        </label>
        <button type="button" className="btn sm" disabled={action.busy} onClick={() => void translate()}>
          {progress ?? "翻译并加一条新字幕轨"}
        </button>
      </div>
      <span className="meta">一行对一行地翻，时间不变。译文加成一条新的轨，原文那条轨会先停用（没有删），要双语就把它再打开、挪一下位置。模型少翻一行就整个不算，不会出现字幕错位。</span>

      <div className="hr" />
      <span className="name">按字幕配音</span>
      {speech.length === 0 ? (
        <div className="notice warn">
          还没有能配音的模型。去<Link to="/settings/models">模型与接口</Link>接一个。
        </div>
      ) : (
        <>
          <div className="row">
            {speech.length > 1 && (
              <label className="pill">
                模型
                <select value={model?.id ?? ""} onChange={(e) => setModelId(e.target.value)}>
                  {speech.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className="pill">
              音色
              <select value={chosen} onChange={(e) => setVoice(e.target.value)}>
                {voices.map((v) => (
                  <option key={v.value} value={v.value}>
                    {v.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <button type="button" className="btn sm" style={{ alignSelf: "flex-start" }} disabled={action.busy || !chosen || !!dub?.running} onClick={() => void action.run(() => call("POST", `/api/timelines/${timeline.id}/dub`, { trackId: track.id, voice: chosen, modelId: model?.id }))}>
            {dub?.running ? `正在配第 ${Math.min(dub.done + 1, dub.total)} / ${dub.total} 行` : `给这 ${lines} 行配音`}
          </button>
        </>
      )}
      {dub?.running && (
        <div className="bar" aria-hidden="true">
          <div style={{ width: `${(dub.done / dub.total) * 100}%` }} />
        </div>
      )}
      {dub && !dub.running && !dub.error && <span className="meta">配好了 {dub.total - dub.notes.filter((n) => n.includes("没")).length} 行，放在一条新的声音轨上，每行对齐字幕的开始。</span>}
      {dub?.error && <div className="notice bad">{dub.error}</div>}
      {dub?.notes.map((note) => (
        <div key={note} className="notice warn" style={{ fontWeight: 400 }}>
          {note}
        </div>
      ))}
      <span className="meta">每行生成一段语音，按字数计费，花费在任务中心看得到。念不完的会加快，最多 1.5 倍；还念不完就截到下一行开始，并且告诉你是哪几行。原来的人声不会自动关，要换成配音就去混音页把那条轨停用。</span>
      <ErrorNote error={action.error} />
    </>
  );
}

function Credits({ timeline }: { timeline: Timeline }) {
  const [text, setText] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const action = useAction();
  useEffect(() => {
    void action.run(async () => setText((await call<{ text: string }>("GET", `/api/timelines/${timeline.id}/credits`)).text));
  }, [timeline.id, timeline.revision]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <>
      <span className="meta">这条片子里哪些内容是用哪个模型生成的。发布时要标注 AI 生成内容，或者要列署名时用。</span>
      <ErrorNote error={action.error} />
      {text && <pre className="credits">{text}</pre>}
      <button
        type="button"
        className="btn sm"
        style={{ alignSelf: "flex-start" }}
        disabled={!text}
        onClick={() => {
          void navigator.clipboard.writeText(text ?? "");
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }}
      >
        {copied ? "已复制" : "复制"}
      </button>
    </>
  );
}

function Handoff({ timeline }: { timeline: Timeline }) {
  const [made, setMade] = useState<{ folder: string; files: Array<{ name: string; what: string }>; notes: string[] } | null>(null);
  const action = useAction();
  return (
    <>
      <span className="meta">把这条时间线交给别的剪辑软件接着改：一份 Premiere、达芬奇、Final Cut 都认的 XML，一份剪映草稿，加上字幕文件。</span>
      <button type="button" className="btn primary" style={{ alignSelf: "flex-start" }} disabled={action.busy || timeline.clips.length === 0} onClick={() => void action.run(async () => setMade(await call("POST", `/api/timelines/${timeline.id}/handoff`)))}>
        {action.busy ? "正在写…" : "写出工程文件"}
      </button>
      <ErrorNote error={action.error} />
      {made && (
        <>
          <span className="name">写在这个文件夹里</span>
          <span className="mono">{made.folder}</span>
          <ul className="diff">
            {made.files.map((f) => (
              <li key={f.name}>
                <span className="mono">{f.name}</span>：{f.what}
              </li>
            ))}
          </ul>
          <span className="name">带不过去的</span>
          {made.notes.length === 0 && <span className="meta">这条时间线没有用到带不过去的东西。</span>}
          {made.notes.map((note) => (
            <div key={note} className="notice warn" style={{ fontWeight: 400 }}>
              {note}
            </div>
          ))}
        </>
      )}
      <div className="notice">带过去的只有：哪个素材、放在哪、用哪一段、多快、多响。素材没有复制，工程文件里记的是它们在这台电脑上的位置。XML 是照公开的 FCP7 XML 格式写的，剪映草稿是照 5.9 版的样子写的——两样都没有在对应的软件里实际打开验证过；新版剪映会给草稿加密，很可能认不了。</div>
    </>
  );
}
