import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { ASSET_KIND_LABEL, AUTONOMY_LABEL, TASK_KIND_LABEL, WRITING_KINDS, estimateCost, gate, queueAhead, selectModel, type AssetKind, type ModelRecord, type Task, type Timeline } from "@super-media/core";
import { call, upload, useAction, useApp, type AppState } from "../api";
import { PromptLibrary } from "../prompts";
import { Helper as Assist, LookPicks, ModeSwitch } from "../pickers";
import { Empty, ErrorNote, Media, Money, Num, Seg, StatusTag, Sticker, Switch, taskAmount } from "../ui";
import type { StickerName } from "../stickers";

const RATIOS = ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"];
export const STYLES = ["", "胶片写实", "干净商业", "电影感", "手绘插画", "水墨"];

type Kind = "image" | "video" | "speech" | "music" | "text";

/** 设计稿“从模板开始”的几张卡：去哪个页面、做什么。 */
const STARTERS: Array<{ title: string; where: string; does: string; to: string; sticker: StickerName; needs?: string }> = [
  { title: "文字生图", where: "画布", does: "一句话出 4 张图，挑一张继续改", to: "/canvas?start=text-image", sticker: "image" },
  { title: "故事转分镜", where: "分镜", does: "贴进剧本，自动拆成镜头和角色", to: "/story/scenes", sticker: "frames" },
  { title: "一句话成片", where: "导演", does: "研究、写稿、出素材、剪好", to: "/director", sticker: "film" },
  { title: "口播出镜", where: "分镜", does: "写好稿子，选个形象和声音", to: "/story/video?mode=lip-sync", sticker: "mic", needs: "要一个能按声音对口型的视频模型" },
  { title: "长视频切短片", where: "剪辑", does: "自动找高光，加字幕，出竖版", to: "/edit/transcript", sticker: "scissors" },
  { title: "商品图换背景", where: "画布", does: "抠图、换景、延展多个尺寸", to: "/canvas/image-tools?tool=cutout", sticker: "wand" },
];

export function QuickGenerate() {
  const { state, project } = useApp();
  if (!state) return <main className="page" aria-busy="true" />;
  // 只看当前项目的。第 1 阶段留下的旧任务没有项目，哪个项目里都显示。
  const tasks = state.tasks.filter((t) => !t.projectId || t.projectId === project?.id);
  return (
    <main className="page">
      <div className="col main">
        <div className="row between">
          <h1 className="title-xl">想做什么，直接说</h1>
          <ModeSwitch now="one" />
        </div>
        <Composer state={state} />
        <FromHand />
        <Starters />
        <Recent tasks={tasks} />
      </div>
      <aside className="col side">
        <ActiveTasks tasks={tasks} queue={state.tasks} state={state} />
        <Spend state={state} />
        <Helper state={state} />
      </aside>
    </main>
  );
}

