import { useState } from "react";
import { Link } from "react-router";
import { AUTONOMY_LABEL, imageTool, RECIPE_TOOLS, type Autonomy, type CustomAction, type Recipe, type RecipeStep, type Skill } from "@super-media/core";
import { call, useAction, useApp, type AppState } from "../api";
import { ErrorNote, Seg } from "../ui";

const AUTONOMY_NOTE: Record<Autonomy, string> = {
  ask: "每一次生成都先停下来等你批准。",
  balanced: "多步的事先列计划再动手；花费超过上限时停下来问你，其余直接做。",
  free: "能判断的自己定，只有真正该你决定的事才问。超过花费上限时仍然会问你。",
};

export function Agents() {
  const { state } = useApp();
  const action = useAction();
  if (!state) return <main className="page" aria-busy="true" />;
  const assistant = state.models.find((m) => m.id === state.assistantModelId);
  const autonomy = state.settings.autonomy;

  return (
    <main className="page">
      <div className="col main">
        <div className="stack" style={{ gap: 4 }}>
          <span className="kicker">AGENT</span>
          <h1 className="title-xl">智能体与技能</h1>
        </div>

        <section className="card">
          <h2>谁在帮你干活</h2>
          {assistant ? (
            <div className="stack">
              <div className="row">
                <span className="name">{assistant.name}</span>
                <span className="tag ok">能调用工具</span>
                <span className={`tag${assistant.modes.includes("vision") ? " ok" : " warn"}`}>{assistant.modes.includes("vision") ? "能看图" : "不能看图"}</span>
              </div>
              <p className="muted">
                {assistant.modes.includes("vision")
                  ? "它能看到生成的图，所以会在出图后自己检查一遍再告诉你。"
                  : "它看不到生成的图，只能转述尺寸、比例这类技术检查的结果。想让它检查画面内容，再接一个能看图的对话模型。"}
              </p>
            </div>
          ) : (
            <div className="notice warn row between">
              <span>还没有能用的助手模型。助手需要一个能调用工具的对话模型，接好后点“测一下”。</span>
              <Link to="/settings/models" className="btn primary sm">
                去接模型
              </Link>
            </div>
          )}
          <p className="meta">助手自动用已验证能调工具的对话模型，能看图的优先。让外面的智能体（通过 MCP）连进来放在第 10 阶段做。</p>
        </section>

        <section className="card">
          <h2>放手程度</h2>
          <Seg label="放手程度" value={autonomy} onChange={(value) => void action.run(() => call("PUT", "/api/settings", { autonomy: value }))} options={(Object.keys(AUTONOMY_LABEL) as Autonomy[]).map((value) => ({ value, label: AUTONOMY_LABEL[value] }))} />
          <p className="muted">{AUTONOMY_NOTE[autonomy]}</p>
          <ErrorNote error={action.error} />
        </section>

        <section className="card">
          <div className="card-head">
            <h2>技能库</h2>
            <span className="meta">一份写好的做法，助手照着做</span>
          </div>
          {state.skills.length === 0 && <p className="muted">还没有技能。在程序目录的 skills 文件夹里放 Markdown 文件就能加。</p>}
          {state.skills.map((skill) => (
            <SkillRow key={skill.id} skill={skill} />
          ))}
          <p className="meta">技能目录每次都会告诉助手；全文只有在它决定用某一份时才去读。在快速生成里选“做法”也是用的这些。现在只能通过往 skills 文件夹放文件来加，界面里新建放在后面做。</p>
        </section>
        <Actions state={state} />
        <Recipes state={state} />
      </div>
    </main>
  );
}

