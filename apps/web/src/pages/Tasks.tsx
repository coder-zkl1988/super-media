import { useState } from "react";
import type { Task } from "@super-media/core";
import { call, useAction, useApp } from "../api";
import { ErrorNote, Money, Num, Seg, StatusTag } from "../ui";

type Filter = "all" | "active" | "waiting" | "done";

const FILTERS: Record<Filter, (t: Task) => boolean> = {
  all: () => true,
  active: (t) => t.status === "running" || t.status === "queued",
  waiting: (t) => t.status === "awaiting_approval",
  done: (t) => t.status === "succeeded" || t.status === "failed" || t.status === "cancelled",
};

export function Tasks() {
  const { state } = useApp();
  const [filter, setFilter] = useState<Filter>("all");
  const [picked, setPicked] = useState<string | null>(null);
  const action = useAction();
  if (!state) return <main className="page" aria-busy="true" />;

  const tasks = state.tasks.filter(FILTERS[filter]);
  const selected = state.tasks.find((t) => t.id === picked) ?? tasks[0];
  const nameOf = (id: string) => state.models.find((m) => m.id === id)?.name ?? id;
  const post = (task: Task, verb: string) => action.run(() => call("POST", `/api/tasks/${task.id}/${verb}`));

  return (
    <main className="page">
      <div className="col main">
        <div className="row between" style={{ alignItems: "flex-end" }}>
          <div className="stack" style={{ gap: 4 }}>
            <span className="kicker">TASKS</span>
            <h1 className="title-xl">所有生成任务</h1>
          </div>
          <Seg
            label="筛选"
            value={filter}
            onChange={setFilter}
            options={[
              { value: "all", label: "全部" },
              { value: "active", label: "进行中" },
              { value: "waiting", label: "等你确认" },
              { value: "done", label: "已结束" },
            ]}
          />
        </div>
        <ErrorNote error={action.error} />
        <section className="card" aria-label="任务列表">
          {tasks.length === 0 ? (
            <p className="muted">{state.tasks.length === 0 ? "还没有任务。去快速生成里出一张图。" : "这个筛选下没有任务。"}</p>
          ) : (
            <div className="table-wrap">
              <div className="table">
                <div className="tr head t-tasks">
                  <span>任务</span>
                  <span>用的模型</span>
                  <span>状态</span>
                  <span>花费</span>
                  <span />
                </div>
                {tasks.map((task) => (
                  <div key={task.id} className={`tr t-tasks${task === selected ? " sel" : ""}`}>
                    <button type="button" className="rowpick" onClick={() => setPicked(task.id)} aria-pressed={task === selected}>
                      <span className="name">{task.request.prompt.slice(0, 40)}</span>
                      <span className="meta">
                        图片 · {task.request.count} 张 · {task.request.ratio} · {new Date(task.createdAt).toLocaleString("zh-CN", { hour12: false })}
                      </span>
                    </button>
                    <span className="muted">{nameOf(task.decision.modelId)}</span>
                    <div className="stack" style={{ gap: 4 }}>
                      <div>
                        <StatusTag task={task} />
                      </div>
                      {task.status === "running" && (
                        <div className="bar busy" aria-hidden="true">
                          <div />
                        </div>
                      )}
                      {(task.step || task.gateReason) && <span className="meta">{task.step ?? task.gateReason}</span>}
                    </div>
                    <span className={task.status === "awaiting_approval" ? "price" : ""}>
                      <Money value={task.status === "succeeded" ? task.cost : task.status === "failed" || task.status === "cancelled" ? 0 : task.estimate.amount} />
                    </span>
                    <div className="row" style={{ justifyContent: "flex-end", gap: 4 }}>
                      {task.status === "awaiting_approval" && (
                        <button type="button" className="btn primary sm" disabled={action.busy} onClick={() => void post(task, "approve")}>
                          批准生成
                        </button>
                      )}
                      {(task.status === "running" || task.status === "queued" || task.status === "awaiting_approval") && (
                        <button type="button" className="btn sm" disabled={action.busy} onClick={() => void post(task, "cancel")}>
                          取消
                        </button>
                      )}
                      {(task.status === "failed" || task.status === "cancelled") && (
                        <button type="button" className="btn sm" disabled={action.busy} onClick={() => void post(task, "retry")}>
                          再试一次
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      </div>

      <aside className="col side" style={{ paddingTop: 58 }}>
        {selected && (
          <section className="card">
            <div className="stack" style={{ gap: 0 }}>
              <h2>为什么用 {nameOf(selected.decision.modelId)}</h2>
              <span className="meta">{selected.request.prompt.slice(0, 24)}</span>
            </div>
            <ul className="muted" style={{ margin: 0, paddingLeft: 18 }}>
              {selected.decision.reasons.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
            {selected.decision.alternatives.length > 0 && (
              <p className="meta">还考虑过：{selected.decision.alternatives.map((a) => `${nameOf(a.modelId)}（${a.score} 分）`).join("、")}</p>
            )}
            {selected.decision.rejected.length > 0 && (
              <p className="meta">没选：{selected.decision.rejected.map((r) => `${nameOf(r.modelId)}，${r.reason}`).join("；")}</p>
            )}
            <div className="hr" />
            <p className="meta">估价依据：{selected.estimate.basis}</p>
            {selected.finalPrompt && (
              <details>
                <summary>发给模型的提示词</summary>
                <p className="muted" style={{ marginTop: 6 }}>{selected.finalPrompt}</p>
                {selected.rewriteNote && <p className="meta" style={{ marginTop: 4 }}>{selected.rewriteNote}</p>}
              </details>
            )}
            {selected.error && <ErrorNote error={selected.error} />}
          </section>
        )}
        <section className="card">
          <h2>本月花了</h2>
          <div className="row" style={{ alignItems: "baseline", gap: 6 }}>
            <span className="num" style={{ fontSize: 28.5, lineHeight: 1 }}>¥{state.spent.toFixed(2)}</span>
            <span className="num" style={{ fontSize: 15.5, color: "var(--text-2)" }}>{state.settings.monthlyBudget === null ? "没设预算" : `/ ¥${state.settings.monthlyBudget}`}</span>
          </div>
          <p className="meta">
            没成功和取消的任务不计花费。共 <Num>{state.tasks.length}</Num> 个任务。
          </p>
        </section>
      </aside>
    </main>
  );
}