function Composer({ state }: { state: AppState }) {
  const [kind, setKind] = useState<Kind>("image");
  const [prompt, setPrompt] = useState("");
  const [ratio, setRatio] = useState("16:9");
  const [count, setCount] = useState(2);
  const [modelId, setModelId] = useState("auto");
  const [style, setStyle] = useState("");
  const [skillId, setSkillId] = useState("");
  const [rewrite, setRewrite] = useState(true);
  const [assetIds, setAssetIds] = useState<string[]>([]);
  const [looks, setLooks] = useState<Record<string, string>>({});
  const [quality, setQuality] = useState<"standard" | "high">("standard");
  const [library, setLibrary] = useState(false);
  const [assist, setAssist] = useState(false);
  const [reference, setReference] = useState("");
  const action = useAction();
  const navigate = useNavigate();
  const { project } = useApp();
  // 项目默认设置：切到一个项目时，比例和风格先照它的来（之后可以改）。
  useEffect(() => {
    const defaults = project?.defaults;
    if (defaults?.ratio && RATIOS.includes(defaults.ratio)) setRatio(defaults.ratio);
    if (defaults?.style) setStyle(defaults.style);
  }, [project?.id, project?.defaults?.ratio, project?.defaults?.style]);
  const assets = state.assets.filter((a) => !a.deletedAt && a.description.trim() && a.kind !== "video" && a.kind !== "voice" && (a.projectId === null || a.projectId === project?.id));

  const imageModels = state.models.filter((m) => m.category === "image" && m.enabled);
  const hasChat = state.models.some((m) => m.category === "chat" && m.enabled && m.verify.state !== "failed");

  // 和服务端用同一套逻辑预估，用户点之前就知道会用谁、花多少、会不会被拦。
  const plan = useMemo(() => {
    const model: ModelRecord | undefined =
      modelId === "auto"
        ? selectModel(state.models, { category: "image", mode: reference ? "image-edit" : "text-to-image", preference: state.settings.preference.image, prefer: state.settings.defaultModels?.image }).chosen?.model
        : imageModels.find((m) => m.id === modelId);
    if (!model) return null;
    const estimate = estimateCost(model, count);
    return { model, estimate, verdict: gate(estimate, state.settings, state.spent) };
  }, [state, modelId, count, imageModels, reference]);

  const submit = () =>
    action.run(async () => {
      await call("POST", "/api/generate/image", { prompt, ratio, count, modelId, style, skillId, rewrite, projectId: project?.id, assetIds, looks, quality, ...(reference ? { reference } : {}) });
      setPrompt("");
    });

  const pickReference = (file: File) =>
    action.run(async () => {
      const saved = await upload(file);
      if (saved.kind !== "image") throw new Error("参考图要一张图片。");
      setReference(saved.url);
    });
  const referenceInput = useRef<HTMLInputElement>(null);
  const chosen = assets.filter((a) => assetIds.includes(a.id));

  return (
    <section className="card quick" aria-label="快速生成">
      <div className="row" style={{ gap: 8 }}>
        <Seg
          label="生成类型"
          value={kind}
          onChange={(next) => (next === "image" || next === "text" ? setKind(next) : navigate(next === "video" ? "/story/video" : "/story/audio"))}
          options={[
            { value: "image", label: "图片" },
            { value: "video", label: "视频" },
            { value: "speech", label: "配音" },
            { value: "music", label: "音乐" },
            { value: "text", label: "文字" },
          ]}
        />
        {kind === "image" && (
          <span className="row" style={{ marginLeft: "auto", gap: 6 }}>
            <button
              type="button"
              className={`btn sm${rewrite && hasChat ? " on" : ""}`}
              aria-pressed={rewrite && hasChat}
              disabled={!hasChat}
              title={hasChat ? "开着时，先让对话模型把你的话改写成图片模型吃的写法" : "没有接可用的对话模型，会按你的原话直接生成"}
              onClick={() => setRewrite(!rewrite)}
            >
              帮我把提示词写细
            </button>
            <button type="button" className={`btn quiet sm${assist ? " on" : ""}`} aria-expanded={assist} onClick={() => setAssist((v) => !v)}>
              小助手
            </button>
            <button type="button" className={`btn quiet sm${library ? " on" : ""}`} aria-expanded={library} onClick={() => setLibrary((v) => !v)}>
              提示词库
            </button>
          </span>
        )}
      </div>
      {kind === "text" ? (
        <Writing state={state} projectId={project?.id} />
      ) : (
        <>
          {library && (
            <div className="card" style={{ padding: 10 }}>
              <PromptLibrary mode="pick" onUse={(text) => (setPrompt(text), setLibrary(false))} />
            </div>
          )}

          <label htmlFor="prompt" className="sr">
            描述你想要的画面
          </label>
          <textarea
            id="prompt"
            className="input composer-text"
            placeholder="比如：雪山顶的柴犬，清晨逆光，电影感"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && prompt.trim() && plan && !action.busy) void submit();
            }}
          />
          {assist && <Assist key="open" text={prompt} purpose="image" onUse={setPrompt} startOpen onClose={() => setAssist(false)} />}

          <div className="row" style={{ gap: 6 }}>
            <Chip label="比例" value={ratio} onChange={setRatio} options={RATIOS.map((r) => [r, r])} show={<b>{ratio}</b>} />
            <Chip label="数量" value={String(count)} onChange={(v) => setCount(Number(v))} options={[1, 2, 3, 4, 6, 8].map((n) => [String(n), `${n} 张`])} show={<><b>{count}</b> 张</>} />
            <Chip label="画质" value={quality} onChange={(v) => setQuality(v as "standard" | "high")} options={[["standard", "标准"], ["high", "高"]]} />
            <Chip label="模型" value={modelId} onChange={setModelId} options={[["auto", "自动"], ...imageModels.map((m): [string, string] => [m.id, m.name])]} />
            <Chip label="风格" value={style} onChange={setStyle} options={(STYLES.includes(style) ? STYLES : [...STYLES, style]).map((s) => [s, s || "不指定"])} />
            <Chip label="做法" value={skillId} onChange={setSkillId} options={[["", "自由发挥"], ...state.skills.map((s): [string, string] => [s.id, s.name])]} />
            {reference ? (
              <button type="button" className="chip on" title="去掉这张参考图" onClick={() => setReference("")}>
                <Sticker name="image" size={19} />
                参考图 ×
              </button>
            ) : (
              <button type="button" className="chip" disabled={action.busy} title="带一张图，按它来出（要能改图的模型）" onClick={() => referenceInput.current?.click()}>
                <Sticker name="image" size={19} />
                参考图
              </button>
            )}
            <input
              ref={referenceInput}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) void pickReference(file);
              }}
            />
            {assets.length > 0 && (
              <details className="pick-assets">
                <summary className={`chip${assetIds.length ? " on" : ""}`}>
                  @ 主体{chosen.length ? `：${chosen[0]!.name}${chosen.length > 1 ? ` 等 ${chosen.length} 个` : ""}` : ""}
                </summary>
                <div className="pick-list">
                  {assets.map((a) => (
                    <label key={a.id}>
                      <input type="checkbox" checked={assetIds.includes(a.id)} onChange={(e) => setAssetIds(e.target.checked ? [...assetIds, a.id] : assetIds.filter((id) => id !== a.id))} />
                      <span>
                        <b>{a.name}</b> <span className="meta">{ASSET_KIND_LABEL[a.kind]} · {a.code}</span>
                      </span>
                    </label>
                  ))}
                  <LookPicks assets={assets} chosen={assetIds} looks={looks} onChange={setLooks} />
                  <p className="meta">勾上的资产，它的设定会原样附在提示词后面，用来保持一致。角色有几套造型的，可以选这次穿哪套：发给模型的是那套造型的图，并说明穿的是什么。</p>
                </div>
              </details>
            )}
            {imageModels.length > 0 && (
              <div className="composer-go">
                <span className="meta" title={plan ? `会用 ${plan.model.name}${plan.estimate.amount === null ? "，这个模型没填单价" : ""}` : undefined}>
                  {plan ? plan.estimate.amount === null ? "花费未知" : <>预计 <Num className="price">¥{plan.estimate.amount.toFixed(2)}</Num></> : "没有能用的模型"}
                </span>
                <button type="button" className="btn primary lg" disabled={!prompt.trim() || !plan || action.busy} onClick={() => void submit()}>
                  {action.busy ? "提交中" : "立即生成"}
                </button>
              </div>
            )}
          </div>

          {imageModels.length === 0 && (
            <div className="notice warn row between">
              <span>还没有接入图片模型，现在生成不了。</span>
              <Link to="/settings/models" className="btn primary sm">
                去接模型
              </Link>
            </div>
          )}
          {imageModels.length > 0 && !plan && <span className="meta">图片模型都用不了{reference ? "（带参考图要能改图的模型）" : ""}，去设置里看看原因。</span>}
          {plan?.verdict.action === "ask" && <span className="meta" style={{ color: "var(--amber)" }}>{plan.verdict.reason}，提交后会先等你确认</span>}
          {quality === "high" && plan && !/gpt-image|dall-e-3/i.test(plan.model.name) && <span className="meta">{plan.model.name} 不一定认“画质”这个参数，为了不被拒，这次不发，按它自己的默认画质出。现在只有 gpt-image 系列和 dall-e-3 会真的收到“高画质”。</span>}
          {skillId && (!rewrite || !hasChat) && <span className="meta">选了做法但没开“帮我把提示词写细”：做法是通过改写提示词起作用的，这次不会生效。</span>}
        </>
      )}
      <ErrorNote error={action.error} />
    </section>
  );
}

