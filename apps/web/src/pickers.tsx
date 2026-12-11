import { useRef, useState } from "react";
import { useNavigate } from "react-router";
import { ASSIST_ASKS, type Asset, type AssistPurpose } from "@super-media/core";
import { call, upload, useAction, useApp, type Uploaded } from "./api";
import { ErrorNote, Seg } from "./ui";

/** 这个项目里能拿来用的图：最近生成的，加上资产里的。 */
export function useProjectImages(): Array<{ url: string; label: string }> {
  const { state, project } = useApp();
  if (!state || !project) return [];
  const fromAssets = state.assets
    .filter((a) => !a.deletedAt && (a.projectId === null || a.projectId === project.id))
    .flatMap((a) => [a.images[0], a.sheet].filter((u): u is string => !!u).map((url, i) => ({ url, label: `${a.name}${i ? " · 设定图" : ""}` })));
  const fromTasks = state.tasks
    .filter((t) => t.projectId === project.id && t.status === "succeeded" && t.kind === "image")
    .flatMap((t) => t.outputs.map((o) => ({ url: o.url, label: t.request.prompt.slice(0, 20) })));
  const seen = new Set<string>();
  return [...fromAssets, ...fromTasks].filter((item) => !seen.has(item.url) && seen.add(item.url)).slice(0, 24);
}

/** 一个放图的位置：可以上传，也可以从项目里已有的图里挑。 */
export function ImageSlot({ label, value, onChange }: { label: string; value: string | undefined; onChange: (url: string | undefined) => void }) {
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const images = useProjectImages();
  const action = useAction();
  const pick = (url: string) => {
    onChange(url);
    setOpen(false);
  };
  return (
    <div className="slot">
      <span className="meta">{label}</span>
      {value ? <img className="slot-img" src={value} alt={label} /> : <div className="slot-img empty">还没选</div>}
      <div className="row" style={{ gap: 4 }}>
        <button type="button" className="btn sm" disabled={action.busy} onClick={() => input.current?.click()}>
          上传
        </button>
        {images.length > 0 && (
          <button type="button" className="btn sm" aria-expanded={open} onClick={() => setOpen(!open)}>
            从项目里挑
          </button>
        )}
        {value && (
          <button type="button" className="btn quiet sm" onClick={() => onChange(undefined)}>
            去掉
          </button>
        )}
      </div>
      <input
        ref={input}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void action.run(async () => pick((await upload(file)).url));
        }}
      />
      {open && (
        <div className="slot-list">
          {images.map((item) => (
            <button key={item.url} type="button" title={item.label} aria-label={`用这张：${item.label}`} onClick={() => pick(item.url)}>
              <img src={item.url} alt="" loading="lazy" />
            </button>
          ))}
        </div>
      )}
      <ErrorNote error={action.error} />
    </div>
  );
}

/** 一组参考图。 */
export function ImageList({ label, values, onChange, max = 9 }: { label: string; values: string[]; onChange: (urls: string[]) => void; max?: number }) {
  return (
    <div className="row" style={{ alignItems: "flex-start" }}>
      {values.map((url, i) => (
        <ImageSlot key={url} label={`${label} ${i + 1}`} value={url} onChange={(next) => onChange(next ? values.map((v, j) => (j === i ? next : v)) : values.filter((_, j) => j !== i))} />
      ))}
      {values.length < max && <ImageSlot key={`add-${values.length}`} label={`${label} ${values.length + 1}`} value={undefined} onChange={(next) => next && !values.includes(next) && onChange([...values, next])} />}
    </div>
  );
}

/** 上传一段声音。 */
export function AudioSlot({ label, value, onChange }: { label: string; value: Uploaded | undefined; onChange: (file: Uploaded | undefined) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const action = useAction();
  return (
    <div className="stack">
      <span className="meta">{label}</span>
      {value && <audio src={value.url} controls preload="metadata" style={{ width: "100%" }} aria-label={label} />}
      <div className="row">
        <button type="button" className="btn sm" disabled={action.busy} onClick={() => input.current?.click()}>
          {value ? "换一段" : "上传声音文件"}
        </button>
        {value && (
          <button type="button" className="btn quiet sm" onClick={() => onChange(undefined)}>
            去掉
          </button>
        )}
      </div>
      <input
        ref={input}
        type="file"
        accept="audio/*"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (!file) return;
          void action.run(async () => {
            const saved = await upload(file);
            if ((saved as Uploaded & { kind?: string }).kind !== "audio") throw new Error("这个文件不是声音。");
            onChange(saved);
          });
        }}
      />
      <ErrorNote error={action.error} />
    </div>
  );
}

/**
 * 小助手：在写提示词的地方帮着改这一段字。选一种改法（自带的几种、自己存的“对文字用”的动作，或者现写一句），
 * 对话模型改好以后先给你看，点“换成这个”才替换；不满意就丢掉。
 */
