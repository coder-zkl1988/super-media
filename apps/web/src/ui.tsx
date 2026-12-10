import type { ReactNode } from "react";
import { STICKERS, STICKER_OUTLINE, type StickerName } from "./stickers";
import { STATUS_LABEL, type Task, type TaskOutput } from "@super-media/core";
import type { CallError } from "./api";

export function Num({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <span className={`num ${className}`}>{children}</span>;
}

export function Money({ value }: { value: number | null }) {
  return value === null ? <span className="meta">未知</span> : <Num>¥{value.toFixed(2)}</Num>;
}

export function Seg<T extends string>({ label, value, options, onChange, small }: { label: string; value: T; options: Array<{ value: T; label: string; disabled?: boolean; title?: string }>; onChange: (v: T) => void; small?: boolean }) {
  return (
    <div className={`seg${small ? " sm" : ""}`} role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={o.value === value} disabled={o.disabled} title={o.title} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Switch({ on, onChange, labelledBy }: { on: boolean; onChange: (v: boolean) => void; labelledBy: string }) {
  return (
    <button type="button" className="switch" role="switch" aria-checked={on} aria-labelledby={labelledBy} onClick={() => onChange(!on)}>
      <span />
    </button>
  );
}

const STATUS_KIND: Record<Task["status"], string> = {
  awaiting_approval: "warn",
  queued: "",
  running: "",
  succeeded: "ok",
  failed: "bad",
  cancelled: "",
};

export function StatusTag({ task }: { task: Task }) {
  return (
    <span className={`tag ${STATUS_KIND[task.status]}`}>
      {task.status === "failed" && <span className="dot bad" aria-hidden="true" />}
      {STATUS_LABEL[task.status]}
    </span>
  );
}

/** 操作失败时的说明。有模型服务的原始报错就一并给出，方便用户自己判断。 */
export function ErrorNote({ error }: { error: CallError | { message: string; raw?: string } | null }) {
  if (!error) return null;
  return (
    <div className="notice bad" role="alert">
      <div>{error.message}</div>
      {error.raw && (
        <details style={{ marginTop: 6 }}>
          <summary>模型服务返回的原文</summary>
          <pre className="raw" style={{ marginTop: 6 }}>{error.raw}</pre>
        </details>
      )}
    </div>
  );
}

/**
 * 一张贴纸。界面里原来放图标的地方都用它。
 * 它只是装饰：旁边要有字，或者所在的按钮有 aria-label。off 表示“关着”，变灰变淡。
 */
export function Sticker({ name, size = 20, off = false, className = "" }: { name: StickerName; size?: number; off?: boolean; className?: string }) {
  // 内容是构建时生成的固定字符串（apps/web/src/stickers.ts），不含任何用户输入。
  return <svg className={`sticker${off ? " off" : ""}${className ? ` ${className}` : ""}`} width={size} height={size} viewBox="0 0 40 40" aria-hidden="true" dangerouslySetInnerHTML={{ __html: `<defs>${STICKER_OUTLINE}</defs>${STICKERS[name].body}` }} />;
}

/** 空状态：一张大贴纸加一句话，说清楚这里为什么是空的、下一步做什么。 */
export function Empty({ sticker = "empty", children }: { sticker?: StickerName; children: ReactNode }) {
  return (
    <div className="empty-state">
      <Sticker name={sticker} size={64} />
      <p className="muted">{children}</p>
    </div>
  );
}

/** 老名字。新代码直接用 Sticker。 */
export function Icon({ name, size = 16 }: { name: "play" | "search" | "check" | "plus"; size?: number }) {
  return <Sticker name={name} size={Math.round(size * 1.35)} />;
}

/** 一个生成结果：图片、视频或声音，各用各的播放方式。 */
export function Media({ output, alt, className = "shot" }: { output: TaskOutput; alt: string; className?: string }) {
  if (output.kind === "video") return <video className={className} src={output.url} controls preload="metadata" aria-label={alt} />;
  if (output.kind === "audio") return <audio src={output.url} controls preload="metadata" aria-label={alt} style={{ width: "100%" }} />;
  return (
    <a href={output.url} target="_blank" rel="noreferrer">
      <img className={className} src={output.url} alt={alt} loading="lazy" />
    </a>
  );
}

/** 任务量的说法：图片说几张，视频说几个候选和几秒，声音说几秒或几个字。 */
export function taskAmount(task: Task): string {
  const r = task.request;
  if (task.kind === "video") return `${r.count > 1 ? `${r.count} 个候选 · ` : ""}${r.video?.seconds ?? "?"} 秒 · ${r.ratio}`;
  if (task.kind === "speech") return `${r.prompt.length} 个字 · ${r.speech?.voice ?? ""}`;
  if (task.kind === "music") return `${r.music?.kind === "sfx" ? "音效" : "音乐"} · ${r.music?.seconds ?? "?"} 秒`;
  if (task.kind === "voice") return "克隆声音";
  return `${r.count} 张 · ${r.ratio}`;
}
