import { useMemo, useState } from "react";
import { Link } from "react-router";
import { estimateCost, gate, selectModel, type ModelRecord, type Task } from "@super-media/core";
import { call, useAction, useApp, type AppState } from "../api";
import { ErrorNote, Money, Num, Seg, StatusTag, Switch } from "../ui";

const RATIOS = ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"];
const STYLES = ["", "胶片写实", "干净商业", "电影感", "手绘插画", "水墨"];

type Kind = "image" | "video" | "speech" | "music";

export function QuickGenerate() {
  const { state } = useApp();
  if (!state) return <main className="page" aria-busy="true" />;
  return (
    <main className="page">
      <div className="col main">
        <h1 className="title-xl">想做什么，直接说</h1>
        <Composer state={state} />
        <Recent tasks={state.tasks} />
      </div>
      <aside className="col side">
        <ActiveTasks tasks={state.tasks} />
        <Spend state={state} />
        <Helper state={state} />
      </aside>
    </main>
  );
}

function Composer({ state }: { state: AppState }) {
  const [kind, setKind] = useState<Kind>("image");
  const [prompt, setPrompt] = useState("");
  const [ratio, setRatio] = useState("16:9");
  const [count, setCount] = useState(2);
  const [modelId, setModelId] = useState("auto");
  const [style, setStyle] = useState("");
  const [skillId, setSkillId] = useState("");
  const [rewrite, setRewrite] = useState(true);
  const action = useAction();

  const imageModels = state.models.filter((m) => m.category === "image" && m.enabled);
  const hasChat = state.models.some((m) => m.category === "chat" && m.enabled && m.verify.state !== "failed");

  // 和服务端用同一套逻辑预估，用户点之前就知道会用谁、花多少、会不会被拦。
  const plan = useMemo(() => {
    const model: ModelRecord | undefined =
      modelId === "auto"
        ? selectModel(state.models, { category: "image", mode: "text-to-image", preference: state.settings.preference.image }).chosen?.model
        : imageModels.find((m) => m.id === modelId);
    if (!model) return null;
    const estimate = estimateCost(model, count);
    return { model, estimate, verdict: gate(estimate, state.settings, state.spent) };
  }, [state, modelId, count, imageModels]);

  const submit = () =>
    action.run(async () => {
      await call("POST", "/api/generate/image", { prompt, ratio, count, modelId, style, skillId, rewrite });
      setPrompt("");
    });

  return (
    <section className="card" aria-label="快速生成">
      <div className="row between">
        <Seg
          label="生成类型"
          value={kind}
          onChange={setKind}
          options={[
            { value: "image", label: "图片" },
            { value: "video", label: "视频", disabled: true, title: "第 4 阶段做" },
            { value: "speech", label: "配音", disabled: true, title: "第 4 阶段做" },
            { value: "music", label: "音乐", disabled: true, title: "第 4 阶段做" },
          ]}
        />
        <span className="meta">视频、配音、音乐还没做，现在只能出图</span>
      </div>

      <label htmlFor="prompt" className="sr">
        描述你想要的画面
      </label>
      <textarea
        id="prompt"
        className="input"
        placeholder="比如：雪山顶的柴犬，清晨逆光，电影感"
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && prompt.trim() && plan && !action.busy) void submit();
        }}
      />

      <div className="row">
        <Pick label="比例" value={ratio} onChange={setRatio} options={RATIOS.map((r) => [r, r])} />
        <Pick label="数量" value={String(count)} onChange={(v) => setCount(Number(v))} options={[1, 2, 3, 4, 6, 8].map((n) => [String(n), `${n} 张`])} />
        <Pick label="模型" value={modelId} onChange={setModelId} options={[["auto", "自动"], ...imageModels.map((m): [string, string] => [m.id, m.name])]} />
        <Pick label="风格" value={style} onChange={setStyle} options={STYLES.map((s) => [s, s || "不指定"])} />
        <Pick label="做法" value={skillId} onChange={setSkillId} options={[["", "自由发挥"], ...state.skills.map((s): [string, string] => [s.id, s.name])]} />
        <span className="pill" style={{ paddingRight: 4 }}>
          <span id="rewrite-label">帮我把提示词写细</span>
          <Switch on={rewrite && hasChat} onChange={setRewrite} labelledBy="rewrite-label" />
        </span>
      </div>

      {rewrite && !hasChat && <p className="meta">没有接可用的对话模型，会按你的原话直接生成。接一个对话模型后，提示词会先改写成图片模型吃的写法。</p>}
      {skillId && (!rewrite || !hasChat) && <p className="meta">选了做法但没开改写：做法是通过改写提示词起作用的，这次不会生效。</p>}

      {imageModels.length === 0 ? (
        <div className="notice warn row between">
          <span>还没有接入图片模型，现在生成不了。</span>
          <Link to="/settings/models" className="btn primary sm">
            去接模型
          </Link>
        </div>
      ) : (
        <div className="row between">
          <div className="stack" style={{ gap: 2 }}>
            {plan ? (
              <>
                <span className="muted">
                  会用 <b>{plan.model.name}</b>
                  {plan.estimate.amount === null ? "，花费未知（这个模型没填单价）" : <>，预计 <Num className="price">¥{plan.estimate.amount.toFixed(2)}</Num></>}
                </span>
                {plan.verdict.action === "ask" && <span className="meta" style={{ color: "var(--amber)" }}>{plan.verdict.reason}，提交后会先等你确认</span>}
              </>
            ) : (
              <span className="muted">图片模型都用不了，去设置里看看原因。</span>
            )}
          </div>
          <button type="button" className="btn primary lg" disabled={!prompt.trim() || !plan || action.busy} onClick={() => void submit()}>
            {action.busy ? "提交中" : "立即生成"}
          </button>
        </div>
      )}
      <ErrorNote error={action.error} />
    </section>
  );
}

