import { useEffect, useState } from "react";
import { Link } from "react-router";
import { OBJECT_KIND_LABEL, WRITE_HOW, paragraphs, scriptLabel, suggestionScene, unsavedChanges, type Scene, type Script, type StoryObject, type Suggestion, type WriteHow } from "@super-media/core";
import { call, useAction, useApp, type AppState } from "../api";
import { Empty, ErrorNote, Icon, Num, Seg } from "../ui";

const SCRIPT_KEY = "super-media.script";

/** 现在在看哪份剧本。划场和镜头表两个页面共用。 */
export function useScript(): { scripts: Script[]; script: Script | null; pick: (id: string) => void } {
  const { state, project } = useApp();
  const [picked, setPicked] = useState<string | null>(() => {
    try {
      return localStorage.getItem(SCRIPT_KEY);
    } catch {
      return null;
    }
  });
  const scripts = state && project ? state.scripts.filter((s) => s.projectId === project.id) : [];
  const pick = (id: string) => {
    setPicked(id);
    try {
      localStorage.setItem(SCRIPT_KEY, id);
    } catch {
      // 存不了就只在这次打开期间记住。
    }
  };
  return { scripts, script: scripts.find((s) => s.id === picked) ?? scripts[0] ?? null, pick };
}

/** 模型正在干活，或者上一次没干成。 */
export function ScriptStatus({ script }: { script: Script }) {
  return (
    <>
      {script.working && (
        <div className="notice row" aria-live="polite">
          <span className="dot" aria-hidden="true" />
          {script.working}
        </div>
      )}
      {script.error && <ErrorNote error={script.error} />}
    </>
  );
}

/** 剧本划场：贴进剧本，划成场，认出里面的角色、场景和道具。 */
export function Scenes() {
  const { state, project } = useApp();
  const { scripts, script, pick } = useScript();
  const action = useAction();
  if (!state || !project) return <main className="lab" aria-busy="true" />;
  const create = (episode = false) => action.run(async () => pick((await call<Script>("POST", "/api/scripts", { projectId: project.id, title: "", text: "", episode })).id));
  const episodes = scripts.filter((s) => s.episode).sort((a, b) => a.episode! - b.episode!);
  const loose = scripts.filter((s) => !s.episode);

  return (
    <main className="lab">
      <aside className="card sessions" aria-label="剧本列表">
        <div className="row" style={{ gap: 6 }}>
          <button type="button" className="btn" style={{ flex: 1 }} onClick={() => void create(true)} disabled={action.busy} title="新建一份剧本，当成这个项目的下一集">
            <Icon name="plus" size={14} />
            加一集
          </button>
          <button type="button" className="btn quiet" onClick={() => void create()} disabled={action.busy} title="不分集的一份剧本，比如一条广告">
            单独一份
          </button>
        </div>
        {episodes.length > 0 && <span className="meta">共 {episodes.length} 集</span>}
        <div className="navlist">
          {[...episodes, ...loose].map((s) => (
            <button key={s.id} type="button" aria-pressed={s === script} onClick={() => pick(s.id)} title={s.outline ? `大纲：${s.outline}` : undefined}>
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{scriptLabel(s)}</span>
              <span className="meta">{s.scenes.length ? `${s.scenes.length} 场` : ""}</span>
            </button>
          ))}
        </div>
        {scripts.length === 0 && <p className="meta">这个项目里还没有剧本。</p>}
        <ErrorNote error={action.error} />
        <p className="meta" style={{ marginTop: "auto" }}>
          一集是一份剧本，有自己的大纲、划场和镜头表。不分集的（一条广告、一段文案）点“单独一份”。
        </p>
      </aside>
      {script ? (
        <Editor key={script.id} script={script} state={state} />
      ) : (
        <section className="card" style={{ flex: "999 1 480px", alignItems: "flex-start" }}>
          <h1 className="title-xl">从一段文字开始</h1>
          <p className="muted">把剧本、文案或者一段故事贴进来。程序会把它划成场、拆成镜头，认出里面要保持一致的角色和道具，每个镜头都对得上原文的出处。</p>
          <div className="row">
            <button type="button" className="btn primary" onClick={() => void create(true)} disabled={action.busy}>
              从第 1 集开始
            </button>
            <button type="button" className="btn" onClick={() => void create()} disabled={action.busy}>
              单独一份剧本
            </button>
          </div>
        </section>
      )}
    </main>
  );
}

