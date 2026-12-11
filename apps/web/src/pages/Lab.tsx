import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { AUTONOMY_LABEL, type CanvasProposal, type ChatItem, type ChatSession, type PlanStep } from "@super-media/core";
import { call, useAction, useApp, type AppState } from "../api";
import { ErrorNote, Icon } from "../ui";
import { ResultCard } from "./QuickGenerate";
import { ModeSwitch } from "../pickers";

const TOOL_LABEL: Record<string, string> = {
  canvas_get_state: "看了一下画布",
  timeline_get_state: "看了一下时间线",
  timeline_apply: "想改时间线，但没有提交成功",
  canvas_apply: "想改画布，但没有提交成功",
  list_models: "看了一下现在接了哪些模型",
  read_skill: "读了一份做法",
  search_assets: "在资产库里找了找",
  look_at_result: "看了生成的图",
  save_asset: "存进了资产库",
};

/** 创作对话：说一句话，助手自己选做法、出图、检查、存资产。 */
export function Lab() {
  const { state, project } = useApp();
  const [picked, setPicked] = useState<string | null>(null);
  const action = useAction();
  // 从技能库点“用它”过来：开一段新对话，替你起个头。地址里的 skill 用完就去掉，刷新不会再开一段。
  const [params, setParams] = useSearchParams();
  const [opener, setOpener] = useState<{ sessionId: string; text: string } | null>(null);
  const started = useRef(false);
  const skill = state?.skills.find((k) => k.id === params.get("skill"));
  useEffect(() => {
    if (!skill || !project || started.current) return;
    started.current = true;
    void action.run(async () => {
      const created = await call<ChatSession>("POST", "/api/chats", { projectId: project.id });
      setOpener({ sessionId: created.id, text: `按“${skill.name}”这个技能来做：` });
      setPicked(created.id);
      setParams({}, { replace: true });
    });
  }, [skill, project]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!state || !project) return <main className="lab" aria-busy="true" />;

  // 画布助手的对话在画布页里看，这里只列普通的创作对话。
  const sessions = state.chats.filter((c) => c.projectId === project.id && !c.canvasId && !c.timelineId);
  const session = sessions.find((c) => c.id === picked) ?? sessions[0] ?? null;
  const assistant = state.models.find((m) => m.id === state.assistantModelId);

  const create = () =>
    action.run(async () => {
      const created = await call<ChatSession>("POST", "/api/chats", { projectId: project.id });
      setPicked(created.id);
    });

  return (
    <main className="lab">
      <aside className="card sessions" aria-label="对话列表">
        <ModeSwitch now="chat" />
        <button type="button" className="btn" onClick={() => void create()} disabled={action.busy}>
          <Icon name="plus" size={14} />
          新对话
        </button>
        <div className="navlist">
          {sessions.map((s) => (
            <button key={s.id} type="button" aria-pressed={s === session} onClick={() => setPicked(s.id)}>
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{s.title}</span>
              {s.running && <span className="dot" aria-label="进行中" />}
            </button>
          ))}
        </div>
        {sessions.length === 0 && <p className="meta">这个项目里还没有对话。</p>}
        <ErrorNote error={action.error} />
        <div style={{ marginTop: "auto" }} className="stack">
          <span className="meta">
            {assistant ? `助手用的是 ${assistant.name}${assistant.modes.includes("vision") ? "，能看图" : "，不能看图"}` : "还没有能用的助手模型"}
          </span>
          <span className="meta">
            放手程度：{AUTONOMY_LABEL[state.settings.autonomy]}
            <Link to="/settings/agents" style={{ marginLeft: 6, display: "inline", padding: 0, textDecoration: "underline" }}>
              改
            </Link>
          </span>
        </div>
      </aside>

      {session ? (
        <Thread key={session.id} session={session} state={state} opener={opener?.sessionId === session.id ? opener.text : undefined} />
      ) : (
        <section className="card thread" style={{ alignItems: "flex-start", justifyContent: "center" }}>
          <h1 className="title-xl">说一句话，让助手去做</h1>
          <p className="muted">它会自己挑做法、出图、检查结果，需要你拍板或者要花钱超过上限时停下来问你。</p>
          {!assistant && (
            <div className="notice warn row between" style={{ alignSelf: "stretch" }}>
              <span>需要一个能调用工具的对话模型。接好后在模型列表里点“测一下”。</span>
              <Link to="/settings/models" className="btn primary sm">
                去接模型
              </Link>
            </div>
          )}
          <button type="button" className="btn primary" onClick={() => void create()} disabled={action.busy}>
            开始一段对话
          </button>
        </section>
      )}
    </main>
  );
}

