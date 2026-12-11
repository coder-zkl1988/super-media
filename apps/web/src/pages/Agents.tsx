import { useState } from "react";
import { Link } from "react-router";
import { AUTONOMY_LABEL, DEFAULT_AGENT, PROMPT_STEPS, SKILL_CATEGORIES, type PromptStepId, imageTool, RECIPE_TOOLS, type AgentPermissions, type Autonomy, type CustomAction, type Recipe, type RecipeStep, type Skill } from "@super-media/core";
import { call, useAction, useApp, type AppState } from "../api";
import { ErrorNote, Seg, Switch } from "../ui";

type SkillInfo = AppState["skills"][number];

const PERMISSIONS: Array<{ key: keyof AgentPermissions; label: string; note: string }> = [
  { key: "canvas", label: "可以改画布和分镜", note: "关掉后，助手和外面连进来的智能体只能读画布、出主意，不能提交改动。" },
  { key: "timeline", label: "可以改时间线", note: "关掉后，剪辑助手只能读时间线、出主意；“按审片意见改”也用不了。" },
  { key: "askBeforeSpend", label: "花钱之前先问我", note: "助手发起的每一次生成都先停在“等你确认”，不管花多少。" },
  { key: "notify", label: "做完响一声提醒我", note: "助手做完一轮时响一声；浏览器允许的话再弹个通知。只在这个页面开着时有效。" },
];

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
          <p className="meta">
            助手自动用已验证能调工具的对话模型，能看图的优先；在“模型与接口”的“每种活儿默认用谁”里可以定死一个。Claude Code、Cursor 这类外面的智能体通过 MCP 连进来，在<Link to="/settings/plugins">扩展与存储</Link>里打开。
          </p>
        </section>

        <section className="card">
          <h2>放手程度</h2>
          <Seg label="放手程度" value={autonomy} onChange={(value) => void action.run(() => call("PUT", "/api/settings", { autonomy: value }))} options={(Object.keys(AUTONOMY_LABEL) as Autonomy[]).map((value) => ({ value, label: AUTONOMY_LABEL[value] }))} />
          <p className="muted">{AUTONOMY_NOTE[autonomy]}</p>
          <div className="hr" />
          {PERMISSIONS.map(({ key, label, note }) => {
            const on = (state.settings.agent ?? DEFAULT_AGENT)[key];
            return (
              <div key={key} className="row between" style={{ alignItems: "flex-start" }}>
                <div className="stack" style={{ gap: 0, flex: "1 1 240px" }}>
                  <span id={`perm-${key}`} style={{ fontWeight: 500 }}>
                    {label}
                  </span>
                  <span className="meta">{note}</span>
                </div>
                <Switch
                  on={on}
                  labelledBy={`perm-${key}`}
                  onChange={(value) =>
                    void action.run(async () => {
                      // 打开提醒时顺便问浏览器要通知权限；不给也照样响。
                      if (key === "notify" && value && typeof Notification !== "undefined" && Notification.permission === "default") await Notification.requestPermission().catch(() => undefined);
                      await call("PUT", "/api/settings", { agent: { [key]: value } });
                    })
                  }
                />
              </div>
            );
          })}
          <ErrorNote error={action.error} />
        </section>

        <SkillLibrary skills={state.skills} />
        <Actions state={state} />
        <StepPrompts state={state} />
        <Recipes state={state} />
      </div>
    </main>
  );
}

/**
 * 流程里的小助手：剧本流程里每一步交给模型的那段说明。改一次存一版，可以换回任何一版或默认的。
 * 改不了的是程序靠它检查结果的那几句，界面上写明了是哪几句。
 */
function StepPrompts({ state }: { state: AppState }) {
  const [open, setOpen] = useState<PromptStepId | null>(null);
  return (
    <section className="card">
      <div className="card-head">
        <h2>流程里的小助手</h2>
        <span className="meta">各管一件事，可以单独改提示词</span>
      </div>
      {PROMPT_STEPS.map((step) => {
        const own = state.settings.prompts?.[step.id];
        const use = own?.use ?? -1;
        return (
          <div key={step.id} className="stack" style={{ gap: 6, padding: "8px 0", borderTop: "1px solid var(--divider)" }}>
            <div className="row between">
              <div className="stack" style={{ gap: 0, flex: "1 1 220px" }}>
                <span className="row" style={{ gap: 6 }}>
                  <span className="name">{step.label}</span>
                  <span className="tag">{use < 0 ? "默认" : `v${use + 1}`}</span>
                </span>
                <span className="meta">{step.what}</span>
              </div>
              <button type="button" className="btn sm" aria-expanded={open === step.id} onClick={() => setOpen(open === step.id ? null : step.id)}>
                {open === step.id ? "收起" : "改提示词"}
              </button>
            </div>
            {open === step.id && <StepEditor step={step} own={own} />}
          </div>
        );
      })}
      <p className="meta">原来设计里“认角色、认场景、认道具”是三步；程序里是一次一起认（一次调用，名字不会对不上），所以这里是“认对象”一步。</p>
    </section>
  );
}

