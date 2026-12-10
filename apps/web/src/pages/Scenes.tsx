import { useEffect, useState } from "react";
import { Link } from "react-router";
import { OBJECT_KIND_LABEL, paragraphs, type Scene, type Script, type StoryObject } from "@super-media/core";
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
  const create = () => action.run(async () => pick((await call<Script>("POST", "/api/scripts", { projectId: project.id, title: "", text: "" })).id));

  return (
    <main className="lab">
      <aside className="card sessions" aria-label="剧本列表">
        <button type="button" className="btn" onClick={() => void create()} disabled={action.busy}>
          <Icon name="plus" size={14} />
          新剧本
        </button>
        <div className="navlist">
          {scripts.map((s) => (
            <button key={s.id} type="button" aria-pressed={s === script} onClick={() => pick(s.id)}>
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{s.title}</span>
              <Num>{s.scenes.length}</Num>
            </button>
          ))}
        </div>
        {scripts.length === 0 && <p className="meta">这个项目里还没有剧本。</p>}
        <ErrorNote error={action.error} />
        <p className="meta" style={{ marginTop: "auto" }}>
          一份剧本可以是一集、一条广告或者一段文案。让智能体代写剧本、照参考片拉片放在第 9 阶段。
        </p>
      </aside>
      {script ? (
        <Editor key={script.id} script={script} state={state} />
      ) : (
        <section className="card" style={{ flex: "999 1 480px", alignItems: "flex-start" }}>
          <h1 className="title-xl">从一段文字开始</h1>
          <p className="muted">把剧本、文案或者一段故事贴进来。程序会把它划成场、拆成镜头，认出里面要保持一致的角色和道具，每个镜头都对得上原文的出处。</p>
          <button type="button" className="btn primary" onClick={() => void create()} disabled={action.busy}>
            新建一份剧本
          </button>
        </section>
      )}
    </main>
  );
}

function Editor({ script, state }: { script: Script; state: AppState }) {
  const [view, setView] = useState<"text" | "scenes">(script.scenes.length ? "scenes" : "text");
  const [title, setTitle] = useState(script.title);
  const [text, setText] = useState(script.text);
  useEffect(() => setTitle(script.title), [script.title]);
  useEffect(() => setText(script.text), [script.text]);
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
        <ScriptStatus script={script} />
        <ErrorNote error={action.error} />
        {!hasChat && <div className="notice warn">划场、认角色、拆镜头都要一个对话模型。还没接的话，可以先把整篇当一场，手动加镜头。</div>}

        {view === "text" ? (
          <>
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

      <aside className="card side-panel" aria-label="从原文里认出来的">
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
