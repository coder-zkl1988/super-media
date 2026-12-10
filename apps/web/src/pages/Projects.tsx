import { useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { PROJECT_STATUS, type Project, type ProjectStatus } from "@super-media/core";
import { call, useAction, useApp, type AppState } from "../api";
import { ErrorNote, Icon, Seg } from "../ui";
import { STYLES } from "./QuickGenerate";

type View = "all" | "open" | "done" | "archived";

const statusLabel = (status?: ProjectStatus) => PROJECT_STATUS.find((s) => s.id === (status ?? "active"))!.label;

/** “3 分钟前”“昨天”这样的说法。 */
function ago(iso: string, now = Date.now()): string {
  const minutes = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  if (minutes < 1) return "刚才";
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.round(hours / 24);
  if (days === 1) return "昨天";
  if (days < 7) return `${days} 天前`;
  if (days < 14) return "上周";
  return new Date(iso).toLocaleDateString("zh-CN");
}

export function Projects() {
  const { state, project, setProject, refresh } = useApp();
  const [view, setView] = useState<View>("open");
  const [name, setName] = useState("");
  const [note, setNote] = useState("");
  const [templateId, setTemplateId] = useState("");
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [importNote, setImportNote] = useState("");
  const create = useAction();
  const importing = useAction();
  const nameInput = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  if (!state) return <main className="page" aria-busy="true" />;

  const shown = state.projects.filter((p) => (view === "archived" ? p.archived : !p.archived && (view === "all" || (view === "done") === (p.status === "done"))));
  const submit = () =>
    create.run(async () => {
      const made = await call<Project>("POST", "/api/projects", { name, note, templateId });
      setProject(made.id);
      setName("");
      setNote("");
    });
  const importFile = (file: File) =>
    importing.run(async () => {
      setImportNote(`正在读 ${file.name}…`);
      try {
        const res = await fetch("/api/projects/import", { method: "POST", headers: { "Content-Type": "application/zip" }, body: file });
        const body = (await res.json().catch(() => ({}))) as Project & { error?: string };
        if (!res.ok) throw new Error(body.error ?? `导入失败（${res.status}）。`);
        await refresh();
        setImportNote(`导进来了：“${body.name}”。`);
        setView("all");
      } catch (error) {
        setImportNote("");
        throw error;
      }
    });

  return (
    <main className="page">
      <div className="col main">
        <div className="row between" style={{ alignItems: "flex-end" }}>
          <div className="stack" style={{ gap: 4 }}>
            <span className="kicker">PROJECTS</span>
            <h1 className="title-xl">全部项目</h1>
          </div>
          <div className="row" style={{ gap: 6 }}>
            <Seg
              label="筛选"
              value={view}
              onChange={(v) => (setView(v), setPicked([]))}
              options={[
                { value: "all", label: "全部" },
                { value: "open", label: "进行中" },
                { value: "done", label: "已完成" },
                { value: "archived", label: "已归档" },
              ]}
            />
            <button type="button" className={`btn sm${picking ? " primary" : ""}`} aria-pressed={picking} onClick={() => (setPicking((v) => !v), setPicked([]))}>
              批量管理
            </button>
            <button type="button" className="btn sm" disabled={importing.busy} title="选一个从这里“导出工程”存下来的 .smproj 文件" onClick={() => fileInput.current?.click()}>
              导入旧工程
            </button>
            <input
              ref={fileInput}
              type="file"
              accept=".smproj,.zip,application/zip"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) void importFile(file);
              }}
            />
            <button type="button" className="btn primary sm" onClick={() => nameInput.current?.focus()}>
              <Icon name="plus" size={14} />
              新建项目
            </button>
          </div>
        </div>
        {importNote && <span className="meta">{importNote}</span>}
        <ErrorNote error={importing.error} />
        {picking && <Batch ids={picked} all={shown.map((p) => p.id)} onPick={setPicked} archived={view === "archived"} />}
        {shown.length === 0 ? (
          <div className="card">
            <p className="muted">{view === "archived" ? "没有归档的项目。" : view === "done" ? "还没有标成“已完成”的项目。" : "没有进行中的项目。"}</p>
          </div>
        ) : (
          <div className="assets-grid" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(min(280px, 100%), 1fr))" }}>
            {shown.map((p) => (
              <Card
                key={p.id}
                project={p}
                state={state}
                current={p.id === project?.id}
                picking={picking}
                picked={picked.includes(p.id)}
                onPick={(on) => setPicked((list) => (on ? [...list, p.id] : list.filter((id) => id !== p.id)))}
              />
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
            <input id="pn" ref={nameInput} className="input" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="pnote">备注（可不填）</label>
            <input id="pnote" className="input" value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="ptpl">从哪开始</label>
            <select id="ptpl" className="input" value={templateId} onChange={(e) => setTemplateId(e.target.value)}>
              <option value="">空白项目</option>
              {state.templates.map((t) => (
                <option key={t.id} value={t.id}>
                  从模板：{t.name}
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
              ) : (
                <span className="meta">想把现有项目存成模板，点它卡片上的“存成模板”。</span>
              );
            })()}
          </div>
          <button type="submit" className="btn primary" disabled={!name.trim() || create.busy}>
            <Icon name="plus" size={14} />
            新建并切换过去
          </button>
          <ErrorNote error={create.error} />
        </form>
        {project && <Defaults key={project.id} project={project} />}
        <Recipes state={state} projectId={project?.id} />
      </aside>
    </main>
  );
}

/** 批量管理：勾上几个项目，一起改状态、设系列、归档。 */
function Batch({ ids, all, onPick, archived }: { ids: string[]; all: string[]; onPick: (ids: string[]) => void; archived: boolean }) {
  const action = useAction();
  const [series, setSeries] = useState("");
  const send = (body: Record<string, unknown>) => action.run(async () => (await call("POST", "/api/projects/batch", { ids, ...body }), onPick([])));
  return (
    <div className="card batch-bar" role="region" aria-label="批量管理">
      <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
        <span className="meta">勾了 {ids.length} 个</span>
        <button type="button" className="btn quiet sm" onClick={() => onPick(ids.length === all.length ? [] : all)}>
          {ids.length === all.length ? "全不选" : "全选"}
        </button>
        <label className="sr" htmlFor="batch-status">
          改成什么状态
        </label>
        <select
          id="batch-status"
          className="input"
          style={{ width: "auto", height: 30 }}
          disabled={!ids.length || action.busy}
          value=""
          onChange={(e) => e.target.value && void send({ status: e.target.value })}
        >
          <option value="">改状态…</option>
          {PROJECT_STATUS.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </select>
        <label className="sr" htmlFor="batch-series">
          系列名字
        </label>
        <input id="batch-series" className="input" style={{ width: 130, height: 30 }} placeholder="系列名字" value={series} maxLength={20} onChange={(e) => setSeries(e.target.value)} />
        <button type="button" className="btn sm" disabled={!ids.length || action.busy} onClick={() => void send({ series })}>
          {series.trim() ? "设成这个系列" : "清掉系列"}
        </button>
        <button type="button" className="btn sm" disabled={!ids.length || action.busy} onClick={() => void send({ archived: !archived })}>
          {archived ? "取消归档" : "归档"}
        </button>
      </div>
      <ErrorNote error={action.error} />
    </div>
  );
}

function Card({ project, state, current, picking, picked, onPick }: { project: Project; state: AppState; current: boolean; picking: boolean; picked: boolean; onPick: (on: boolean) => void }) {
  const { setProject } = useApp();
  const navigate = useNavigate();
  const action = useAction();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(project.name);
  const [note, setNote] = useState(project.note);
  const [status, setStatus] = useState<ProjectStatus>(project.status ?? "active");
  const [series, setSeries] = useState(project.series ?? "");
  const tasks = state.tasks.filter((t) => t.projectId === project.id);
  const cover = tasks.find((t) => t.outputs[0])?.outputs[0]?.url;
  const patch = (body: Record<string, unknown>) => action.run(() => call("PATCH", `/api/projects/${project.id}`, body));
  const scripts = state.scripts.filter((s) => s.projectId === project.id).length;
  const canvases = state.canvases.filter((c) => c.projectId === project.id).length;
  const timelines = state.timelines.filter((t) => t.projectId === project.id).length;
  const assets = state.assets.filter((a) => a.projectId === project.id && !a.deletedAt).length;
  const last = [project.createdAt, ...tasks.map((t) => t.createdAt)].sort().at(-1)!;
  const parts = [scripts && `${scripts} 份剧本`, canvases && `${canvases} 块画布`, timelines && `${timelines} 条序列`, tasks.length && `${tasks.length} 个任务`, assets && `${assets} 个资产`].filter(Boolean);

  return (
    <article className={`card project-card${picked ? " picked" : ""}`} style={{ padding: 10, gap: 8 }}>
      {picking && (
        <label className="row" style={{ gap: 6 }}>
          <input type="checkbox" checked={picked} onChange={(e) => onPick(e.target.checked)} />
          <span className="meta">选中</span>
        </label>
      )}
      {cover ? <img className="shot" style={{ aspectRatio: "16 / 9" }} src={cover} alt="" /> : <div className="shot empty" style={{ aspectRatio: "16 / 9" }}>还没有生成过</div>}
      {editing ? (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            void patch({ name, note, status, series }).then((ok) => ok && setEditing(false));
          }}
        >
          <input className="input" aria-label="项目名字" value={name} onChange={(e) => setName(e.target.value)} />
          <input className="input" aria-label="备注" placeholder="备注" value={note} onChange={(e) => setNote(e.target.value)} />
          <div className="row" style={{ gap: 6 }}>
            <select className="input" aria-label="状态" style={{ width: "auto" }} value={status} onChange={(e) => setStatus(e.target.value as ProjectStatus)}>
              {PROJECT_STATUS.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
            <input className="input" aria-label="系列" placeholder="系列（可不填）" maxLength={20} style={{ flex: 1 }} value={series} onChange={(e) => setSeries(e.target.value)} />
          </div>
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
            <span className="row" style={{ gap: 4 }}>
              {current && <span className="tag ink">当前</span>}
              <span className={`tag status-${project.status ?? "active"}`}>{statusLabel(project.status)}</span>
            </span>
          </div>
          <span className="meta">
            {parts.length ? parts.join(" · ") : "还是空的"} · {ago(last)}
          </span>
          {project.series && <span className="muted">系列：{project.series}</span>}
          {project.note && <span className="muted">备注：{project.note}</span>}
          <div className="row" style={{ flexWrap: "wrap" }}>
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
              改名、状态和系列
            </button>
            <a className="btn quiet sm" href={`/api/projects/${project.id}/export`} download title="把这个项目的剧本、画布、时间线、资产、做成的结果和用到的文件打成一个 .smproj 包，换台电脑可以“导入旧工程”">
              导出工程
            </a>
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

/** 项目默认设置：这个项目里新开的生成先照它来（画面风格、比例），随机种子可以全项目固定。 */
function Defaults({ project }: { project: Project }) {
  const action = useAction();
  const d = project.defaults ?? {};
  const [seed, setSeed] = useState(d.seed !== undefined ? String(d.seed) : "");
  const save = (next: Record<string, unknown>) => action.run(() => call("PATCH", `/api/projects/${project.id}`, { defaults: { ...d, ...next } }));
  const styles = d.style && !STYLES.includes(d.style) ? [...STYLES, d.style] : STYLES;
  return (
    <section className="card" aria-labelledby="pdef">
      <h2 id="pdef">项目默认设置</h2>
      <span className="meta">“{project.name}”里新开的生成先照这个来，开了以后还能单独改。</span>
      <div className="field">
        <label htmlFor="pdef-style">画面风格</label>
        <select id="pdef-style" className="input" value={d.style ?? ""} disabled={action.busy} onChange={(e) => void save({ style: e.target.value || null })}>
          {styles.map((s) => (
            <option key={s} value={s}>
              {s || "不指定"}
            </option>
          ))}
        </select>
      </div>
      <div className="field">
        <label htmlFor="pdef-ratio">默认比例</label>
        <select id="pdef-ratio" className="input" value={d.ratio ?? ""} disabled={action.busy} onChange={(e) => void save({ ratio: e.target.value || null })}>
          <option value="">不指定</option>
          {["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"].map((r) => (
            <option key={r} value={r}>
              {r}
            </option>
          ))}
        </select>
      </div>
      <div className="field">
        <label htmlFor="pdef-seed">随机种子</label>
        <div className="row" style={{ gap: 6 }}>
          <input id="pdef-seed" className="input" inputMode="numeric" placeholder="不固定" style={{ flex: 1 }} value={seed} onChange={(e) => setSeed(e.target.value.replace(/\D/g, "").slice(0, 10))} />
          <button type="button" className="btn sm" disabled={action.busy} onClick={() => (setSeed(String(Math.floor(Math.random() * 2147483647))), undefined)}>
            随机一个
          </button>
          <button type="button" className="btn sm" disabled={action.busy || seed === (d.seed !== undefined ? String(d.seed) : "")} onClick={() => void save({ seed: seed === "" ? null : Number(seed) })}>
            {seed === "" ? "不固定" : "全项目固定"}
          </button>
        </div>
        <span className="meta">固定以后，这个项目里出图和视频都带上同一个种子。只有接口认种子的模型才真的用它（自定义协议里写了 {"{seed}"} 的会收到）；OpenAI 兼容的出图接口没有这个参数，不会发。</span>
      </div>
      <div className="field">
        <span className="label">品牌色和字体</span>
        <span className="meta">
          {project.brand ? "已经设了一套。" : "还没设。"}动效、片头片尾都用这一套，在 <Link to="/edit/motion">剪辑 · 动效</Link> 里改。
        </span>
      </div>
      <ErrorNote error={action.error} />
    </section>
  );
}

/** 做过的流程：存下来的整套做法，下次换句话照着再做一遍。 */
function Recipes({ state, projectId }: { state: AppState; projectId?: string }) {
  const action = useAction();
  const [done, setDone] = useState("");
  return (
    <section className="card" aria-labelledby="precipes">
      <div className="row between">
        <h2 id="precipes">做过的流程</h2>
        <Link to="/settings/agents" className="meta">
          全部流程
        </Link>
      </div>
      <span className="meta">下次照着再做一遍：参数照旧，只换那句话。生成结果下面点“存成流程”就会出现在这里。</span>
      {state.recipes.length === 0 && <p className="meta">还没有存过流程。</p>}
      {state.recipes.slice(0, 6).map((r) => (
        <div key={r.id} className="row between" style={{ gap: 8 }}>
          <span className="stack" style={{ gap: 2, minWidth: 0 }}>
            <span className="name">{r.name}</span>
            <span className="meta">
              {r.summary}
              {r.then?.length ? ` · 后面还有 ${r.then.length} 步` : ""}
            </span>
          </span>
          <button
            type="button"
            className="btn sm"
            disabled={action.busy || !projectId}
            onClick={() => {
              const prompt = window.prompt(`照“${r.name}”再做一遍。这次说什么？（留空就用原来那句）`, "");
              if (prompt !== null) void action.run(async () => (await call("POST", `/api/recipes/${r.id}/run`, { projectId, prompt }), setDone(`“${r.name}”交给任务队列了。`)));
            }}
          >
            用它
          </button>
        </div>
      ))}
      {done && <span className="meta">{done}</span>}
      <ErrorNote error={action.error} />
    </section>
  );
}