/** 自定义动作：自己存的一句“怎么改”，对图片用或者对文字用。 */
function Actions({ state }: { state: AppState }) {
  const [name, setName] = useState("");
  const [target, setTarget] = useState<CustomAction["target"]>("image");
  const [instruction, setInstruction] = useState("");
  const action = useAction();
  const canEdit = state.models.some((m) => m.category === "image" && m.enabled && m.modes.includes("image-edit"));
  return (
    <section className="card">
      <div className="card-head">
        <h2>自定义动作</h2>
        <span className="meta">自己存的一句“怎么改”，点一下就用</span>
      </div>
      <p className="muted">对图片用的动作出现在每张出图结果下面（“对这张图用动作”），把这句话当改图指令发给能改图的模型。对文字用的动作出现在写提示词的地方的“小助手”里，交给对话模型改写。</p>
      {state.actions.length === 0 && <p className="meta">还没有存过动作。</p>}
      {state.actions.map((a) => (
        <div key={a.id} className="row between" style={{ padding: "8px 0", borderTop: "1px solid var(--divider)", alignItems: "flex-start" }}>
          <div className="stack" style={{ gap: 0, flex: "1 1 240px" }}>
            <span className="row" style={{ gap: 6 }}>
              <span className="name">{a.name}</span>
              <span className="tag">{a.target === "image" ? "对图片用" : "对文字用"}</span>
            </span>
            <span className="meta">{a.instruction}</span>
          </div>
          <button type="button" className="btn quiet sm" disabled={action.busy} onClick={() => void action.run(() => call("DELETE", `/api/actions/${a.id}`))}>
            删掉
          </button>
        </div>
      ))}
      <form
        className="stack"
        style={{ gap: 8, paddingTop: 8, borderTop: "1px solid var(--divider)" }}
        onSubmit={(e) => {
          e.preventDefault();
          void action.run(async () => (await call("POST", "/api/actions", { name, target, instruction }), setName(""), setInstruction("")));
        }}
      >
        <div className="row">
          <input className="input" style={{ flex: "1 1 160px" }} aria-label="动作的名字" placeholder="名字，比如：换成冬天" value={name} onChange={(e) => setName(e.target.value)} />
          <Seg label="对什么用" value={target} onChange={setTarget} small options={[{ value: "image", label: "对图片用" }, { value: "text", label: "对文字用" }]} />
        </div>
        <textarea className="input" rows={2} aria-label="要怎么改" placeholder={target === "image" ? "要怎么改这张图，比如：把季节换成冬天，地上有雪，人物穿上厚外套，其他不变" : "要怎么改这段文字，比如：改成第一人称，口语一点，不超过 40 个字"} value={instruction} onChange={(e) => setInstruction(e.target.value)} />
        {target === "image" && !canEdit && <span className="meta">现在没有能改图的模型，对图片用的动作存了也用不了。在“模型与接口”里给一个图片模型勾上“图片编辑”。</span>}
        <button type="submit" className="btn primary sm" style={{ alignSelf: "flex-start" }} disabled={action.busy || !name.trim() || instruction.trim().length < 4}>
          存成动作
        </button>
      </form>
      <ErrorNote error={action.error} />
    </section>
  );
}

/** 做过的流程：一次做成了的生成的整套参数，换一句话再做一遍。 */
function Recipes({ state }: { state: AppState }) {
  const { project } = useApp();
  return (
    <section className="card">
      <div className="card-head">
        <h2>做过的流程</h2>
        <span className="meta">存下来的做法，换一句话再做一遍</span>
      </div>
      <p className="muted">在任何一次做成了的生成结果下面点“存成流程”，就会出现在这里。存的是那一次的整套参数（比例、数量、模型、引用的资产、带的图），再做的时候只换那句话。出图的流程后面还能接几步：对出来的图用一个动作、过一个图片工具（高清、抠图、变化），最后可以做成视频；每一步拿上一步选定的那张接着做，哪一步没成就停在那里。更复杂的做法存在画布里（画布可以导出、导入）。</p>
      {state.recipes.length === 0 && <p className="meta">还没有存过流程。</p>}
      {state.recipes.map((r) => (
        <RecipeRow key={r.id} recipe={r} projectId={project?.id} state={state} />
      ))}
    </section>
  );
}

