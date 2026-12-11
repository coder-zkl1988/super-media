import { Fragment, useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { CAMERA_MOVES, DEFAULT_BRAND, MOTION_BLOCKS, MOTION_GROUPS, OBJECT_KIND_LABEL, SHOT_SIZES, drawMotion, estimateCost, scriptLabel, selectModel, shotState, type Pen, type Script, type Shot } from "@super-media/core";
import { call, useAction, useApp, type AppState } from "../api";
import { renderMotion } from "../motionRender";
import { FieldInput } from "./Motion";
import { Helper, LookPicks } from "../pickers";
import { ErrorNote, Media, Money, Num, Seg, StatusTag } from "../ui";
import { ScriptStatus, useScript } from "./Scenes";
import { voicesOf } from "./Audio";

const STATE_TAG: Record<ReturnType<typeof shotState>, string> = { 没出图: "", 生成中: "ink", 等你确认: "warn", 没成功: "bad", 没过: "bad", 待审: "warn", 已就绪: "ok", 待渲染: "warn" };

type View = "table" | "board" | "strip";
const VIEW_KEY = "super-media.shots-view";
const COLUMNS_KEY = "super-media.shots-columns";
/** 表格视图能选的列。镜号总是在。 */
const COLUMNS = [
  { id: "frame", label: "关键帧" },
  { id: "description", label: "画面" },
  { id: "size", label: "景别" },
  { id: "camera", label: "运镜" },
  { id: "cast", label: "出场资产" },
  { id: "line", label: "对白 · 旁白" },
  { id: "seconds", label: "时长" },
  { id: "state", label: "状态" },
  { id: "acceptance", label: "验收要求" },
] as const;
type ColumnId = (typeof COLUMNS)[number]["id"];
const DEFAULT_COLUMNS: ColumnId[] = ["frame", "description", "size", "camera", "cast", "line", "seconds", "state"];

function remembered<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}
function remember(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // 存不了就只在这次打开期间记住。
  }
}

const pad = (n: number) => String(n).padStart(2, "0");
/** 镜头画面的尺寸：短边 1080，按剧本的画幅。 */
function frameSize(ratio: string): { width: number; height: number } {
  const [w, h] = ratio.split(":").map(Number) as [number, number];
  const even = (n: number) => Math.round(n / 2) * 2;
  return w >= h ? { width: even((1080 * w) / h), height: 1080 } : { width: 1080, height: even((1080 * h) / w) };
}