/** 设计稿的选项小胶囊：显示“名字 值”，点了弹出下拉（下拉盖在胶囊上，看不见）。 */
function Chip({ label, value, onChange, options, show }: { label: string; value: string; onChange: (v: string) => void; options: Array<[string, string]>; show?: React.ReactNode }) {
  const text = options.find(([v]) => v === value)?.[1] ?? value;
  return (
    <label className="chip">
      {label} {show ?? text}
      <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map(([v, t]) => (
          <option key={v} value={v}>
            {t}
          </option>
        ))}
      </select>
    </label>
  );
}

/** 快速生成里的“文字”：让对话模型写文案、标题、口播稿或出图提示词。写出来能复制、存成资产、再写一版。 */
function Writing({ state, projectId }: { state: AppState; projectId?: string }) {
  const [kind, setKind] = useState("copy");
  const [said, setSaid] = useState("");
  const [result, setResult] = useState<{ text: string; model: string } | null>(null);
  const [note, setNote] = useState("");
  const action = useAction();
  const hasChat = state.models.some((m) => m.category === "chat" && m.enabled && m.verify.state !== "failed");
  const write = () => action.run(async () => (setNote(""), setResult(await call<{ text: string; model: string }>("POST", "/api/generate/text", { prompt: said, kind, projectId }))));
  return (
    <div className="stack">
      <div className="row" style={{ gap: 6 }}>
        <Pick label="写什么" value={kind} onChange={setKind} options={WRITING_KINDS.map((k): [string, string] => [k.id, k.label])} />
      </div>
      <label htmlFor="say-text" className="sr">
        要写什么
      </label>
      <textarea id="say-text" className="input" placeholder="比如：露营炉新品，主打零下也能一次点着，给小红书写" value={said} onChange={(e) => setSaid(e.target.value)} />
      {!hasChat && <p className="meta">写文字要一个对话模型，现在没有能用的。去“设置 · 模型与接口”接一个。</p>}
      <div className="row between">
        <span className="meta">写文字不算生成任务，不进任务列表；对话模型的钱一般按字数算，这里不估价。</span>
        <button type="button" className="btn primary lg" disabled={!said.trim() || !hasChat || action.busy} onClick={() => void write()}>
          {action.busy ? "在写" : result ? "再写一版" : "写"}
        </button>
      </div>
      {result && (
        <div className="card" style={{ padding: 12, gap: 8 }}>
          <span className="meta">{result.model} 写的：</span>
          <p style={{ whiteSpace: "pre-wrap", margin: 0 }}>{result.text}</p>
          <div className="row" style={{ gap: 6 }}>
            <button type="button" className="btn sm" onClick={() => void navigator.clipboard?.writeText(result.text).then(() => setNote("复制了。"), () => setNote("浏览器不让复制，手动选中复制吧。"))}>
              复制
            </button>
            <button
              type="button"
              className="btn sm"
              disabled={action.busy || !projectId}
              onClick={() =>
                void action.run(async () => {
                  await call("POST", "/api/assets", { projectId, kind: kind === "prompt" ? "prompt" : "text", name: said.trim().slice(0, 20) || "写的文字", description: result.text });
                  setNote(`存进资产库了（${kind === "prompt" ? "提示词" : "文本"}）。`);
                })
              }
            >
              存成资产
            </button>
          </div>
          {note && <span className="meta">{note}</span>}
        </div>
      )}
      <ErrorNote error={action.error} />
    </div>
  );
}