function stepLabel(step: RecipeStep, state: AppState): string {
  if (step.kind === "action") return `用动作“${state.actions.find((a) => a.id === step.actionId)?.name ?? "（删掉了）"}”`;
  if (step.kind === "tool") return `${imageTool(step.tool)?.label ?? step.tool}${step.prompt ? `：${step.prompt}` : ""}`;
  return `做成 ${step.seconds} 秒视频${step.prompt ? `：${step.prompt}` : ""}`;
}

/** 出图流程后面接的几步：加、删，存到服务端；最后一次跑到第几步。 */
function RecipeSteps({ recipe, state }: { recipe: Recipe; state: AppState }) {
  const steps = recipe.then ?? [];
  const [kind, setKind] = useState<RecipeStep["kind"]>("tool");
  const [pick, setPick] = useState("");
  const [seconds, setSeconds] = useState(5);
  const [note, setNote] = useState("");
  const action = useAction();
  const imageActions = state.actions.filter((a) => a.target === "image");
  const ended = steps.at(-1)?.kind === "video";
  const save = (next: RecipeStep[]) => void action.run(() => call("PATCH", `/api/recipes/${recipe.id}`, { then: next }));
  const add = () => {
    const step: RecipeStep =
      kind === "action" ? { kind, actionId: pick || imageActions[0]?.id || "" } : kind === "tool" ? { kind, tool: pick || RECIPE_TOOLS[0], ...(note.trim() ? { prompt: note.trim() } : {}) } : { kind, seconds, ...(note.trim() ? { prompt: note.trim() } : {}) };
    save([...steps, step]);
    setNote("");
  };
  const run = recipe.lastRun;
  const runTasks = run ? run.taskIds.map((id) => state.tasks.find((t) => t.id === id)) : [];
  return (
    <div className="stack" style={{ gap: 4, paddingLeft: 10, borderLeft: "2px solid var(--divider)" }}>
      <span className="meta">出完图接着做：</span>
      {steps.length === 0 && <span className="meta">还没接别的步骤，只出图。</span>}
      {steps.map((s, i) => (
        <span key={i} className="row" style={{ gap: 6 }}>
          <span className="num meta">{i + 2}.</span>
          <span>{stepLabel(s, state)}</span>
          <button type="button" className="btn quiet sm" disabled={action.busy} onClick={() => save(steps.filter((_, j) => j !== i))}>
            去掉
          </button>
        </span>
      ))}
      {steps.length < 4 && !ended && (
        <div className="row" style={{ gap: 6 }}>
          <select className="input sm" aria-label="接一步什么" value={kind} onChange={(e) => (setKind(e.target.value as RecipeStep["kind"]), setPick(""))}>
            <option value="tool">过一个图片工具</option>
            <option value="action" disabled={!imageActions.length}>
              用一个动作{imageActions.length ? "" : "（还没有对图片用的动作）"}
            </option>
            <option value="video">做成视频（只能是最后一步）</option>
          </select>
          {kind === "tool" && (
            <select className="input sm" aria-label="哪个工具" value={pick || RECIPE_TOOLS[0]} onChange={(e) => setPick(e.target.value)}>
              {RECIPE_TOOLS.map((t) => (
                <option key={t} value={t}>
                  {imageTool(t)?.label ?? t}
                </option>
              ))}
            </select>
          )}
          {kind === "action" && (
            <select className="input sm" aria-label="哪个动作" value={pick || imageActions[0]?.id || ""} onChange={(e) => setPick(e.target.value)}>
              {imageActions.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          )}
          {kind === "video" && (
            <select className="input sm" aria-label="视频几秒" value={seconds} onChange={(e) => setSeconds(Number(e.target.value))}>
              {[3, 5, 8, 10].map((n) => (
                <option key={n} value={n}>
                  {n} 秒
                </option>
              ))}
            </select>
          )}
          {kind !== "action" && <input className="input sm" style={{ flex: "1 1 160px" }} aria-label="这一步的说明" placeholder={kind === "video" ? "画面怎么动（不写就用出图那句）" : "补一句要求（可不写）"} value={note} onChange={(e) => setNote(e.target.value)} />}
          <button type="button" className="btn sm" disabled={action.busy || (kind === "action" && !imageActions.length)} onClick={add}>
            接上这一步
          </button>
        </div>
      )}
      {run && (
        <span className="meta">
          上次跑：{run.status === "running" ? `做到第 ${run.taskIds.length} 步` : run.status === "done" ? "都做完了" : `停了——${run.error ?? "没做成"}`}
          {runTasks.map((t, i) => (t ? ` · ${i + 1}.${{ queued: "排队", running: "在做", succeeded: "成了", failed: "没成", cancelled: "取消", awaiting_approval: "等确认" }[t.status]}` : ""))}
        </span>
      )}
      <ErrorNote error={action.error} />
    </div>
  );
}

function RecipeRow({ recipe, projectId, state }: { recipe: Recipe; projectId?: string; state: AppState }) {
  const [prompt, setPrompt] = useState("");
  const [done, setDone] = useState(false);
  const action = useAction();
  const was = String((recipe.request as { prompt?: unknown }).prompt ?? "");
  return (
    <div className="stack" style={{ gap: 6, padding: "8px 0", borderTop: "1px solid var(--divider)" }}>
      <div className="row between">
        <span className="row" style={{ gap: 6 }}>
          <span className="name">{recipe.name}</span>
          <span className="tag">{{ image: "图片", video: "视频", speech: "配音", music: "音乐" }[recipe.kind]}</span>
        </span>
        <span className="meta">
          {recipe.summary}
          {recipe.modelName ? ` · 当时用的 ${recipe.modelName}` : ""} · 用过 {recipe.uses} 次
        </span>
      </div>
      <div className="row">
        <input className="input sm" style={{ flex: "1 1 260px" }} aria-label="这次换成什么" placeholder={`这次换成什么（不写就用原来那句：${was.slice(0, 30)}）`} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
        <button type="button" className="btn sm" disabled={action.busy} onClick={() => void action.run(async () => (await call("POST", `/api/recipes/${recipe.id}/run`, { projectId, prompt }), setDone(true), setPrompt("")))}>
          再做一遍
        </button>
        <button type="button" className="btn quiet sm" disabled={action.busy} onClick={() => void action.run(() => call("DELETE", `/api/recipes/${recipe.id}`))}>
          删掉
        </button>
      </div>
      {recipe.kind === "image" && <RecipeSteps recipe={recipe} state={state} />}
      {done && <span className="meta">已经开始了，结果在“任务”里看{recipe.then?.length ? "；后面接的几步会一步接一步自己做" : ""}。</span>}
      <ErrorNote error={action.error} />
    </div>
  );
}

function SkillRow({ skill }: { skill: { id: string; name: string; description: string; when: string } }) {
  const [body, setBody] = useState<string | null>(null);
  const action = useAction();
  const toggle = () => {
    if (body !== null) return setBody(null);
    void action.run(async () => setBody((await call<Skill>("GET", `/api/skills/${skill.id}`)).body));
  };
  return (
    <div className="stack" style={{ padding: "8px 0", borderTop: "1px solid var(--divider)" }}>
      <div className="row between">
        <div className="stack" style={{ gap: 0 }}>
          <span className="name">{skill.name}</span>
          <span className="meta">
            {skill.description}
            {skill.when ? `。适合：${skill.when}` : ""}
          </span>
        </div>
        <button type="button" className="btn sm" aria-expanded={body !== null} onClick={toggle}>
          {body !== null ? "收起" : "看全文"}
        </button>
      </div>
      {body !== null && <pre className="raw">{body}</pre>}
      <ErrorNote error={action.error} />
    </div>
  );
}