/**
 * 一段对话：记录、输入框、停止。创作对话页和画布助手共用。
 * selected：发消息时一起带上的画布选中节点；compact：放在窄栏里时用的紧凑样式。
 */
/** 这一轮的参考：首帧、尾帧（从这个项目生成过的图里挑）和主体（资产）。发消息时一起带上。 */
interface Refs {
  first: string;
  last: string;
  assetIds: string[];
}

function RoundRefs({ state, projectId, refs, onChange }: { state: AppState; projectId: string; refs: Refs; onChange: (next: Refs) => void }) {
  const images = state.tasks.filter((t) => t.projectId === projectId && t.kind === "image" && t.status === "succeeded" && t.outputs[0]).slice(0, 20);
  const subjects = state.assets.filter((a) => !a.deletedAt && (a.projectId === null || a.projectId === projectId) && ["character", "scene", "prop"].includes(a.kind));
  const pickImage = (key: "first" | "last", label: string) => (
    <label className="pill">
      {label}
      <select value={refs[key]} onChange={(e) => onChange({ ...refs, [key]: e.target.value })}>
        <option value="">不指定</option>
        {images.map((t) => (
          <option key={t.id} value={t.id}>
            {t.request.prompt.slice(0, 16) || "没写提示词"}
          </option>
        ))}
      </select>
    </label>
  );
  const shown = [refs.first, refs.last].map((id) => state.tasks.find((t) => t.id === id)?.outputs[0]?.url).filter((u): u is string => !!u);
  return (
    <details className="round-refs">
      <summary>
        这一轮的参考
        {refs.first || refs.last || refs.assetIds.length ? `：${[refs.first && "首帧", refs.last && "尾帧", refs.assetIds.length && `${refs.assetIds.length} 个主体`].filter(Boolean).join("、")}` : "（可不选）"}
      </summary>
      <div className="row" style={{ gap: 6 }}>
        {pickImage("first", "首帧")}
        {pickImage("last", "尾帧")}
        {shown.map((url) => (
          <img key={url} src={url} alt="选中的参考图" style={{ height: 32, borderRadius: 4 }} />
        ))}
        <label className="pill">
          主体
          <select value="" onChange={(e) => e.target.value && onChange({ ...refs, assetIds: [...new Set([...refs.assetIds, e.target.value])].slice(0, 6) })}>
            <option value="">加一个</option>
            {subjects.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </label>
        {refs.assetIds.map((id) => (
          <button key={id} type="button" className="pill on" title="点一下去掉" onClick={() => onChange({ ...refs, assetIds: refs.assetIds.filter((x) => x !== id) })}>
            {state.assets.find((a) => a.id === id)?.name ?? "找不到了"} ×
          </button>
        ))}
      </div>
      <span className="meta">选了的会写在你这句话后面，助手生成时照着用：首帧、尾帧拿来做视频，主体的设定和图拿来保持一致。</span>
    </details>
  );
}

export function Thread({ session, state, selected, compact, hint, opener }: { session: ChatSession; state: AppState; selected?: string[]; compact?: boolean; hint?: string; opener?: string }) {
  // opener：从技能库点“用它”过来时替你起的头，后面接着写要做什么。
  const [text, setText] = useState(opener ?? "");
  const [refs, setRefs] = useState<Refs>({ first: "", last: "", assetIds: [] });
  const action = useAction();
  const end = useRef<HTMLDivElement>(null);
  const count = session.items.length;
  // 计划每次都是整份重传，只显示最新的一份，不然同一张卡会出现好几次。
  const latestPlan = session.items.findLast((i) => i.role === "tool" && i.name === "update_plan")?.id;

  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [count, session.running]);

  const send = () =>
    action.run(async () => {
      const said = text;
      setText("");
      try {
        await call("POST", `/api/chats/${session.id}/messages`, { text: said, selected, refs: compact ? undefined : refs });
        if (!compact) setRefs({ first: "", last: "", assetIds: [] });
      } catch (error) {
        setText(said); // 没发出去就把字还给用户
        throw error;
      }
    });
  const remove = () => {
    if (window.confirm(`删除对话“${session.title}”？这段对话里生成的图和资产不会删。`)) void action.run(() => call("DELETE", `/api/chats/${session.id}`));
  };

  return (
    <section className={compact ? "thread compact" : "card thread"} aria-label="对话">
      {!compact && (
        <div className="card-head">
          <h1 className="sec-title">{session.title}</h1>
          <button type="button" className="btn quiet sm" onClick={remove}>
            删除对话
          </button>
        </div>
      )}
      <div className="items" aria-live="polite">
        {session.items.length === 0 && <p className="muted">{hint ?? "比如：给露营炉做一张主视觉，雪地，暖色边缘光，方图。"}</p>}
        {session.items.map((item) => (
          <Item key={item.id} item={item} state={state} latestPlan={item.id === latestPlan} session={session} />
        ))}
        {session.running && (
          <div className="step">
            <span className="dot" aria-hidden="true" />
            助手正在干活
          </div>
        )}
        <div ref={end} />
      </div>
      <ErrorNote error={action.error} />
      {!compact && <RoundRefs state={state} projectId={session.projectId} refs={refs} onChange={setRefs} />}
      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim() && !session.running) void send();
        }}
      >
        <label htmlFor="say" className="sr">
          对助手说
        </label>
        <input id="say" placeholder={session.running ? "等它做完，或者点停止" : "接着说"} value={text} onChange={(e) => setText(e.target.value)} autoComplete="off" />
        {session.running ? (
          <button type="button" className="btn" onClick={() => void action.run(() => call("POST", `/api/chats/${session.id}/stop`))}>
            停止
          </button>
        ) : (
          <button type="submit" className="btn primary" disabled={!text.trim() || action.busy}>
            发送
          </button>
        )}
      </form>
    </section>
  );
}