/**
 * 设计稿的“从手上的东西开始”：手上已经有东西时，拖进来直接去对应的地方。
 * 视频（或声音）→ 放上一条新时间线，去文字剪辑；图片 → 去图片工具；参考片 → 去拆参考片。
 */
function FromHand() {
  const { state, project } = useApp();
  const navigate = useNavigate();
  const action = useAction();
  const [step, setStep] = useState("");
  if (!state || !project) return null;
  const take = (want: "talk" | "image" | "reference", file: File) =>
    action.run(async () => {
      setStep(`正在传 ${file.name}…`);
      try {
        const saved = await upload(file);
        const name = file.name.replace(/\.[^.]+$/, "").slice(0, 40) || "素材";
        if (want === "image") {
          if (saved.kind !== "image") throw new Error("这里要拖一张图片。");
          return navigate(`/canvas/image-tools?src=${encodeURIComponent(saved.url)}`);
        }
        if (saved.kind !== "video" && !(want === "talk" && saved.kind === "audio")) throw new Error(want === "talk" ? "这里要拖一段视频或者声音。" : "这里要拖一段视频。");
        if (want === "reference") {
          await call("POST", "/api/references", { projectId: project.id, src: saved.url, name, note: "" });
          return navigate("/director/reference");
        }
        const made = await call<Timeline>("POST", "/api/timelines", { projectId: project.id, title: name });
        await call("POST", `/api/timelines/${made.id}/media`, { src: saved.url, name });
        try {
          localStorage.setItem("super-media.timeline", made.id);
        } catch {
          // 记不住就让剪辑页自己挑最新的那条。
        }
        navigate("/edit/transcript");
      } finally {
        setStep("");
      }
    });
  return (
    <section className="stack" aria-label="从手上的东西开始">
      <h2 className="sec-title">从手上的东西开始</h2>
      <div className="hand-grid">
        <Drop sticker="film" title="拖进一段视频" does="按文字剪、切成短片" accept="video/*,audio/*" busy={action.busy} onFile={(f) => void take("talk", f)} />
        <Drop sticker="image" title="拖进一张图" does="重绘、扩图、换光" accept="image/png,image/jpeg,image/webp" busy={action.busy} onFile={(f) => void take("image", f)} />
        <Drop sticker="eye" title="拖进一段参考片" does={state.ffmpeg.available ? "拆开它的节奏照着做" : "要先装 ffmpeg"} accept="video/*" busy={action.busy || !state.ffmpeg.available} onFile={(f) => void take("reference", f)} hint="视频链接读不了，先把参考片存到电脑上再拖进来" />
        <Link className="hand-card" to="/edit/motion?part=page" title="只读网页上的文字，不跑它的代码；设计稿先发布成网页">
          <Sticker name="wand" size={27} />
          <span className="stack" style={{ gap: 0 }}>
            <span className="name">贴网址或设计稿</span>
            <span className="meta">做成产品介绍</span>
          </span>
        </Link>
      </div>
      {step && <span className="meta">{step}</span>}
      <ErrorNote error={action.error} />
    </section>
  );
}

function Drop({ sticker, title, does, accept, busy, onFile, hint }: { sticker: StickerName; title: string; does: string; accept: string; busy: boolean; onFile: (file: File) => void; hint?: string }) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  return (
    <button
      type="button"
      className={`hand-card${over ? " over" : ""}`}
      disabled={busy}
      title={hint}
      onClick={() => input.current?.click()}
      onDragOver={(e) => (e.preventDefault(), setOver(true))}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        const file = e.dataTransfer.files[0];
        if (file) onFile(file);
      }}
    >
      <Sticker name={sticker} size={27} />
      <span className="stack" style={{ gap: 0 }}>
        <span className="name">{title}</span>
        <span className="meta">{does}</span>
      </span>
      <input
        ref={input}
        type="file"
        accept={accept}
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) onFile(file);
        }}
      />
    </button>
  );
}