function Editor({ script, state }: { script: Script; state: AppState }) {
  const [view, setView] = useState<"text" | "scenes">(script.scenes.length ? "scenes" : "text");
  const [title, setTitle] = useState(script.title);
  const [text, setText] = useState(script.text);
  const [outline, setOutline] = useState(script.outline ?? "");
  useEffect(() => setTitle(script.title), [script.title]);
  useEffect(() => setText(script.text), [script.text]);
  useEffect(() => setOutline(script.outline ?? ""), [script.outline]);
  const undo = state.scriptUndo.find((u) => u.id === script.id);
  const suggestions = script.suggestions ?? [];
  // 落不到哪一场的改动（还没划场，或者那一句不在任何一场里）放在最上面。
  const floating = suggestions.filter((s) => !suggestionScene(script.text, script.scenes, s));
  const action = useAction();
  const post = (path: string, body?: unknown) => action.run(() => call("POST", `/api/scripts/${script.id}${path}`, body ?? {}));
  const save = () => action.run(() => call("PATCH", `/api/scripts/${script.id}`, { title, text }));
  const dirty = text !== script.text || title !== script.title;
  const paras = paragraphs(script.text);
  const hasChat = state.models.some((m) => m.category === "chat" && m.enabled);
  const busy = !!script.working || action.busy;

  return (
    <>
      <section className="card" style={{ flex: "999 1 460px", minWidth: 0 }} aria-label={`剧本 ${script.title}`}>
        <div className="row between">
          <input className="input" style={{ flex: "1 1 200px", fontWeight: 600, fontSize: 15 }} aria-label="剧本的名字" value={title} onChange={(e) => setTitle(e.target.value)} onBlur={() => title.trim() && title !== script.title && void save()} />
          <Seg
            label="看什么"
            value={view}
            onChange={setView}
            options={[
              { value: "text", label: "原文" },
              { value: "scenes", label: `划场${script.scenes.length ? ` ${script.scenes.length}` : ""}` },
            ]}
          />
        </div>
        <div className="field">
          <label htmlFor={`outline-${script.id}`}>{script.episode ? "本集大纲" : "大纲"}（可不填，让智能体写剧本时会照着写）</label>
          <textarea id={`outline-${script.id}`} className="input" style={{ height: 52, padding: "8px 12px" }} placeholder="比如：小满在雪山顶等了一夜，等来阿岳，一起看日出。" value={outline} onChange={(e) => setOutline(e.target.value)} onBlur={() => outline !== (script.outline ?? "") && void action.run(() => call("PATCH", `/api/scripts/${script.id}`, { outline }))} />
        </div>
        <ScriptStatus script={script} />
        <ErrorNote error={action.error} />
        {!hasChat && <div className="notice warn">划场、认角色、拆镜头、让智能体写和改都要一个对话模型。还没接的话，可以先把整篇当一场，手动加镜头。</div>}
        <Suggest script={script} busy={busy} hasChat={hasChat} />
        {floating.map((s) => (
          <SuggestionRow key={s.id} script={script} suggestion={s} />
        ))}

        {view === "text" ? (
          <>
            <WritePanel script={script} state={state} busy={busy} hasChat={hasChat} />
            <textarea className="input" style={{ flex: 1, minHeight: 360, padding: "12px 14px", fontSize: 14, lineHeight: 1.8 }} aria-label="剧本原文" placeholder={"把剧本贴在这里。一段一行，或者用空行分开。\n\n清晨，雪山顶。云海在脚下翻涌。\n小满从雪坡后探出头，抖了抖耳朵上的雪。"} value={text} onChange={(e) => setText(e.target.value)} />
            <div className="row between">
              <span className="meta">
                <Num>{paragraphs(text).length}</Num> 段，<Num>{text.replace(/\s/g, "").length}</Num> 个字{script.scenes.length > 0 && dirty ? "。已经划过场了：保存后场次的范围要重新确认" : ""}
              </span>
              <div className="row">
                <button type="button" className="btn primary" disabled={!dirty || busy} onClick={() => void save()}>
                  保存原文
                </button>
                <button type="button" className="btn" disabled={dirty || busy || paras.length === 0 || !hasChat} onClick={() => void post("/divide").then((ok) => ok && setView("scenes"))}>
                  智能划场
                </button>
                <button type="button" className="btn" disabled={dirty || busy || paras.length === 0} onClick={() => void post("/scenes", { op: "whole" }).then((ok) => ok && setView("scenes"))}>
                  整篇当一场
                </button>
              </div>
            </div>
          </>
        ) : script.scenes.length === 0 ? (
          <Empty sticker="frames">还没有划场。去“原文”里贴好剧本，点“智能划场”。</Empty>
        ) : (
          <>
            {script.stale && (
              <div className="notice warn row between">
                <span>划场之后原文改过。看看每一场的范围还对不对，不对就拆开、合并，或者重新划。</span>
                <span className="row">
                  <button type="button" className="btn sm primary" disabled={busy} onClick={() => void post("/scenes", { op: "confirm" })}>
                    范围没问题
                  </button>
                  <button type="button" className="btn sm" disabled={busy || !hasChat} onClick={() => void post("/divide")}>
                    重新划场
                  </button>
                </span>
              </div>
            )}
            {undo && (
              <div className="row" style={{ justifyContent: "flex-end" }}>
                <button type="button" className="btn sm" disabled={busy} onClick={() => void post("/undo")}>
                  撤销上一步（{undo.label}）
                </button>
              </div>
            )}
            {script.scenes.map((scene, i) => (
              <SceneCard key={scene.id} scene={scene} index={i} script={script} paras={paras} busy={busy} hasChat={hasChat} post={post} />
            ))}
            <div className="row between">
              <span className="meta">重新划场会清掉已经拆好的镜头（生成过的图还在任务里）。</span>
              <button type="button" className="btn sm" disabled={busy || !hasChat} onClick={() => window.confirm("重新划场会清掉这份剧本已经拆好的镜头。继续？") && void post("/divide")}>
                重新划场
              </button>
            </div>
          </>
        )}
        <button
          type="button"
          className="btn quiet sm"
          style={{ alignSelf: "flex-start" }}
          onClick={() => window.confirm(`删除剧本“${script.title}”？划场和镜头表会一起删掉，找不回来。`) && void action.run(() => call("DELETE", `/api/scripts/${script.id}`))}
        >
          删除这份剧本
        </button>
      </section>

      <aside className="col side-panel" style={{ gap: 12 }}>
      <Versions script={script} busy={busy} />
      <section className="card" aria-label="从原文里认出来的">
        <div className="card-head">
          <h2>从原文里认出来的</h2>
          <button type="button" className="btn sm" disabled={busy || !hasChat || !script.text.trim()} onClick={() => void post("/extract")}>
            {script.objects.length ? "再认一遍" : "认一遍"}
          </button>
        </div>
        <p className="meta">角色、场景和道具。每一个都带着原文里的出处；点采用才会进资产库，之后生成时用它保持一致。</p>
        {script.objects.length === 0 && <p className="muted">还没认过。</p>}
        {script.objects.map((object) => (
          <ObjectRow key={object.id} object={object} state={state} post={post} />
        ))}
        {script.objects.some((o) => o.status === "adopted") && (
          <Link className="btn sm" to="/assets/character" style={{ alignSelf: "flex-start" }}>
            去给角色定长相
          </Link>
        )}
      </section>
      </aside>
    </>
  );
}

