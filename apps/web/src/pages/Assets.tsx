import { useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import { ASSET_KIND_LABEL, BUILTIN_PROMPTS, folderTree, inFolder, type Asset, type AssetKind } from "@super-media/core";
import { PromptLibrary } from "../prompts";
import { call, useAction, useApp } from "../api";
import { Empty, ErrorNote, Icon, Num, Switch } from "../ui";
import { ImportImages } from "./Extend";

const KINDS = Object.keys(ASSET_KIND_LABEL) as AssetKind[];
type Filter = "all" | AssetKind | "trash" | "starred" | "library" | `folder:${string}`;

export function Assets() {
  const { state, project } = useApp();
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  // 地址里带 open=资产编号（从搜索框跳过来）就先选中它；带 import=1（老的“导入”页转过来）就先打开导入。
  const [params, setParams] = useSearchParams();
  const [picked, setPicked] = useState<string | null>(() => params.get("open"));
  const [creating, setCreating] = useState(false);
  const [importing, setImporting] = useState(() => params.get("import") === "1");
  useEffect(() => {
    const open = params.get("open");
    if (open) {
      setPicked(open);
      setFilter("all");
      setParams((p) => (p.delete("open"), p), { replace: true });
    }
  }, [params, setParams]);
  if (!state || !project) return <main className="lab" aria-busy="true" />;

  const mine = state.assets.filter((a) => a.projectId === null || a.projectId === project.id);
  const live = mine.filter((a) => !a.deletedAt);
  const trash = mine.filter((a) => a.deletedAt);
  const q = query.trim().toLowerCase();
  const folders = [...new Set(live.flatMap((a) => a.folder ?? []))].sort((x, y) => x.localeCompare(y, "zh"));
  const tree = folderTree(folders);
  // 点一个文件夹：它和它下面的子文件夹里的都列出来。
  const inFilter = (a: Asset) => filter === "all" || (filter === "starred" ? !!a.starred : filter.startsWith("folder:") ? inFolder(a, filter.slice(7)) : a.kind === filter);
  const shown = (filter === "trash" ? trash : live.filter(inFilter)).filter(
    (a) => !q || `${a.name} ${a.description} ${a.tags.join(" ")} ${a.code}`.toLowerCase().includes(q),
  );
  const selected = shown.find((a) => a.id === picked) ?? null;
  const count = (kind: AssetKind) => live.filter((a) => a.kind === kind).length;

  return (
    <main className="lab">
      <aside className="card sessions" aria-label="资产分类">
        <div className="navlist">
          <button type="button" aria-pressed={filter === "all"} onClick={() => setFilter("all")}>
            全部 <Num>{live.length}</Num>
          </button>
          {KINDS.map((kind) => (
            <button key={kind} type="button" aria-pressed={filter === kind} onClick={() => setFilter(kind)}>
              {ASSET_KIND_LABEL[kind]} <Num>{count(kind)}</Num>
            </button>
          ))}
        </div>
        <div className="hr" />
        <div className="navlist">
          <button type="button" aria-pressed={filter === "library"} onClick={() => setFilter("library")}>
            提示词库 <Num>{BUILTIN_PROMPTS.length + state.promptSources.reduce((n, s) => n + s.entries.length, 0)}</Num>
          </button>
          <button type="button" aria-pressed={filter === "starred"} onClick={() => setFilter("starred")}>
            收藏 <Num>{live.filter((a) => a.starred).length}</Num>
          </button>
          {tree.map((f) => (
            <button key={f.path} type="button" aria-pressed={filter === `folder:${f.path}`} style={{ paddingLeft: 12 + f.depth * 14 }} title={f.path} onClick={() => setFilter(`folder:${f.path}`)}>
              {f.depth ? "└ " : "文件夹 · "}
              {f.name} <Num>{live.filter((a) => inFolder(a, f.path)).length}</Num>
            </button>
          ))}
        </div>
        {folders.length === 0 && <span className="meta">还没有文件夹。点开一个资产，在详情里填“文件夹”就有了；用“/”分层，比如“角色/主角”。</span>}
        <div className="hr" />
        <div className="navlist">
          <button type="button" aria-pressed={filter === "trash"} onClick={() => setFilter("trash")}>
            回收站 <Num>{trash.length}</Num>
          </button>
        </div>
        <p className="meta" style={{ marginTop: "auto" }}>
          这里显示“{project.name}”的资产，加上所有项目共用的。
        </p>
      </aside>

      <div className="col" style={{ flex: "999 1 480px", gap: 10 }}>
        <div className="row">
          <label htmlFor="aq" className="sr">
            搜资产
          </label>
          <input id="aq" className="input" style={{ flex: "1 1 240px", background: "#fff" }} placeholder="搜名字、设定、标签或编号" value={query} onChange={(e) => setQuery(e.target.value)} />
          <button type="button" className="btn" style={{ height: 38 }} aria-expanded={importing} onClick={() => setImporting((v) => !v)}>
            导入图片
          </button>
          <button type="button" className="btn primary" style={{ height: 38 }} onClick={() => setCreating(true)}>
            <Icon name="plus" size={14} />
            新建资产
          </button>
        </div>
        {importing && <ImportImages onClose={() => setImporting(false)} />}
        {creating && <Create projectId={project.id} onDone={() => setCreating(false)} />}
        {filter === "library" ? (
          <div className="card">
            <PromptLibrary mode="manage" />
          </div>
        ) : shown.length === 0 ? (
          <div className="card">
            <Empty sticker={filter === "trash" ? "trash" : live.length === 0 ? "box" : "search"}>
              {filter === "trash" ? "回收站是空的。" : live.length === 0 ? "还没有资产。生成一张图后点“存成资产”，或者新建一个只有文字设定的角色、风格。" : "没有符合的资产。"}
            </Empty>
          </div>
        ) : (
          <div className="assets-grid">
            {shown.map((a) => (
              <button key={a.id} type="button" className="asset" aria-pressed={a === selected} onClick={() => setPicked(a.id)}>
                {a.video ? <video className="thumb" src={a.video.url} muted preload="metadata" /> : a.images[0] ? <img className="thumb" src={a.images[0]} alt="" loading="lazy" /> : <span className="thumb">只有文字设定</span>}
                <span className="row between" style={{ gap: 6 }}>
                  <span className="name">
                    {a.starred ? "★ " : ""}
                    {a.name}
                  </span>
                  <span className="tag">{ASSET_KIND_LABEL[a.kind]}</span>
                </span>
                <span className="meta">
                  <span className="num" style={{ fontSize: 12.5 }}>{a.code}</span>
                  {a.projectId === null ? " · 所有项目共用" : ""}
                  {a.rating ? ` · ${a.rating} 星` : ""}
                  {a.folder ? ` · ${a.folder}` : ""}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>

      {filter !== "library" && (
        <aside className="card" style={{ flex: "1 1 300px", maxWidth: 360 }} aria-label="资产详情">
          {selected ? <Editor key={selected.id} asset={selected} projectId={project.id} folders={folders} /> : <p className="muted">点一个资产看详情和修改。</p>}
        </aside>
      )}
    </main>
  );
}

function Create({ projectId, onDone }: { projectId: string; onDone: () => void }) {
  const [kind, setKind] = useState<AssetKind>("character");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [shared, setShared] = useState(false);
  const action = useAction();
  const save = async () => {
    if (await action.run(() => call("POST", "/api/assets", { projectId, kind, name, description, shared }))) onDone();
  };
  return (
    <form
      className="card"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <h2>新建资产</h2>
      <div className="row" style={{ alignItems: "flex-end" }}>
        <div className="field">
          <label htmlFor="nk">类别</label>
          <select id="nk" className="input" style={{ width: "auto" }} value={kind} onChange={(e) => setKind(e.target.value as AssetKind)}>
            {/* 音色从克隆或设计里来，视频从 3D 导演台或生成结果里来，这里不能凭空建。 */}
            {KINDS.filter((k) => k !== "voice" && k !== "video").map((k) => (
              <option key={k} value={k}>
                {ASSET_KIND_LABEL[k]}
              </option>
            ))}
          </select>
        </div>
        <div className="field" style={{ flex: "1 1 200px" }}>
          <label htmlFor="nn">名字</label>
          <input id="nn" className="input" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
      </div>
      <div className="field">
        <label htmlFor="nd">设定：写看得见的特征，生成时会原样附给模型</label>
        <textarea id="nd" className="input" style={{ fontSize: 13.5 }} value={description} onChange={(e) => setDescription(e.target.value)} />
      </div>
      <div className="row between">
        <span className="row">
          <span id="ns" className="muted">
            所有项目共用
          </span>
          <Switch on={shared} onChange={setShared} labelledBy="ns" />
        </span>
        <span className="row">
          <button type="button" className="btn quiet" onClick={onDone}>
            取消
          </button>
          <button type="submit" className="btn primary" disabled={!name.trim() || action.busy}>
            保存
          </button>
        </span>
      </div>
      <ErrorNote error={action.error} />
    </form>
  );
}

function Editor({ asset, projectId, folders }: { asset: Asset; projectId: string; folders: string[] }) {
  const [folder, setFolder] = useState(asset.folder ?? "");
  useEffect(() => setFolder(asset.folder ?? ""), [asset.folder]);
  const [name, setName] = useState(asset.name);
  const [description, setDescription] = useState(asset.description);
  const [tags, setTags] = useState(asset.tags.join("，"));
  const action = useAction();
  useEffect(() => {
    setName(asset.name);
    setDescription(asset.description);
    setTags(asset.tags.join("，"));
  }, [asset.name, asset.description, asset.tags.join()]);

  const patch = (body: Record<string, unknown>) => action.run(() => call("PATCH", `/api/assets/${asset.id}`, body));
  const dirty = name !== asset.name || description !== asset.description || tags !== asset.tags.join("，");

  if (asset.deletedAt) {
    return (
      <>
        <h2>{asset.name}</h2>
        <p className="muted">在回收站里。恢复后可以继续用；彻底删除后找不回来（图片文件本身不删）。</p>
        <div className="row">
          <button type="button" className="btn primary" onClick={() => void patch({ deleted: false })}>
            恢复
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => {
              if (window.confirm(`彻底删除资产“${asset.name}”？找不回来。`)) void action.run(() => call("DELETE", `/api/assets/${asset.id}`));
            }}
          >
            彻底删除
          </button>
        </div>
        <ErrorNote error={action.error} />
      </>
    );
  }

  return (
    <>
      <div className="card-head">
        <h2>
          <span className="num">{asset.code}</span> 详情
        </h2>
        <label className="pill" style={{ height: 28 }}>
          <span className="sr">类别</span>
          <select value={asset.kind} disabled={!!asset.video} title={asset.video ? "视频资产不能改成别的类别" : undefined} onChange={(e) => void patch({ kind: e.target.value })}>
            {KINDS.filter((k) => k !== "video" || asset.video).map((k) => (
              <option key={k} value={k}>
                {ASSET_KIND_LABEL[k]}
              </option>
            ))}
          </select>
        </label>
      </div>
      {asset.video ? (
        <video className="shot" src={asset.video.url} controls preload="metadata" aria-label={asset.name} />
      ) : (
        asset.images[0] && (
          <a href={asset.images[0]} target="_blank" rel="noreferrer">
            <img className="shot" src={asset.images[0]} alt={asset.name} />
          </a>
        )
      )}
      <div className="field">
        <label htmlFor="en">名字</label>
        <input id="en" className="input" value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="ed">设定</label>
        <textarea id="ed" className="input" style={{ fontSize: 13.5, height: 110 }} value={description} onChange={(e) => setDescription(e.target.value)} />
        {!description.trim() && <span className="meta">没写设定的资产，引用时不起作用。</span>}
      </div>
      <div className="field">
        <label htmlFor="et">标签，用逗号分开</label>
        <input id="et" className="input" value={tags} onChange={(e) => setTags(e.target.value)} />
      </div>
      <div className="row between">
        <label htmlFor="ef" className="muted">
          文件夹
        </label>
        <span className="row" style={{ gap: 6 }}>
          <input id="ef" className="input sm" style={{ width: 150 }} list="asset-folders" placeholder="没归类；用 / 分层" value={folder} onChange={(e) => setFolder(e.target.value)} onBlur={() => folder.trim() !== (asset.folder ?? "") && void patch({ folder })} />
          <datalist id="asset-folders">
            {folders.map((f) => (
              <option key={f} value={f} />
            ))}
          </datalist>
          <button type="button" className={`btn sm${asset.starred ? " primary" : ""}`} aria-pressed={!!asset.starred} onClick={() => void patch({ starred: !asset.starred })}>
            {asset.starred ? "★ 已收藏" : "☆ 收藏"}
          </button>
        </span>
      </div>
      <div className="row between">
        <span className="muted">评级</span>
        <span className="row" style={{ gap: 2 }} role="group" aria-label="评级">
          {[1, 2, 3, 4, 5].map((n) => (
            <button key={n} type="button" className={`btn sm${asset.rating >= n ? " primary" : ""}`} style={{ width: 28, padding: 0 }} aria-pressed={asset.rating >= n} aria-label={`${n} 星`} onClick={() => void patch({ rating: asset.rating === n ? 0 : n })}>
              <span className="num">{n}</span>
            </button>
          ))}
        </span>
      </div>
      <div className="row between">
        <span id="es" className="muted">
          所有项目共用
        </span>
        <Switch on={asset.projectId === null} onChange={(shared) => void patch({ shared, projectId })} labelledBy="es" />
      </div>
      <div className="row between">
        <button type="button" className="btn quiet" onClick={() => void patch({ deleted: true })}>
          放进回收站
        </button>
        <button type="button" className="btn primary" disabled={!dirty || !name.trim() || action.busy} onClick={() => void patch({ name, description, tags: tags.split(/[,，]/) })}>
          保存修改
        </button>
      </div>
      <ErrorNote error={action.error} />
    </>
  );
}