/** 设计稿的“从模板开始”：常做的几件事，点了直接去那个地方。 */
function Starters() {
  return (
    <section className="stack" aria-label="从模板开始">
      <div className="row between">
        <h2 className="sec-title">从模板开始</h2>
        <Link to="/settings/agents" style={{ fontSize: 13 }}>
          全部模板和技能
        </Link>
      </div>
      <div className="tpl-grid">
        {STARTERS.map((s) => (
          <Link key={s.title} to={s.to} className="tpl-card" title={s.needs}>
            <span className="tpl-icon" aria-hidden="true">
              <Sticker name={s.sticker} size={27} />
            </span>
            <span className="stack" style={{ gap: 1, flex: 1, minWidth: 0 }}>
              <span className="row between" style={{ gap: 8, flexWrap: "nowrap" }}>
                <span className="name">{s.title}</span>
                <span className="tag">{s.where}</span>
              </span>
              <span className="meta">{s.does}</span>
            </span>
          </Link>
        ))}
      </div>
    </section>
  );
}

function Pick({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: Array<[string, string]> }) {
  return (
    <label className="pill">
      {label}
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map(([v, text]) => (
          <option key={v} value={v}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
}

/** 设计稿的“刚生成的”：一排小缩略图。点一张在下面展开，批准、存成资产、做视频这些都在展开的卡片里。 */
function Recent({ tasks }: { tasks: Task[] }) {
  const [open, setOpen] = useState<string | null>(null);
  const shown = tasks.slice(0, 6);
  const picked = shown.find((t) => t.id === open);
  return (
    <section className="stack" style={{ gap: 8 }}>
      <div className="row between">
        <h2 className="sec-title">刚生成的</h2>
        <Link to="/assets/projects" style={{ fontSize: 13 }}>
          全部项目
        </Link>
      </div>
      {shown.length === 0 ? (
        <div className="card">
          <Empty sticker="spark">还没有生成过。写一句话试试，结果会出现在这里。</Empty>
        </div>
      ) : (
        <div className="recent-grid">
          {shown.map((task) => (
            <button key={task.id} type="button" className="recent-item" aria-expanded={open === task.id} onClick={() => setOpen(open === task.id ? null : task.id)}>
              <Thumb task={task} />
              <span>{recentLine(task)}</span>
            </button>
          ))}
        </div>
      )}
      {picked && (
        <div className="recent-open">
          <ResultCard task={picked} />
        </div>
      )}
    </section>
  );
}

/** 缩略图：有结果就放第一张（选定了的那张），没有就放这一类的贴纸。 */
function Thumb({ task }: { task: Task }) {
  const out = task.outputs[(task.pick ?? 1) - 1] ?? task.outputs[0];
  const kind = out?.kind ?? (task.kind === "video" ? "video" : task.kind === "image" ? "image" : "audio");
  return (
    <div className="recent-thumb" aria-hidden="true">
      {out && kind === "image" ? (
        <img src={out.url} alt="" loading="lazy" />
      ) : out && kind === "video" ? (
        <video src={out.url} muted preload="metadata" />
      ) : (
        <Sticker name={task.kind === "video" ? "film" : task.kind === "image" ? "image" : "note"} size={27} />
      )}
    </div>
  );
}

/** 缩略图下面那一行：写的什么，加上数量或状态。 */
function recentLine(task: Task): string {
  const what = task.request.prompt.trim().replace(/[，,。.\n][\s\S]*$/, "").slice(0, 8).trim() || TASK_KIND_LABEL[task.kind];
  const seconds = task.request.video?.seconds ?? task.request.music?.seconds ?? task.outputs[0]?.seconds;
  const how =
    task.status === "succeeded" ? (task.kind === "image" ? `${task.outputs.length} 张` : seconds ? `${Math.round(seconds)} 秒` : TASK_KIND_LABEL[task.kind]) : task.status === "running" ? "生成中" : task.status === "queued" ? "排队中" : task.status === "awaiting_approval" ? "等你确认" : task.status === "failed" ? "没成功" : "取消了";
  return `${what} · ${how}`;
}

export function ResultCard({ task }: { task: Task }) {
  const action = useAction();
  const post = (verb: string) => action.run(() => call("POST", `/api/tasks/${task.id}/${verb}`));
  const issues = task.outputs.flatMap((o) => o.issues);
  const busy = task.status === "running" || task.status === "queued";

  return (
    <article className="card" style={{ padding: 10, gap: 8 }}>
      {task.outputs.length > 0 ? (
        <div className={`shots${task.outputs.length === 1 || task.kind !== "image" ? " one" : ""}`}>
          {task.outputs.map((o, i) => (
            <div key={o.url} className="stack">
              <Media output={o} alt={task.request.prompt} />
              {task.kind === "video" && task.outputs.length > 1 && (
                <div className="row between">
                  <span className="meta">
                    候选 {i + 1}
                    {o.seconds ? ` · ${o.seconds} 秒` : ""}
                  </span>
                  {task.pick === i + 1 ? (
                    <span className="tag ink">已选定</span>
                  ) : (
                    <button type="button" className="btn sm" disabled={action.busy} onClick={() => void action.run(() => call("POST", `/api/tasks/${task.id}/pick`, { index: i + 1 }))}>
                      选它
                    </button>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      ) : task.kind === "voice" && task.text ? (
        <div className="notice">克隆好了。音色编号：{task.text}</div>
      ) : (
        <div className={`shot empty${task.kind === "image" || task.kind === "video" ? "" : " slim"}`}>{busy ? (task.step ?? "排队中") : task.status === "awaiting_approval" ? "等你确认后开始" : "没有结果"}</div>
      )}
      {task.status === "running" && (
        <div className={`bar${task.progress === undefined ? " busy" : ""}`} aria-hidden="true">
          <div style={task.progress === undefined ? undefined : { width: `${task.progress}%` }} />
        </div>
      )}
      <div className="row between">
        <StatusTag task={task} />
        <span className="meta">
          {taskAmount(task)} · {task.status === "succeeded" ? <Money value={task.cost} /> : <>预计 <Money value={task.estimate.amount} /></>}
        </span>
      </div>
      <p className="prompt-text">{task.request.prompt}</p>
      {task.gateReason && <div className="notice warn">{task.gateReason}</div>}
      {task.notes?.map((note) => (
        <div key={note} className="notice warn" style={{ fontWeight: 400 }}>
          {note}
        </div>
      ))}
      {task.error && <ErrorNote error={task.error} />}
      {issues.length > 0 && (
        <div className="notice warn" style={{ fontWeight: 400 }}>
          {issues.map((issue) => (
            <div key={issue}>{issue}</div>
          ))}
        </div>
      )}
      {task.finalPrompt && task.finalPrompt !== task.request.prompt && (
        <details>
          <summary>看发给模型的提示词</summary>
          <p className="muted" style={{ marginTop: 6 }}>{task.finalPrompt}</p>
          {task.rewriteNote && <p className="meta" style={{ marginTop: 4 }}>{task.rewriteNote}</p>}
        </details>
      )}
      {task.finalPrompt === task.request.prompt && task.rewriteNote && <p className="meta">{task.rewriteNote}</p>}
      <div className="row">
        {task.status === "awaiting_approval" && (
          <button type="button" className="btn primary sm" disabled={action.busy} onClick={() => void post("approve")}>
            批准生成
          </button>
        )}
        {(busy || task.status === "awaiting_approval") && (
          <button type="button" className="btn sm" disabled={action.busy} onClick={() => void post("cancel")}>
            取消
          </button>
        )}
        {(task.status === "failed" || task.status === "cancelled") && (
          <button type="button" className="btn sm" disabled={action.busy} onClick={() => void post("retry")}>
            再试一次
          </button>
        )}
      </div>
      {task.status === "succeeded" && task.kind === "image" && <SaveAsset task={task} />}
      {task.status === "succeeded" && task.kind === "image" && !task.nodeId && <FollowVideo task={task} />}
      {task.status === "succeeded" && task.kind !== "voice" && <More task={task} />}
      <ErrorNote error={action.error} />
    </article>
  );
}

/** 一次做成了的生成还能干什么：对图用自己存的动作；把这次的做法存成流程。 */
function More({ task }: { task: Task }) {
  const { state } = useApp();
  const [saved, setSaved] = useState("");
  const [ran, setRan] = useState("");
  const action = useAction();
  const mine = (state?.actions ?? []).filter((a) => a.target === "image");
  const source = (task.outputs[(task.pick ?? 1) - 1] ?? task.outputs[0])?.url;
  return (
    <div className="stack" style={{ gap: 4 }}>
      <div className="row" style={{ gap: 6 }}>
        {task.kind === "image" && mine.length > 0 && source && (
          <label className="pill">
            对这张图用动作
            <select
              value=""
              disabled={action.busy}
              onChange={(e) => {
                const picked = mine.find((a) => a.id === e.target.value);
                if (picked) void action.run(async () => (await call("POST", `/api/actions/${picked.id}/run`, { source, projectId: task.projectId, ratio: task.request.ratio }), setRan(picked.name)));
              }}
            >
              <option value="">选一个</option>
              {mine.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <button
          type="button"
          className="btn quiet sm"
          disabled={action.busy || !!saved}
          title="把这次的参数（比例、数量、模型、引用的资产、带的图）存下来，以后换一句话再做一遍"
          onClick={() => {
            const name = window.prompt("给这个流程起个名字", task.request.prompt.slice(0, 20));
            if (name !== null) void action.run(async () => setSaved((await call<{ name: string }>("POST", "/api/recipes", { taskId: task.id, name })).name));
          }}
        >
          {saved ? "已经存成流程" : "存成流程"}
        </button>
      </div>
      {ran && <span className="meta">“{ran}”已经开始了，结果在“任务”里看。</span>}
      {saved && <span className="meta">存成了“{saved}”。在“设置 · 智能体与技能”下面的“做过的流程”里能再做一遍。</span>}
      <ErrorNote error={action.error} />
    </div>
  );
}

/** 拿这张图当首帧，直接接着做一段视频。画布上的图不出这个入口：那边连一个视频节点就行。 */
function FollowVideo({ task }: { task: Task }) {
  const { state } = useApp();
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(task.pick ?? 1);
  const [prompt, setPrompt] = useState("");
  const [seconds, setSeconds] = useState(5);
  const [sent, setSent] = useState(false);
  const action = useAction();
  const able = state?.models.some((m) => m.category === "video" && m.enabled && m.modes.includes("first-frame"));
  if (!open)
    return (
      <button type="button" className="btn quiet sm" style={{ alignSelf: "flex-start" }} onClick={() => setOpen(true)}>
        用这张图做视频
      </button>
    );
  return (
    <div className="stack" style={{ gap: 6 }}>
      {!able && <div className="notice warn" style={{ fontWeight: 400 }}>还没有能“图生视频”的模型。在“设置 · 模型与接口”里给一个视频模型勾上“首帧”。</div>}
      {task.outputs.length > 1 && (
        <div className="row" role="group" aria-label="用哪一张">
          {task.outputs.map((o, i) => (
            <button key={o.url} type="button" className={`pill${index === i + 1 ? " on" : ""}`} aria-pressed={index === i + 1} onClick={() => setIndex(i + 1)}>
              第 {i + 1} 张
            </button>
          ))}
        </div>
      )}
      <textarea className="input" rows={2} aria-label="画面接下来怎么动" placeholder="画面接下来怎么动（不写就用出图时的那句话）" value={prompt} onChange={(e) => setPrompt(e.target.value)} />
      <div className="row">
        <label className="pill">
          时长
          <select value={seconds} onChange={(e) => setSeconds(Number(e.target.value))}>
            {[3, 4, 5, 6, 8, 10].map((n) => (
              <option key={n} value={n}>
                {n} 秒
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="btn primary sm" disabled={!able || action.busy} onClick={() => void action.run(async () => (await call("POST", `/api/tasks/${task.id}/video`, { index, prompt, seconds }), setSent(true)))}>
          做视频
        </button>
        <button type="button" className="btn quiet sm" onClick={() => setOpen(false)}>
          收起
        </button>
      </div>
      {sent && <span className="meta">已经开始了。{task.chatId ? "结果会出现在这段对话里" : "在“任务”或“分镜 · 视频生成”里看结果"}。</span>}
      <ErrorNote error={action.error} />
    </div>
  );
}

/** 把一张结果存进资产库，之后可以引用它来保持一致。 */
function SaveAsset({ task }: { task: Task }) {
  const { state, project } = useApp();
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(1);
  const [kind, setKind] = useState<AssetKind>("image");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const action = useAction();
  const saved = state?.assets.filter((a) => a.source?.taskId === task.id && !a.deletedAt) ?? [];

  if (!open) {
    return (
      <div className="row">
        <button type="button" className="btn sm" onClick={() => setOpen(true)}>
          存成资产
        </button>
        {saved.length > 0 && <span className="meta">已存 {saved.map((a) => a.code).join("、")}</span>}
      </div>
    );
  }
  const save = () =>
    action.run(async () => {
      await call("POST", "/api/assets", { projectId: project?.id, taskId: task.id, index, kind, name, description });
      setOpen(false);
      setName("");
      setDescription("");
    });
  return (
    <form
      className="stack"
      style={{ gap: 8, padding: 10, borderRadius: 10, background: "var(--surface)" }}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <div className="row">
        {task.outputs.length > 1 && (
          <label className="pill">
            第
            <select value={index} onChange={(e) => setIndex(Number(e.target.value))}>
              {task.outputs.map((_, i) => (
                <option key={i} value={i + 1}>
                  {i + 1}
                </option>
              ))}
            </select>
            张
          </label>
        )}
        <label className="pill">
          存为
          <select value={kind} onChange={(e) => setKind(e.target.value as AssetKind)}>
            {(["image", "character", "scene", "prop", "style"] as const).map((k) => (
              <option key={k} value={k}>
                {ASSET_KIND_LABEL[k]}
              </option>
            ))}
          </select>
        </label>
      </div>
      <input className="input" style={{ background: "#fff" }} aria-label="资产名字" placeholder="名字，比如 阿岳" value={name} onChange={(e) => setName(e.target.value)} />
      <input className="input" style={{ background: "#fff" }} aria-label="设定" placeholder="看得见的特征，之后生成时会附给模型" value={description} onChange={(e) => setDescription(e.target.value)} />
      <div className="row">
        <button type="submit" className="btn primary sm" disabled={action.busy}>
          保存
        </button>
        <button type="button" className="btn quiet sm" onClick={() => setOpen(false)}>
          取消
        </button>
      </div>
      <ErrorNote error={action.error} />
    </form>
  );
}

/** 设计稿右边的“任务”：在跑的带百分比和进度条，排队的写前面还有几个，等确认的写为什么。queue 是所有项目的任务（排队是一起排的）。 */
function ActiveTasks({ tasks, queue, state }: { tasks: Task[]; queue: Task[]; state: AppState }) {
  const active = tasks.filter((t) => t.status === "running" || t.status === "queued" || t.status === "awaiting_approval");
  const projectOf = (task: Task) => state.projects.find((p) => p.id === task.projectId)?.name;
  return (
    <section className="card">
      <div className="card-head">
        <h2>任务</h2>
        <Link to="/tasks" style={{ fontSize: 12.5 }}>
          <Num>{active.length}</Num> 个进行中
        </Link>
      </div>
      {active.length === 0 ? (
        <p className="meta">现在没有在跑的任务。</p>
      ) : (
        active.slice(0, 4).map((task, i) => {
          const ahead = task.status === "queued" ? queueAhead(queue, task) : null;
          const why = task.status === "awaiting_approval" ? (task.gateReason ?? "等你确认后开始") : task.status === "queued" ? (ahead ? `前面还有 ${ahead} 个` : "排在最前面，有空位就开始") : (task.step ?? "正在做");
          return (
            <div key={task.id} className="side-task">
              {i > 0 && <div className="hr" />}
              <div className="row between" style={{ flexWrap: "nowrap", gap: 8 }}>
                <span className="name">
                  {task.request.prompt.trim().slice(0, 12) || "没写提示词"} · {TASK_KIND_LABEL[task.kind]}
                </span>
                {task.status === "running" ? task.progress !== undefined ? <Num>{Math.round(task.progress)}%</Num> : null : <span className="tag warn">{task.status === "queued" ? "排队中" : "等你确认"}</span>}
              </div>
              {task.status === "running" && (
                <div className={`bar${task.progress === undefined ? " busy" : ""}`} aria-hidden="true">
                  <div style={task.progress === undefined ? undefined : { width: `${task.progress}%` }} />
                </div>
              )}
              <span className="meta">{[projectOf(task), why].filter(Boolean).join(" · ")}</span>
            </div>
          );
        })
      )}
    </section>
  );
}

/** 设计稿的“本月花费”：花了多少、预算的进度，加一个“单次超过多少先问我”的开关（金额在“模型与接口”里改）。 */
function Spend({ state }: { state: AppState }) {
  const { monthlyBudget, singleLimit } = state.settings;
  const action = useAction();
  // 关掉以后再打开，回到关之前的金额；这次打开页面之前就关着的，用 ¥5。
  const last = useRef(singleLimit ?? 5);
  if (singleLimit !== null) last.current = singleLimit;
  const pct = monthlyBudget ? Math.min(100, (state.spent / monthlyBudget) * 100) : 0;
  return (
    <section className="card">
      <h2>本月花费</h2>
      <div className="row" style={{ alignItems: "baseline", gap: 6 }}>
        <span className="num" style={{ fontSize: 28.5, lineHeight: 1 }}>¥{state.spent.toFixed(2)}</span>
        <span className="num" style={{ fontSize: 15.5, color: "var(--text-2)" }}>{monthlyBudget === null ? "没设预算" : `/ ¥${monthlyBudget}`}</span>
      </div>
      {monthlyBudget !== null && (
        <div className="bar" aria-hidden="true">
          <div style={{ width: `${pct}%` }} />
        </div>
      )}
      <div className="row between" style={{ flexWrap: "nowrap", gap: 10 }}>
        <span id="ask-label" style={{ fontSize: 13, color: "var(--text-body)" }} title="只统计填了单价的模型；金额在“设置 · 模型与接口”里改">
          单次超过 <Num>¥{singleLimit ?? last.current}</Num> 先问我
        </span>
        <Switch on={singleLimit !== null} labelledBy="ask-label" onChange={(on) => void action.run(() => call("PUT", "/api/settings", { singleLimit: on ? last.current : null }))} />
      </div>
      <ErrorNote error={action.error} />
    </section>
  );
}

/** 设计稿的“谁在帮你”：助手和放手程度，“换”去智能体设置；下面每一类现在接了几个模型。 */
function Helper({ state }: { state: AppState }) {
  const by = (category: string) => state.models.filter((m) => m.category === category && m.enabled);
  const assistant = state.models.find((m) => m.id === state.assistantModelId);
  const line = (ok: boolean, text: string) => (
    <div className="row" style={{ gap: 8, flexWrap: "nowrap", fontSize: 13, color: "var(--text-body)" }}>
      <span aria-hidden="true" style={{ width: 14, display: "flex", justifyContent: "center" }}>
        <span className={`dot${ok ? "" : " idle"}`} />
      </span>
      <span>{text}</span>
    </div>
  );
  const kinds: Array<[string, string, string]> = [
    ["image", "图片", "出图"],
    ["video", "视频", "做视频"],
    ["speech", "配音", "配音和识别"],
    ["music", "音乐", "配乐和音效"],
  ];
  return (
    <section className="card">
      <div className="card-head">
        <div className="stack" style={{ gap: 0, minWidth: 0 }}>
          <h2>谁在帮你</h2>
          <span className="meta">
            {assistant ? assistant.name : "还没有能用的助手"} · {AUTONOMY_LABEL[state.settings.autonomy]}
          </span>
        </div>
        <Link to="/settings/agents" className="btn sm">
          换
        </Link>
      </div>
      {kinds.map(([category, label, does]) => {
        const n = by(category).length;
        return <span key={category}>{line(n > 0, n ? `${label}模型 ${n} 个` : `没接${label}模型，${does}用不了`)}</span>;
      })}
      {line(by("chat").length > 0, by("chat").length ? `对话模型 ${by("chat").length} 个，负责把提示词写细` : "没有对话模型，提示词不会改写")}
      <Link to="/settings/models" className="meta">
        管理模型
      </Link>
    </section>
  );
}
