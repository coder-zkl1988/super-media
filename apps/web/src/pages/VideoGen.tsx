import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { CAMERA_MOVES, VIDEO_MODES, VIDEO_TOOLS, estimateCost, gate, selectModel, videoModeBlocked, videoToolBlocked, type Project, type VideoModeId } from "@super-media/core";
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
        looks: mode.id === "reference" ? looks : undefined,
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

        <VideoEdit state={state} project={project} />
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

  const tool = VIDEO_TOOLS.find((t) => t.id === toolId)!;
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
      </div>
      {blocked ? (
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
