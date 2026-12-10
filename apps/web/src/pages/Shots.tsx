import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router";
import { CAMERA_MOVES, OBJECT_KIND_LABEL, SHOT_SIZES, estimateCost, selectModel, shotState, type Script, type Shot } from "@super-media/core";
import { call, useAction, useApp, type AppState } from "../api";
import { Helper, LookPicks } from "../pickers";
import { ErrorNote, Media, Money, Num, StatusTag } from "../ui";
import { ScriptStatus, useScript } from "./Scenes";
import { voicesOf } from "./Audio";

const STATE_TAG: Record<ReturnType<typeof shotState>, string> = { 没出图: "", 生成中: "ink", 等你确认: "warn", 没成功: "bad", 没过: "bad", 待审: "warn", 已就绪: "ok" };

/** 镜头表：每个镜头的画面、景别、运镜、出场资产和验收要求；批量出关键帧，出完自动审看。 */
export function Shots() {
  const { state, project } = useApp();
  const { scripts, script, pick } = useScript();
  const [selected, setSelected] = useState<string[]>([]);
  const action = useAction();
  const navigate = useNavigate();
  const [skipped, setSkipped] = useState<Array<{ shotId: string; reason: string }>>([]);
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
  const targets = selected.length ? selected : script.shots.filter((_, i) => states[i] === "没出图" || states[i] === "没成功" || states[i] === "没过").map((s) => s.id);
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
                      {s.title}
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

        {script.scenes.map((scene, i) => {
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
            {script.shots.some((s) => s.acceptance.length === 0) && <span className="meta">有 {script.shots.filter((s) => s.acceptance.length === 0).length} 个镜头没写验收要求，出图后没法自动审。</span>}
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
        <LinesCard script={script} state={state} />
        <p className="meta">连贯性检查还没做。</p>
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

  return (
    <article className={`shot-card${status === "没过" ? " bad" : ""}`} aria-label={label}>
      <div className="frame">
        <label className="row" style={{ gap: 6 }}>
          <input type="checkbox" checked={checked} onChange={(e) => onCheck(e.target.checked)} style={{ accentColor: "var(--ink)" }} />
          <span className="num">{String(number).padStart(2, "0")}</span>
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
        <div className="row" style={{ gap: 4 }}>
          <button type="button" className="btn sm" disabled={action.busy || !shot.description.trim() || status === "生成中"} onClick={() => post("keyframe")}>
            {keyframe ? "重出关键帧" : "出关键帧"}
          </button>
          <button type="button" className="btn sm" disabled={action.busy || keyframe?.status !== "succeeded"} title={keyframe?.status === "succeeded" ? "拿关键帧当首帧" : "先出关键帧"} onClick={() => post("video")}>
            出视频
          </button>
        </div>
      </div>

      <div className="body">
        {shot.excerpt ? <span className="meta">出自原文：“{shot.excerpt}”</span> : <span className="meta">没有原文出处（手动加的，或者是为了衔接加的镜头）</span>}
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