function Item({ item, state, latestPlan, session }: { item: ChatItem; state: AppState; latestPlan: boolean; session: ChatSession }) {
  if (item.role === "user") return <div className="bubble me">{item.text}</div>;
  if (item.role === "assistant") return item.text ? <div className="bubble ai">{item.text}</div> : null;
  if (item.role === "look") return null; // 已经由“看了生成的图”那一步表示
  if (item.role === "made") {
    const task = state.tasks.find((t) => t.id === item.taskId);
    return (
      <>
        <div className="bubble me">{item.text}</div>
        {task && (
          <div className="inline-task">
            <ResultCard task={task} />
          </div>
        )}
      </>
    );
  }
  if (item.role === "error") return <ErrorNote error={{ message: item.text, raw: item.raw }} />;

  if (item.name === "update_plan") return latestPlan ? <Plan steps={item.plan ?? []} /> : null;
  if (item.proposal) return <Proposal item={item} proposal={item.proposal} session={session} state={state} />;
  if (item.name === "generate_image") {
    const task = state.tasks.find((t) => t.id === item.taskId);
    return task ? (
      <div className="inline-task">
        <ResultCard task={task} />
      </div>
    ) : (
      <div className="step">发起了一次生成：{item.result}</div>
    );
  }
  const asset = item.assetId ? state.assets.find((a) => a.id === item.assetId) : null;
  const skill = item.name === "read_skill" ? state.skills.find((s) => s.id === item.args.id) : null;
  return (
    <details className="step" style={{ display: "block" }}>
      <summary>
        {TOOL_LABEL[item.name] ?? `调用了 ${item.name}`}
        {skill && `：${skill.name}`}
        {asset && `：${asset.name}（${asset.code}）`}
      </summary>
      <pre className="raw" style={{ marginTop: 6 }}>{item.result}</pre>
    </details>
  );
}