type Post = (path: string, body?: unknown) => Promise<boolean>;

function SceneCard({ scene, index, script, paras, busy, hasChat, post }: { scene: Scene; index: number; script: Script; paras: string[]; busy: boolean; hasChat: boolean; post: Post }) {
  const [title, setTitle] = useState(scene.title);
  const [note, setNote] = useState(scene.note);
  useEffect(() => setTitle(scene.title), [scene.title]);
  useEffect(() => setNote(scene.note), [scene.note]);
  const shots = script.shots.filter((s) => s.sceneId === scene.id).length;
  const edit = (body: Record<string, unknown>) => void post("/scenes", { op: "edit", sceneId: scene.id, ...body });

  return (
    <article className="scene">
      <div className="row between">
        <div className="row" style={{ flex: "1 1 240px" }}>
          <span className="tag ink">场 {index + 1}</span>
          <input className="input" style={{ flex: 1, height: 32, fontWeight: 600 }} aria-label={`第 ${index + 1} 场的名字`} value={title} onChange={(e) => setTitle(e.target.value)} onBlur={() => title.trim() && title !== scene.title && edit({ title })} />
        </div>
        <span className="meta">
          原文第 <Num>{scene.start + 1}</Num>
          {scene.end > scene.start && (
            <>
              –<Num>{scene.end + 1}</Num>
            </>
          )}{" "}
          段
        </span>
      </div>
      <div className="stack" style={{ gap: 2 }}>
        {paras.slice(scene.start, scene.end + 1).map((p, i) => (
          <div key={scene.start + i}>
            {i > 0 && (
              <button type="button" className="split-here" disabled={busy} onClick={() => void post("/scenes", { op: "split", sceneId: scene.id, at: scene.start + i })}>
                从这里拆成两场
              </button>
            )}
            <p className="para">{p}</p>
            {(script.suggestions ?? [])
              .filter((s) => p.includes(s.from) && suggestionScene(script.text, script.scenes, s) === scene.id && paras.findIndex((x) => x.includes(s.from)) === scene.start + i)
              .map((s) => (
                <SuggestionRow key={s.id} script={script} suggestion={s} />
              ))}
          </div>
        ))}
      </div>
      <div className="field">
        <label htmlFor={`note-${scene.id}`}>这一场怎么拍（可不填，拆镜头时会带上）</label>
        <textarea id={`note-${scene.id}`} className="input" style={{ height: 56, padding: "8px 12px" }} placeholder="比如：先给背影，回头时切到正面中景。风要看得见。" value={note} onChange={(e) => setNote(e.target.value)} onBlur={() => note !== scene.note && edit({ note })} />
      </div>
      <div className="row between">
        <div className="row">
          {index > 0 && (
            <button type="button" className="btn sm" disabled={busy} onClick={() => void post("/scenes", { op: "merge", sceneId: scene.id })}>
              并入上一场
            </button>
          )}
          <span className="meta">
            {shots > 0 ? (
              <>
                已拆 <Num>{shots}</Num> 个镜头
              </>
            ) : (
              "还没拆镜头"
            )}
          </span>
        </div>
        <div className="row">
          <button
            type="button"
            className="btn sm primary"
            disabled={busy || !hasChat}
            onClick={() => (shots === 0 || window.confirm("重新拆会换掉这一场现有的镜头。继续？")) && void post(`/scenes/${scene.id}/shots`)}
          >
            {shots > 0 ? "重新拆镜头" : "拆镜头"}
          </button>
          {shots > 0 && (
            <Link className="btn sm" to="/story">
              看镜头表
            </Link>
          )}
        </div>
      </div>
    </article>
  );
}

