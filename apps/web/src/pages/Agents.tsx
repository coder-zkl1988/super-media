import { useState } from "react";
import { Link } from "react-router";
import { AUTONOMY_LABEL, type Autonomy, type Skill } from "@super-media/core";
import { call, useAction, useApp } from "../api";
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
      </div>
    </main>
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
