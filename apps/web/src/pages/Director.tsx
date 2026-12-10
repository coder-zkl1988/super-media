import { useRef, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import { PIPELINES, STAGES, STOCK_PROVIDERS, pipelineOf, stageIndex, type SlideshowRisk, type Concept, type Production, type Reference, type StockHit, type StockProvider } from "@super-media/core";
import { call, upload, useAction, useApp, type AppState } from "../api";
import { ErrorNote, Num, Seg } from "../ui";
import { voicesOf } from "./Audio";
import { MotionPage } from "./Deliver";

const yuan = (n: number | null | undefined) => (n === null || n === undefined ? "算不出来" : `¥${n.toFixed(2)}`);
const clock = (iso: string) => new Date(iso).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
type Made = Production & { spent: number };

/* ───────────────────────── 制作看板 ───────────────────────── */

export function DirectorPage() {
  const { state, project } = useApp();
  const [picked, setPicked] = useState<string | null>(null);
  if (!state || !project) return <main className="lab" aria-busy="true" />;
  const mine = state.productions.filter((p) => p.projectId === project.id);
  const current = mine.find((p) => p.id === picked) ?? mine[0] ?? null;
  return (
    <main className="lab">
      <aside className="card sessions" aria-label="制作列表">
        <button type="button" className="btn" onClick={() => setPicked("new")}>
          新的制作
        </button>
        <div className="navlist">
          {mine.map((p) => (
            <button key={p.id} type="button" aria-pressed={picked !== "new" && p.id === current?.id} onClick={() => setPicked(p.id)}>
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.brief}</span>
              <span className={`tag ${p.status === "waiting" ? "warn" : p.status === "done" ? "ok" : p.status === "failed" ? "bad" : ""}`}>{{ working: "在做", waiting: "等你", done: "做完", failed: "卡住", stopped: "停了" }[p.status]}</span>
            </button>
          ))}
        </div>
      </aside>
      {picked === "new" || !current ? <NewProduction state={state} projectId={project.id} onMade={setPicked} /> : <Board key={current.id} p={current} state={state} />}
    </main>
  );
}

