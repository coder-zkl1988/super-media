import { useState } from "react";
import { useNavigate } from "react-router";
import type { Project } from "@super-media/core";
import { call, useAction, useApp, type AppState } from "../api";
import { ErrorNote, Icon, Seg } from "../ui";

export function Projects() {
  const { state, project, setProject } = useApp();
  const [view, setView] = useState<"open" | "archived">("open");
  const [name, setName] = useState("");
  const [note, setNote] = useState("");
  const [templateId, setTemplateId] = useState("");
  const create = useAction();
  if (!state) return <main className="page" aria-busy="true" />;

  const shown = state.projects.filter((p) => p.archived === (view === "archived"));
  const submit = () =>
    create.run(async () => {
      const made = await call<Project>("POST", "/api/projects", { name, note, templateId });
      setProject(made.id);
      setName("");
      setNote("");
    });

  return (
    <main className="page">
      <div className="col main">
        <div className="row between" style={{ alignItems: "flex-end" }}>
          <div className="stack" style={{ gap: 4 }}>
            <span className="kicker">PROJECTS</span>
            <h1 className="title-xl">全部项目</h1>
          </div>
          <Seg
            label="筛选"
            value={view}
            onChange={setView}
            options={[
              { value: "open", label: "进行中" },
              { value: "archived", label: "已归档" },
            ]}
          />
        </div>
        {shown.length === 0 ? (
          <div className="card">
            <p className="muted">{view === "archived" ? "没有归档的项目。" : "没有进行中的项目。"}</p>
          </div>
        ) : (
          <div className="assets-grid" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(min(280px, 100%), 1fr))" }}>
            {shown.map((p) => (
              <Card key={p.id} project={p} state={state} current={p.id === project?.id} />
            ))}
          </div>
        )}
      </div>
      <aside className="col side">
        <form
          className="card"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <h2>新建项目</h2>
          <div className="field">
            <label htmlFor="pn">名字</label>
            <input id="pn" className="input" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="pnote">备注（可不填）</label>
            <input id="pnote" className="input" value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="ptpl">照一个模板建（可不选）</label>
            <select id="ptpl" className="input" value={templateId} onChange={(e) => setTemplateId(e.target.value)}>
              <option value="">空项目</option>
              {state.templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                  {t.builtin ? "" : "（自己存的）"}
                </option>
              ))}
            </select>
            {(() => {
              const t = state.templates.find((x) => x.id === templateId);
              return t ? (
                <span className="meta">
                  {t.does}。带过来 {t.assets.length} 个资产{t.script ? "和一份起步的剧本稿" : ""}
                  {t.brand ? "，还有品牌的颜色和字体" : ""}。{t.builtin ? "内置的模板只带文字，不带图。" : ""}
                  {!t.builtin && (
                    <button type="button" className="btn quiet sm" style={{ marginLeft: 6 }} onClick={() => void create.run(async () => (await call("DELETE", `/api/templates/${t.id}`), setTemplateId("")))}>
                      删掉这个模板
                    </button>
                  )}
                </span>
              ) : null;
            })()}
          </div>
          <button type="submit" className="btn primary" disabled={!name.trim() || create.busy}>
            <Icon name="plus" size={14} />
            新建并切换过去
          </button>
          <ErrorNote error={create.error} />
        </form>
        <section className="card">
          <h2>项目里有什么</h2>
          <p className="muted">每个项目有自己的生成任务、资产和对话。标成“所有项目共用”的资产在每个项目里都能引用。</p>
        </section>
      </aside>
    </main>
  );
}

function Card({ project, state, current }: { project: Project; state: AppState; current: boolean }) {
  const { setProject } = useApp();
  const navigate = useNavigate();
  const action = useAction();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(project.name);
  const [note, setNote] = useState(project.note);
  const tasks = state.tasks.filter((t) => t.projectId === project.id);
  const cover = tasks.find((t) => t.outputs[0])?.outputs[0]?.url;
  const patch = (body: Record<string, unknown>) => action.run(() => call("PATCH", `/api/projects/${project.id}`, body));

  return (
    <article className="card" style={{ padding: 10, gap: 8 }}>
      {cover ? <img className="shot" style={{ aspectRatio: "16 / 9" }} src={cover} alt="" /> : <div className="shot empty" style={{ aspectRatio: "16 / 9" }}>还没有生成过</div>}
      {editing ? (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            void patch({ name, note }).then((ok) => ok && setEditing(false));
          }}
        >
          <input className="input" aria-label="项目名字" value={name} onChange={(e) => setName(e.target.value)} />
          <input className="input" aria-label="备注" placeholder="备注" value={note} onChange={(e) => setNote(e.target.value)} />
          <div className="row">
            <button type="submit" className="btn primary sm" disabled={!name.trim() || action.busy}>
              保存
            </button>
            <button type="button" className="btn quiet sm" onClick={() => setEditing(false)}>
              取消
            </button>
          </div>
        </form>
      ) : (
        <>
          <div className="row between">
            <span className="name">{project.name}</span>
            {current && <span className="tag ink">当前</span>}
          </div>
          <span className="meta">
            {tasks.length} 个任务 · {state.assets.filter((a) => a.projectId === project.id && !a.deletedAt).length} 个资产 · {state.chats.filter((c) => c.projectId === project.id).length} 段对话
          </span>
          {project.note && <span className="muted">备注：{project.note}</span>}
          <div className="row">
            {!project.archived && !current && (
              <button
                type="button"
                className="btn primary sm"
                onClick={() => {
                  setProject(project.id);
                  navigate("/");
                }}
              >
                切换到这个项目
              </button>
            )}
            <button type="button" className="btn sm" onClick={() => setEditing(true)}>
              改名和备注
            </button>
            <button
              type="button"
              className="btn quiet sm"
              disabled={action.busy}
              title="把这个项目的资产、品牌、备注和第一份剧本稿存成模板，以后新建项目时可以照着建。任务、对话、时间线不带"
              onClick={() => {
                const name = window.prompt("给模板起个名字", project.name);
                if (name) void action.run(() => call("POST", "/api/templates", { projectId: project.id, name, withScript: true }));
              }}
            >
              存成模板
            </button>
            <button type="button" className="btn quiet sm" disabled={action.busy} onClick={() => void patch({ archived: !project.archived })}>
              {project.archived ? "取消归档" : "归档"}
            </button>
          </div>
        </>
      )}
      <ErrorNote error={action.error} />
    </article>
  );
}