function ObjectRow({ object, state, post }: { object: StoryObject; state: AppState; post: Post }) {
  const asset = state.assets.find((a) => a.id === object.assetId);
  const act = (action: string) => void post(`/objects/${object.id}`, { action });
  return (
    <div className="stack" style={{ padding: "8px 0", borderTop: "1px solid var(--divider)", opacity: object.status === "ignored" ? 0.55 : 1 }}>
      <div className="row between">
        <span className="row" style={{ gap: 6 }}>
          <span className="tag">{OBJECT_KIND_LABEL[object.kind]}</span>
          <span className="name">{object.name}</span>
        </span>
        {object.status === "adopted" ? (
          <span className="tag ok">已在资产库{asset ? ` ${asset.code}` : ""}</span>
        ) : object.status === "ignored" ? (
          <button type="button" className="btn quiet sm" onClick={() => act("restore")}>
            恢复
          </button>
        ) : (
          <span className="row" style={{ gap: 4 }}>
            <button type="button" className="btn sm primary" onClick={() => act("adopt")}>
              采用
            </button>
            <button type="button" className="btn quiet sm" onClick={() => act("ignore")}>
              忽略
            </button>
          </span>
        )}
      </div>
      <span className="meta">原文：“{object.excerpt}”</span>
      {object.look && <span className="muted">样子：{object.look}</span>}
      {object.status === "adopted" && asset && !asset.images[0] && object.kind === "character" && <span className="meta">还没有定妆照，生成时只能靠文字设定保持一致。</span>}
    </div>
  );
}