function Plan({ steps }: { steps: PlanStep[] }) {
  if (steps.length === 0) return null;
  return (
    <div className="plan">
      <span style={{ fontSize: 12, fontWeight: 500 }}>计划</span>
      {steps.map((step) => (
        <div key={step.title} className="row" style={{ gap: 8, flexWrap: "nowrap" }}>
          {step.status === "completed" ? <Icon name="check" size={14} /> : <span className={`dot${step.status === "pending" ? " warn" : ""}`} style={step.status === "pending" ? { background: "#c8ccc8" } : undefined} aria-hidden="true" />}
          <span className={step.status === "completed" ? "done" : ""}>{step.title}</span>
          {step.status === "in_progress" && <span className="tag ink">正在做</span>}
        </div>
      ))}
    </div>
  );
}

const PROPOSAL_STATE: Record<CanvasProposal["status"], string> = { pending: "等你决定", applied: "已执行", rejected: "没有采纳", failed: "没有执行" };

/** 助手打算对画布做的改动。没点“照这样做”之前画布不会变。 */
function Proposal({ item, proposal, session, state }: { item: Extract<ChatItem, { role: "tool" }>; proposal: CanvasProposal; session: ChatSession; state: AppState }) {
  const action = useAction();
  const decide = (accept: boolean) => action.run(() => call("POST", `/api/chats/${session.id}/proposals/${item.id}`, { accept }));
  const tasks = (proposal.taskIds ?? []).flatMap((id) => state.tasks.find((t) => t.id === id) ?? []);
  return (
    <div className="plan" style={{ alignSelf: "stretch" }}>
      <div className="row between">
        <span style={{ fontSize: 12, fontWeight: 500 }}>{proposal.status === "pending" ? `打算这样改${proposal.target === "timeline" ? "时间线" : "画布"}` : `对${proposal.target === "timeline" ? "时间线" : "画布"}的改动`}</span>
        <span className={`tag${proposal.status === "applied" ? " ok" : proposal.status === "pending" ? " ink" : ""}`}>{PROPOSAL_STATE[proposal.status]}</span>
      </div>
      {proposal.external && <span className="tag warn" style={{ alignSelf: "flex-start" }}>这是“{proposal.external}”从外面提的，不是内置助手</span>}
      {proposal.summary && <span>{proposal.summary}</span>}
      <ol style={{ margin: 0, paddingLeft: 18, color: "var(--text-body)" }}>
        {proposal.lines.map((line, i) => (
          <li key={i}>{line}</li>
        ))}
      </ol>
      {proposal.run.length > 0 && <span className="meta">改完后会接着生成 {proposal.run.length} 个图片节点，会花钱；超过上限时仍然会先问你。</span>}
      {proposal.target === "timeline" && proposal.status === "applied" && <span className="meta">改之前自动留了一个版本，在“版本”里可以恢复。</span>}
      {proposal.status === "pending" && (
        <div className="row">
          <button type="button" className="btn primary sm" disabled={action.busy || session.running} onClick={() => void decide(true)}>
            照这样做
          </button>
          <button type="button" className="btn sm" disabled={action.busy || session.running} onClick={() => void decide(false)}>
            先不用
          </button>
          <span className="meta">想改计划就直接在下面说。</span>
        </div>
      )}
      {proposal.status === "failed" && <span className="meta">{item.result}</span>}
      {tasks.map((task) => (
        <ResultCard key={task.id} task={task} />
      ))}
      <ErrorNote error={action.error} />
    </div>
  );
}
