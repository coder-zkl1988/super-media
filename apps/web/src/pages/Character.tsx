import { useEffect, useState } from "react";
import { Link } from "react-router";
import { imageTool, imageToolBlocked, selectModel, type Asset, type Task } from "@super-media/core";
import { call, useAction, useApp, type AppState } from "../api";
import { ImageSlot } from "../pickers";
import { ErrorNote, Icon, Media, StatusTag } from "../ui";
import { voicesOf } from "./Audio";

/** 角色造型：把一个角色的长相定下来（主图加多视角设定图），之后生成时拿来保持一致。 */
export function Character() {
  const { state, project } = useApp();
  const [picked, setPicked] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  if (!state || !project) return <main className="lab" aria-busy="true" />;

  const characters = state.assets.filter((a) => a.kind === "character" && !a.deletedAt && (a.projectId === null || a.projectId === project.id));
  const current = characters.find((a) => a.id === picked) ?? characters[0] ?? null;

  return (
    <main className="lab">
      <aside className="card sessions" aria-label="角色列表">
        <button type="button" className="btn" onClick={() => setCreating(true)}>
          <Icon name="plus" size={14} />
          新建角色
        </button>
        <div className="navlist">
          {characters.map((a) => (
            <button key={a.id} type="button" aria-pressed={a === current && !creating} onClick={() => (setPicked(a.id), setCreating(false))}>
              <span className="row" style={{ gap: 8, flexWrap: "nowrap", minWidth: 0 }}>
                {a.images[0] ? <img src={a.images[0]} alt="" style={{ width: 28, height: 28, borderRadius: 6, objectFit: "cover" }} /> : <span style={{ width: 28, height: 28, borderRadius: 6, background: "var(--surface-active)", flexShrink: 0 }} />}
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{a.name}</span>
              </span>
              <span className="num" style={{ fontSize: 12 }}>{a.code}</span>
            </button>
          ))}
        </div>
        {characters.length === 0 && <p className="meta">还没有角色。</p>}
        <p className="meta" style={{ marginTop: "auto" }}>
          角色就是资产库里“角色”这一类的资产，在这里和在资产库里改的是同一份。场景和道具的造型之后也放在这里做。
        </p>
      </aside>

      {creating || !current ? (
        <Create projectId={project.id} onDone={(id) => (setPicked(id), setCreating(false))} canCancel={!!current} onCancel={() => setCreating(false)} />
      ) : (
        <Sheet key={current.id} asset={current} state={state} projectId={project.id} />
      )}
    </main>
  );
}

function Create({ projectId, onDone, canCancel, onCancel }: { projectId: string; onDone: (id: string) => void; canCancel: boolean; onCancel: () => void }) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const action = useAction();
  return (
    <form
      className="card"
      style={{ flex: "999 1 480px" }}
      onSubmit={(e) => {
        e.preventDefault();
        void action.run(async () => onDone((await call<Asset>("POST", "/api/assets", { projectId, kind: "character", name, description })).id));
      }}
    >
      <h1 className="title-xl">新建角色</h1>
      <div className="field">
        <label htmlFor="ch-name">名字</label>
        <input id="ch-name" className="input" value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="ch-desc">长相和造型：写看得见的特征，生成时会原样附给模型</label>
        <textarea id="ch-desc" className="input" style={{ height: 110, padding: "10px 12px" }} placeholder="三十出头的男性，健硕，短发，左眉有一道浅疤，深灰冲锋衣，红色围巾" value={description} onChange={(e) => setDescription(e.target.value)} />
      </div>
      <div className="row">
        <button type="submit" className="btn primary" disabled={!name.trim() || action.busy}>
          建好，去定长相
        </button>
        {canCancel && (
          <button type="button" className="btn quiet" onClick={onCancel}>
            取消
          </button>
        )}
      </div>
      <ErrorNote error={action.error} />
    </form>
  );
}

