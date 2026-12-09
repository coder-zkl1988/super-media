import type { ReactNode } from "react";
import { STATUS_LABEL, type Task } from "@super-media/core";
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

export function Icon({ name, size = 16 }: { name: "play" | "search" | "check" | "plus"; size?: number }) {
  const paths = {
    play: <path d="M8 5.5v13l11-6.5z" />,
    search: (
      <>
        <circle cx="11" cy="11" r="6" />
        <path d="M20 20l-4.5-4.5" />
      </>
    ),
    check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
    plus: <path d="M12 5v14M5 12h14" />,
  };
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths[name]}
    </svg>
  );
}