function NewProduction({ state, projectId, onMade, reference }: { state: AppState; projectId: string; onMade: (id: string) => void; reference?: { id: string; approach: string; label: string } }) {
  const [brief, setBrief] = useState("");
  const [seconds, setSeconds] = useState(30);
  const [ratio, setRatio] = useState("16:9");
  const speech = state.models.find((m) => m.enabled && m.category === "speech" && m.modes.includes("tts"));
  const voices = voicesOf(speech);
  const [voice, setVoice] = useState(voices[0] ?? "");
  const [pipeline, setPipeline] = useState<string>("narrated");
  const [sources, setSources] = useState("");
  const [searchUrl, setSearchUrl] = useState(state.settings.searchUrl ?? "");
  const saving = useAction();
  const line = pipelineOf(pipeline);
  const hasVideo = state.models.some((m) => m.enabled && m.category === "video" && m.modes.includes("first-frame"));
  const hasMusic = state.models.some((m) => m.enabled && m.category === "music" && m.modes.includes("music"));
  const action = useAction();
  const hasChat = state.models.some((m) => m.enabled && m.category === "chat");
  const hasImage = state.models.some((m) => m.enabled && m.category === "image");
  return (
    <section className="card" style={{ flex: "999 1 520px", alignSelf: "flex-start" }}>
      <h1 className="title-xl">一句话，做成一条片子</h1>
      <p className="muted">说说想做什么。程序会按 研究 → 提案 → 脚本 → 素材 → 剪辑 → 合成 往下走，在三个地方停下来等你：选哪个方案、脚本行不行、要花的钱认不认。别的它自己做，做了什么都有记录。</p>
      {reference && <div className="notice">照着拆出来的做法做：{reference.label}</div>}
      <div className="field">
        <label htmlFor="dir-brief">想做什么</label>
        <textarea id="dir-brief" className="input" style={{ height: 84, padding: "10px 12px" }} placeholder="比如：给第一次冬天露营的人讲讲怎么保暖，轻松一点，别像说明书" value={brief} onChange={(e) => setBrief(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="dir-line">按哪种做法</label>
        <select id="dir-line" className="input" value={pipeline} onChange={(e) => setPipeline(e.target.value)}>
          {PIPELINES.map((x) => (
            <option key={x.id} value={x.id}>
              {x.label}
            </option>
          ))}
        </select>
        <span className="meta">
          {line.does}。手上已经有一段长视频、想切成几条短的，不用从这里做：把它放上时间线，去<Link to="/edit/transcript">剪辑 · 文字剪辑</Link>里点“开始切条”。
        </span>
        {line.video && !hasVideo && <div className="notice warn" style={{ fontWeight: 400 }}>还没有能“图生视频”的模型（视频模型勾上“首帧”）。照这样做的话，镜头会退回成静态图加推拉。</div>}
        {line.music && !hasMusic && <div className="notice warn" style={{ fontWeight: 400 }}>还没有能生成音乐的模型。照这样做的话，片子不会有配乐。</div>}
      </div>
      <details>
        <summary>给研究这一步找资料（可以不给）</summary>
        <div className="stack" style={{ marginTop: 8 }}>
          <div className="field">
            <label htmlFor="dir-sources">网址，或者直接贴一段资料</label>
            <textarea id="dir-sources" className="input" style={{ height: 84, padding: "10px 12px" }} placeholder={"https://……（最多 5 个网址，一行一个）\n也可以直接贴一段文字"} value={sources} onChange={(e) => setSources(e.target.value)} />
            <span className="meta">程序会把这些网页读成文字交给模型，要点后面会标出来自哪一份。要登录才能看的、内容靠脚本加载的网页读不到，读不到的会告诉你。</span>
          </div>
          <div className="field">
            <label htmlFor="dir-search">搜索服务的地址（可以不填）</label>
            <div className="row">
              <input id="dir-search" className="input" style={{ flex: "1 1 320px" }} placeholder="https://你的搜索服务/search?q={q}&format=json" value={searchUrl} onChange={(e) => setSearchUrl(e.target.value)} />
              <button type="button" className="btn sm" disabled={saving.busy || searchUrl.trim() === (state.settings.searchUrl ?? "")} onClick={() => void saving.run(() => call("PUT", "/api/settings", { searchUrl }))}>
                存下来
              </button>
            </div>
            <span className="meta">本程序自己不带搜索。填一个返回 JSON 的搜索接口（比如自己搭的 SearXNG），{"{q}"} 会被换成你写的那句话；填了以后每次研究会搜一下，读前 3 个结果。{state.settings.searchUrl ? "现在已经填了。" : "现在没填，所以不会去搜。"}</span>
            <ErrorNote error={saving.error} />
          </div>
        </div>
      </details>
      <div className="row">
        <label className="pill">
          大概多长
          <select value={seconds} onChange={(e) => setSeconds(Number(e.target.value))}>
            {[15, 30, 45, 60, 90, 120, 180].map((v) => (
              <option key={v} value={v}>
                {v} 秒
              </option>
            ))}
          </select>
        </label>
        <label className="pill">
          画幅
          <select value={ratio} onChange={(e) => setRatio(e.target.value)}>
            {["16:9", "9:16", "1:1", "3:4"].map((v) => (
              <option key={v}>{v}</option>
            ))}
          </select>
        </label>
        <label className="pill" style={line.narration ? undefined : { opacity: 0.5 }}>
          旁白
          <select value={line.narration ? voice : ""} disabled={!line.narration} onChange={(e) => setVoice(e.target.value)}>
            <option value="">不要旁白</option>
            {voices.map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>
        </label>
      </div>
      {!hasChat && (
        <div className="notice warn">
          导演模式要靠对话模型来研究、出方案、写稿子。去<Link to="/settings/models">模型与接口</Link>接一个。
        </div>
      )}
      {hasChat && !hasImage && <div className="notice warn">还没有能出图的模型。可以先走到脚本那一步，但画面出不了。</div>}
      {!speech && <span className="meta">没有接配音模型，所以只能做不带旁白的。</span>}
      <span className="meta">没给资料、也没填搜索服务的话，研究这一步不联网，只用模型自己知道的，拿不准的地方它会列出来让你核实。</span>
      <ErrorNote error={action.error} />
      <button type="button" className="btn primary lg" style={{ alignSelf: "flex-start" }} disabled={action.busy || !hasChat || brief.trim().length < 4} onClick={() => void action.run(async () => onMade((await call<Production>("POST", "/api/productions", { projectId, brief, seconds, ratio, voice, pipeline, sources, reference: reference ? { id: reference.id, approach: reference.approach } : undefined })).id))}>
        开始
      </button>
    </section>
  );
}

function Board({ p, state }: { p: Made; state: AppState }) {
  const action = useAction();
  const at = stageIndex(p.stage);
  const script = state.scripts.find((s) => s.id === p.scriptId);
  const record = state.exports.find((e) => e.id === p.exportId);
  const act = (path: string, body?: unknown) => action.run(() => call("POST", `/api/productions/${p.id}/${path}`, body));
  return (
    <>
      <div className="col" style={{ flex: "999 1 520px", gap: 10, minWidth: 0 }}>
        <section className="card">
          <div className="row between">
            <h1 className="sec-title" style={{ fontSize: 16 }}>
              {p.brief}
            </h1>
            <span className="meta">
              {p.seconds} 秒 · {p.ratio} · {p.voice ? `旁白 ${p.voice}` : "不带旁白"} · 已花 <Num>{yuan(p.spent)}</Num>
            </span>
          </div>
          <ol className="stages" aria-label="进度">
            {STAGES.map((stage, i) => {
              const done = p.status === "done" || i < at;
              const now = i === at && p.status !== "done";
              return (
                <li key={stage.id} className={done ? "done" : now ? `now ${p.status}` : ""} aria-current={now ? "step" : undefined}>
                  <span className="stage-name">{stage.label}</span>
                  <span className="meta">{now && p.status === "working" ? (p.step ?? "正在做") : now && p.status === "waiting" ? "等你定" : now && p.status === "failed" ? "卡在这了" : now && p.status === "stopped" ? "停在这了" : stage.does}</span>
                </li>
              );
            })}
          </ol>
          {p.status === "working" && (
            <div className="row between">
              <div className="bar busy" style={{ flex: 1 }} aria-hidden="true">
                <div />
              </div>
              <button type="button" className="btn sm" onClick={() => void act("stop")}>
                停下
              </button>
            </div>
          )}
          {(p.status === "failed" || p.status === "stopped") && (
            <>
              {p.error && <ErrorNote error={p.error} />}
              <div className="row">
                <button type="button" className="btn primary" disabled={action.busy} onClick={() => void act("resume")}>
                  从“{STAGES[at]!.label}”接着做
                </button>
                <button type="button" className="btn quiet" disabled={action.busy} onClick={() => void action.run(() => call("DELETE", `/api/productions/${p.id}`))}>
                  删掉这次制作的记录
                </button>
              </div>
              <span className="meta">已经做出来的脚本、素材和时间线都留着，删掉记录也不会删它们。</span>
            </>
          )}
          <ErrorNote error={action.error} />
        </section>

        {p.status === "waiting" && p.waiting?.kind === "concept" && <PickConcept p={p} busy={action.busy} act={act} />}
        {p.status === "waiting" && p.waiting?.kind === "script" && script && (
          <section className="card decide">
            <h2>脚本和镜头表好了，过目一下</h2>
            <p className="muted">
              “{script.title}”：{script.scenes.length} 场，{script.shots.length} 个镜头，加起来 {script.shots.reduce((n, s) => n + s.seconds, 0)} 秒。
            </p>
            <ol className="shotlist">
              {script.shots.map((s) => (
                <li key={s.id}>
                  <span>{s.description}</span>
                  {s.line && <span className="meta">{s.line}</span>}
                </li>
              ))}
            </ol>
            {p.risk && <Risk risk={p.risk} />}
            <span className="meta">
              想改某个镜头，直接去<Link to="/story">分镜</Link>里改（加、删、改画面和旁白都行），改完回来点通过。到这里还没有花钱。
            </span>
            <Redo label="整个重写" placeholder="哪里不满意？比如：太像说明书了，开头换成一个问题" busy={action.busy} onRedo={(redo) => void act("decide", { redo })}>
              <button type="button" className="btn primary" disabled={action.busy} onClick={() => void act("decide", { approve: true })}>
                通过，去报价
              </button>
            </Redo>
          </section>
        )}
        {p.status === "waiting" && p.waiting?.kind === "spend" && (
          <section className="card decide">
            <h2>
              接下来要花钱了：估价 <Num>{yuan(p.waiting.estimate)}</Num>
            </h2>
            <ul className="diff">
              {p.waiting.lines.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
            <span className="meta">估价是按你在“模型与接口”里填的单价算的。点同意之后，出图、配音、排时间线、导出会一口气做完，中间不再问。</span>
            <div className="row">
              <button type="button" className="btn primary" disabled={action.busy} onClick={() => void act("decide", { approve: true })}>
                同意，开始做
              </button>
              <button type="button" className="btn" disabled={action.busy} onClick={() => void act("stop")}>
                先不做了
              </button>
            </div>
          </section>
        )}

        {p.status === "done" && (
          <section className="card">
            <h2>做完了</h2>
            {record?.url ? <video src={record.url} controls preload="metadata" style={{ width: "100%", maxHeight: 420, borderRadius: 10, background: "var(--ink)" }} aria-label="成片" /> : <div className="notice warn">没有导出成片（这台电脑上没有 ffmpeg）。时间线已经排好了。</div>}
            <div className="row">
              {record?.url && (
                <a className="btn primary" href={record.url} download={`${script?.title ?? "成片"}.mp4`}>
                  下载成片
                </a>
              )}
              <Link className="btn" to="/edit">
                去剪辑里接着改
              </Link>
              <Link className="btn" to="/edit/delivery">
                按平台规格导出
              </Link>
            </div>
            <span className="meta">这是初版。画面、节奏、字幕、配乐都可以在“剪辑”里接着改。</span>
          </section>
        )}

        {p.review && (
          <section className="card">
            <h2>成片自检</h2>
            <span className="meta">导出以后把文件读回来查的：黑屏、画面卡住、长时间没声音；再抽几帧{p.review.lookedBy ? `，让 ${p.review.lookedBy} 对着镜头表看了一遍（它只看这几帧，也会看错）` : ""}。画面内容对不对，最后还是要你自己看。</span>
            {p.review.lookSkipped && <span className="meta">{p.review.lookSkipped}</span>}
            {p.review.skipped && <div className="notice warn" style={{ fontWeight: 400 }}>{p.review.skipped}</div>}
            {p.review.checks.length > 0 && (
              <ul className="diff">
                {p.review.checks.map((c) => (
                  <li key={c.label}>
                    <span className={`tag ${c.ok ? "ok" : "bad"}`}>{c.ok ? "没问题" : "有问题"}</span> {c.label}：{c.note}
                  </li>
                ))}
              </ul>
            )}
            {p.review.frames.length > 0 && (
              <div className="row" style={{ alignItems: "flex-start" }}>
                {p.review.frames.map((f) => (
                  <figure key={f.url} className="stack" style={{ margin: 0, flex: "1 1 140px", gap: 4 }}>
                    <img src={f.url} alt={`成片第 ${f.at} 秒的画面`} style={{ width: "100%", borderRadius: 8, background: "var(--ink)" }} />
                    <figcaption className="stack" style={{ gap: 2 }}>
                      <span className="meta">
                        第 {f.at} 秒{f.expect ? `：应该是${f.expect}` : ""}
                      </span>
                      {f.look && (
                        <span style={{ fontSize: 12 }}>
                          <span className={`tag ${f.look.ok === false ? "bad" : f.look.ok ? "ok" : ""}`}>{f.look.ok === false ? "模型说不对" : f.look.ok ? "模型说没问题" : "模型看不出"}</span> {f.look.note}
                        </span>
                      )}
                    </figcaption>
                  </figure>
                ))}
              </div>
            )}
          </section>
        )}

        {p.research && (
          <section className="card">
            <h2>研究的结论</h2>
            <span className="meta">
              {p.research.sources?.some((x) => x.ok) ? `读了 ${p.research.sources.filter((x) => x.ok).length} 份资料，要点后面方括号里的数字是资料的编号。资料说得对不对，程序没有核实。` : "没有联网查证，只用了模型自己知道的。"}
            </span>
            <p className="muted">给谁看：{p.research.audience}</p>
            <div className="chips">
              {p.research.points.map((x) => (
                <span key={x} className="tag">
                  {x}
                </span>
              ))}
            </div>
            {p.research.unsure.length > 0 && <div className="notice warn" style={{ fontWeight: 400 }}>模型自己拿不准、需要你核实的：{p.research.unsure.join("；")}</div>}
            {p.research.sources && (
              <ol className="diff" style={{ paddingLeft: 0, listStyle: "none" }}>
                {p.research.sources.map((x) => (
                  <li key={x.n}>
                    <span className="tag">{x.n}</span> <span className={`tag ${x.ok ? (x.cited ? "ok" : "") : "bad"}`}>{x.ok ? (x.cited ? "用上了" : "读了，没引用") : "没读到"}</span>{" "}
                    {x.url ? (
                      <a href={x.url} target="_blank" rel="noreferrer noopener">
                        {x.title}
                      </a>
                    ) : (
                      x.title
                    )}
                    <span className="meta">
                      {" "}
                      · {{ given: "你给的网址", pasted: "你贴的", search: "搜到的" }[x.from]} · {x.note}
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </section>
        )}
      </div>

      <aside className="card side-panel" aria-label="记录">
        <h2>记录</h2>
        <span className="meta">谁定的、做了什么、花了多少，按时间排。</span>
        <ol className="dir-log">
          {[...p.log].reverse().map((entry, i) => (
            <li key={`${entry.at}-${i}`} className={entry.kind}>
              <span className="meta">
                {clock(entry.at)} · {STAGES.find((s) => s.id === entry.stage)!.label} · {{ auto: "程序做的", decision: "你定的", cost: "花费", problem: "出了岔子" }[entry.kind]}
              </span>
              <span>{entry.text}</span>
            </li>
          ))}
        </ol>
      </aside>
    </>
  );
}

/** 按镜头表估的“像不像幻灯片”。只是提醒，不拦着。 */
function Risk({ risk }: { risk: SlideshowRisk }) {
  const tone = risk.average >= 3.5 ? "bad" : risk.average >= 2.5 ? "warn" : "ok";
  return (
    <div className="stack" style={{ gap: 6 }}>
      <div className="row" style={{ gap: 8 }}>
        <span className={`tag ${tone}`}>像不像幻灯片：{risk.verdict}</span>
        <span className="meta">
          <Num>{risk.average.toFixed(1)}</Num> 分（0 最好，5 最差）。只按镜头表算的，没有看画面。
        </span>
      </div>
      <ul className="diff">
        {risk.dimensions.map((d) => (
          <li key={d.label}>
            <b>{d.label}</b> <Num>{d.score}</Num>：{d.reason}
          </li>
        ))}
      </ul>
    </div>
  );
}

function PickConcept({ p, busy, act }: { p: Made; busy: boolean; act: (path: string, body?: unknown) => Promise<boolean> }) {
  return (
    <section className="card decide">
      <h2>三个方案，选一个</h2>
      <div className="grid cards">
        {p.concepts!.map((c: Concept) => (
          <article key={c.id} className="concept">
            <div className="row between">
              <span className="name">{c.title}</span>
              <Num>{yuan(c.estimate)}</Num>
            </div>
            <span className="muted">开头：{c.hook}</span>
            <ol>
              {c.outline.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ol>
            <span className="meta">
              {c.look} · 约 {c.shots} 个镜头
            </span>
            <span className="meta">{c.why}</span>
            <span className="meta" title={c.estimateBasis}>
              估价怎么来的：{c.estimateBasis}
            </span>
            <button type="button" className="btn primary" disabled={busy} onClick={() => void act("decide", { conceptId: c.id })}>
              就这个
            </button>
          </article>
        ))}
      </div>
      <span className="meta">估价是程序按镜头数和你填的单价算的，不是模型报的。到这里还没有花钱。</span>
      <Redo label="都不要，重新出" placeholder="哪里不满意？比如：都太正经了，想要一个好玩点的" busy={busy} onRedo={(redo) => void act("decide", { redo })} />
    </section>
  );
}

function Redo({ label, placeholder, busy, onRedo, children }: { label: string; placeholder: string; busy: boolean; onRedo: (text: string) => void; children?: ReactNode }) {
  const [text, setText] = useState("");
  return (
    <div className="row" style={{ alignItems: "stretch" }}>
      {children}
      <input className="input" style={{ flex: 1, minWidth: 180 }} aria-label="哪里不满意" placeholder={placeholder} value={text} onChange={(e) => setText(e.target.value)} />
      <button type="button" className="btn" disabled={busy || !text.trim()} onClick={() => onRedo(text)}>
        {label}
      </button>
    </div>
  );
}

/* ───────────────────────── 拆参考片 ───────────────────────── */

export function ReferencePage() {
  const { state, project } = useApp();
  const [picked, setPicked] = useState<string | null>(null);
  const [start, setStart] = useState<{ id: string; approach: string; label: string } | null>(null);
  const [note, setNote] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const action = useAction();
  const navigate = useNavigate();
  if (!state || !project) return <main className="lab" aria-busy="true" />;
  const mine = state.references.filter((r) => r.projectId === project.id);
  const current = mine.find((r) => r.id === picked) ?? mine[0] ?? null;
  if (start) {
    return (
      <main className="lab">
        <NewProduction state={state} projectId={project.id} reference={start} onMade={() => void navigate("/director")} />
      </main>
    );
  }
  return (
    <main className="lab">
      <aside className="card sessions" aria-label="拆过的片子">
        <button type="button" className="btn" disabled={action.busy || !state.ffmpeg.available} onClick={() => input.current?.click()}>
          {action.busy ? "正在上传…" : "选一个视频文件"}
        </button>
        <input
          ref={input}
          type="file"
          accept="video/*"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (!file) return;
            void action.run(async () => {
              const saved = await upload(file);
              setPicked((await call<Reference>("POST", "/api/references", { projectId: project.id, src: saved.url, name: file.name.replace(/\.[^.]+$/, ""), note })).id);
            });
          }}
        />
        <input className="input" aria-label="补充说明" placeholder="想参考它的什么？（可以不填）" value={note} onChange={(e) => setNote(e.target.value)} />
        <ErrorNote error={action.error} />
        {!state.ffmpeg.available && <div className="notice warn">拆片子要用 ffmpeg 量切点和声音，这台电脑上没有找到。</div>}
        <span className="meta">片子要你自己给文件，本程序不从视频网站下载。最长 10 分钟。</span>
        <div className="navlist">
          {mine.map((r) => (
            <button key={r.id} type="button" aria-pressed={r.id === current?.id} onClick={() => setPicked(r.id)}>
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.name}</span>
              <Num>{r.seconds.toFixed(0)}s</Num>
            </button>
          ))}
        </div>
      </aside>
      {current ? (
        <ReferenceView key={current.id} r={current} onUse={(approach, label) => setStart({ id: current.id, approach, label })} />
      ) : (
        <section className="card" style={{ flex: "999 1 520px", alignSelf: "flex-start" }}>
          <h1 className="title-xl">拆一条参考片</h1>
          <p className="muted">给一条你觉得做得好的片子。程序量出它在哪切、每个镜头多长、声音哪里响；再让模型说哪些做法值得留、哪些该换，并给出几个做得不一样的做法。参考的是节奏和结构，不是照抄画面。</p>
        </section>
      )}
    </main>
  );
}

function ReferenceView({ r, onUse }: { r: Reference; onUse: (approach: string, label: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const action = useAction();
  const edges = [0, ...r.cuts, r.seconds];
  const seek = (t: number) => {
    if (video.current) video.current.currentTime = t;
  };
  return (
    <div className="col" style={{ flex: "999 1 520px", gap: 10, minWidth: 0 }}>
      <section className="card">
        <div className="row between">
          <h1 className="sec-title" style={{ fontSize: 16 }}>
            {r.name}
          </h1>
          <button type="button" className="btn quiet sm" disabled={r.status === "working" || action.busy} onClick={() => void action.run(() => call("DELETE", `/api/references/${r.id}`))}>
            删掉这次拆解
          </button>
        </div>
        <video ref={video} src={r.src} controls preload="metadata" style={{ width: "100%", maxHeight: 360, borderRadius: 10, background: "var(--ink)" }} aria-label="参考片" />
        {r.status === "working" && (
          <>
            <span className="meta">{r.step}</span>
            <div className="bar busy" aria-hidden="true">
              <div />
            </div>
          </>
        )}
        {r.error && <ErrorNote error={r.error} />}
        {r.stats && (
          <>
            <div className="cutbar" aria-label="镜头长度，点一下跳到那个镜头">
              {edges.slice(1).map((end, i) => (
                <button key={end} type="button" style={{ flexGrow: end - edges[i]! }} title={`第 ${i + 1} 个镜头：${edges[i]!.toFixed(1)}–${end.toFixed(1)} 秒`} onClick={() => seek(edges[i]!)} />
              ))}
            </div>
            {r.energy.length > 0 && (
              <div className="energy" aria-label="每秒的响度">
                {r.energy.map((v, i) => (
                  <span key={i} style={{ height: `${Math.max(4, v * 100)}%` }} title={`第 ${i} 秒`} />
                ))}
              </div>
            )}
            <div className="row">
              <span className="tag ink">
                <Num>{r.stats.shots}</Num> 个镜头
              </span>
              <span className="tag">平均 {r.stats.average} 秒</span>
              <span className="tag">最短 {r.stats.shortest} 秒</span>
              <span className="tag">最长 {r.stats.longest} 秒</span>
              <span className="tag">
                开头 {r.stats.opening} 秒一个 → 结尾 {r.stats.ending} 秒一个
              </span>
              {r.stats.loudestAt !== null && <span className="tag">最响在第 {r.stats.loudestAt} 秒</span>}
            </div>
            <span className="meta">上面一条是镜头（一格一个，越宽越长），下面是声音的起伏。这些是 ffmpeg 量出来的，不是模型看出来的。画面很像的两个镜头之间的切换可能量不到。</span>
          </>
        )}
        <ErrorNote error={action.error} />
      </section>

      {r.report && (
        <>
          <section className="card">
            <h2>模型的解读</h2>
            <span className="meta">{r.sawFrames ? "每个镜头抽了一帧给模型看。它看到的是静止的画面，看不到动作，也听不到声音。" : "没有能看图的对话模型，模型只拿到了上面这些数字，没有看到画面。关于画面内容的话不能当真。"}</span>
            <p className="muted">{r.report.summary}</p>
            <div className="grid cards">
              <div className="stack">
                <span className="name">值得留下的</span>
                <ul className="diff">
                  {r.report.keep.map((x) => (
                    <li key={x}>{x}</li>
                  ))}
                </ul>
              </div>
              <div className="stack">
                <span className="name">应该换掉的</span>
                <ul className="diff">
                  {r.report.change.map((x) => (
                    <li key={x}>{x}</li>
                  ))}
                </ul>
              </div>
            </div>
          </section>
          <section className="card">
            <h2>可以怎么做得不一样</h2>
            <div className="grid cards">
              {r.report.approaches.map((a) => (
                <article key={a.id} className="concept">
                  <div className="row between">
                    <span className="name">{a.title}</span>
                    <Num>{yuan(a.estimate)}</Num>
                  </div>
                  <span className="muted">{a.how}</span>
                  <span className="meta">
                    约 {a.shots} 个镜头 · 估价按和参考片一样长、带旁白算：{a.estimateBasis}
                  </span>
                  <button type="button" className="btn primary" onClick={() => onUse(a.id, `“${r.name}” → ${a.title}`)}>
                    照这个做法开一次制作
                  </button>
                </article>
              ))}
            </div>
          </section>
        </>
      )}
    </div>
  );
}

/* ───────────────────────── 找素材 ───────────────────────── */

export function FootagePage() {
  const { state, project } = useApp();
  const [provider, setProvider] = useState<StockProvider>("pexels");
  const [query, setQuery] = useState("");
  const [orientation, setOrientation] = useState<"any" | "landscape" | "portrait">("any");
  const [hits, setHits] = useState<Array<Omit<StockHit, "file">> | null>(null);
  const [key, setKey] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const action = useAction();
  if (!state || !project) return <main className="lab" aria-busy="true" />;
  const info = STOCK_PROVIDERS[provider];
  const hint = state.stock[provider].hint;
  const mine = state.footage.filter((f) => f.projectId === project.id);
  const have = new Set(mine.map((f) => `${f.provider}:${f.stockId}`));
  return (
    <main className="lab">
      <div className="col" style={{ flex: "999 1 560px", gap: 10, minWidth: 0 }}>
        <section className="card">
          <h1 className="title-xl">找免费素材</h1>
          <div className="row">
            <Seg label="素材站" value={provider} onChange={(v) => (setProvider(v), setHits(null))} small options={(Object.keys(STOCK_PROVIDERS) as StockProvider[]).map((value) => ({ value, label: STOCK_PROVIDERS[value].label }))} />
            <span className="meta">{hint ? `密钥已保存（${hint}）` : "还没填密钥"}</span>
          </div>
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault();
              void action.run(async () => {
                await call("PUT", `/api/stock/${provider}/key`, { key });
                setKey("");
              });
            }}
          >
            <input className="input" style={{ flex: 1, minWidth: 200 }} type="password" autoComplete="off" aria-label={`${info.label} 的密钥`} placeholder={hint ? "换一个密钥（留空再保存就是删掉）" : `把 ${info.label} 的密钥贴在这里`} value={key} onChange={(e) => setKey(e.target.value)} />
            <button type="submit" className="btn" disabled={action.busy || (!key && !hint)}>
              保存
            </button>
          </form>
          <span className="meta">
            密钥要你自己去 {info.label} 免费申请：<span className="mono">{info.keyUrl}</span>。它只存在这台电脑上，只在搜索时发给 {info.label}。
          </span>
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault();
              void action.run(async () => setHits(await call("POST", "/api/stock/search", { provider, query, orientation })));
            }}
          >
            <input className="input" style={{ flex: 1, minWidth: 200 }} aria-label="找什么画面" placeholder="找什么画面？用英文词搜得到的更多，比如 snow tent night" value={query} onChange={(e) => setQuery(e.target.value)} />
            <label className="pill">
              方向
              <select value={orientation} onChange={(e) => setOrientation(e.target.value as "any" | "landscape" | "portrait")}>
                <option value="any">都行</option>
                <option value="landscape">横的</option>
                <option value="portrait">竖的</option>
              </select>
            </label>
            <button type="submit" className="btn primary" disabled={action.busy || !query.trim() || !hint}>
              搜
            </button>
          </form>
          <ErrorNote error={action.error} />
          {hits && hits.length === 0 && <p className="muted">没搜到。换几个词，或者换成英文试试。</p>}
          {hits && hits.length > 0 && (
            <div className="grid results">
              {hits.map((h) => (
                <article key={h.id} className="stack" style={{ padding: 8, borderRadius: 10, background: "var(--surface)" }}>
                  {h.preview ? <video src={h.preview} poster={h.thumb || undefined} muted loop playsInline preload="none" onMouseEnter={(e) => void e.currentTarget.play().catch(() => {})} onMouseLeave={(e) => e.currentTarget.pause()} style={{ width: "100%", aspectRatio: "16 / 9", objectFit: "cover", borderRadius: 8, background: "var(--ink)" }} aria-label={`${h.author} 的素材预览`} /> : <img src={h.thumb} alt={`${h.author} 的素材封面`} style={{ width: "100%", aspectRatio: "16 / 9", objectFit: "cover", borderRadius: 8 }} />}
                  <span className="meta">
                    {h.author} · {h.seconds} 秒 · {h.width}×{h.height}
                  </span>
                  <button
                    type="button"
                    className="btn sm"
                    disabled={busyId !== null || have.has(`${h.provider}:${h.id}`)}
                    onClick={() => {
                      setBusyId(h.id);
                      void action.run(() => call("POST", "/api/stock/import", { projectId: project.id, provider: h.provider, id: h.id })).finally(() => setBusyId(null));
                    }}
                  >
                    {have.has(`${h.provider}:${h.id}`) ? "已经在素材库里" : busyId === h.id ? "正在下载…" : "下载到素材库"}
                  </button>
                </article>
              ))}
            </div>
          )}
          <div className="notice">
            搜到的预览是直接从 {info.label} 加载的。素材按 {info.license} 提供（<span className="mono">{info.licenseUrl}</span>）；能不能商用、要不要署名、有没有不能用的场合，以它当时的条款为准，这里不替你下结论。画面里的人、商标、建筑的肖像权和商标权不在这个许可里。
          </div>
        </section>
      </div>
      <aside className="card side-panel wide" aria-label="已经下载的素材">
        <h2>
          这个项目下载的素材 <Num>{mine.length}</Num>
        </h2>
        <span className="meta">在“剪辑”的素材栏里能直接用。用到片子里的，会自动列进“交付 → 生成内容清单”的署名里。</span>
        {mine.length === 0 && <p className="muted">还没有。</p>}
        {mine.map((f) => (
          <article key={f.id} className="stack" style={{ padding: "8px 0", borderTop: "1px solid var(--divider)" }}>
            <video src={f.url} controls preload="metadata" style={{ width: "100%", borderRadius: 8, background: "var(--ink)" }} aria-label={`${f.author} 的素材`} />
            <span className="meta">
              {f.author}（{STOCK_PROVIDERS[f.provider].label}）· {f.license} · 搜的是“{f.query}”
            </span>
            {f.pageUrl && <span className="meta mono">{f.pageUrl}</span>}
            <button type="button" className="btn quiet sm" onClick={() => void action.run(() => call("DELETE", `/api/footage/${f.id}`))}>
              从列表里去掉
            </button>
          </article>
        ))}
      </aside>
    </main>
  );
}

/* ───────────────────────── 专项画面 ───────────────────────── */

export function SpecialPage() {
  return <MotionPage special />;
}
