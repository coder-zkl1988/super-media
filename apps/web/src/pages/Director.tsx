import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import { FILM_TYPES, NEED_LABEL, PIPELINES, STAGES, STOCK_PROVIDERS, STYLE_PRESETS, budgetCheck, filmTypeOf, fitOf, hasModelFor, licenseTags, pipelineOf, screenplay, stageIndex, type SlideshowRisk, type Concept, type Production, type Reference, type Script, type StockHit, type StockProvider, type Task, type Timeline } from "@super-media/core";
import { rememberTimeline } from "./Edit";
import { call, upload, useAction, useApp, type AppState } from "../api";
import { ErrorNote, Num, Seg } from "../ui";
import { voicesOf } from "./Audio";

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
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {p.series ? `${p.series.episode}/${p.series.total} ` : ""}
                {p.brief}
              </span>
              <span className={`tag ${p.status === "waiting" ? "warn" : p.status === "done" ? "ok" : p.status === "failed" ? "bad" : ""}`}>{{ working: "在做", waiting: "等你", done: "做完", failed: "卡住", stopped: "停了" }[p.status]}</span>
            </button>
          ))}
        </div>
      </aside>
      {picked === "new" || !current ? <NewProduction state={state} projectId={project.id} onMade={setPicked} /> : <Board key={current.id} p={current} state={state} onPick={setPicked} />}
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
  const [filmType, setFilmType] = useState("");
  const [look, setLook] = useState("");
  const [customLook, setCustomLook] = useState("");
  const [budget, setBudget] = useState("");
  const [episodes, setEpisodes] = useState(1);
  const type = filmTypeOf(filmType);
  const [sources, setSources] = useState("");
  const [searchUrl, setSearchUrl] = useState(state.settings.searchUrl ?? "");
  const saving = useAction();
  const line = pipelineOf(type?.how.kind === "production" ? type.how.pipeline : pipeline);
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
        <span className="label">片型</span>
        <div className="film-types" role="group" aria-label="片型">
          {FILM_TYPES.map((t) => {
            const missing = t.needs.filter((n) => !hasModelFor(state.models, n));
            return (
              <button key={t.id} type="button" className={`film-type${filmType === t.id ? " on" : ""}${missing.length ? " short" : ""}`} aria-pressed={filmType === t.id} onClick={() => setFilmType(filmType === t.id ? "" : t.id)} title={t.does}>
                <span>{t.label}</span>
                <span className="meta">{t.how.kind === "production" ? "在这里做" : "去别处做"}{missing.length ? ` · 缺${missing.length}样模型` : ""}</span>
              </button>
            );
          })}
        </div>
        {type ? (
          <div className="notice" style={{ fontWeight: 400 }}>
            <b>{type.label}</b>：{type.does}。{type.needs.length ? <>要用到：{type.needs.map((n) => `${NEED_LABEL[n]}${hasModelFor(state.models, n) ? "（有）" : "（还没有）"}`).join("、")}。</> : "不用模型。"}
            {type.how.kind === "elsewhere" ? (
              <>
                {" "}这种片子不在这里从头做：{type.how.where}。 <Link to={type.how.path}>去那里</Link>
              </>
            ) : (
              <> 按“{pipelineOf(type.how.pipeline).label}”的做法走。</>
            )}
            {type.needs.some((n) => !hasModelFor(state.models, n)) && (
              <>
                {" "}缺的模型去<Link to="/settings/models">模型与接口</Link>接，接上以前这种片子现在用不了。
              </>
            )}
          </div>
        ) : (
          <span className="meta">可以不选，下面自己挑做法。</span>
        )}
      </div>
      <div className="field">
        <label htmlFor="dir-brief">想做什么</label>
        <textarea id="dir-brief" className="input" style={{ height: 84, padding: "10px 12px" }} placeholder="比如：给第一次冬天露营的人讲讲怎么保暖，轻松一点，别像说明书" value={brief} onChange={(e) => setBrief(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="dir-line">按哪种做法</label>
        <select id="dir-line" className="input" value={line.id} disabled={type?.how.kind === "production"} onChange={(e) => setPipeline(e.target.value)}>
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
      <div className="field">
        <span className="label">风格</span>
        <div className="row" role="group" aria-label="风格">
          {[...STYLE_PRESETS, { id: "custom", label: "自定义", look: "" }].map((x) => (
            <button key={x.id} type="button" className={`pill${look === x.id ? " on" : ""}`} aria-pressed={look === x.id} title={x.look} onClick={() => setLook(look === x.id ? "" : x.id)}>
              {x.label}
            </button>
          ))}
        </div>
        {look === "custom" && <input className="input" aria-label="自定义风格" placeholder="一句话说说画面风格，比如：胶片颗粒、暖色、像八十年代的家庭录像" value={customLook} onChange={(e) => setCustomLook(e.target.value)} />}
        <span className="meta">{look && look !== "custom" ? STYLE_PRESETS.find((x) => x.id === look)!.look + "。" : ""}定了风格，三个方案都在这个风格里变，每个镜头出图时也带上这句。不定就让模型在方案里自己提。</span>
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
        <label className="pill">
          预算上限 ¥
          <input type="number" min={0} step={1} style={{ width: 64 }} aria-label="预算上限（元）" placeholder="不设" value={budget} onChange={(e) => setBudget(e.target.value)} />
        </label>
        <label className="pill">
          分集
          <select value={episodes} onChange={(e) => setEpisodes(Number(e.target.value))}>
            <option value={1}>不分集</option>
            {[2, 3, 4, 5, 6, 8, 10, 12].map((v) => (
              <option key={v} value={v}>
                共 {v} 集
              </option>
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
      {budget !== "" && <span className="meta">预算上限管的是这一次制作：出方案时标出超过的，花钱前估价超过就要你再点头；出动态镜头前再看一眼实际花的，超了就退回静态图。有模型没填单价时估价算不出来，上限也就管不住，会告诉你。</span>}
      {episodes > 1 && <span className="meta">先做第 1 集。做完以后在这次制作里点“开下一集”，设置照这一集的来，研究时会告诉模型前面几集讲了什么。</span>}
      <button type="button" className="btn primary lg" style={{ alignSelf: "flex-start" }} disabled={action.busy || !hasChat || brief.trim().length < 4 || type?.how.kind === "elsewhere" || (look === "custom" && customLook.trim().length < 2)} onClick={() => void action.run(async () => onMade((await call<Production>("POST", "/api/productions", { projectId, brief, seconds, ratio, voice, pipeline: line.id, sources, reference: reference ? { id: reference.id, approach: reference.approach } : undefined, ...(type ? { filmType: type.id } : {}), ...(look ? { look: look === "custom" ? { id: "custom", text: customLook } : { id: look } } : {}), ...(budget !== "" ? { budget: Number(budget) } : {}), ...(episodes > 1 ? { episodes } : {}) })).id))}>
        开始
      </button>
    </section>
  );
}

function Board({ p, state, onPick }: { p: Made; state: AppState; onPick: (id: string) => void }) {
  const action = useAction();
  const at = stageIndex(p.stage);
  const script = state.scripts.find((s) => s.id === p.scriptId);
  const record = state.exports.find((e) => e.id === p.exportId);
  const act = (path: string, body?: unknown) => action.run(() => call("POST", `/api/productions/${p.id}/${path}`, body));
  const [overBudget, setOverBudget] = useState(false);
  const type = filmTypeOf(p.filmType);
  // 预估：等花钱时是那一次的估价；选了方案以后是那个方案的估价。
  const estimate = p.waiting?.kind === "spend" ? p.waiting.estimate : (p.concepts?.find((c) => c.id === p.conceptId)?.estimate ?? null);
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
              {estimate !== null && (
                <>
                  {" "}· 预估 <Num>{yuan(estimate)}</Num>
                </>
              )}
              {p.budget !== undefined && (
                <>
                  {" "}· 上限 <Num>{yuan(p.budget)}</Num>
                </>
              )}
            </span>
          </div>
          {(type || p.look || p.series) && (
            <div className="row" style={{ gap: 6 }}>
              {type && <span className="tag">{type.label}</span>}
              {p.look && <span className="tag" title={p.look.text}>{p.look.id === "custom" ? p.look.text.slice(0, 16) : STYLE_PRESETS.find((x) => x.id === p.look!.id)?.label}</span>}
              {p.series && (
                <span className="tag ink">
                  第 {p.series.episode} 集 / 共 {p.series.total} 集
                </span>
              )}
            </div>
          )}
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
        {script && <FilmStrip p={p} script={script} tasks={state.tasks} />}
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
            {(p.waiting.over || p.waiting.unknown) && (
              <label className="row" style={{ gap: 6 }}>
                <input type="checkbox" checked={overBudget} onChange={(e) => setOverBudget(e.target.checked)} />
                <span>{p.waiting.over ? "这次超过上限也做" : "估价算不出来，上限管不住，也照样做"}</span>
              </label>
            )}
            <div className="row">
              <button type="button" className="btn primary" disabled={action.busy || ((p.waiting.over || p.waiting.unknown) && !overBudget)} onClick={() => void act("decide", { approve: true, ...(overBudget ? { overBudget: true } : {}) })}>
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

        {p.series && <Series p={p} state={state} onPick={onPick} />}
        <section className="card">
          <h2>剧本页</h2>
          {script ? <Screenplay script={script} /> : <span className="meta">等脚本写完，这里是完整稿。</span>}
        </section>
        <Replay p={p} />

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

/** 胶片条：每个镜头一格，画面出来就亮。正在出的显示进度，出错的标红。 */
function FilmStrip({ p, script, tasks }: { p: Made; script: Script; tasks: Task[] }) {
  const video = pipelineOf(p.pipeline).video;
  const cells = script.shots.map((shot, i) => {
    const still = tasks.find((t) => t.id === shot.keyframeTaskId);
    const moving = video ? tasks.find((t) => t.id === shot.videoTaskId) : undefined;
    const out = (t?: Task) => (t?.status === "succeeded" ? (t.outputs[(t.pick ?? 1) - 1] ?? t.outputs[0]) : undefined);
    const busy = [still, moving].find((t) => t && (t.status === "running" || t.status === "queued" || t.status === "awaiting_approval"));
    const failed = [still, moving].some((t) => t?.status === "failed");
    return { shot, i, picture: out(still)?.url, moving: !!out(moving), busy, failed };
  });
  const lit = cells.filter((c) => c.picture).length;
  return (
    <section className="card">
      <div className="row between">
        <h2>胶片条</h2>
        <span className="meta">
          素材做出来一格亮一格 · <Num>{lit}</Num> / {cells.length}
        </span>
      </div>
      <div className="film-strip" aria-label="每个镜头的素材">
        {cells.map((c) => (
          <figure key={c.shot.id} className={`frame${c.picture ? " lit" : ""}${c.failed ? " bad" : ""}`} title={c.shot.description}>
            {c.picture ? <img src={c.picture} alt={`第 ${c.i + 1} 个镜头`} /> : <div className="blank">{c.busy ? (c.busy.progress !== undefined ? `${Math.round(c.busy.progress)}%` : c.busy.status === "awaiting_approval" ? "等确认" : "在出") : c.failed ? "没出成" : ""}</div>}
            <figcaption>
              <span className="num">{String(c.i + 1).padStart(2, "0")}</span> {c.shot.description.slice(0, 8)}
              {c.moving ? " · 动" : ""}
            </figcaption>
          </figure>
        ))}
      </div>
    </section>
  );
}

/** 剧本页：完整稿的排版。场景标题、画面、谁（怎么说）：说什么。 */
function Screenplay({ script }: { script: Script }) {
  const pages = screenplay(script);
  if (!pages.length) return <span className="meta">稿子是空的。</span>;
  return (
    <article className="screenplay" aria-label={`“${script.title}”的完整稿`}>
      <h3>{script.title}</h3>
      {pages.map((scene, i) => (
        <section key={i}>
          <h4>{scene.heading}</h4>
          {scene.blocks.map((b, k) =>
            b.kind === "action" ? (
              <p key={k} className="action">
                {b.text}
              </p>
            ) : (
              <p key={k} className="line">
                <span className="who">
                  {b.who}
                  {b.how ? `（${b.how}）` : ""}：
                </span>
                {b.text}
              </p>
            ),
          )}
        </section>
      ))}
      <span className="meta">从分镜里的镜头表排出来的，改镜头的画面和台词，这里跟着变。</span>
    </article>
  );
}

/** 回放这次制作：按记录一条一条往下走，上面的进度条跟着当时走到的那一步。 */
function Replay({ p }: { p: Made }) {
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(0);
  const [playing, setPlaying] = useState(false);
  const log = p.log;
  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(() => setAt((n) => (n + 1 >= log.length ? (setPlaying(false), n) : n + 1)), 1100);
    return () => clearInterval(timer);
  }, [playing, log.length]);
  if (!log.length) return null;
  const entry = log[Math.min(at, log.length - 1)]!;
  const reached = stageIndex(entry.stage);
  const start = new Date(log[0]!.at).getTime();
  const since = Math.max(0, Math.round((new Date(entry.at).getTime() - start) / 1000));
  return (
    <section className="card">
      <div className="row between">
        <h2>回放这次制作</h2>
        <button type="button" className="btn sm" onClick={() => (setOpen(!open), setAt(0), setPlaying(!open))}>
          {open ? "收起" : "从头放一遍"}
        </button>
      </div>
      {open && (
        <div className="stack" style={{ gap: 8 }}>
          <ol className="stages small" aria-label="回放到哪一步">
            {STAGES.map((stage, i) => (
              <li key={stage.id} className={i < reached ? "done" : i === reached ? "now waiting" : ""}>
                <span className="stage-name">{stage.label}</span>
              </li>
            ))}
          </ol>
          <div className={`replay-entry ${entry.kind}`}>
            <span className="meta">
              第 {Math.min(at, log.length - 1) + 1} / {log.length} 条 · 开始后 {Math.floor(since / 60)} 分 {since % 60} 秒 · {{ auto: "程序做的", decision: "你定的", cost: "花费", problem: "出了岔子" }[entry.kind]}
            </span>
            <span>{entry.text}</span>
          </div>
          <div className="row">
            <button type="button" className="btn sm" onClick={() => setPlaying(!playing)}>
              {playing ? "停住" : "接着放"}
            </button>
            <input className="scrub" style={{ flex: 1, width: "auto" }} type="range" aria-label="回放到第几条" min={0} max={log.length - 1} value={Math.min(at, log.length - 1)} onChange={(e) => (setPlaying(false), setAt(Number(e.target.value)))} />
          </div>
          <span className="meta">回放的是这次制作留下的记录（谁定的、做了什么、花了多少），不是把画面重新生成一遍。</span>
        </div>
      )}
    </section>
  );
}

/** 分集：这个系列的每一集，和“开下一集”。 */
function Series({ p, state, onPick }: { p: Made; state: AppState; onPick: (id: string) => void }) {
  const [brief, setBrief] = useState("");
  const action = useAction();
  const all = state.productions.filter((x) => x.series?.id === p.series!.id).sort((a, b) => a.series!.episode - b.series!.episode);
  const last = Math.max(...all.map((x) => x.series!.episode));
  return (
    <section className="card">
      <h2>
        这个系列 · 共 {p.series!.total} 集
      </h2>
      <div className="row">
        {Array.from({ length: p.series!.total }, (_, i) => {
          const ep = all.find((x) => x.series!.episode === i + 1);
          return ep ? (
            <button key={i} type="button" className={`btn sm${ep.id === p.id ? " primary" : ""}`} onClick={() => onPick(ep.id)} title={ep.brief}>
              第 {i + 1} 集 · {{ working: "在做", waiting: "等你", done: "做完", failed: "卡住", stopped: "停了" }[ep.status]}
            </button>
          ) : (
            <span key={i} className="tag">
              第 {i + 1} 集 · 还没开
            </span>
          );
        })}
      </div>
      {last < p.series!.total && (
        <div className="row">
          <input className="input" style={{ flex: 1, minWidth: 200 }} aria-label="下一集讲什么" placeholder={`第 ${last + 1} 集讲什么？`} value={brief} onChange={(e) => setBrief(e.target.value)} />
          <button type="button" className="btn primary sm" disabled={action.busy || brief.trim().length < 4} onClick={() => void action.run(async () => onPick((await call<Production>("POST", `/api/productions/${p.id}/next`, { brief })).id))}>
            开第 {last + 1} 集
          </button>
        </div>
      )}
      <ErrorNote error={action.error} />
      <span className="meta">下一集的长度、画幅、旁白、片型、风格、预算都照这一集的来；研究时会告诉模型前面几集讲了什么、别重复。</span>
    </section>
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
              <span className="row" style={{ gap: 6 }}>
                {p.budget !== undefined && budgetCheck(p.budget, p.spent, c.estimate).over && <span className="tag bad">超过上限</span>}
                <Num>{yuan(c.estimate)}</Num>
              </span>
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
            {r.music ? (
              <div className="notice" style={{ fontWeight: 400 }}>
                它的音乐已提取，放进素材了{r.music.separated ? "（用左右声道相减去掉了正中间的人声，人声不在正中间、或者伴奏也在正中间的地方去不干净）" : "（这条片子是单声道的，分不开人声和伴奏，放进去的是整条声音）"}。
                {r.music.bpm !== null && <span className="tag"> {r.music.bpm} BPM</span>}
                {r.music.loudness !== null && <span className="tag"> {r.music.loudness} LUFS</span>}
                <audio src={r.music.url} controls preload="none" style={{ width: "100%", marginTop: 6 }} aria-label="提取出来的音乐" />
              </div>
            ) : (
              <div className="row">
                <button type="button" className="btn sm" disabled={action.busy || r.status === "working"} onClick={() => void action.run(() => call("POST", `/api/references/${r.id}/music`))}>
                  把它的音乐提取出来放进素材
                </button>
                <span className="meta">放进素材以后在剪辑的素材栏里能直接用。别人的音乐有版权，只能自己参考节奏，发出去要换掉。</span>
              </div>
            )}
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

type Hit = Omit<StockHit, "file"> & { fit: { score: number; label: string } };
/** 设计稿上的几个来源。免费图库是 Pexels 和 Pixabay，要密钥；其余三个不要。 */
const SOURCES: Array<{ id: string; label: string; providers: StockProvider[] }> = [
  { id: "stock", label: "免费图库", providers: ["pexels", "pixabay"] },
  { id: "archive", label: "公共档案", providers: ["archive"] },
  { id: "nasa", label: "航天影像", providers: ["nasa"] },
  { id: "commons", label: "百科共享", providers: ["commons"] },
  { id: "mine", label: "我的素材", providers: [] },
];
const mmss = (s: number | null | undefined) => (s ? `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}` : "—");

export function FootagePage() {
  const { state, project } = useApp();
  const [query, setQuery] = useState("");
  const [sources, setSources] = useState<string[]>(["stock", "archive", "nasa", "commons", "mine"]);
  const [byMeaning, setByMeaning] = useState(false);
  const [meaning, setMeaning] = useState<{ search: string; similar: string[]; model: string } | null>(null);
  const [orientation, setOrientation] = useState<"any" | "landscape" | "portrait">("any");
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [target, setTarget] = useState("");
  const [placed, setPlaced] = useState<{ timeline: Timeline; order: Array<{ name: string; energy: number | null }> } | null>(null);
  const [url, setUrl] = useState("");
  const [rec, setRec] = useState<{ stop: () => void; started: number } | null>(null);
  const [now, setNow] = useState(Date.now());
  const [keyFor, setKeyFor] = useState<StockProvider>("pexels");
  const [key, setKey] = useState("");
  const search = useAction();
  const action = useAction();
  const files = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!rec) return;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [rec]);
  if (!state || !project) return <main className="lab" aria-busy="true" />;
  const library = state.footage.filter((f) => f.projectId === project.id && f.kind !== "audio");
  const have = new Set(library.map((f) => `${f.provider}:${f.stockId}`));
  const hasChat = state.models.some((m) => m.enabled && m.category === "chat");
  const timelines = state.timelines.filter((t) => t.projectId === project.id);
  const chosen = picked.map((id) => library.find((f) => f.id === id)).filter((f): f is (typeof library)[number] => !!f);
  const total = chosen.reduce((n, f) => n + (f.kind === "image" ? 4 : (f.seconds ?? 0)), 0);
  const mineHits = sources.includes("mine") && hits ? library.map((f) => ({ f, fit: fitOf(query, `${f.title ?? ""} ${f.query}`, meaning?.similar, meaning?.search) })).filter((x) => x.fit.score > 0).sort((a, b) => b.fit.score - a.fit.score) : [];
  const togglePick = (id: string) => setPicked(picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id]);

  const run = () =>
    search.run(async () => {
      setPlaced(null);
      const m = byMeaning ? await call<{ search: string; similar: string[]; model: string }>("POST", "/api/stock/meaning", { query }) : null;
      setMeaning(m);
      const wanted = sources.flatMap((id) => SOURCES.find((x) => x.id === id)!.providers);
      const ready = wanted.filter((p) => STOCK_PROVIDERS[p].keyless || state.stock[p]?.hint);
      const missed = wanted.filter((p) => !ready.includes(p)).map((p) => `没填 ${STOCK_PROVIDERS[p].label} 的密钥，没搜它`);
      const results = await Promise.allSettled(ready.map((provider) => call<Hit[]>("POST", "/api/stock/search", { provider, query, orientation, ...(m ? { search: m.search, extra: m.similar } : {}) })));
      const failed = results.flatMap((r, i) => {
        if (r.status !== "rejected") return [];
        const label = STOCK_PROVIDERS[ready[i]!].label;
        const message = (r.reason as Error).message;
        return [message.includes(label) ? message : `${label}：${message}`];
      });
      // 各家的结果合在一起，按贴不贴排；一样贴的照原来的先后。
      const all = results.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
      setHits(all.map((h, i) => ({ h, i })).sort((a, b) => b.h.fit.score - a.h.fit.score || a.i - b.i).map((x) => x.h));
      setProblems([...missed, ...failed]);
    });

  const record = () =>
    action.run(async () => {
      if (!navigator.mediaDevices?.getDisplayMedia) throw new Error("这个浏览器不支持录屏。用新一点的 Chrome、Edge 或 Firefox。");
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 30 }, audio: true });
      const type = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"].find((t) => MediaRecorder.isTypeSupported(t)) ?? "";
      const recorder = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
      const chunks: Blob[] = [];
      recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      recorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        setRec(null);
        void action.run(async () => {
          const saved = await upload(new Blob(chunks, { type: "video/webm" }));
          await call("POST", "/api/footage/own", { projectId: project.id, src: saved.url, name: `录屏 ${new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}`, recording: true });
        });
      };
      // 用浏览器自己的“停止共享”按钮停下来，也算录完。
      stream.getVideoTracks()[0]?.addEventListener("ended", () => recorder.state !== "inactive" && recorder.stop());
      recorder.start(1000);
      setRec({ stop: () => recorder.state !== "inactive" && recorder.stop(), started: Date.now() });
    });

  const place = (order: "arc" | "picked") =>
    action.run(async () => {
      const done = await call<{ timeline: Timeline; order: Array<{ name: string; energy: number | null }> }>("POST", "/api/footage/arrange", { projectId: project.id, ids: picked, order, ...(target ? { timelineId: target } : {}) });
      setPlaced(done);
      rememberTimeline(done.timeline.id);
    });

  return (
    <main className="lab">
      <div className="col" style={{ flex: "999 1 560px", gap: 10, minWidth: 0 }}>
        <section className="card">
          <h1 className="title-xl">找素材</h1>
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault();
              void run();
            }}
          >
            <input className="input" style={{ flex: 1, minWidth: 220 }} aria-label="描述你要的镜头" placeholder="描述你要的镜头，比如：雨夜路口" value={query} onChange={(e) => setQuery(e.target.value)} />
            <label className="pill" title={hasChat ? "让对话模型把这句话改写成英文搜索词和近义词" : "要一个对话模型"}>
              <input type="checkbox" checked={byMeaning} disabled={!hasChat} onChange={(e) => setByMeaning(e.target.checked)} />
              按意思找
            </label>
            <label className="pill">
              方向
              <select value={orientation} onChange={(e) => setOrientation(e.target.value as "any" | "landscape" | "portrait")}>
                <option value="any">都行</option>
                <option value="landscape">横的</option>
                <option value="portrait">竖的</option>
              </select>
            </label>
            <button type="submit" className="btn primary" disabled={search.busy || !query.trim() || !sources.length}>
              {search.busy ? "正在搜…" : "搜"}
            </button>
          </form>
          <div className="row" role="group" aria-label="来源">
            <span className="meta">来源</span>
            {SOURCES.map((x) => (
              <button key={x.id} type="button" className={`pill${sources.includes(x.id) ? " on" : ""}`} aria-pressed={sources.includes(x.id)} onClick={() => setSources(sources.includes(x.id) ? sources.filter((v) => v !== x.id) : [...sources, x.id])}>
                {x.label}
              </button>
            ))}
          </div>
          <span className="meta">只找视频；音乐和音效在“分镜 · 声音”里找。公共档案是 Internet Archive，航天影像是 NASA 影像库，百科共享是维基共享资源，这三个不要密钥；免费图库（Pexels、Pixabay）要你自己申请的密钥。素材站大多只认英文，中文找不到时打开“按意思找”。</span>
          {meaning && (
            <span className="meta">
              {meaning.model} 把这句话改写成“{meaning.search}”去搜，近义词：{meaning.similar.join("、") || "没有"}。贴不贴是拿这些词和素材的标题、标签对出来的，没有看画面。
            </span>
          )}
          <ErrorNote error={search.error} />
          {problems.map((x) => (
            <div key={x} className="notice warn" style={{ fontWeight: 400 }}>
              {x}
            </div>
          ))}
          {hits && hits.length === 0 && mineHits.length === 0 && <p className="muted">没搜到。换几个词、换成英文，或者打开“按意思找”。</p>}
          {mineHits.length > 0 && (
            <>
              <span className="name">我的素材里</span>
              <div className="grid results">
                {mineHits.map(({ f, fit }) => (
                  <article key={f.id} className="stack hit">
                    {f.kind === "image" ? <img src={f.url} alt={f.title ?? f.query} /> : <video src={f.url} muted preload="metadata" aria-label={f.title ?? f.query} />}
                    <span className="meta">
                      {mmss(f.seconds)} · {STOCK_PROVIDERS[f.provider].group}
                    </span>
                    <div className="row" style={{ gap: 4 }}>
                      {licenseTags(f).map((t) => (
                        <span key={t} className="tag">
                          {t}
                        </span>
                      ))}
                      <span className={`tag ${fit.label === "很贴" ? "ok" : ""}`}>{fit.label}</span>
                    </div>
                    <button type="button" className={`btn sm${picked.includes(f.id) ? " primary" : ""}`} onClick={() => togglePick(f.id)}>
                      {picked.includes(f.id) ? "已挑上" : "挑上"}
                    </button>
                  </article>
                ))}
              </div>
            </>
          )}
          {hits && hits.length > 0 && (
            <div className="grid results">
              {hits.map((h) => {
                const inLibrary = library.find((f) => f.provider === h.provider && f.stockId === h.id);
                return (
                  <article key={`${h.provider}:${h.id}`} className="stack hit">
                    {h.preview ? <video src={h.preview} poster={h.thumb || undefined} muted loop playsInline preload="none" onMouseEnter={(e) => void e.currentTarget.play().catch(() => {})} onMouseLeave={(e) => e.currentTarget.pause()} aria-label={`${h.title ?? h.author} 的预览`} /> : h.thumb ? <img src={h.thumb} alt={`${h.title ?? h.author} 的封面`} /> : <div className="blank">没有预览图</div>}
                    <span className="meta">
                      {mmss(h.seconds)} · {STOCK_PROVIDERS[h.provider].group}
                      {h.title ? ` · ${h.title}` : ""}
                    </span>
                    <div className="row" style={{ gap: 4 }}>
                      {licenseTags(h).map((t) => (
                        <span key={t} className="tag">
                          {t}
                        </span>
                      ))}
                      <span className={`tag ${h.fit.label === "很贴" ? "ok" : ""}`} title="按标题和标签对出来的，没看画面">
                        {h.fit.label}
                      </span>
                    </div>
                    {inLibrary ? (
                      <button type="button" className={`btn sm${picked.includes(inLibrary.id) ? " primary" : ""}`} onClick={() => togglePick(inLibrary.id)}>
                        {picked.includes(inLibrary.id) ? "已挑上" : "在素材库里 · 挑上"}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn sm"
                        disabled={busyId !== null || have.has(`${h.provider}:${h.id}`)}
                        onClick={() => {
                          setBusyId(h.id);
                          void action.run(async () => {
                            const f = await call<{ id: string }>("POST", "/api/stock/import", { projectId: project.id, provider: h.provider, id: h.id });
                            setPicked((list) => [...list, f.id]);
                          }).finally(() => setBusyId(null));
                        }}
                      >
                        {busyId === h.id ? "正在下载…" : "下载并挑上"}
                      </button>
                    )}
                  </article>
                );
              })}
            </div>
          )}
          <span className="meta">结果按和描述贴不贴排（很贴 / 较贴 / 一般），只对了标题、标签和描述里的词，没有看画面。可商用、要署名、不能改是按每一条的许可标的；能不能这么用以它当时的条款为准，这里不替你下结论。画面里的人、商标、建筑的肖像权和商标权不在这些许可里。</span>
          <details>
            <summary>免费图库的密钥</summary>
            <form
              className="row"
              style={{ marginTop: 8 }}
              onSubmit={(e) => {
                e.preventDefault();
                void action.run(async () => {
                  await call("PUT", `/api/stock/${keyFor}/key`, { key });
                  setKey("");
                });
              }}
            >
              <Seg label="哪一家" value={keyFor} small onChange={setKeyFor} options={(["pexels", "pixabay"] as StockProvider[]).map((value) => ({ value, label: `${STOCK_PROVIDERS[value].label}${state.stock[value]?.hint ? "（已填）" : ""}` }))} />
              <input className="input" style={{ flex: 1, minWidth: 200 }} type="password" autoComplete="off" aria-label={`${STOCK_PROVIDERS[keyFor].label} 的密钥`} placeholder={state.stock[keyFor]?.hint ? "换一个密钥（留空再保存就是删掉）" : `把 ${STOCK_PROVIDERS[keyFor].label} 的密钥贴在这里`} value={key} onChange={(e) => setKey(e.target.value)} />
              <button type="submit" className="btn" disabled={action.busy || (!key && !state.stock[keyFor]?.hint)}>
                保存
              </button>
            </form>
            <span className="meta">
              密钥要你自己去 {STOCK_PROVIDERS[keyFor].label} 免费申请：<span className="mono">{STOCK_PROVIDERS[keyFor].keyUrl}</span>。只存在这台电脑上，只在搜索时发给它。
            </span>
          </details>
        </section>

        <section className="card">
          <h2>自己拍、自己录</h2>
          <div className="row">
            <button type="button" className="btn sm" disabled={action.busy} onClick={() => files.current?.click()}>
              上传文件
            </button>
            <input
              ref={files}
              type="file"
              hidden
              multiple
              accept="video/*,image/*"
              onChange={(e) => {
                const list = [...(e.target.files ?? [])];
                e.target.value = "";
                void action.run(async () => {
                  for (const f of list) {
                    const saved = await upload(f);
                    await call("POST", "/api/footage/own", { projectId: project.id, src: saved.url, name: f.name.replace(/\.[^.]+$/, "") });
                  }
                });
              }}
            />
            {rec ? (
              <button type="button" className="btn sm primary" onClick={rec.stop}>
                停止录屏（{Math.round((now - rec.started) / 1000)} 秒）
              </button>
            ) : (
              <button type="button" className="btn sm" disabled={action.busy} onClick={() => void record()}>
                录屏
              </button>
            )}
          </div>
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault();
              void action.run(async () => {
                await call("POST", "/api/footage/from-url", { projectId: project.id, url });
                setUrl("");
              });
            }}
          >
            <input className="input" style={{ flex: 1, minWidth: 220 }} aria-label="文件的网址" placeholder="从网址导入：直接的视频或图片地址（.mp4、.jpg 这种）" value={url} onChange={(e) => setUrl(e.target.value)} />
            <button type="submit" className="btn sm" disabled={action.busy || !url.trim()}>
              导入
            </button>
          </form>
          <ErrorNote error={action.error} />
          <span className="meta">录屏在浏览器里录，录完自动存进素材库；画面停住超过 1.5 秒的地方会记下来，放上时间线时跳过（去掉停顿）。设计稿上的“自动放大点击处”没做：浏览器录屏拿不到点击的位置。从网址导入只收文件本身，网页不收；视频网站上的片子本程序不下载；本机和内网的地址不取。</span>
        </section>
      </div>

      <aside className="card side-panel wide" aria-label="素材库">
        <h2>
          这个项目的素材 <Num>{library.length}</Num>
        </h2>
        <div className="basket">
          <span>
            已选 <Num>{chosen.length}</Num> 条，共 <Num>{mmss(total)}</Num>
          </span>
          <label className="pill">
            放进
            <select value={target} onChange={(e) => setTarget(e.target.value)}>
              <option value="">一条新的时间线</option>
              {timelines.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title}（接在后面）
                </option>
              ))}
            </select>
          </label>
          <div className="row">
            <button type="button" className="btn primary sm" disabled={action.busy || !chosen.length || !state.ffmpeg.available} onClick={() => void place("arc")}>
              按情绪起伏排好顺序放进时间线
            </button>
            <button type="button" className="btn sm" disabled={action.busy || !chosen.length} onClick={() => void place("picked")}>
              照挑的顺序放
            </button>
          </div>
          <span className="meta">按情绪起伏：用 ffmpeg 量每条画面动得多不多，从静到动排，最静的那条落在最后——开头平稳、一路走到最激烈、最后落回来。量的是画面变化，不懂内容；排完在时间线里随便挪。</span>
          {placed && (
            <div className="notice" style={{ fontWeight: 400 }}>
              放好了：{placed.order.map((x) => `${x.name}${x.energy !== null ? `（${x.energy}）` : ""}`).join(" → ")}。{" "}
              <Link to="/edit">去“{placed.timeline.title}”里看</Link>
            </div>
          )}
        </div>
        {library.length === 0 && <p className="muted">还没有。搜到的点“下载并挑上”，或者自己传、录一段。</p>}
        {library.map((f) => (
          <article key={f.id} className={`stack lib-item${picked.includes(f.id) ? " on" : ""}`}>
            <label className="row" style={{ gap: 6 }}>
              <input type="checkbox" checked={picked.includes(f.id)} onChange={() => togglePick(f.id)} />
              <span className="name" style={{ fontSize: 13.5 }}>
                {picked.includes(f.id) ? `${picked.indexOf(f.id) + 1}. ` : ""}
                {f.title ?? f.query}
              </span>
            </label>
            {f.kind === "image" ? <img src={f.url} alt={f.title ?? f.query} style={{ width: "100%", borderRadius: 8 }} /> : <video src={f.url} controls preload="metadata" style={{ width: "100%", borderRadius: 8, background: "var(--ink)" }} aria-label={f.title ?? f.query} />}
            <span className="meta">
              {mmss(f.seconds)} · {f.author}（{STOCK_PROVIDERS[f.provider].label}）· {f.license}
              {f.recording ? (f.pauses?.length ? ` · 停住 ${f.pauses.length} 处，放上时间线时跳过` : " · 录屏，没有停住的地方") : ""}
            </span>
            <div className="row" style={{ gap: 4 }}>
              {licenseTags(f).map((t) => (
                <span key={t} className="tag">
                  {t}
                </span>
              ))}
            </div>
            {f.pageUrl && <span className="meta mono">{f.pageUrl}</span>}
            <button type="button" className="btn quiet sm" onClick={() => void action.run(() => call("DELETE", `/api/footage/${f.id}`))}>
              从列表里去掉
            </button>
          </article>
        ))}
        <span className="meta">在“剪辑”的素材栏里也能直接用。用到片子里的，会列进“交付 → 生成内容清单”的署名里。</span>
      </aside>
    </main>
  );
}
