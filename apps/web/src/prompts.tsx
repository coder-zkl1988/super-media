import { useMemo, useState } from "react";
import { BUILTIN_PROMPTS, PROMPT_CATEGORIES, type CanvasDoc, type PromptEntry, type PromptSource } from "@super-media/core";
import { call, useAction, useApp, type AppState } from "./api";
import { ErrorNote, Num } from "./ui";

/** 自己存的“提示词”类资产也算进提示词库，来源叫“我的提示词”。 */
function myPrompts(state: AppState, projectId: string): PromptEntry[] {
  return state.assets
    .filter((a) => a.kind === "prompt" && !a.deletedAt && (a.projectId === null || a.projectId === projectId) && a.description.trim())
    .map((a) => ({ id: `asset-${a.id}`, category: a.folder?.split("/")[0] || "我的", title: a.name, prompt: a.description, source: "mine" }));
}

function sourceName(entry: PromptEntry, sources: PromptSource[]): string {
  if (entry.source === "builtin") return "内置来源";
  if (entry.source === "mine") return "我的提示词";
  return sources.find((s) => s.id === entry.source)?.name ?? "来源已删";
}

/**
 * 提示词库：程序自带的、用户加的来源取来的、自己存成“提示词”资产的，放在一起按类别和关键词找。
 * pick：快速生成里挑一句用；manage：资产库里看全部，能复制、加进资产、放到画布，还能管理来源。
 */
export function PromptLibrary({ mode, onUse }: { mode: "pick" | "manage"; onUse?: (prompt: string) => void }) {
  const { state, project } = useApp();
  const [category, setCategory] = useState("全部");
  const [query, setQuery] = useState("");
  const [done, setDone] = useState("");
  const action = useAction();
  const sources = state?.promptSources ?? [];
  const all = useMemo(() => (state && project ? [...BUILTIN_PROMPTS, ...sources.flatMap((s) => s.entries), ...myPrompts(state, project.id)] : []), [state, project, sources]);
  if (!state || !project) return null;
  const categories = ["全部", ...new Set([...PROMPT_CATEGORIES, ...all.map((e) => e.category)])];
  const q = query.trim().toLowerCase();
  const shown = all.filter((e) => (category === "全部" || e.category === category) && (!q || `${e.title} ${e.prompt}`.toLowerCase().includes(q))).slice(0, 120);

  const toAsset = (e: PromptEntry) =>
    action.run(async () => {
      await call("POST", "/api/assets", { projectId: project.id, kind: "prompt", name: e.title, description: e.prompt });
      setDone(`“${e.title}”存进资产库了（提示词）。`);
    });
  // 放到画布：放进这个项目最近的一张画布（没有就新建一张），变成一个文本节点。
  const toCanvas = (e: PromptEntry) =>
    action.run(async () => {
      const doc = state.canvases.find((c) => c.projectId === project.id) ?? (await call<CanvasDoc>("POST", "/api/canvases", { projectId: project.id, title: "" }));
      await call("POST", `/api/canvases/${doc.id}/ops`, { ops: [{ type: "add_node", nodeType: "text", title: e.title, text: e.prompt }] });
      setDone(`“${e.title}”放到画布“${doc.title || "新画布"}”上了。`);
    });
  const copy = (e: PromptEntry) => {
    void navigator.clipboard?.writeText(e.prompt).then(
      () => setDone(`复制了“${e.title}”。`),
      () => setDone("浏览器不让复制，手动选中文字复制吧。"),
    );
  };

  return (
    <div className="stack" style={{ gap: 8 }}>
      <div className="row" style={{ gap: 6 }}>
        <div className="seg" role="group" aria-label="提示词类别">
          {categories.map((c) => (
            <button key={c} type="button" aria-pressed={category === c} onClick={() => setCategory(c)}>
              {c}
            </button>
          ))}
        </div>
        <input className="input sm" style={{ flex: "1 1 160px" }} aria-label="搜提示词" placeholder="搜标题或内容" value={query} onChange={(e) => setQuery(e.target.value)} />
      </div>
      <div className="prompt-list">
        {shown.length === 0 && <p className="meta">这一类里没有。换个类别，或者在下面加一个来源。</p>}
        {shown.map((e) => (
          <article key={e.id} className="prompt-card">
            <div className="row between">
              <span className="name">{e.title}</span>
              <span className="meta">
                {sourceName(e, sources)} · {e.category}
              </span>
            </div>
            <p className="meta" style={{ margin: 0 }}>
              {e.prompt}
            </p>
            <div className="row" style={{ gap: 6 }}>
              {mode === "pick" ? (
                <button type="button" className="btn primary sm" onClick={() => onUse?.(e.prompt)}>
                  用这句
                </button>
              ) : (
                <>
                  <button type="button" className="btn sm" onClick={() => copy(e)}>
                    复制
                  </button>
                  {e.source !== "mine" && (
                    <button type="button" className="btn sm" disabled={action.busy} onClick={() => void toAsset(e)}>
                      加进资产
                    </button>
                  )}
                  <button type="button" className="btn sm" disabled={action.busy} onClick={() => void toCanvas(e)}>
                    放到画布
                  </button>
                </>
              )}
            </div>
          </article>
        ))}
      </div>
      {done && <span className="meta">{done}</span>}
      <ErrorNote error={action.error} />
      {mode === "manage" && <Sources sources={sources} />}
    </div>
  );
}

