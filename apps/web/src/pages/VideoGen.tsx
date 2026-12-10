import { useState } from "react";
import { Link } from "react-router";
import { CAMERA_MOVES, VIDEO_MODES, estimateCost, gate, selectModel, videoModeBlocked, type VideoModeId } from "@super-media/core";
import { call, useAction, useApp, type Uploaded } from "../api";
import { AudioSlot, ImageList, ImageSlot } from "../pickers";
import { ErrorNote, Money, Num, Seg, Switch } from "../ui";
import { ResultCard } from "./QuickGenerate";

const RATIOS = ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"];

/** 视频生成：选一种生成方式，给素材，出几个候选，挑一个。 */
export function VideoGen() {
  const { state, project } = useApp();
  const [modeId, setModeId] = useState<VideoModeId>("text");
  const [prompt, setPrompt] = useState("");
  const [first, setFirst] = useState<string>();
  const [last, setLast] = useState<string>();
  const [references, setReferences] = useState<string[]>([]);
  const [audio, setAudio] = useState<Uploaded>();
  const [seconds, setSeconds] = useState(5);
  const [ratio, setRatio] = useState("16:9");
  const [resolution, setResolution] = useState("720p");
  const [withAudio, setWithAudio] = useState(false);
  const [count, setCount] = useState(1);
  const [camera, setCamera] = useState("");
  const [modelId, setModelId] = useState("auto");
  const [rewrite, setRewrite] = useState(true);
  const [assetIds, setAssetIds] = useState<string[]>([]);
  const action = useAction();
  if (!state || !project) return <main className="page" aria-busy="true" />;

  const mode = VIDEO_MODES.find((m) => m.id === modeId)!;
  const blocked = videoModeBlocked(mode, state.models);
  const capable = state.models.filter((m) => m.category === "video" && m.enabled && m.modes.includes(mode.needs));
  const model = modelId === "auto" ? selectModel(state.models, { category: "video", mode: mode.needs, preference: state.settings.preference.video }).chosen?.model : capable.find((m) => m.id === modelId);
  const estimate = model ? estimateCost(model, seconds * count) : null;
  const verdict = estimate ? gate(estimate, state.settings, state.spent) : null;
  const characters = state.assets.filter((a) => !a.deletedAt && a.images.length > 0 && (a.projectId === null || a.projectId === project.id));
  const tasks = state.tasks.filter((t) => t.kind === "video" && t.projectId === project.id).slice(0, 8);

  const missing =
    blocked ??
    (!prompt.trim()
      ? "先写一句画面里发生什么。"
      : mode.inputs.includes("first") && !first
        ? "还缺一张开头的图。"
        : mode.inputs.includes("last") && !last
          ? "还缺一张结尾的图。"
          : mode.inputs.includes("audio") && !audio
            ? "还缺一段声音。"
            : mode.id === "reference" && references.length === 0 && assetIds.length === 0
              ? "至少给一张参考图，或者引用一个带图的角色。"
              : mode.id === "keyframes" && references.length < 3
                ? "关键帧至少要三张图。"
                : !model
                  ? "选的模型不支持这种生成方式。"
                  : null);

  const submit = () =>
    action.run(() =>
      call("POST", "/api/generate/video", {
        projectId: project.id,
        prompt,
        mode: mode.id,
        ratio,
        seconds,
        resolution,
        withAudio,
        count,
        camera,
        modelId,
        rewrite,
        assetIds: mode.id === "reference" ? assetIds : [],
        first: mode.inputs.includes("first") ? first : undefined,
        last: mode.inputs.includes("last") ? last : undefined,
        references: mode.inputs.includes("references") ? references : [],
        audio: mode.inputs.includes("audio") ? audio?.url : undefined,
      }),
    );

  return (
    <main className="page">
      <div className="col main">
        <div className="stack" style={{ gap: 4 }}>
          <span className="kicker">VIDEO</span>
          <h1 className="title-xl">视频生成</h1>
        </div>

        <section className="card" aria-label="怎么生成">
          <h2>怎么生成</h2>
          <div className="mode-list">
            {VIDEO_MODES.map((m) => {
              const why = videoModeBlocked(m, state.models);
              return (
                <button key={m.id} type="button" aria-pressed={m.id === modeId} aria-disabled={!!why} title={why ?? m.hint} onClick={() => setModeId(m.id)}>
                  {m.label}
                  <span className="meta">{why ? "现在用不了" : m.hint}</span>
                </button>
              );
            })}
          </div>
          {blocked && (
            <div className="notice warn row between">
              <span>{blocked}</span>
              <Link to="/settings/models" className="btn primary sm">
                去设置
              </Link>
            </div>
          )}
          <p className="meta">改已有的视频（片段重拍、续写、去字幕、抠像、变速等）要先有时间线和 ffmpeg，放在第 6、7 阶段。</p>
        </section>

        <section className="card" aria-label="这一段的内容">
          {mode.inputs.length > 0 && (
            <div className="row" style={{ alignItems: "flex-start", gap: 14 }}>
              {mode.inputs.includes("first") && <ImageSlot label={mode.id === "lip-sync" ? "人像" : "首帧"} value={first} onChange={setFirst} />}
              {mode.inputs.includes("last") && <ImageSlot label="尾帧" value={last} onChange={setLast} />}
              {mode.inputs.includes("references") && <ImageList label={mode.id === "keyframes" ? "关键帧" : "参考图"} values={references} onChange={setReferences} />}
              {mode.inputs.includes("audio") && <AudioSlot label="要照着说的声音" value={audio} onChange={setAudio} />}
            </div>
          )}
          {mode.id === "reference" && characters.length > 0 && (
            <div className="stack">
              <span className="meta">或者直接引用资产，它的主图和设定图会一起发给模型</span>
              <div className="row">
                {characters.map((a) => (
                  <label key={a.id} className={`pill${assetIds.includes(a.id) ? " on" : ""}`}>
                    <input type="checkbox" className="sr" checked={assetIds.includes(a.id)} onChange={(e) => setAssetIds(e.target.checked ? [...assetIds, a.id] : assetIds.filter((id) => id !== a.id))} />
                    {a.name} <span className="num" style={{ fontSize: 12 }}>{a.code}</span>
                  </label>
                ))}
              </div>
            </div>
          )}
          <div className="field">
            <label htmlFor="v-prompt">{mode.id === "multi-shot" ? "每个镜头写一行" : "画面里发生什么"}</label>
            <textarea id="v-prompt" className="input" style={{ height: 96, padding: "10px 12px", fontSize: 14 }} placeholder="比如：阿岳在山脊回头招手，红色围巾被风吹起，雪粒横着飞。" value={prompt} onChange={(e) => setPrompt(e.target.value)} />
          </div>
          <div className="row">
            <label className="pill">
              时长
              <select value={seconds} onChange={(e) => setSeconds(Number(e.target.value))}>
                {[3, 4, 5, 6, 8, 10, 12, 15, 20, 30, 60].filter((n) => !model?.limits.maxSeconds || n <= model.limits.maxSeconds).map((n) => (
                  <option key={n} value={n}>
                    {n} 秒
                  </option>
                ))}
              </select>
            </label>
            <label className="pill">
              比例
              <select value={ratio} onChange={(e) => setRatio(e.target.value)}>
                {RATIOS.map((r) => (
                  <option key={r}>{r}</option>
                ))}
              </select>
            </label>
            <label className="pill">
              清晰度
              <select value={resolution} onChange={(e) => setResolution(e.target.value)}>
                {["480p", "720p", "1080p"].map((r) => (
                  <option key={r}>{r}</option>
                ))}
              </select>
            </label>
            <label className="pill">
              候选
              <select value={count} onChange={(e) => setCount(Number(e.target.value))}>
                {[1, 2, 3, 4].map((n) => (
                  <option key={n} value={n}>
                    {n} 个
                  </option>
                ))}
              </select>
            </label>
            <label className="pill">
              模型
              <select value={modelId} onChange={(e) => setModelId(e.target.value)}>
                <option value="auto">自动</option>
                {capable.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </label>
            <span className="pill" style={{ paddingRight: 4 }}>
              <span id="v-audio">带同步声音</span>
              <Switch on={withAudio} onChange={setWithAudio} labelledBy="v-audio" />
            </span>
            <span className="pill" style={{ paddingRight: 4 }}>
              <span id="v-rewrite">帮我把提示词写细</span>
              <Switch on={rewrite} onChange={setRewrite} labelledBy="v-rewrite" />
            </span>
          </div>
          <div className="stack">
            <span className="meta">运镜（会写进提示词）</span>
            <Seg label="运镜" value={camera} onChange={setCamera} small options={[{ value: "", label: "不指定" }, ...CAMERA_MOVES.map((c) => ({ value: c.id, label: c.label }))]} />
          </div>
          <div className="row between">
            <span className="muted">
              {model ? (
                <>
                  会用 <b>{model.name}</b>，<Num>{seconds}</Num> 秒 × <Num>{count}</Num> 个，预计 <Money value={estimate?.amount ?? null} />
                  {estimate?.amount === null && "（这个模型没填单价）"}
                </>
              ) : (
                "没有能用的视频模型"
              )}
              {verdict?.action === "ask" && <span style={{ color: "var(--amber)" }}> · {verdict.reason}，会先停下来等你确认</span>}
            </span>
            <button type="button" className="btn primary lg" disabled={!!missing || action.busy} onClick={() => void submit()}>
              生成{count > 1 ? ` ${count} 个候选` : ""}
            </button>
          </div>
          {missing && !blocked && <span className="meta">{missing}</span>}
          <p className="meta">带同步声音、清晰度这些选项不是每个模型都认，模型不认时会被忽略或者报错，报错的原文会原样给你看。</p>
          <ErrorNote error={action.error} />
        </section>
      </div>

      <aside className="col side" style={{ flex: "1 1 340px" }}>
        <section className="card">
          <div className="card-head">
            <h2>候选对比</h2>
            <span className="meta">挑一个当正片，其余还留着</span>
          </div>
          {tasks.length === 0 && <p className="muted">生成的视频会出现在这里。一次出几个候选时，可以放在一起比，再选定一个。</p>}
        </section>
        {tasks.map((task) => (
          <ResultCard key={task.id} task={task} />
        ))}
      </aside>
    </main>
  );
}