function StepEditor({ step, own }: { step: (typeof PROMPT_STEPS)[number]; own?: { versions: Array<{ text: string; at: string }>; use: number } }) {
  const use = own?.use ?? -1;
  const current = use >= 0 ? (own?.versions[use]?.text ?? step.rules) : step.rules;
  const [draft, setDraft] = useState(current);
  const [sample, setSample] = useState("");
  const [tried, setTried] = useState<{ reply: string; result: string; ok: boolean } | null>(null);
  const action = useAction();
  const trying = useAction();
  const versions = own?.versions ?? [];
  return (
    <div className="stack" style={{ gap: 8, paddingLeft: 10, borderLeft: "2px solid var(--divider)" }}>
      <div className="row" style={{ gap: 4 }} role="group" aria-label={`${step.label}用哪一版`}>
        <button type="button" className={`pill${use < 0 ? " on" : ""}`} aria-pressed={use < 0} onClick={() => (setDraft(step.rules), void action.run(() => call("POST", `/api/prompt-steps/${step.id}/use`, { use: -1 })))}>
          默认
        </button>
        {versions.map((v, i) => (
          <button key={v.at} type="button" className={`pill${use === i ? " on" : ""}`} aria-pressed={use === i} title={`存于 ${new Date(v.at).toLocaleString("zh-CN", { hour12: false })}`} onClick={() => (setDraft(v.text), void action.run(() => call("POST", `/api/prompt-steps/${step.id}/use`, { use: i })))}>
            v{i + 1}
          </button>
        ))}
      </div>
      <textarea className="input" rows={8} aria-label={`${step.label}的说明`} value={draft} onChange={(e) => setDraft(e.target.value)} />
      <span className="meta">改不了的部分：{step.fixed}。这些程序会自动接在后面，用来检查模型回的结果。</span>
      <div className="row">
        <button type="button" className="btn primary sm" disabled={action.busy || draft.trim() === current.trim() || draft.trim().length < 10} onClick={() => void action.run(() => call("POST", `/api/prompt-steps/${step.id}/versions`, { text: draft }))}>
          存成新的一版并用它
        </button>
        <button type="button" className="btn quiet sm" disabled={draft === step.rules} onClick={() => setDraft(step.rules)}>
          填回默认的
        </button>
      </div>
      <ErrorNote error={action.error} />
      <span className="name">拿一段剧本试试</span>
      <textarea className="input" rows={4} aria-label="试用的剧本" placeholder="贴一小段剧本，用上面框里的说明跑一次（会花一次对话模型的钱，不改任何剧本）" value={sample} onChange={(e) => setSample(e.target.value)} />
      <button type="button" className="btn sm" style={{ alignSelf: "flex-start" }} disabled={trying.busy || sample.trim().length < 10} onClick={() => void trying.run(async () => setTried(await call("POST", `/api/prompt-steps/${step.id}/try`, { text: draft, sample })))}>
        {trying.busy ? "正在试…" : "试一下"}
      </button>
      <ErrorNote error={trying.error} />
      {tried && (
        <div className="stack" style={{ gap: 4 }}>
          <span className={tried.ok ? "meta" : "meta warn-text"}>{tried.ok ? "程序检查通过，结果是：" : tried.result}</span>
          {tried.ok && <pre className="raw">{tried.result}</pre>}
          <details>
            <summary className="meta">模型的原话</summary>
            <pre className="raw">{tried.reply}</pre>
          </details>
        </div>
      )}
    </div>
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

/** 技能库：按分类筛，自带的只能看，自己写的能改能删。“用它”是带着这个技能去创作对话里开个头。 */
function SkillLibrary({ skills }: { skills: SkillInfo[] }) {
  const [filter, setFilter] = useState<string>("全部");
  const [writing, setWriting] = useState(false);
  const shown = skills.filter((k) => filter === "全部" || (filter === "我的" ? k.mine : k.category === filter));
  const filters = ["全部", ...SKILL_CATEGORIES.filter((c) => skills.some((k) => k.category === c)), ...(skills.some((k) => k.mine) ? ["我的"] : [])];
  return (
    <section className="card">
      <div className="card-head">
        <h2>技能库</h2>
        <span className="meta">一份写好的做法，智能体照着做</span>
      </div>
      <div className="row" style={{ gap: 6 }} role="group" aria-label="按分类看">
        {filters.map((f) => (
          <button key={f} type="button" className={`pill${filter === f ? " on" : ""}`} aria-pressed={filter === f} onClick={() => setFilter(f)}>
            {f}
          </button>
        ))}
        <button type="button" className="btn sm" style={{ marginLeft: "auto" }} aria-expanded={writing} onClick={() => setWriting(!writing)}>
          写一个技能
        </button>
      </div>
      {writing && <SkillForm onDone={() => setWriting(false)} />}
      {skills.length === 0 && <p className="muted">还没有技能。</p>}
      {skills.length > 0 && shown.length === 0 && <p className="muted">这个分类下没有技能。</p>}
      {shown.map((skill) => (
        <SkillRow key={skill.id} skill={skill} />
      ))}
      <p className="meta">技能目录每次都会告诉助手，全文只有在它决定用某一份时才去读；在快速生成里选“做法”也是用的这些。你做顺手的流程也可以在对话里让智能体总结成技能（直接说“把刚才的做法存成技能”），下次直接用。自己写的存在数据目录的 skills 文件夹里，升级程序不会冲掉。</p>
    </section>
  );
}

/** 写一个技能，或者改自己写的那一个。 */
function SkillForm({ skill, onDone }: { skill?: Skill; onDone: () => void }) {
  const [name, setName] = useState(skill?.name ?? "");
  const [description, setDescription] = useState(skill?.description ?? "");
  const [when, setWhen] = useState(skill?.when ?? "");
  const [category, setCategory] = useState(skill?.category ?? "通用");
  const [body, setBody] = useState(skill?.body ?? "");
  const action = useAction();
  return (
    <form
      className="stack"
      style={{ gap: 8, padding: "10px 0", borderTop: "1px solid var(--divider)" }}
      aria-label={skill ? `改技能“${skill.name}”` : "写一个技能"}
      onSubmit={(e) => {
        e.preventDefault();
        void action.run(async () => {
          await call("POST", "/api/skills", { ...(skill ? { id: skill.id } : {}), name, description, when, category, body });
          onDone();
        });
      }}
    >
      <div className="row">
        <input className="input" style={{ flex: "1 1 140px" }} aria-label="技能的名字" placeholder="名字，比如：悬疑短片" value={name} onChange={(e) => setName(e.target.value)} />
        <select className="input" aria-label="分类" value={category} onChange={(e) => setCategory(e.target.value)}>
          {SKILL_CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      </div>
      <input className="input" aria-label="一句话说它做什么" placeholder="一句话说它做什么，比如：黑色电影风格，3 场戏，反转结尾" value={description} onChange={(e) => setDescription(e.target.value)} />
      <input className="input" aria-label="什么时候用" placeholder="什么时候用（可不写），比如：要拍一条 1 分钟以内的悬疑短片时" value={when} onChange={(e) => setWhen(e.target.value)} />
      <textarea className="input" rows={8} aria-label="具体怎么做" placeholder={"具体怎么做，写成照着就能做的步骤：\n1. 先弄清楚……\n2. ……\n做完检查：……"} value={body} onChange={(e) => setBody(e.target.value)} />
      <ErrorNote error={action.error} />
      <div className="row">
        <button type="submit" className="btn primary sm" disabled={action.busy || !name.trim() || !description.trim() || body.trim().length < 20}>
          {skill ? "存好" : "存进技能库"}
        </button>
        <button type="button" className="btn quiet sm" onClick={onDone}>
          不写了
        </button>
      </div>
    </form>
  );
}

function SkillRow({ skill }: { skill: SkillInfo }) {
  const [full, setFull] = useState<Skill | null>(null);
  const [editing, setEditing] = useState(false);
  const action = useAction();
  const load = () => action.run(async () => setFull(await call<Skill>("GET", `/api/skills/${skill.id}`)));
  return (
    <div className="stack" style={{ padding: "8px 0", borderTop: "1px solid var(--divider)" }}>
      <div className="row between">
        <div className="stack" style={{ gap: 0, flex: "1 1 220px" }}>
          <span className="row" style={{ gap: 6 }}>
            <span className="name">{skill.name}</span>
            <span className="tag">{skill.category}</span>
            {skill.mine && <span className="tag ok">我的</span>}
          </span>
          <span className="meta">
            {skill.description}
            {skill.when ? `。适合：${skill.when}` : ""}
          </span>
        </div>
        <div className="row" style={{ gap: 4 }}>
          <Link className="btn primary sm" to={`/lab?skill=${encodeURIComponent(skill.id)}`}>
            用它
          </Link>
          <button type="button" className="btn sm" aria-expanded={full !== null && !editing} onClick={() => (full && !editing ? setFull(null) : (setEditing(false), void load()))}>
            {full && !editing ? "收起" : "看全文"}
          </button>
          {skill.mine && (
            <>
              <button type="button" className="btn quiet sm" onClick={() => void action.run(async () => (setFull(await call<Skill>("GET", `/api/skills/${skill.id}`)), setEditing(true)))}>
                改
              </button>
              <button type="button" className="btn quiet sm" disabled={action.busy} onClick={() => window.confirm(`删掉技能“${skill.name}”？`) && void action.run(() => call("DELETE", `/api/skills/${skill.id}`))}>
                删掉
              </button>
            </>
          )}
        </div>
      </div>
      {full && !editing && <pre className="raw">{full.body}</pre>}
      {full && editing && <SkillForm skill={full} onDone={() => (setEditing(false), setFull(null))} />}
      <ErrorNote error={action.error} />
    </div>
  );
}