/** 管理来源：加一个返回 JSON 的网址，设多久更新一次；取不到时用上一次取到的。 */
function Sources({ sources }: { sources: PromptSource[] }) {
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [every, setEvery] = useState<PromptSource["every"]>("day");
  const action = useAction();
  const EVERY = { day: "每天更新", week: "每周更新", manual: "只手动更新" } as const;
  return (
    <section className="stack" style={{ gap: 6 }} aria-label="管理来源">
      <span className="name">管理来源</span>
      <span className="meta">
        内置来源是程序自带的 {BUILTIN_PROMPTS.length} 条。你可以再加别的来源：一个返回 JSON 的网址，内容是提示词列表（每条有 prompt，可以有 title 和 category），或者写成
        {' {"prompts": [...]}'}。来源按你设的周期自动更新，断网或取不到时用上一次取到的。
      </span>
      {sources.map((s) => (
        <div key={s.id} className="row" style={{ gap: 6 }}>
          <span className="name">{s.name}</span>
          <span className="meta">
            <Num>{s.entries.length}</Num> 条 · {s.fetchedAt ? `上次取到 ${new Date(s.fetchedAt).toLocaleString("zh-CN")}` : "还没取到过"}
            {s.error ? ` · 最近一次没取到：${s.error}` : ""}
          </span>
          <select className="input sm" aria-label={`${s.name}多久更新`} value={s.every} onChange={(e) => void action.run(() => call("PATCH", `/api/prompt-sources/${s.id}`, { every: e.target.value }))}>
            {(Object.keys(EVERY) as Array<keyof typeof EVERY>).map((k) => (
              <option key={k} value={k}>
                {EVERY[k]}
              </option>
            ))}
          </select>
          <button type="button" className="btn sm" disabled={action.busy} onClick={() => void action.run(() => call("POST", `/api/prompt-sources/${s.id}/refresh`))}>
            现在更新
          </button>
          <button type="button" className="btn quiet sm" disabled={action.busy} onClick={() => window.confirm(`删掉来源“${s.name}”？它的提示词会一起从库里去掉。`) && void action.run(() => call("DELETE", `/api/prompt-sources/${s.id}`))}>
            删掉
          </button>
        </div>
      ))}
      <form
        className="row"
        style={{ gap: 6 }}
        onSubmit={(e) => {
          e.preventDefault();
          void action.run(async () => {
            await call("POST", "/api/prompt-sources", { name, url, every });
            setName("");
            setUrl("");
          });
        }}
      >
        <input className="input sm" style={{ width: 120 }} aria-label="来源名字" placeholder="名字（可不填）" value={name} onChange={(e) => setName(e.target.value)} />
        <input className="input sm" style={{ flex: "1 1 220px" }} aria-label="来源网址" placeholder="https://…/prompts.json" value={url} onChange={(e) => setUrl(e.target.value)} />
        <select className="input sm" aria-label="多久更新" value={every} onChange={(e) => setEvery(e.target.value as PromptSource["every"])}>
          {(Object.keys(EVERY) as Array<keyof typeof EVERY>).map((k) => (
            <option key={k} value={k}>
              {EVERY[k]}
            </option>
          ))}
        </select>
        <button type="submit" className="btn sm" disabled={!url.trim() || action.busy}>
          加这个来源
        </button>
      </form>
      <ErrorNote error={action.error} />
    </section>
  );
}