function Sheet({ asset, state, projectId }: { asset: Asset; state: AppState; projectId: string }) {
  const [description, setDescription] = useState(asset.description);
  useEffect(() => setDescription(asset.description), [asset.description]);
  const action = useAction();
  const patch = (body: Record<string, unknown>) => action.run(() => call("PATCH", `/api/assets/${asset.id}`, body));
  const main = asset.images[0];
  const sheetTool = imageTool("sheet")!;
  const sheetBlocked = imageToolBlocked(sheetTool, state.models);
  const canSendImages = state.models.some((m) => m.category === "image" && m.enabled && m.modes.includes("image-edit"));

  // 给这个角色出过的图：引用了它的生成，加上拿它的主图做的设定图。
  const looks = state.tasks.filter((t) => t.kind === "image" && (t.request.assetIds?.includes(asset.id) || (main && t.request.edit?.source === main))).slice(0, 8);
  const tts = selectModel(state.models, { category: "speech", mode: "tts", preference: state.settings.preference.speech }).chosen?.model;
  const voices = [...voicesOf(tts).map((v) => ({ value: v, label: v })), ...state.assets.filter((a) => a.kind === "voice" && !a.deletedAt).map((a) => ({ value: a.id, label: `${a.name}（克隆）` }))];

  const portrait = (extra: string) =>
    action.run(() =>
      call("POST", "/api/generate/image", {
        projectId,
        prompt: `${asset.name} 的定妆照。${description.trim()}。${extra}`,
        ratio: "3:4",
        count: 2,
        skillId: state.skills.some((s) => s.id === "portrait") ? "portrait" : "",
        assetIds: [asset.id],
      }),
    );

  return (
    <>
      <section className="card" style={{ flex: "999 1 460px", minWidth: 0 }} aria-label={`角色 ${asset.name}`}>
        <div className="row between">
          <div className="row">
            <h1 className="title-xl">{asset.name}</h1>
            <span className="tag">角色</span>
            <span className="num">{asset.code}</span>
          </div>
          <Link className="btn sm" to="/assets">
            在资产库里看
          </Link>
        </div>

        <div className="field">
          <label htmlFor="ch-d">长相和造型</label>
          <textarea id="ch-d" className="input" style={{ height: 84, padding: "10px 12px" }} value={description} onChange={(e) => setDescription(e.target.value)} onBlur={() => description !== asset.description && void patch({ description })} />
          {!description.trim() && <span className="meta">先写几句看得见的特征，再生成定妆照。</span>}
        </div>

        <div className="row" style={{ alignItems: "flex-start", gap: 14 }}>
          <ImageSlot label="主图（正面）" value={main} onChange={(url) => url && void patch({ image: url })} />
          <ImageSlot label="多视角设定图" value={asset.sheet} onChange={(url) => void patch({ sheet: url ?? "" })} />
          <div className="stack" style={{ flex: "1 1 240px", gap: 8 }}>
            <button type="button" className="btn primary" disabled={!description.trim() || action.busy} onClick={() => void portrait("半身正面，中性表情，平光，干净的浅色背景。")}>
              {main ? "再出两张定妆照" : "按设定出两张定妆照"}
            </button>
            <button
              type="button"
              className="btn"
              disabled={!main || !!sheetBlocked || action.busy}
              title={sheetBlocked ?? undefined}
              onClick={() => void action.run(() => call("POST", "/api/image-tools", { projectId, tool: "sheet", source: main }))}
            >
              从主图生成多视角设定图
            </button>
            {main && (
              <Link className="btn" to={`/canvas/image-tools?src=${encodeURIComponent(main)}`}>
                换表情、换角度、局部修改
              </Link>
            )}
            {!main && <span className="meta">先有一张主图，才能生成设定图。</span>}
            {main && sheetBlocked && <span className="meta">{sheetBlocked}</span>}
          </div>
        </div>
        <ErrorNote error={action.error} />

        <div className={`notice${canSendImages ? "" : " warn"}`} style={{ fontWeight: 400 }}>
          {canSendImages
            ? "在快速生成、画布或视频的“全能参考”里引用这个角色时，主图和设定图会一起发给模型，文字设定也会附上。长相能保持到什么程度取决于模型。"
            : "现在接的图片模型都不能收图，引用这个角色时只会附上文字设定，长相不一定保持得住。接一个支持“图片编辑”的模型并勾上，才会把主图和设定图发过去。"}
        </div>

        <div className="stack">
          <span className="meta">声音：绑定后，给这个角色配音时默认用它</span>
          <div className="row">
            <label className="pill">
              音色
              <select value={asset.voiceRef ?? ""} onChange={(e) => void patch({ voiceRef: e.target.value })}>
                <option value="">没绑定</option>
                {voices.map((v) => (
                  <option key={v.value} value={v.value}>
                    {v.label}
                  </option>
                ))}
              </select>
            </label>
            <Link className="btn sm" to="/story/audio">
              去克隆一个声音
            </Link>
          </div>
        </div>
      </section>

      <aside className="card side-panel" aria-label="出过的图">
        <h2>给这个角色出过的图</h2>
        {looks.length === 0 && <p className="muted">定妆照和设定图会出现在这里。挑满意的设为主图或设定图。</p>}
        {looks.map((task) => (
          <Look key={task.id} task={task} asset={asset} />
        ))}
      </aside>
    </>
  );
}

function Look({ task, asset }: { task: Task; asset: Asset }) {
  const action = useAction();
  const set = (body: Record<string, unknown>) => action.run(() => call("PATCH", `/api/assets/${asset.id}`, body));
  return (
    <article className="stack" style={{ gap: 8 }}>
      <div className="row between">
        <StatusTag task={task} />
        <span className="meta">{task.request.edit?.tool === "sheet" ? "多视角设定图" : "定妆照"}</span>
      </div>
      {task.outputs.length === 0 && <div className="shot empty slim">{task.step ?? (task.status === "failed" ? task.error?.message : "排队中")}</div>}
      {task.outputs.map((o) => (
        <div key={o.url} className="stack">
          <Media output={o} alt={asset.name} />
          <div className="row">
            {asset.images[0] === o.url ? (
              <span className="tag ink">主图</span>
            ) : (
              <button type="button" className="btn sm" disabled={action.busy} onClick={() => void set({ image: o.url })}>
                设为主图
              </button>
            )}
            {asset.sheet === o.url ? (
              <span className="tag ink">设定图</span>
            ) : (
              <button type="button" className="btn sm" disabled={action.busy} onClick={() => void set({ sheet: o.url })}>
                设为设定图
              </button>
            )}
          </div>
        </div>
      ))}
      {task.notes?.map((note) => (
        <span key={note} className="meta">
          {note}
        </span>
      ))}
      <ErrorNote error={action.error} />
    </article>
  );
}