/** 镜头表：每个镜头的画面、景别、运镜、出场资产和验收要求；批量出关键帧，出完自动审看。 */
export function Shots() {
  const { state, project } = useApp();
  const { scripts, script, pick } = useScript();
  const [selected, setSelected] = useState<string[]>([]);
  const action = useAction();
  const navigate = useNavigate();
  const [skipped, setSkipped] = useState<Array<{ shotId: string; reason: string }>>([]);
  const [view, setViewState] = useState<View>(() => remembered(VIEW_KEY, "board"));
  const [columns, setColumnsState] = useState<ColumnId[]>(() => remembered(COLUMNS_KEY, DEFAULT_COLUMNS));
  const [open, setOpen] = useState<string | null>(null);
  const setView = (next: View) => (setViewState(next), remember(VIEW_KEY, next));
  const setColumns = (next: ColumnId[]) => (setColumnsState(next), remember(COLUMNS_KEY, next));
  if (!state || !project) return <main className="page" aria-busy="true" />;

  if (!script || script.scenes.length === 0) {
    return (
      <main className="page">
        <section className="card" style={{ flex: 1, alignItems: "flex-start" }}>
          <h1 className="title-xl">还没有镜头</h1>
          <p className="muted">{script ? `“${script.title}”还没有划场。` : "先有一份剧本。"}镜头是从剧本里一场一场拆出来的。</p>
          <Link className="btn primary" to="/story/scenes">
            去剧本划场
          </Link>
        </section>
      </main>
    );
  }

  const statusOf = (taskId: string) => state.tasks.find((t) => t.id === taskId)?.status;
  const states = script.shots.map((shot) => shotState(shot, statusOf));
  const count = (name: (typeof states)[number]) => states.filter((s) => s === name).length;
  const imageModel = selectModel(state.models, { category: "image", mode: "text-to-image", preference: state.settings.preference.image }).chosen?.model;
  const targets = (selected.length ? selected : script.shots.filter((_, i) => states[i] === "没出图" || states[i] === "没成功" || states[i] === "没过").map((s) => s.id)).filter((id) => script.shots.find((s) => s.id === id)?.kind !== "motion");
  const estimate = imageModel ? estimateCost(imageModel, targets.length) : null;
  const seconds = script.shots.reduce((sum, s) => sum + s.seconds, 0);
  const adopted = script.objects.filter((o) => o.status === "adopted");
  const busy = !!script.working || action.busy;

  const batch = () =>
    action.run(async () => {
      const result = await call<{ started: number; skipped: Array<{ shotId: string; reason: string }> }>("POST", `/api/scripts/${script.id}/keyframes`, { shotIds: targets });
      setSkipped(result.skipped);
      setSelected([]);
    });

  return (
    <main className="page" style={{ maxWidth: 1400 }}>
      <div className="col main">
        <div className="row between" style={{ alignItems: "flex-end" }}>
          <div className="stack" style={{ gap: 4 }}>
            <span className="kicker">STORYBOARD</span>
            <h1 className="title-xl">镜头表</h1>
          </div>
          <div className="row">
            {scripts.length > 1 && (
              <label className="pill">
                剧本
                <select value={script.id} onChange={(e) => pick(e.target.value)}>
                  {scripts.map((s) => (
                    <option key={s.id} value={s.id}>
                      {scriptLabel(s)}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className="pill">
              画幅
              <select value={script.ratio} onChange={(e) => void action.run(() => call("PATCH", `/api/scripts/${script.id}`, { ratio: e.target.value }))}>
                {["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"].map((r) => (
                  <option key={r}>{r}</option>
                ))}
              </select>
            </label>
            <Link className="btn sm" to="/story/scenes">
              去改剧本和划场
            </Link>
          </div>
        </div>
        <ScriptStatus script={script} />
        <ErrorNote error={action.error} />
        {skipped.length > 0 && (
          <div className="notice warn" style={{ fontWeight: 400 }}>
            有 {skipped.length} 个镜头没有发出去：
            {skipped.map((s) => (
              <div key={s.shotId}>
                镜头 {String(script.shots.findIndex((x) => x.id === s.shotId) + 1).padStart(2, "0")}：{s.reason}
              </div>
            ))}
          </div>
        )}

        <div className="row between" style={{ gap: 8 }}>
          <Seg
            label="怎么看"
            value={view}
            onChange={setView}
            options={[
              { value: "table", label: "表格" },
              { value: "board", label: "故事板" },
              { value: "strip", label: "胶片条" },
            ]}
          />
          <span className="row" style={{ gap: 6 }}>
            <span className="meta">
              已选 <Num>{selected.length}</Num> / <Num>{script.shots.length}</Num>
            </span>
            <button type="button" className="btn quiet sm" onClick={() => setSelected(selected.length === script.shots.length ? [] : script.shots.map((s) => s.id))}>
              {selected.length === script.shots.length ? "全不选" : "全选"}
            </button>
            {view === "table" && <ColumnPicker columns={columns} onChange={setColumns} />}
          </span>
        </div>

        {view === "table" && (
          <ShotTable script={script} state={state} columns={columns} open={open} onOpen={setOpen} selected={selected} onSelect={setSelected} statusOf={statusOf} />
        )}
        {view === "strip" && <FilmStrip script={script} state={state} open={open} onOpen={setOpen} statusOf={statusOf} />}
        {view !== "board" && open && script.shots.some((s) => s.id === open) && (
          <ShotCard
            key={open}
            shot={script.shots.find((s) => s.id === open)!}
            number={script.shots.findIndex((s) => s.id === open) + 1}
            script={script}
            state={state}
            status={shotState(script.shots.find((s) => s.id === open)!, statusOf)}
            checked={selected.includes(open)}
            onCheck={(on) => setSelected(on ? [...selected, open] : selected.filter((x) => x !== open))}
          />
        )}

        {view === "board" && script.scenes.map((scene, i) => {
          const shots = script.shots.filter((s) => s.sceneId === scene.id);
          return (
            <section key={scene.id} className="stack" style={{ gap: 8 }} aria-label={`第 ${i + 1} 场`}>
              <div className="row between">
                <div className="row">
                  <span className="tag ink">场 {i + 1}</span>
                  <h2 className="sec-title">{scene.title}</h2>
                  <span className="meta">{shots.length} 个镜头</span>
                </div>
                <div className="row">
                  <button type="button" className="btn sm" disabled={busy} onClick={() => void action.run(() => call("POST", `/api/scripts/${script.id}/scenes/${scene.id}/shots`, { blank: true }))}>
                    手动加一个镜头
                  </button>
                  <label className="pill" title="标题、章节卡、字幕、片尾这类，不出关键帧，在浏览器里画">
                    加动效块
                    <select value="" disabled={busy} onChange={(e) => e.target.value && void action.run(() => call("POST", `/api/scripts/${script.id}/scenes/${scene.id}/shots`, { motion: e.target.value }))}>
                      <option value="">选一个…</option>
                      {MOTION_GROUPS.map((g) => (
                        <optgroup key={g} label={g}>
                          {MOTION_BLOCKS.filter((b) => b.group === g).map((b) => (
                            <option key={b.id} value={b.id}>
                              {b.label}
                            </option>
                          ))}
                        </optgroup>
                      ))}
                    </select>
                  </label>
                  {shots.length === 0 && (
                    <button type="button" className="btn sm primary" disabled={busy} onClick={() => void action.run(() => call("POST", `/api/scripts/${script.id}/scenes/${scene.id}/shots`, {}))}>
                      让模型拆镜头
                    </button>
                  )}
                </div>
              </div>
              {shots.map((shot) => (
                <ShotCard
                  key={shot.id}
                  shot={shot}
                  number={script.shots.indexOf(shot) + 1}
                  script={script}
                  state={state}
                  status={shotState(shot, statusOf)}
                  checked={selected.includes(shot.id)}
                  onCheck={(on) => setSelected(on ? [...selected, shot.id] : selected.filter((x) => x !== shot.id))}
                />
              ))}
            </section>
          );
        })}
      </div>

      <aside className="col side" style={{ position: "sticky", top: 12 }}>
        <section className="card">
          <h2>生成前检查</h2>
          <div className="stack">
            <span>
              共 <Num>{script.shots.length}</Num> 个镜头，<Num>{seconds}</Num> 秒
            </span>
            <span className="muted">
              已就绪 <Num>{count("已就绪")}</Num> · 没过 <Num>{count("没过")}</Num> · 待审 <Num>{count("待审")}</Num> · 没出图 <Num>{count("没出图")}</Num>
              {count("生成中") > 0 && (
                <>
                  {" "}· 生成中 <Num>{count("生成中")}</Num>
                </>
              )}
            </span>
            {script.shots.some((s) => s.kind !== "motion" && s.acceptance.length === 0) && <span className="meta">有 {script.shots.filter((s) => s.kind !== "motion" && s.acceptance.length === 0).length} 个镜头没写验收要求，出图后没法自动审。</span>}
            {count("待渲染") > 0 && <span className="meta">有 {count("待渲染")} 个动效块镜头还没渲染，送去剪辑时会跳过。</span>}
          </div>
          <button type="button" className="btn primary" disabled={busy || targets.length === 0 || !imageModel} onClick={() => void batch()}>
            {selected.length ? `给选中的 ${selected.length} 个出关键帧` : `给 ${targets.length} 个还没过的出关键帧`}
          </button>
          <span className="meta">
            {imageModel ? (
              <>
                会用 {imageModel.name}，预计 <Money value={estimate?.amount ?? null} />。超过上限会先停下来等你确认。
              </>
            ) : (
              "还没有图片模型。"
            )}
          </span>
          <p className="meta">关键帧出来后，会自动让能看图的模型对着验收要求审一遍。审看用的是对话模型，会按它的价格另外计费，这部分没有算进上面的预计里。</p>
        </section>
        <section className="card">
          <div className="card-head">
            <h2>一致性资产</h2>
            <Link className="btn sm" to="/assets/character">
              角色造型
            </Link>
          </div>
          {adopted.length === 0 && <p className="muted">还没有采用的角色或道具。去剧本划场里认一遍。</p>}
          {adopted.map((o) => {
            const asset = state.assets.find((a) => a.id === o.assetId);
            const used = script.shots.filter((s) => s.objectIds.includes(o.id)).length;
            return (
              <div key={o.id} className="row between">
                <span className="row" style={{ gap: 6 }}>
                  <span className="tag">{OBJECT_KIND_LABEL[o.kind]}</span>
                  {o.name}
                </span>
                <span className="meta">
                  {used} 个镜头{asset?.images[0] ? " · 有参考图" : " · 只有文字设定"}
                </span>
              </div>
            );
          })}
          {script.objects.filter((o) => o.status === "found").length > 0 && (
            <span className="meta">
              还有 {script.objects.filter((o) => o.status === "found").length} 个从原文里认出来、等你确认的（
              {script.objects
                .filter((o) => o.status === "found")
                .map((o) => o.name)
                .join("、")}
              ），镜头里提到它们时会标出来。
            </span>
          )}
          <MergeAssets script={script} state={state} />
        </section>
        <section className="card">
          <h2>送去剪辑</h2>
          <p className="muted">按镜头顺序排上一条新的时间线：出了视频的用视频，只有关键帧的用关键帧撑满这个镜头的时长，两样都没有的跳过。</p>
          <button
            type="button"
            className="btn"
            disabled={busy || !script.shots.some((s) => s.keyframeTaskId || s.videoTaskId)}
            onClick={() =>
              void action.run(async () => {
                const sent = await call<{ timeline: { id: string }; skipped: number }>("POST", `/api/scripts/${script.id}/timeline`);
                try {
                  localStorage.setItem("super-media.timeline", sent.timeline.id);
                } catch {
                  // 记不住就让剪辑页自己挑最新的那条。
                }
                navigate("/edit");
              })
            }
          >
            排成一条时间线
          </button>
        </section>
        <ContinuityCard script={script} state={state} />
        <LinesCard script={script} state={state} />
      </aside>
    </main>
  );
}

/** 给有台词的镜头配音：按说话的角色选音色（台词开头写“名字：”、那个角色绑了音色），认不出来的用默认音色。 */
function LinesCard({ script, state }: { script: Script; state: AppState }) {
  const [voice, setVoice] = useState("");
  const [result, setResult] = useState<{ started: number; skipped: Array<{ shotId: string; reason: string }> } | null>(null);
  const action = useAction();
  const tts = selectModel(state.models, { category: "speech", mode: "tts", preference: state.settings.preference.speech }).chosen?.model;
  const voices = [...voicesOf(tts), ...state.assets.filter((a) => a.kind === "voice" && !a.deletedAt).map((a) => a.id)];
  const withLines = script.shots.filter((s) => s.line.trim());
  const cast = script.objects.filter((o) => o.kind === "character" && o.assetId);
  const bound = cast.filter((o) => state.assets.find((a) => a.id === o.assetId)?.voiceRef);
  return (
    <section className="card">
      <h2>给台词配音</h2>
      <p className="muted">
        {withLines.length} 个镜头有台词。台词开头写“名字：”、那个角色绑了音色的，用他的声音念（{bound.length ? bound.map((o) => o.name).join("、") : "现在没有绑了音色的角色"}）；别的用下面选的默认音色。配好的会在“送去剪辑”时放到配音轨上，对齐镜头的开头。
      </p>
      <label className="pill" style={{ alignSelf: "flex-start" }}>
        默认音色
        <select value={voice} onChange={(e) => setVoice(e.target.value)}>
          <option value="">没有（认不出来的跳过）</option>
          {voices.map((v) => (
            <option key={v} value={v}>
              {state.assets.find((a) => a.id === v)?.name ?? v}
            </option>
          ))}
        </select>
      </label>
      <button type="button" className="btn sm" style={{ alignSelf: "flex-start" }} disabled={action.busy || withLines.length === 0 || !tts} onClick={() => void action.run(async () => setResult(await call("POST", `/api/scripts/${script.id}/lines`, { shotIds: [], voice })))}>
        给 {withLines.length} 句台词配音
      </button>
      {!tts && <span className="meta">还没有能配音的模型。</span>}
      {result && (
        <span className="meta">
          开始配 {result.started} 句。
          {result.skipped.map((s) => `镜头 ${String(script.shots.findIndex((x) => x.id === s.shotId) + 1).padStart(2, "0")}：${s.reason}`).join("；")}
        </span>
      )}
      <ErrorNote error={action.error} />
    </section>
  );
}

function ShotCard({ shot, number, script, state, status, checked, onCheck }: { shot: Shot; number: number; script: Script; state: AppState; status: ReturnType<typeof shotState>; checked: boolean; onCheck: (on: boolean) => void }) {
  const [description, setDescription] = useState(shot.description);
  const [line, setLine] = useState(shot.line);
  const [acceptance, setAcceptance] = useState(shot.acceptance.join("\n"));
  useEffect(() => setDescription(shot.description), [shot.description]);
  useEffect(() => setLine(shot.line), [shot.line]);
  useEffect(() => setAcceptance(shot.acceptance.join("\n")), [shot.acceptance.join("\n")]);
  const action = useAction();
  const base = `/api/scripts/${script.id}/shots/${shot.id}`;
  const patch = (body: Record<string, unknown>) => void action.run(() => call("PATCH", base, body));
  const post = (verb: string) => void action.run(() => call("POST", `${base}/${verb}`, {}));
  const keyframe = state.tasks.find((t) => t.id === shot.keyframeTaskId);
  const video = state.tasks.find((t) => t.id === shot.videoTaskId);
  const adopted = script.objects.filter((o) => o.status === "adopted");
  const review = shot.review?.taskId === shot.keyframeTaskId ? shot.review : undefined;
  const label = `镜头 ${String(number).padStart(2, "0")}`;
  const [count, setCount] = useState(1);

  if (shot.kind === "motion") {
    return (
      <article className="shot-card" aria-label={label}>
        <div className="frame">
          <label className="row" style={{ gap: 6 }}>
            <input type="checkbox" checked={checked} onChange={(e) => onCheck(e.target.checked)} style={{ accentColor: "var(--ink)" }} />
            <span className="num">{pad(number)}</span>
            <span className="tag">动效块</span>
            <span className={`tag ${STATE_TAG[status]}`}>{status}</span>
          </label>
          {shot.motion?.url ? <video className="shot" src={shot.motion.url} muted loop autoPlay playsInline style={{ background: "#111" }} /> : <MotionPreview shot={shot} script={script} state={state} />}
        </div>
        <div className="body">
          <MotionEditor shot={shot} script={script} state={state} />
          <input className="input" aria-label={`${label}的旁白或音效`} placeholder="同时的旁白或音效（可不填）" value={line} onChange={(e) => setLine(e.target.value)} onBlur={() => line !== shot.line && patch({ line })} />
          <div className="row between">
            <span className="row" style={{ gap: 4 }}>
              <button type="button" className="btn quiet sm" onClick={() => patch({ move: "up" })}>
                上移
              </button>
              <button type="button" className="btn quiet sm" onClick={() => patch({ move: "down" })}>
                下移
              </button>
            </span>
            <button type="button" className="btn quiet sm" onClick={() => window.confirm(`删除${label}？`) && void action.run(() => call("DELETE", base))}>
              删除镜头
            </button>
          </div>
          <ErrorNote error={action.error} />
        </div>
      </article>
    );
  }

  return (
    <article className={`shot-card${status === "没过" ? " bad" : ""}`} aria-label={label}>
      <div className="frame">
        <label className="row" style={{ gap: 6 }}>
          <input type="checkbox" checked={checked} onChange={(e) => onCheck(e.target.checked)} style={{ accentColor: "var(--ink)" }} />
          <span className="num">{String(number).padStart(2, "0")}</span>
          {shot.kind === "transition" && <span className="tag">过渡</span>}
          <span className={`tag ${STATE_TAG[status]}`}>{status}</span>
        </label>
        {video?.outputs[0] ? <Media output={video.outputs[0]} alt={`${label}的视频`} /> : keyframe?.outputs[0] ? <Media output={keyframe.outputs[(keyframe.pick ?? 1) - 1] ?? keyframe.outputs[0]} alt={`${label}的关键帧`} /> : <div className="shot empty">{keyframe ? (keyframe.step ?? status) : "还没出关键帧"}</div>}
        {keyframe?.status === "awaiting_approval" && (
          <button type="button" className="btn sm primary" onClick={() => void action.run(() => call("POST", `/api/tasks/${keyframe.id}/approve`))}>
            批准（{keyframe.gateReason}）
          </button>
        )}
        {keyframe?.error && <span className="meta">{keyframe.error.message}</span>}
        {video && video.status !== "succeeded" && <span className="meta">视频：{video.step ?? (video.status === "failed" ? `没成功，${video.error?.message ?? ""}` : video.status === "awaiting_approval" ? "等你在任务里确认" : "排队中")}</span>}
        <Candidates shot={shot} state={state} />
        <div className="row" style={{ gap: 4 }}>
          <label className="sr" htmlFor={`count-${shot.id}`}>
            出几个候选
          </label>
          <select id={`count-${shot.id}`} className="input" style={{ width: "auto", height: 30, padding: "0 6px" }} value={count} onChange={(e) => setCount(Number(e.target.value))} title="一次出几个候选">
            {[1, 2, 3, 4].map((n) => (
              <option key={n} value={n}>
                {n} 张
              </option>
            ))}
          </select>
          <button type="button" className="btn sm" disabled={action.busy || !shot.description.trim() || status === "生成中"} onClick={() => void action.run(() => call("POST", `${base}/keyframe`, { count }))}>
            {keyframe ? "重出关键帧" : "出关键帧"}
          </button>
          <button type="button" className="btn sm" disabled={action.busy || keyframe?.status !== "succeeded"} title={keyframe?.status === "succeeded" ? "拿关键帧当首帧" : "先出关键帧"} onClick={() => post("video")}>
            出视频
          </button>
        </div>
      </div>

      <div className="body">
        {shot.excerpt ? <span className="meta">出自原文：“{shot.excerpt}”</span> : <span className="meta">{shot.kind === "transition" ? "过渡镜头：为了交代人物怎么过去、时间怎么过的加的，原文里没有" : "没有原文出处（手动加的，或者是为了衔接加的镜头）"}</span>}
        <NewObjects script={script} shot={shot} />
        <textarea className="input" aria-label={`${label}的画面`} placeholder="画面里看得见什么：谁、在做什么、在哪、光线怎样" value={description} onChange={(e) => setDescription(e.target.value)} onBlur={() => description !== shot.description && patch({ description })} />
        <Helper text={description} purpose="image" onUse={(next) => (setDescription(next), patch({ description: next }))} />
        <div className="row">
          <label className="pill">
            景别
            <select value={shot.size} onChange={(e) => patch({ size: e.target.value })}>
              {SHOT_SIZES.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </label>
          <label className="pill">
            运镜
            <select value={shot.camera} onChange={(e) => patch({ camera: e.target.value })}>
              {CAMERA_MOVES.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
          <label className="pill">
            时长
            <select value={shot.seconds} onChange={(e) => patch({ seconds: Number(e.target.value) })}>
              {[...new Set([2, 3, 4, 5, 6, 8, 10, shot.seconds])].sort((a, b) => a - b).map((n) => (
                <option key={n} value={n}>
                  {n} 秒
                </option>
              ))}
            </select>
          </label>
          {adopted.map((o) => (
            <label key={o.id} className={`pill${shot.objectIds.includes(o.id) ? " on" : ""}`} title="出场的资产，生成时会引用它">
              <input type="checkbox" className="sr" checked={shot.objectIds.includes(o.id)} onChange={(e) => patch({ objectIds: e.target.checked ? [...shot.objectIds, o.id] : shot.objectIds.filter((x) => x !== o.id) })} />
              {o.name}
            </label>
          ))}
        </div>
        {adopted.some((o) => shot.objectIds.includes(o.id) && state.assets.find((a) => a.id === o.assetId)?.looks?.length) && (
          <LookPicks
            assets={state.assets.filter((a) => adopted.some((o) => shot.objectIds.includes(o.id) && o.assetId === a.id))}
            chosen={adopted.filter((o) => shot.objectIds.includes(o.id)).flatMap((o) => o.assetId ?? [])}
            looks={shot.looks ?? {}}
            onChange={(looks) => patch({ looks })}
          />
        )}
        <input className="input" aria-label={`${label}的对白或旁白`} placeholder="对白、旁白或音效（可不填）。角色说的话写成“名字：说的话”，配音时会用他的音色" value={line} onChange={(e) => setLine(e.target.value)} onBlur={() => line !== shot.line && patch({ line })} />
        {(() => {
          const spoken = state.tasks.find((t) => t.id === shot.lineTaskId);
          return spoken ? (
            <span className="row" style={{ gap: 6 }}>
              <span className="meta">台词配音：</span>
              {spoken.status === "succeeded" && spoken.outputs[0] ? <audio src={spoken.outputs[0].url} controls preload="none" style={{ height: 28 }} /> : <StatusTag task={spoken} />}
            </span>
          ) : null;
        })()}
        <details open={status === "没过" || shot.acceptance.length === 0}>
          <summary className="meta">
            验收要求 {shot.acceptance.length} 条{review ? ` · 审看：${{ pass: "都过了", fail: "有没过的", unknown: "没审成" }[review.verdict]}` : ""}
          </summary>
          <div className="stack" style={{ marginTop: 6 }}>
            <textarea className="input" aria-label={`${label}的验收要求，一行一条`} placeholder={"一行一条，写看一眼画面就能判断对错的事实。比如：\n围巾是红色，被风吹向画面左侧"} value={acceptance} onChange={(e) => setAcceptance(e.target.value)} onBlur={() => acceptance !== shot.acceptance.join("\n") && patch({ acceptance: acceptance.split("\n") })} />
            {review?.findings.map((f, i) => (
              <div key={i} className="finding">
                <span className="mark" style={{ color: f.ok === false ? "var(--price)" : f.ok ? "var(--teal)" : "var(--amber)" }}>{f.ok === false ? "没过" : f.ok ? "过了" : "不明"}</span>
                <span>
                  <b>{f.criterion}</b>
                  {f.note ? `：${f.note}` : ""}
                </span>
              </div>
            ))}
            {review?.reason && <span className="meta">{review.reason}</span>}
            {keyframe?.status === "succeeded" && (
              <button type="button" className="btn sm" style={{ alignSelf: "flex-start" }} disabled={action.busy} onClick={() => post("review")}>
                {review ? "再审一遍" : "审看这张关键帧"}
              </button>
            )}
          </div>
        </details>
        <div className="row between">
          <span className="row" style={{ gap: 4 }}>
            <button type="button" className="btn quiet sm" onClick={() => patch({ move: "up" })}>
              上移
            </button>
            <button type="button" className="btn quiet sm" onClick={() => patch({ move: "down" })}>
              下移
            </button>
          </span>
          <button type="button" className="btn quiet sm" onClick={() => window.confirm(`删除${label}？生成过的图还在任务里。`) && void action.run(() => call("DELETE", base))}>
            删除镜头
          </button>
        </div>
        <ErrorNote error={action.error} />
      </div>
    </article>
  );
}

type StatusOf = (taskId: string) => string | undefined;

/** 镜头的小图：视频或者选中的关键帧，动效块镜头画中间那一帧。 */
function Thumb({ shot, state, script }: { shot: Shot; state: AppState; script: Script }) {
  const keyframe = state.tasks.find((t) => t.id === shot.keyframeTaskId);
  const still = keyframe?.outputs[(keyframe.pick ?? 1) - 1] ?? keyframe?.outputs[0];
  if (shot.kind === "motion") return <MotionPreview shot={shot} script={script} state={state} />;
  return still ? <img className="shot" src={still.url} alt="" loading="lazy" /> : <div className="shot empty">{keyframe ? "生成中" : "—"}</div>;
}

/** 动效块镜头的预览：在一个小画布上画它中间那一刻。 */
function MotionPreview({ shot, script, state }: { shot: Shot; script: Script; state: AppState }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const brand = state.projects.find((p) => p.id === script.projectId)?.brand ?? DEFAULT_BRAND;
  const { width, height } = frameSize(script.ratio);
  useEffect(() => {
    const el = canvas.current;
    const ctx = el?.getContext("2d");
    if (!el || !ctx || !shot.motion) return;
    ctx.fillStyle = "#111";
    ctx.fillRect(0, 0, el.width, el.height);
    drawMotion(ctx as unknown as Pen, shot.motion.block, shot.motion.params, brand, el.width, el.height, shot.seconds * 0.6, shot.seconds);
  }, [shot.motion, shot.seconds, brand]);
  return <canvas ref={canvas} className="shot" width={Math.round(width / 4)} height={Math.round(height / 4)} aria-label="动效块预览" />;
}

function ColumnPicker({ columns, onChange }: { columns: ColumnId[]; onChange: (next: ColumnId[]) => void }) {
  return (
    <details className="column-picker">
      <summary className="btn quiet sm">显示哪些列</summary>
      <div className="card" style={{ position: "absolute", right: 0, zIndex: 5, padding: 10, gap: 4, minWidth: 160 }}>
        {COLUMNS.map((c) => (
          <label key={c.id} className="row" style={{ gap: 6 }}>
            <input type="checkbox" checked={columns.includes(c.id)} onChange={(e) => onChange(e.target.checked ? COLUMNS.map((x) => x.id).filter((id) => id === c.id || columns.includes(id)) : columns.filter((x) => x !== c.id))} />
            {c.label}
          </label>
        ))}
        <button type="button" className="btn quiet sm" onClick={() => onChange(DEFAULT_COLUMNS)}>
          恢复默认
        </button>
      </div>
    </details>
  );
}

/** 表格视图：一行一个镜头，按场分组。点一行在下面展开它的全部内容。 */
function ShotTable({ script, state, columns, open, onOpen, selected, onSelect, statusOf }: { script: Script; state: AppState; columns: ColumnId[]; open: string | null; onOpen: (id: string | null) => void; selected: string[]; onSelect: (ids: string[]) => void; statusOf: StatusOf }) {
  const has = (id: ColumnId) => columns.includes(id);
  const cast = (shot: Shot) => shot.objectIds.map((id) => script.objects.find((o) => o.id === id)?.name).filter(Boolean);
  return (
    <div className="shot-table-wrap">
      <table className="shot-table">
        <thead>
          <tr>
            <th scope="col">
              <span className="sr">选中</span>
            </th>
            <th scope="col">镜号</th>
            {COLUMNS.filter((c) => has(c.id)).map((c) => (
              <th key={c.id} scope="col">
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {script.scenes.map((scene, i) => (
            <Fragment key={scene.id}>
              <tr className="scene-row">
                <td colSpan={2 + columns.length}>
                  场 {i + 1} · {scene.title}
                </td>
              </tr>
              {script.shots
                .filter((s) => s.sceneId === scene.id)
                .map((shot) => {
                  const number = script.shots.indexOf(shot) + 1;
                  const status = shotState(shot, statusOf);
                  const keyframe = state.tasks.find((t) => t.id === shot.keyframeTaskId);
                  return (
                    <tr key={shot.id} className={open === shot.id ? "open" : undefined} onClick={() => onOpen(open === shot.id ? null : shot.id)}>
                      <td onClick={(e) => e.stopPropagation()}>
                        <input type="checkbox" aria-label={`选中镜头 ${pad(number)}`} checked={selected.includes(shot.id)} onChange={(e) => onSelect(e.target.checked ? [...selected, shot.id] : selected.filter((x) => x !== shot.id))} />
                      </td>
                      <td className="num">
                        <button type="button" className="link-button" aria-expanded={open === shot.id} onClick={(e) => (e.stopPropagation(), onOpen(open === shot.id ? null : shot.id))}>
                          {pad(number)}
                        </button>
                      </td>
                      {has("frame") && (
                        <td className="frame-cell">
                          <Thumb shot={shot} state={state} script={script} />
                          {(keyframe?.outputs.length ?? 0) > 1 && <span className="meta">{keyframe!.outputs.length} 候选</span>}
                        </td>
                      )}
                      {has("description") && (
                        <td>
                          {shot.kind && <span className="tag">{shot.kind === "motion" ? "动效块" : "过渡"}</span>} {shot.description || <span className="meta">没写画面</span>}
                          <NewObjects script={script} shot={shot} compact />
                        </td>
                      )}
                      {has("size") && <td>{shot.size}</td>}
                      {has("camera") && <td>{CAMERA_MOVES.find((c) => c.id === shot.camera)?.label ?? shot.camera}</td>}
                      {has("cast") && <td>{shot.kind === "motion" ? "动效块" : cast(shot).join("、") || "—"}</td>}
                      {has("line") && <td>{shot.line || "—"}</td>}
                      {has("seconds") && <td className="num">{shot.seconds}s</td>}
                      {has("state") && (
                        <td>
                          <span className={`tag ${STATE_TAG[status]}`}>{status}</span>
                        </td>
                      )}
                      {has("acceptance") && <td>{shot.acceptance.length ? `${shot.acceptance.length} 条` : "—"}</td>}
                    </tr>
                  );
                })}
            </Fragment>
          ))}
        </tbody>
      </table>
      <span className="meta">点一行看这个镜头的全部内容（在表格下面展开）。</span>
    </div>
  );
}

/** 胶片条：一场一条，每个镜头的宽度跟着它的时长走。 */
function FilmStrip({ script, state, open, onOpen, statusOf }: { script: Script; state: AppState; open: string | null; onOpen: (id: string | null) => void; statusOf: StatusOf }) {
  return (
    <div className="stack" style={{ gap: 10 }}>
      {script.scenes.map((scene, i) => {
        const shots = script.shots.filter((s) => s.sceneId === scene.id);
        return (
          <section key={scene.id} className="stack" style={{ gap: 4 }} aria-label={`第 ${i + 1} 场的胶片条`}>
            <span className="meta">
              场 {i + 1} · {scene.title} · {shots.reduce((n, s) => n + s.seconds, 0)} 秒
            </span>
            <div className="film-strip">
              {shots.length === 0 && <span className="meta">这一场还没有镜头。</span>}
              {shots.map((shot) => {
                const number = script.shots.indexOf(shot) + 1;
                const status = shotState(shot, statusOf);
                return (
                  <button key={shot.id} type="button" className={`film-frame${open === shot.id ? " on" : ""}`} style={{ width: Math.max(96, shot.seconds * 36) }} aria-pressed={open === shot.id} title={shot.description} onClick={() => onOpen(open === shot.id ? null : shot.id)}>
                    <Thumb shot={shot} state={state} script={script} />
                    <span className="row between" style={{ gap: 4 }}>
                      <span className="num">{pad(number)}</span>
                      <span className="meta">{shot.seconds}s</span>
                    </span>
                    <span className={`tag ${STATE_TAG[status]}`}>{shot.kind === "transition" ? "过渡" : status}</span>
                  </button>
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
}

/**
 * 镜头里提到了、从原文里认出来但还没表态的角色、场景、道具（比如“新道具：红色围巾”）。
 * 存为资产就采用它并放进这个镜头的出场里；忽略就不再提。
 */
function NewObjects({ script, shot, compact = false }: { script: Script; shot: Shot; compact?: boolean }) {
  const action = useAction();
  const mentioned = script.objects.filter((o) => o.status === "found" && (shot.description.includes(o.name) || shot.excerpt.includes(o.name)));
  if (mentioned.length === 0) return null;
  const adopt = (objectId: string) =>
    action.run(async () => {
      await call("POST", `/api/scripts/${script.id}/objects/${objectId}`, { action: "adopt" });
      await call("PATCH", `/api/scripts/${script.id}/shots/${shot.id}`, { objectIds: [...new Set([...shot.objectIds, objectId])] });
    });
  return (
    <span className={`new-objects${compact ? " compact" : ""}`} onClick={(e) => e.stopPropagation()}>
      {mentioned.map((o) => (
        <span key={o.id} className="row" style={{ gap: 4 }}>
          <span className="tag warn">
            新{OBJECT_KIND_LABEL[o.kind]}：{o.name}
          </span>
          <button type="button" className="btn sm" disabled={action.busy} onClick={() => void adopt(o.id)}>
            存为资产
          </button>
          <button type="button" className="btn quiet sm" disabled={action.busy} onClick={() => void action.run(() => call("POST", `/api/scripts/${script.id}/objects/${o.id}`, { action: "ignore" }))}>
            忽略
          </button>
        </span>
      ))}
      <ErrorNote error={action.error} />
    </span>
  );
}

/** 连贯性检查：先按规则查，接了对话模型的话再让它像场记一样看一遍。每条都能直接加一个过渡镜头。 */
function ContinuityCard({ script, state }: { script: Script; state: AppState }) {
  const action = useAction();
  const [useModel, setUseModel] = useState(true);
  const hasChat = state.models.some((m) => m.category === "chat" && m.enabled);
  const result = script.continuity;
  return (
    <section className="card">
      <div className="card-head">
        <h2>连贯性</h2>
        <button type="button" className="btn sm" disabled={action.busy || !!script.working || script.shots.length < 2} onClick={() => void action.run(() => call("POST", `/api/scripts/${script.id}/continuity`, { useModel: useModel && hasChat }))}>
          {result ? "再查一遍" : "检查"}
        </button>
      </div>
      <label className="row meta" style={{ gap: 6 }}>
        <input type="checkbox" checked={useModel && hasChat} disabled={!hasChat} onChange={(e) => setUseModel(e.target.checked)} />
        也让对话模型看一遍{hasChat ? "（按它的价格计费）" : "（没有能用的对话模型）"}
      </label>
      {!result && <p className="muted">查人物换了地方有没有交代、换场先给的是不是近景、挨着的两个镜头是不是太像。</p>}
      {result && result.findings.length === 0 && <p className="muted">没查出问题。</p>}
      {result?.findings.map((f, i) => {
        const after = script.shots[f.from - 1];
        return (
          <div key={i} className="stack" style={{ gap: 4, paddingTop: 6, borderTop: "1px solid var(--divider)" }}>
            <span>
              <b className="num">
                {pad(f.from)} 到 {pad(f.to)}
              </b>
              ：{f.problem}
            </span>
            <span className="row between">
              <span className="meta">{f.source === "rule" ? "按规则查的" : `模型说的${result.model ? `（${result.model}）` : ""}`}</span>
              {after && (
                <button type="button" className="btn sm" disabled={action.busy} onClick={() => void action.run(() => call("POST", `/api/scripts/${script.id}/shots/${after.id}/transition`, { note: f.problem }))}>
                  加一个过渡镜头
                </button>
              )}
            </span>
          </div>
        );
      })}
      {result && (
        <span className="meta">
          {new Date(result.at).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })} 查的；镜头改了以后不会自动重查。{result.note ?? ""}
        </span>
      )}
      <ErrorNote error={action.error} />
    </section>
  );
}

/** 合并两个资产：比如认出来的“围巾”和以前存的“红色围巾”其实是同一个。 */
function MergeAssets({ script, state }: { script: Script; state: AppState }) {
  const action = useAction();
  const [keep, setKeep] = useState("");
  const [drop, setDrop] = useState("");
  const pool = state.assets.filter((a) => !a.deletedAt && ["character", "scene", "prop"].includes(a.kind) && (a.projectId === null || a.projectId === script.projectId));
  const kept = pool.find((a) => a.id === keep);
  if (pool.length < 2) return null;
  return (
    <details className="merge-assets">
      <summary className="meta">合并两个资产</summary>
      <div className="stack" style={{ gap: 6, marginTop: 6 }}>
        <label className="pill">
          留下
          <select value={keep} onChange={(e) => (setKeep(e.target.value), setDrop(""))}>
            <option value="">选一个</option>
            {pool.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}（{OBJECT_KIND_LABEL[a.kind as "character"]} {a.code}）
              </option>
            ))}
          </select>
        </label>
        <label className="pill">
          并进来
          <select value={drop} disabled={!kept} onChange={(e) => setDrop(e.target.value)}>
            <option value="">选一个</option>
            {pool
              .filter((a) => kept && a.id !== kept.id && a.kind === kept.kind)
              .map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}（{a.code}）
                </option>
              ))}
          </select>
        </label>
        <span className="meta">并进来的那个的图、标签、造型都归到留下的这个；用到它的镜头、任务都改成用留下的；然后它进回收站。</span>
        <button
          type="button"
          className="btn sm"
          style={{ alignSelf: "flex-start" }}
          disabled={!keep || !drop || action.busy}
          onClick={() => void action.run(async () => (await call("POST", "/api/assets/merge", { keep, drop }), setDrop("")))}
        >
          合并
        </button>
        <ErrorNote error={action.error} />
      </div>
    </details>
  );
}

/** 动效块镜头的内容：改字、渲染成视频。渲染好的送去剪辑时直接用。 */
function MotionEditor({ shot, script, state }: { shot: Shot; script: Script; state: AppState }) {
  const block = MOTION_BLOCKS.find((b) => b.id === shot.motion?.block);
  const [params, setParams] = useState(shot.motion?.params ?? {});
  const [progress, setProgress] = useState<string | null>(null);
  useEffect(() => setParams(shot.motion?.params ?? {}), [shot.motion?.params]);
  const action = useAction();
  if (!block || !shot.motion) return <span className="meta">这个动效块已经没有了。</span>;
  const base = `/api/scripts/${script.id}/shots/${shot.id}`;
  const save = (next: Record<string, string | number>) => void action.run(() => call("PATCH", base, { motion: { params: next } }));
  const render = () =>
    action.run(async () => {
      try {
        const { width, height } = frameSize(script.ratio);
        const brand = state.projects.find((p) => p.id === script.projectId)?.brand ?? DEFAULT_BRAND;
        const made = await renderMotion({ block: block.id, params, brand, width, height, fps: 30, seconds: block.seconds, onProgress: setProgress });
        await call("PATCH", base, { motion: { url: made.url, seconds: made.seconds } });
      } finally {
        setProgress(null);
      }
    });
  return (
    <div className="stack" style={{ gap: 6 }}>
      <span className="meta">
        动效块：{block.label}。{block.description}颜色和字体用这个项目的品牌设置。
      </span>
      {block.fields.map((field) => (
        <div key={field.key} className="field">
          <label className="meta" htmlFor={`shot-${shot.id}-${field.key}`}>
            {field.label}
          </label>
          <FieldInput
            field={field}
            id={`shot-${shot.id}-${field.key}`}
            value={params[field.key]}
            onChange={(v) => {
              const next = { ...params, [field.key]: v };
              setParams(next);
              // 选项类的一点就存，打字的离开输入框再存。
              if (field.type === "choice" || field.type === "multi") save(next);
            }}
            onCommit={field.type === "choice" || field.type === "multi" ? undefined : () => save(params)}
          />
          {field.hint && <span className="meta">{field.hint}</span>}
        </div>
      ))}
      <div className="row" style={{ gap: 6 }}>
        <button type="button" className="btn sm primary" disabled={action.busy || !state.ffmpeg.available} onClick={() => void render()}>
          {shot.motion.url ? "重新渲染" : "渲染"}
        </button>
        <span className="meta">{progress ?? (shot.motion.url ? `渲染好了，${shot.motion.seconds} 秒。改了字要重新渲染。` : state.ffmpeg.available ? "渲染好了才能送去剪辑。" : "要装了 ffmpeg 才能渲染。")}</span>
      </div>
      <ErrorNote error={action.error} />
    </div>
  );
}

/** 关键帧出了几个候选：小图排一排，点一张就用它。 */
function Candidates({ shot, state }: { shot: Shot; state: AppState }) {
  const action = useAction();
  const keyframe = state.tasks.find((t) => t.id === shot.keyframeTaskId);
  if (!keyframe || keyframe.outputs.length < 2) return null;
  const picked = keyframe.pick ?? 1;
  return (
    <div className="stack" style={{ gap: 4 }}>
      <span className="meta">{keyframe.outputs.length} 个候选，点一张用它</span>
      <div className="candidates">
        {keyframe.outputs.map((o, i) => (
          <button key={o.url} type="button" className={i + 1 === picked ? "on" : undefined} aria-pressed={i + 1 === picked} aria-label={`第 ${i + 1} 个候选`} disabled={action.busy} onClick={() => void action.run(() => call("POST", `/api/tasks/${keyframe.id}/pick`, { index: i + 1 }))}>
            <img src={o.url} alt="" loading="lazy" />
          </button>
        ))}
      </div>
    </div>
  );
}