function Pick({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: Array<[string, string]> }) {
  return (
    <label className="pill">
      {label}
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map(([v, text]) => (
          <option key={v} value={v}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
}

function Recent({ tasks }: { tasks: Task[] }) {
  const shown = tasks.slice(0, 12);
  return (
    <section className="stack" style={{ gap: 8 }}>
      <div className="row between">
        <h2 className="sec-title">刚生成的</h2>
        {tasks.length > 0 && (
          <Link to="/tasks" style={{ fontSize: 13, fontWeight: 600 }}>
            全部任务
          </Link>
        )}
      </div>
      {shown.length === 0 ? (
        <div className="card">
          <p className="muted">还没有生成过。写一句话试试，结果会出现在这里。</p>
        </div>
      ) : (
        <div className="grid results">
          {shown.map((task) => (
            <ResultCard key={task.id} task={task} />
          ))}
        </div>
      )}
    </section>
  );
}

export function ResultCard({ task }: { task: Task }) {
  const action = useAction();
  const post = (verb: string) => action.run(() => call("POST", `/api/tasks/${task.id}/${verb}`));
  const issues = task.outputs.flatMap((o) => o.issues);
  const busy = task.status === "running" || task.status === "queued";

  return (
    <article className="card" style={{ padding: 10, gap: 8 }}>
      {task.outputs.length > 0 ? (
        <div className={`shots${task.outputs.length === 1 ? " one" : ""}`}>
          {task.outputs.map((o) => (
            <a key={o.url} href={o.url} target="_blank" rel="noreferrer">
              <img className="shot" src={o.url} alt={task.request.prompt} loading="lazy" />
            </a>
          ))}
        </div>
      ) : (
        <div className="shot empty">{busy ? (task.step ?? "排队中") : task.status === "awaiting_approval" ? "等你确认后开始" : "没有图片"}</div>
      )}
      {task.status === "running" && (
        <div className="bar busy" aria-hidden="true">
          <div />
        </div>
      )}
      <div className="row between">
        <StatusTag task={task} />
        <span className="meta">
          {task.request.count} 张 · <span className="num" style={{ fontSize: 12.5 }}>{task.request.ratio}</span> · {task.status === "succeeded" ? <Money value={task.cost} /> : <>预计 <Money value={task.estimate.amount} /></>}
        </span>
      </div>
      <p className="prompt-text">{task.request.prompt}</p>
      {task.gateReason && <div className="notice warn">{task.gateReason}</div>}
      {task.error && <ErrorNote error={task.error} />}
      {issues.length > 0 && (
        <div className="notice warn" style={{ fontWeight: 400 }}>
          {issues.map((issue) => (
            <div key={issue}>{issue}</div>
          ))}
        </div>
      )}
      {task.finalPrompt && task.finalPrompt !== task.request.prompt && (
        <details>
          <summary>看发给模型的提示词</summary>
          <p className="muted" style={{ marginTop: 6 }}>{task.finalPrompt}</p>
          {task.rewriteNote && <p className="meta" style={{ marginTop: 4 }}>{task.rewriteNote}</p>}
        </details>
      )}
      {task.finalPrompt === task.request.prompt && task.rewriteNote && <p className="meta">{task.rewriteNote}</p>}
      <div className="row">
        {task.status === "awaiting_approval" && (
          <button type="button" className="btn primary sm" disabled={action.busy} onClick={() => void post("approve")}>
            批准生成
          </button>
        )}
        {(busy || task.status === "awaiting_approval") && (
          <button type="button" className="btn sm" disabled={action.busy} onClick={() => void post("cancel")}>
            取消
          </button>
        )}
        {(task.status === "failed" || task.status === "cancelled") && (
          <button type="button" className="btn sm" disabled={action.busy} onClick={() => void post("retry")}>
            再试一次
          </button>
        )}
      </div>
      <ErrorNote error={action.error} />
    </article>
  );
}

function ActiveTasks({ tasks }: { tasks: Task[] }) {
  const active = tasks.filter((t) => t.status === "running" || t.status === "queued" || t.status === "awaiting_approval");
  return (
    <section className="card">
      <div className="card-head">
        <h2>任务</h2>
        <Link to="/tasks" style={{ fontSize: 12.5, fontWeight: 600 }}>
          <Num>{active.length}</Num> 个进行中
        </Link>
      </div>
      {active.length === 0 ? (
        <p className="meta">现在没有在跑的任务。</p>
      ) : (
        active.slice(0, 4).map((task, i) => (
          <div key={task.id} className="stack" style={{ gap: 4 }}>
            {i > 0 && <div className="hr" />}
            <div className="row between">
              <span className="name" style={{ flex: 1 }}>{task.request.prompt.slice(0, 18)}</span>
              <StatusTag task={task} />
            </div>
            <span className="meta">{task.gateReason ?? task.step ?? "等前面的任务跑完"}</span>
          </div>
        ))
      )}
    </section>
  );
}

function Spend({ state }: { state: AppState }) {
  const { monthlyBudget, singleLimit } = state.settings;
  const pct = monthlyBudget ? Math.min(100, (state.spent / monthlyBudget) * 100) : 0;
  return (
    <section className="card">
      <h2>本月花费</h2>
      <div className="row" style={{ alignItems: "baseline", gap: 6 }}>
        <span className="num" style={{ fontSize: 28.5, lineHeight: 1 }}>¥{state.spent.toFixed(2)}</span>
        <span className="num" style={{ fontSize: 15.5, color: "var(--text-2)" }}>{monthlyBudget === null ? "没设预算" : `/ ¥${monthlyBudget}`}</span>
      </div>
      {monthlyBudget !== null && (
        <div className="bar" aria-hidden="true">
          <div style={{ width: `${pct}%` }} />
        </div>
      )}
      <p className="meta">
        {singleLimit === null ? "单次不设上限。" : `单次超过 ¥${singleLimit} 会先问你。`}只统计填了单价的模型。
        <Link to="/settings/models" style={{ marginLeft: 4 }}>
          改上限
        </Link>
      </p>
    </section>
  );
}

function Helper({ state }: { state: AppState }) {
  const by = (category: string) => state.models.filter((m) => m.category === category && m.enabled);
  const chat = by("chat");
  const image = by("image");
  const line = (ok: boolean, text: string) => (
    <div className="row" style={{ gap: 8 }}>
      <span className={`dot${ok ? "" : " warn"}`} aria-hidden="true" />
      <span className="muted">{text}</span>
    </div>
  );
  return (
    <section className="card">
      <div className="card-head">
        <h2>现在接了什么</h2>
        <Link to="/settings/models" className="btn sm">
          管理
        </Link>
      </div>
      {line(image.length > 0, image.length ? `图片模型 ${image.length} 个` : "没有图片模型")}
      {line(chat.length > 0, chat.length ? `对话模型 ${chat.length} 个，负责把提示词写细` : "没有对话模型，提示词不会改写")}
      {line(false, "视频、配音、音乐：第 4 阶段接入")}
    </section>
  );
}
