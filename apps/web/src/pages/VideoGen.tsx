import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { CAMERA_EFFECTS, CAMERA_MOVES, DIRECTION_FIELDS, DIRECTION_SETS, VIDEO_MODES, VIDEO_TOOLS, directionText, estimateCost, gate, selectModel, videoModeBlocked, videoToolBlocked, type CanvasDoc, type Direction, type Project, type VideoModeId } from "@super-media/core";
import { call, upload, useAction, useApp, type AppState, type Uploaded } from "../api";
import { AudioSlot, Helper, ImageList, ImageSlot, LookPicks } from "../pickers";
import { ErrorNote, Money, Num, Seg, StatusTag, Switch } from "../ui";
import { ResultCard } from "./QuickGenerate";

const RATIOS = ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"];

/** 视频生成：选一种生成方式，给素材，出几个候选，挑一个。 */
export function VideoGen() {
  const { state, project } = useApp();
  // 地址里带 mode=生成方式（从“从模板开始 · 口播出镜”过来是 lip-sync）就先选它。
  const [modeId, setModeId] = useState<VideoModeId>(() => {
    const asked = new URLSearchParams(window.location.search).get("mode");
    return VIDEO_MODES.find((m) => m.id === asked)?.id ?? "text";
  });
  const [prompt, setPrompt] = useState("");
  const [first, setFirst] = useState<string>();
  const [last, setLast] = useState<string>();
  const [references, setReferences] = useState<string[]>([]);
  const [audio, setAudio] = useState<Uploaded>();
  const [seconds, setSeconds] = useState(5);
  const [ratio, setRatio] = useState("16:9");
  // 项目默认比例：切到一个项目时先照它的来。
  useEffect(() => {
    const wanted = project?.defaults?.ratio;
    if (wanted && RATIOS.includes(wanted)) setRatio(wanted);
  }, [project?.id, project?.defaults?.ratio]);
  const [resolution, setResolution] = useState("720p");
  const [withAudio, setWithAudio] = useState(false);
  const [count, setCount] = useState(1);
  const [camera, setCamera] = useState("");
  const [effect, setEffect] = useState("");
  const [direction, setDirection] = useState<Direction>(() => project?.direction ?? {});
  // 切到别的项目，或者项目的影视指导改了，这一镜跟着项目的重新开始。
  useEffect(() => setDirection(project?.direction ?? {}), [project?.id, JSON.stringify(project?.direction ?? {})]); // eslint-disable-line react-hooks/exhaustive-deps
  const [seedMode, setSeedMode] = useState<"project" | "random" | "fixed">("project");
  const [seed, setSeed] = useState("");
  const [withMood, setWithMood] = useState(false);
  const [modelId, setModelId] = useState("auto");
  const [rewrite, setRewrite] = useState(true);
  const [assetIds, setAssetIds] = useState<string[]>([]);
  const [looks, setLooks] = useState<Record<string, string>>({});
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
                : seedMode === "fixed" && !/^\d{1,10}$/.test(seed)
                  ? "固定种子要写一个整数。"
                  : !model
                    ? "选的模型不支持这种生成方式。"
                    : null);
  const mood = project.moodboard ?? [];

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
        effect: effect || undefined,
        direction,
        seed: seedMode === "fixed" ? Number(seed) : seedMode === "random" ? "random" : undefined,
        modelId,
        rewrite,
        assetIds: mode.id === "reference" ? assetIds : [],
        looks: mode.id === "reference" ? looks : undefined,
        first: mode.inputs.includes("first") ? first : undefined,
        last: mode.inputs.includes("last") ? last : undefined,
        // 全能参考可以把定调素材也当参考图带上（最多凑到 9 张）。
        references: mode.inputs.includes("references") ? (mode.id === "reference" && withMood ? [...new Set([...references, ...mood])].slice(0, 9) : references) : [],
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
              <LookPicks assets={characters} chosen={assetIds} looks={looks} onChange={setLooks} />
            </div>
          )}
          <div className="field">
            <label htmlFor="v-prompt">{mode.id === "multi-shot" ? "每个镜头写一行" : "画面里发生什么"}</label>
            <textarea id="v-prompt" className="input" style={{ height: 96, padding: "10px 12px", fontSize: 14 }} placeholder="比如：阿岳在山脊回头招手，红色围巾被风吹起，雪粒横着飞。" value={prompt} onChange={(e) => setPrompt(e.target.value)} />
            <Helper text={prompt} purpose="video" onUse={setPrompt} />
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
          <CameraPlaza camera={camera} effect={effect} onCamera={setCamera} onEffect={setEffect} />
          {mode.id === "reference" && mood.length > 0 && (
            <label className="row meta" style={{ gap: 6 }}>
              <input type="checkbox" checked={withMood} onChange={(e) => setWithMood(e.target.checked)} />
              把 {mood.length} 张定调素材也当参考图带上
            </label>
          )}
          <div className="row" style={{ gap: 6 }}>
            <span className="meta">随机种子</span>
            <Seg
              label="随机种子"
              value={seedMode}
              onChange={setSeedMode}
              small
              options={[
                { value: "project", label: project.defaults?.seed !== undefined ? `跟随项目（${project.defaults.seed}）` : "跟随项目（没固定）" },
                { value: "random", label: "这次随机" },
                { value: "fixed", label: "固定一个数" },
              ]}
            />
            {seedMode === "fixed" && <input className="input sm" style={{ width: 120 }} inputMode="numeric" aria-label="种子" value={seed} onChange={(e) => setSeed(e.target.value.replace(/\D/g, "").slice(0, 10))} />}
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
          <p className="meta">带同步声音、清晰度这些选项不是每个模型都认，模型不认时会被忽略或者报错，报错的原文会原样给你看。运镜、特效、影视指导都是写进提示词的话；种子只有调用格式里写了 {"{seed}"} 的模型才收得到。</p>
          <ErrorNote error={action.error} />
        </section>

        <VideoEdit state={state} project={project} />
      </div>

      <aside className="col side" style={{ flex: "1 1 340px" }}>
        <DirectionPanel project={project} direction={direction} onChange={setDirection} />
        <MoodBoard state={state} project={project} />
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