/** startOpen、onClose：外面自己放了一个开关按钮时用（比如快速生成顶上的“小助手”），收起时告诉外面。 */
export function Helper({ text, purpose, onUse, startOpen, onClose }: { text: string; purpose: AssistPurpose; onUse: (next: string) => void; startOpen?: boolean; onClose?: () => void }) {
  const { state } = useApp();
  const [open, setOpen] = useState(startOpen ?? false);
  const [ask, setAsk] = useState("");
  const [draft, setDraft] = useState<{ text: string; model: string } | null>(null);
  const action = useAction();
  const hasChat = state?.models.some((m) => m.enabled && m.category === "chat");
  const mine = state?.actions.filter((a) => a.target === "text") ?? [];
  const run = (body: Record<string, unknown>) => action.run(async () => setDraft(await call<{ text: string; model: string }>("POST", "/api/assist", { text, purpose, ...body })));
  if (!open)
    return (
      <button type="button" className="btn quiet sm" style={{ alignSelf: "flex-start" }} onClick={() => setOpen(true)}>
        小助手帮着改
      </button>
    );
  const off = !hasChat || !text.trim() || action.busy;
  return (
    <div className="stack" style={{ gap: 6 }}>
      {!hasChat && <div className="notice warn" style={{ fontWeight: 400 }}>小助手需要一个对话模型。去“设置 · 模型与接口”接一个。</div>}
      <div className="row" style={{ gap: 6 }}>
        {ASSIST_ASKS.map((a) => (
          <button key={a.id} type="button" className="pill" disabled={off} onClick={() => void run({ askId: a.id })}>
            {a.label}
          </button>
        ))}
        {mine.map((a) => (
          <button key={a.id} type="button" className="pill" title={a.instruction} disabled={off} onClick={() => void run({ actionId: a.id })}>
            {a.name}
          </button>
        ))}
      </div>
      <div className="row" style={{ gap: 6 }}>
        <input
          className="input sm"
          style={{ flex: "1 1 220px" }}
          aria-label="想怎么改"
          placeholder="或者写一句想怎么改，比如：改成夜景"
          value={ask}
          onChange={(e) => setAsk(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !off && ask.trim()) (e.preventDefault(), void run({ ask }));
          }}
        />
        <button type="button" className="btn sm" disabled={off || !ask.trim()} onClick={() => void run({ ask })}>
          {action.busy ? "在改…" : "改"}
        </button>
        <button type="button" className="btn quiet sm" onClick={() => (setOpen(false), setDraft(null), onClose?.())}>
          收起
        </button>
      </div>
      {!text.trim() && <span className="meta">先在上面写点东西，小助手才有得改。</span>}
      {draft && (
        <div className="stack" style={{ gap: 6, padding: 8, borderRadius: "var(--radius-md)", background: "var(--surface)" }}>
          <span className="meta">{draft.model} 改成了这样（还没替换）：</span>
          <p style={{ margin: 0, whiteSpace: "pre-wrap" }}>{draft.text}</p>
          <div className="row" style={{ gap: 6 }}>
            <button type="button" className="btn primary sm" onClick={() => (onUse(draft.text), setDraft(null))}>
              换成这个
            </button>
            <button type="button" className="btn quiet sm" onClick={() => setDraft(null)}>
              不要
            </button>
          </div>
        </div>
      )}
      <ErrorNote error={action.error} />
    </div>
  );
}

/** 引用了的角色有几套造型的，各给一个下拉选这次穿哪套。不选就是主图那一身。 */
export function LookPicks({ assets, chosen, looks, onChange }: { assets: Asset[]; chosen: string[]; looks: Record<string, string>; onChange: (next: Record<string, string>) => void }) {
  const dressed = assets.filter((a) => chosen.includes(a.id) && a.looks?.length);
  if (!dressed.length) return null;
  return (
    <div className="row" style={{ gap: 6 }}>
      {dressed.map((a) => (
        <label key={a.id} className="pill">
          {a.name}穿
          <select
            value={looks[a.id] ?? ""}
            onChange={(e) => {
              const next = { ...looks };
              if (e.target.value) next[a.id] = e.target.value;
              else delete next[a.id];
              onChange(next);
            }}
          >
            <option value="">主图那一身</option>
            {a.looks!.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
        </label>
      ))}
    </div>
  );
}

/** 快速生成和对话是同一个地方的两种用法（设计稿里“一句话 / 对话”的切换）。 */
export function ModeSwitch({ now }: { now: "one" | "chat" }) {
  const navigate = useNavigate();
  return (
    <Seg
      label="怎么生成"
      value={now}
      small
      onChange={(next) => next !== now && navigate(next === "one" ? "/" : "/lab")}
      options={[
        { value: "one", label: "一句话" },
        { value: "chat", label: "对话" },
      ]}
    />
  );
}