/** 智能体想改的一句：原来的划掉，新的写在下面，接受或撤回。 */
function SuggestionRow({ script, suggestion }: { script: Script; suggestion: Suggestion }) {
  const action = useAction();
  const act = (what: "accept" | "reject") => void action.run(() => call("POST", `/api/scripts/${script.id}/suggestions/${suggestion.id}`, { action: what }));
  return (
    <div className="suggestion" role="group" aria-label="智能体想改这一句">
      <span className="meta">智能体想改这一句{suggestion.reason ? `：${suggestion.reason}` : ""}</span>
      <del>{suggestion.from}</del>
      <ins>{suggestion.to}</ins>
      <div className="row" style={{ gap: 6 }}>
        <button type="button" className="btn sm primary" disabled={action.busy || !!script.working} onClick={() => act("accept")}>
          接受
        </button>
        <button type="button" className="btn sm" disabled={action.busy || !!script.working} onClick={() => act("reject")}>
          撤回
        </button>
      </div>
      <ErrorNote error={action.error} />
    </div>
  );
}

/** 让智能体按一句要求改几句话。改动不会直接写进原文，先一条一条标出来。 */
function Suggest({ script, busy, hasChat }: { script: Script; busy: boolean; hasChat: boolean }) {
  const [ask, setAsk] = useState("");
  const action = useAction();
  if (!script.text.trim()) return null;
  return (
    <form
      className="row"
      style={{ gap: 6 }}
      onSubmit={(e) => {
        e.preventDefault();
        void action.run(async () => (await call("POST", `/api/scripts/${script.id}/suggest`, { ask }), setAsk("")));
      }}
    >
      <label htmlFor={`ask-${script.id}`} className="sr">
        想怎么改
      </label>
      <input id={`ask-${script.id}`} className="input" style={{ flex: 1, height: 34 }} placeholder="让智能体改几句，比如：动作写得更有画面感；台词更口语" value={ask} onChange={(e) => setAsk(e.target.value)} />
      <button type="submit" className="btn sm" disabled={!ask.trim() || busy || !hasChat || action.busy}>
        让智能体改
      </button>
      {(script.suggestions?.length ?? 0) > 0 && <span className="meta">{script.suggestions!.length} 处等你看</span>}
      <ErrorNote error={action.error} />
    </form>
  );
}

