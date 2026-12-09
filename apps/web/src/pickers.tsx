import { useRef, useState } from "react";
import { upload, useAction, useApp, type Uploaded } from "./api";
import { ErrorNote } from "./ui";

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