/** 改已有的视频：选一段视频，选一个工具，交给支持它的模型。 */
function VideoEdit({ state, project }: { state: AppState; project: Project }) {
  // 可以从别的页面带一段视频过来（3D 导演台录的运镜）：?video=本机地址&seconds=时长&tool=工具。
  const [handed] = useState(() => new URLSearchParams(window.location.search));
  const [toolId, setToolId] = useState(() => (VIDEO_TOOLS.some((t) => t.id === handed.get("tool")) ? handed.get("tool")! : "upgrade"));
  const [source, setSource] = useState<{ url: string; seconds: number } | undefined>(() => (handed.get("video")?.startsWith("/media/") ? { url: handed.get("video")!, seconds: Number(handed.get("seconds")) || 5 } : undefined));
  const [prompt, setPrompt] = useState("");
  const [image, setImage] = useState<string>();
  const [ranged, setRanged] = useState(false);
  const [from, setFrom] = useState(0);
  const [to, setTo] = useState(2);
  const [modelId, setModelId] = useState("auto");
  // “改一帧，套用整段”可以一步做完：在视频里停在某一帧，写一句怎么改，程序先改图再接着套用整段。
  const [oneStep, setOneStep] = useState(true);
  const [at, setAt] = useState(0);
  const [instruction, setInstruction] = useState("");
  const picker = useRef<HTMLInputElement>(null);
  const action = useAction();
  const uploading = useAction();

  // “人声分离”不交给模型，在本机用 ffmpeg 粗分，界面单独一块。
  const local = toolId === "separate";
  const tool = VIDEO_TOOLS.find((t) => t.id === toolId) ?? VIDEO_TOOLS[0]!;
  const blocked = videoToolBlocked(tool, state.models);
  const capable = state.models.filter((m) => m.category === "video" && m.enabled && m.modes.includes(tool.needs));
  const model = modelId === "auto" ? selectModel(state.models, { category: "video", mode: tool.needs, preference: state.settings.preference.video }).chosen?.model : capable.find((m) => m.id === modelId);
  // 这个项目里生成过的视频，选定的那个候选排前面。
  const made = state.tasks
    .filter((t) => t.kind === "video" && t.projectId === project.id && t.status === "succeeded")
    .flatMap((t) => {
      const out = t.outputs[(t.pick ?? 1) - 1] ?? t.outputs[0];
      return out ? [{ url: out.url, seconds: out.seconds ?? t.request.video?.seconds ?? 5, label: (t.request.video?.said ?? t.request.prompt).slice(0, 24) }] : [];
    })
    .slice(0, 12);
  const seconds = Math.max(1, Math.round(source?.seconds ?? 5));
  const estimate = model ? estimateCost(model, seconds) : null;
  const framed = tool.id === "restyle" && oneStep;
  const canEditImage = state.models.some((m) => m.category === "image" && m.enabled && m.modes.includes("image-edit"));
  const missing = !source
    ? "先选一段视频。"
    : framed
      ? !canEditImage
        ? "一步做完还要一个能改图的模型（图片模型勾上“图片编辑”）。"
        : instruction.trim().length < 2
          ? "写一句这一帧要怎么改。"
          : null
      : tool.required.includes("prompt") && !prompt.trim()
        ? "这个工具要写一句话。"
        : tool.required.includes("image") && !image
          ? "这个工具还要一张图。"
          : ranged && to - from < 0.2
            ? "结束要比开始晚至少 0.2 秒。"
            : null;
  // 一步做完的那几次：先是改图的任务，接着是套用整段的视频任务。
  const chains = state.tasks.filter((t) => t.next?.kind === "restyle" && t.projectId === project.id).slice(0, 4);

  const submit = () =>
    action.run(() =>
      framed
        ? call("POST", "/api/video-tools/restyle-frame", { projectId: project.id, source: source!.url, at, instruction, prompt })
        : call("POST", "/api/generate/video", {
        projectId: project.id,
        tool: tool.id,
        source: source!.url,
        prompt,
        first: tool.inputs.includes("image") ? image : undefined,
        range: ranged && tool.inputs.includes("range") ? { from, to } : undefined,
        seconds,
        mode: "text",
        modelId,
      }),
    );

  return (
    <section className="card" aria-label="改已有的视频">
      <div className="card-head">
        <h2>改已有的视频</h2>
        <span className="meta">给一段视频，让模型在它的基础上做</span>
      </div>
      <div className="notice warn">
        这一组各家模型的接口都不一样，没有通用格式，内置的几种视频协议都做不了。要用哪个，得先在<Link to="/settings/models">模型与接口</Link>里接一个支持它的模型、勾上对应的用法、自己写调用格式。这些工具没有用真的模型验证过，只核对过该带的东西都带上了。
      </div>
      <div className="mode-list">
        {VIDEO_TOOLS.map((t) => {
          const why = videoToolBlocked(t, state.models);
          return (
            <button key={t.id} type="button" aria-pressed={t.id === toolId} aria-disabled={!!why} title={why ?? t.hint} onClick={() => setToolId(t.id)}>
              {t.label}
              <span className="meta">{why ? "现在用不了" : t.hint}</span>
            </button>
          );
        })}
        <button type="button" aria-pressed={local} title="在本机用 ffmpeg 粗分，不用模型" onClick={() => setToolId("separate")}>
          人声分离
          <span className="meta">本机粗分：偏人声和伴奏两轨，不用模型</span>
        </button>
      </div>
      {local ? (
        <Separate state={state} project={project} />
      ) : blocked ? (
        <div className="notice">{blocked}</div>
      ) : (
        <>
          <div className="stack">
            <span className="meta">要改的视频</span>
            {/* 停在哪一帧就记下第几秒：“改一帧，套用整段”一步做完时取的就是这一帧。 */}
            {source && <video src={source.url} controls preload="metadata" style={{ width: "100%", maxHeight: 220, background: "var(--stage)", borderRadius: "var(--radius-md)" }} aria-label="要改的视频" onSeeked={(e) => setAt(Math.round(e.currentTarget.currentTime * 100) / 100)} onPause={(e) => setAt(Math.round(e.currentTarget.currentTime * 100) / 100)} />}
            <div className="row">
              {made.length > 0 && (
                <label className="pill">
                  <span className="sr">从生成过的里选</span>
                  <select value={made.some((m) => m.url === source?.url) ? source!.url : ""} onChange={(e) => setSource(made.find((m) => m.url === e.target.value))}>
                    <option value="">从生成过的里选…</option>
                    {made.map((m) => (
                      <option key={m.url} value={m.url}>
                        {m.label}（{Math.round(m.seconds)} 秒）
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <button type="button" className="btn sm" disabled={uploading.busy} onClick={() => picker.current?.click()}>
                {uploading.busy ? "正在上传…" : "上传一段视频"}
              </button>
              <input
                ref={picker}
                type="file"
                accept="video/*"
                hidden
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (!file) return;
                  void uploading.run(async () => {
                    const saved: Uploaded = await upload(file);
                    if (saved.kind !== "video") throw new Error("这个文件不是视频。");
                    setSource({ url: saved.url, seconds: saved.seconds ?? 5 });
                  });
                }}
              />
            </div>
            <ErrorNote error={uploading.error} />
          </div>
          {tool.id === "restyle" && (
            <Seg
              label="那一帧从哪来"
              value={oneStep ? "one" : "own"}
              onChange={(v) => setOneStep(v === "one")}
              small
              options={[
                { value: "one", label: "一步做完：在视频里挑一帧，写一句怎么改" },
                { value: "own", label: "我已经改好了一张" },
              ]}
            />
          )}
          {framed && source && (
            <div className="stack" style={{ gap: 6 }}>
              <span className="meta">
                在上面的视频里停在想改的那一帧（拖进度条或者暂停），现在选的是第 <Num>{at}</Num> 秒。程序会把这一帧取出来交给能改图的模型，改好以后自动交给“改一帧，套用整段”。
              </span>
              <div className="field">
                <label htmlFor="ve-instruction">这一帧要怎么改</label>
                <textarea id="ve-instruction" className="input" rows={2} value={instruction} placeholder="比如：换成冬天，地上有雪，人物穿上厚外套，其他不变" onChange={(e) => setInstruction(e.target.value)} />
              </div>
            </div>
          )}
          {tool.inputs.includes("image") && !framed && <ImageSlot label={tool.id === "motion" ? "角色的图（让他照着视频里的动作动）" : "改好的那一帧（先在图片工具里把一帧改成想要的样子）"} value={image} onChange={setImage} />}
          {tool.inputs.includes("prompt") && (
            <div className="field">
              <label htmlFor="ve-prompt">{tool.required.includes("prompt") ? "要什么（必填）" : "补充说明（可以不写）"}</label>
              <textarea id="ve-prompt" className="input" rows={2} value={prompt} placeholder={tool.id === "erase" ? "要去掉的是什么，比如：路边的垃圾桶" : tool.id === "reshoot" ? "这一段想改成什么样" : ""} onChange={(e) => setPrompt(e.target.value)} />
            </div>
          )}
          {tool.inputs.includes("range") && (
            <div className="row">
              <span className="pill" style={{ paddingRight: 4 }}>
                <span id="ve-range">只动其中一段</span>
                <Switch on={ranged} onChange={setRanged} labelledBy="ve-range" />
              </span>
              {ranged && (
                <>
                  <label className="pill">
                    从第
                    <input type="number" className="input sm" style={{ width: 64 }} min={0} step={0.1} value={from} onChange={(e) => setFrom(Number(e.target.value))} />秒
                  </label>
                  <label className="pill">
                    到第
                    <input type="number" className="input sm" style={{ width: 64 }} min={0} step={0.1} value={to} onChange={(e) => setTo(Number(e.target.value))} />秒
                  </label>
                </>
              )}
            </div>
          )}
          <div className="row between">
            <div className="row">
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
              <span className="muted">
                {model ? (
                  <>
                    会用 <b>{model.name}</b>，按 <Num>{seconds}</Num> 秒估，预计 <Money value={estimate?.amount ?? null} />
                  </>
                ) : (
                  "选的模型不支持这个工具"
                )}
              </span>
            </div>
            <button type="button" className="btn primary" disabled={!!missing || !model || action.busy} onClick={() => void submit()}>
              {tool.label}
            </button>
          </div>
          {missing && <span className="meta">{missing}</span>}
          <span className="meta">{framed ? "会先花一次改图的钱，再花一次视频的钱（上面的预计只算了视频）。改图没做成就不接着做视频。" : "结果出现在右边的候选对比里，和生成的视频一样可以送去剪辑。"}</span>
          {tool.id === "restyle" && chains.length > 0 && (
            <div className="stack" style={{ gap: 4 }}>
              <span className="meta">最近一步做完的几次：</span>
              {chains.map((t) => {
                const video = state.tasks.find((x) => x.id === t.next!.taskId);
                return (
                  <div key={t.id} className="row" style={{ gap: 6 }}>
                    <span className="meta">第 {t.next!.at} 秒 · 改图</span>
                    <StatusTag task={t} />
                    {t.outputs[0] && <img src={t.outputs[0].url} alt="改好的那一帧" style={{ height: 36, borderRadius: 4 }} />}
                    <span className="meta">→ 套用整段</span>
                    {video ? <StatusTag task={video} /> : <span className="meta">{t.next!.error ?? "等改图做完"}</span>}
                  </div>
                );
              })}
            </div>
          )}
          <ErrorNote error={action.error} />
        </>
      )}
    </section>
  );
}

/** 运镜广场：九种机位运动和几种特效，每个带一句说明。都是写进提示词的话。 */
function CameraPlaza({ camera, effect, onCamera, onEffect }: { camera: string; effect: string; onCamera: (v: string) => void; onEffect: (v: string) => void }) {
  const [open, setOpen] = useState(false);
  const picked = [CAMERA_MOVES.find((c) => c.id === camera)?.label, CAMERA_EFFECTS.find((e) => e.id === effect)?.label].filter(Boolean).join(" + ");
  return (
    <div className="stack">
      <div className="row" style={{ gap: 6 }}>
        <span className="meta">运镜</span>
        <Seg label="运镜" value={camera} onChange={onCamera} small options={[{ value: "", label: "不指定" }, ...CAMERA_MOVES.map((c) => ({ value: c.id, label: c.label }))]} />
        <button type="button" className={`pill${open ? " on" : ""}`} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          运镜广场
        </button>
        {effect && (
          <span className="tag ink">
            特效：{CAMERA_EFFECTS.find((e) => e.id === effect)?.label}
            <button type="button" className="link-button" aria-label="去掉特效" onClick={() => onEffect("")}>
              ×
            </button>
          </span>
        )}
      </div>
      {open && (
        <div className="plaza" role="group" aria-label="运镜广场">
          {CAMERA_MOVES.map((c) => (
            <button key={c.id} type="button" className={`plaza-card${camera === c.id ? " on" : ""}`} aria-pressed={camera === c.id} onClick={() => onCamera(camera === c.id ? "" : c.id)}>
              <span className={`plaza-demo move-${c.id}`} aria-hidden="true">
                <i />
              </span>
              <span className="name">{c.label}</span>
              <span className="meta">{c.hint}</span>
            </button>
          ))}
          {CAMERA_EFFECTS.map((c) => (
            <button key={c.id} type="button" className={`plaza-card fx${effect === c.id ? " on" : ""}`} aria-pressed={effect === c.id} onClick={() => onEffect(effect === c.id ? "" : c.id)}>
              <span className="tag">特效</span>
              <span className="name">{c.label}</span>
              <span className="meta">{c.hint}</span>
            </button>
          ))}
          <span className="meta" style={{ gridColumn: "1 / -1" }}>
            选了：{picked || "什么都没选"}。运镜和特效都只是写进提示词的一句话，模型拍不拍得出来要看模型。
          </span>
        </div>
      )}
    </div>
  );
}

/** 影视指导：整个项目共用一套（存在项目上），这一镜可以单独改；“换一套”轮着换几套现成的。 */
function DirectionPanel({ project, direction, onChange }: { project: Project; direction: Direction; onChange: (d: Direction) => void }) {
  const action = useAction();
  const [setIndex, setSetIndex] = useState(0);
  const saved = project.direction ?? {};
  const changed = JSON.stringify(direction) !== JSON.stringify(saved);
  const next = () => {
    const set = DIRECTION_SETS[setIndex % DIRECTION_SETS.length]!;
    setSetIndex(setIndex + 1);
    onChange(set.direction);
  };
  return (
    <section className="card" aria-labelledby="dir-title">
      <div className="card-head">
        <h2 id="dir-title">影视指导</h2>
        <button type="button" className="btn sm" onClick={next} title="轮着换几套现成的">
          换一套
        </button>
      </div>
      <span className="meta">整个项目共用，这一镜可以单独改。改写提示词时会交给对话模型写进去；不改写时原样接在提示词后面。</span>
      {DIRECTION_FIELDS.map((f) => (
        <label key={f.key} className="row between" style={{ gap: 8 }}>
          <span className="meta" style={{ width: 36 }}>{f.label}</span>
          <input
            className="input sm"
            style={{ flex: 1 }}
            list={`dir-${f.key}`}
            placeholder="不指定"
            value={direction[f.key] ?? ""}
            onChange={(e) => onChange({ ...direction, [f.key]: e.target.value || undefined })}
          />
          <datalist id={`dir-${f.key}`}>
            {f.options.map((o) => (
              <option key={o} value={o} />
            ))}
          </datalist>
        </label>
      ))}
      {changed && (
        <div className="row" style={{ gap: 6 }}>
          <span className="meta">这一镜和项目的不一样。</span>
          <button type="button" className="btn sm" disabled={action.busy} onClick={() => void action.run(() => call("PATCH", `/api/projects/${project.id}`, { direction }))}>
            存成项目的
          </button>
          <button type="button" className="btn quiet sm" onClick={() => onChange(saved)}>
            恢复成项目的
          </button>
        </div>
      )}
      {directionText(direction) && <span className="meta">会写进去：{directionText(direction)}</span>}
      <ErrorNote error={action.error} />
    </section>
  );
}

/** 定调素材：几张定下整体感觉的图，存在项目上。全能参考时可以带上；能一键摆到画布上。 */
function MoodBoard({ state, project }: { state: AppState; project: Project }) {
  const action = useAction();
  const [picking, setPicking] = useState(false);
  const mood = project.moodboard ?? [];
  const save = (next: string[]) => action.run(() => call("PATCH", `/api/projects/${project.id}`, { moodboard: next }));
  const recent = state.tasks
    .filter((t) => t.kind === "image" && t.status === "succeeded" && t.projectId === project.id)
    .flatMap((t) => t.outputs.map((o) => o.url))
    .filter((u) => !mood.includes(u))
    .slice(0, 12);
  const toCanvas = () =>
    action.run(async () => {
      const mine = state.canvases.filter((c) => c.projectId === project.id);
      const canvas = mine[0] ?? (await call<CanvasDoc>("POST", "/api/canvases", { projectId: project.id, title: "定调素材" }));
      await call("POST", `/api/canvases/${canvas.id}/ops`, { ops: mood.map((src, i) => ({ type: "add_node", nodeType: "image", title: `定调 ${i + 1}`, src, x: 60 + i * 260, y: 60 })) });
    });
  return (
    <section className="card" aria-labelledby="mood-title">
      <div className="card-head">
        <h2 id="mood-title">定调素材 {mood.length} 张</h2>
        <button type="button" className="btn sm" disabled={!mood.length || action.busy} onClick={() => void toCanvas()}>
          放到画布
        </button>
      </div>
      <span className="meta">几张定下整体感觉的图，整个项目共用。“全能参考”时可以勾上一起发给模型。</span>
      <div className="mood-grid">
        {mood.map((url) => (
          <figure key={url}>
            <img src={url} alt="定调素材" />
            <button type="button" className="btn quiet sm" aria-label="从定调素材里拿掉" disabled={action.busy} onClick={() => void save(mood.filter((u) => u !== url))}>
              拿掉
            </button>
          </figure>
        ))}
      </div>
      {mood.length < 8 && (
        <div className="row" style={{ gap: 6 }}>
          <ImageSlot label="加一张" value={undefined} onChange={(url) => url && void save([...mood, url])} />
          {recent.length > 0 && (
            <button type="button" className={`pill${picking ? " on" : ""}`} aria-expanded={picking} onClick={() => setPicking((v) => !v)}>
              从生成过的里挑
            </button>
          )}
        </div>
      )}
      {picking && (
        <div className="mood-grid">
          {recent.map((url) => (
            <button key={url} type="button" className="mood-pick" disabled={action.busy || mood.length >= 8} onClick={() => void save([...mood, url])}>
              <img src={url} alt="生成过的图" />
            </button>
          ))}
        </div>
      )}
      <ErrorNote error={action.error} />
    </section>
  );
}

/**
 * 人声分离（本机粗分）：用 ffmpeg 把左右声道相减、相加，分出“偏人声”和“伴奏”两轨。
 * 不是模型做的真分离：单声道分不了，伴奏里正中间的鼓和贝斯会弱一些，人声那一轨里伴奏也还在。
 */
function Separate({ state, project }: { state: AppState; project: Project }) {
  const [source, setSource] = useState<string>();
  const [result, setResult] = useState<{ vocals: string; backing: string } | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const action = useAction();
  const made = state.tasks
    .filter((t) => (t.kind === "video" || t.kind === "music") && t.projectId === project.id && t.status === "succeeded")
    .flatMap((t) => (t.outputs[0] ? [{ url: t.outputs[0].url, label: `${t.kind === "video" ? "视频" : "音乐"} · ${t.request.prompt.slice(0, 20)}` }] : []))
    .slice(0, 12);
  return (
    <div className="stack" style={{ gap: 8 }}>
      <div className="notice">
        这一项不用模型，在本机用 ffmpeg 做：人声一般在左右声道正中间，左右相减就去掉了中间的人声（剩下伴奏，变成单声道，中间的鼓和贝斯也会弱一些）；左右相加再只留人声的频段，得到偏人声的一轨（伴奏还在，只是小一些）。单声道的素材分不了。要干净的分离，得接专门的人声分离模型（现在没有通用接口，还没接）。
      </div>
      <div className="row" style={{ gap: 6 }}>
        {made.length > 0 && (
          <label className="pill">
            <span className="sr">从生成过的里选</span>
            <select value={source ?? ""} onChange={(e) => (setSource(e.target.value || undefined), setResult(null))}>
              <option value="">从生成过的里选…</option>
              {made.map((m) => (
                <option key={m.url} value={m.url}>
                  {m.label}
                </option>
              ))}
            </select>
          </label>
        )}
        <button type="button" className="btn sm" disabled={action.busy} onClick={() => picker.current?.click()}>
          上传一段视频或声音
        </button>
        <input
          ref={picker}
          type="file"
          accept="video/*,audio/*"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file)
              void action.run(async () => {
                const saved = await upload(file);
                if (saved.kind !== "video" && saved.kind !== "audio") throw new Error("要一段视频或者声音。");
                setSource(saved.url);
                setResult(null);
              });
          }}
        />
      </div>
      {source && <audio src={source} controls preload="metadata" style={{ width: "100%" }} aria-label="要分的素材" />}
      <button type="button" className="btn primary" style={{ alignSelf: "flex-start" }} disabled={!source || action.busy || !state.ffmpeg.available} onClick={() => void action.run(async () => setResult(await call("POST", "/api/audio-tools/separate", { src: source })))}>
        {action.busy ? "正在分…" : "分成两轨"}
      </button>
      {!state.ffmpeg.available && <span className="meta">要先装 ffmpeg。</span>}
      {result && (
        <div className="stack" style={{ gap: 6 }}>
          <span className="meta">偏人声</span>
          <audio src={result.vocals} controls preload="metadata" style={{ width: "100%" }} aria-label="偏人声的一轨" />
          <span className="meta">伴奏（去掉了正中间的声音）</span>
          <audio src={result.backing} controls preload="metadata" style={{ width: "100%" }} aria-label="伴奏" />
          <PlaceOnTimeline state={state} project={project} items={[{ src: result.vocals, name: "偏人声" }, { src: result.backing, name: "伴奏" }]} />
        </div>
      )}
      <ErrorNote error={action.error} />
    </div>
  );
}

/** 把几段声音放到这个项目最近打开的那条时间线上（接在配音轨或音乐轨末尾）。 */
export function PlaceOnTimeline({ state, project, items }: { state: AppState; project: Project; items: Array<{ src: string; name: string }> }) {
  const action = useAction();
  const [done, setDone] = useState("");
  const mine = state.timelines.filter((t) => t.projectId === project.id);
  let wanted: string | null = null;
  try {
    wanted = localStorage.getItem("super-media.timeline");
  } catch {
    wanted = null;
  }
  const timeline = mine.find((t) => t.id === wanted) ?? mine[0];
  if (!timeline) return <span className="meta">这个项目还没有时间线，先在“剪辑”里建一条，才能放上去。</span>;
  return (
    <div className="row" style={{ gap: 6 }}>
      <button
        type="button"
        className="btn sm"
        disabled={action.busy}
        onClick={() =>
          void action.run(async () => {
            for (const item of items) await call("POST", `/api/timelines/${timeline.id}/media`, { src: item.src, name: item.name });
            setDone(`放到“${timeline.title}”上了。`);
          })
        }
      >
        放到时间线“{timeline.title}”
      </button>
      {done && <span className="meta">{done}</span>}
      <ErrorNote error={action.error} />
    </div>
  );
}