/** 让智能体写一份剧本：原创、故事改编、照参考片拉片。原文不是空的会先存成一版。 */
function WritePanel({ script, state, busy, hasChat }: { script: Script; state: AppState; busy: boolean; hasChat: boolean }) {
  const [how, setHow] = useState<WriteHow>("original");
  const [brief, setBrief] = useState("");
  const [referenceId, setReferenceId] = useState("");
  const action = useAction();
  const references = state.references.filter((r) => r.projectId === script.projectId && r.status === "done");
  const ready = how === "adapt" ? brief.trim().length >= 20 : how === "reference" ? !!referenceId : !!brief.trim() || !!script.outline?.trim();
  return (
    <details className="card write-panel" open={!script.text.trim()}>
      <summary className="name">让智能体写</summary>
      <Seg label="怎么写" value={how} onChange={setHow} options={WRITE_HOW.map((w) => ({ value: w.id, label: w.label, title: w.hint }))} />
      {how === "reference" && (
        <label className="pill" style={{ alignSelf: "flex-start" }}>
          参考片
          <select value={referenceId} onChange={(e) => setReferenceId(e.target.value)}>
            <option value="">选一条拆好的</option>
            {references.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {how === "reference" && references.length === 0 && (
        <span className="meta">
          这个项目里还没有拆好的参考片，先去 <Link to="/director/reference">导演 · 拆参考片</Link> 拆一条。
        </span>
      )}
      <label htmlFor={`brief-${script.id}`} className="sr">
        {how === "adapt" ? "故事原文" : "要求"}
      </label>
      <textarea
        id={`brief-${script.id}`}
        className="input"
        style={{ height: how === "adapt" ? 140 : 64, padding: "8px 12px" }}
        placeholder={how === "adapt" ? "把故事贴进来，会改成一段一个画面、对白单独一行的剧本" : how === "reference" ? "还想要什么（可不填）：主角是谁、在哪、多长" : "写什么（大纲写了就可以不填）：主角、地点、想让人看完有什么感觉、多长"}
        value={brief}
        onChange={(e) => setBrief(e.target.value)}
      />
      <div className="row between">
        <span className="meta">{script.text.trim() ? "写好会换掉现在的原文和划场；现在的会先存成一版，在“版本”里能恢复。" : "写好会放进原文，之后照常划场、拆镜头。"}</span>
        <button type="button" className="btn primary sm" disabled={!ready || busy || !hasChat || action.busy} onClick={() => void action.run(() => call("POST", `/api/scripts/${script.id}/write`, { how, brief, referenceId }))}>
          写
        </button>
      </div>
      <ErrorNote error={action.error} />
    </details>
  );
}

/** 版本：现在有几处改动没存，存成新版本，恢复到哪一版。 */
function Versions({ script, busy }: { script: Script; busy: boolean }) {
  const action = useAction();
  const versions = [...(script.versions ?? [])].reverse();
  const changes = unsavedChanges(script);
  return (
    <section className="card" aria-labelledby={`ver-${script.id}`}>
      <div className="card-head">
        <h2 id={`ver-${script.id}`}>版本</h2>
        <button type="button" className="btn sm" disabled={busy || action.busy || (versions.length > 0 && changes === 0)} onClick={() => void action.run(() => call("POST", `/api/scripts/${script.id}/versions`, { name: "" }))}>
          保存为新版本
        </button>
      </div>
      <span className="meta">现在 · {versions.length === 0 ? "还没存过版本" : changes ? `有 ${changes} 处改动没保存` : "和最新一版一样"}</span>
      {versions.slice(0, 8).map((v) => (
        <div key={v.id} className="row between" style={{ gap: 6 }}>
          <span className="stack" style={{ gap: 0, minWidth: 0 }}>
            <span className="name">{v.name}</span>
            <span className="meta">
              {new Date(v.at).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })} · {v.scenes.length} 场 · {v.shots.length} 个镜头
            </span>
          </span>
          <span className="row" style={{ gap: 4 }}>
            <button type="button" className="btn quiet sm" disabled={busy || action.busy} onClick={() => window.confirm(`恢复到“${v.name}”？现在的样子会先自动存一版。`) && void action.run(() => call("POST", `/api/scripts/${script.id}/versions/${v.id}/restore`))}>
              恢复
            </button>
            <button type="button" className="btn quiet sm" aria-label={`删掉版本 ${v.name}`} disabled={action.busy} onClick={() => window.confirm(`删掉版本“${v.name}”？`) && void action.run(() => call("DELETE", `/api/scripts/${script.id}/versions/${v.id}`))}>
              删
            </button>
          </span>
        </div>
      ))}
      {versions.length > 8 && <span className="meta">还有 {versions.length - 8} 个更早的版本。</span>}
      <ErrorNote error={action.error} />
    </section>
  );
}
