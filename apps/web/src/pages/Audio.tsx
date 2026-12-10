import { useState } from "react";
import { Link } from "react-router";
import { SPEECH_VOICES, estimateCost, selectModel, type Mode, type ModelRecord } from "@super-media/core";
import { call, useAction, useApp, type AppState, type Uploaded } from "../api";
import { AudioSlot, Helper } from "../pickers";
import { ErrorNote, Money, Num, Seg } from "../ui";
import { ResultCard } from "./QuickGenerate";

type Tab = "speech" | "music" | "sfx" | "clone" | "design";

const NEEDS: Record<Tab, { category: "speech" | "music"; mode: Mode }> = {
  speech: { category: "speech", mode: "tts" },
  music: { category: "music", mode: "music" },
  sfx: { category: "music", mode: "sfx" },
  clone: { category: "speech", mode: "voice-clone" },
  design: { category: "speech", mode: "voice-design" },
};

function pickModel(state: AppState, tab: Tab): ModelRecord | undefined {
  const { category, mode } = NEEDS[tab];
  return selectModel(state.models, { category, mode, preference: state.settings.preference[category] }).chosen?.model;
}

/** 这个配音模型能用的音色。 */
export function voicesOf(model: ModelRecord | undefined): string[] {
  if (!model) return [];
  return model.limits.voices?.length ? model.limits.voices : model.protocol === "speech" ? SPEECH_VOICES : [];
}

/** 声音：配音、音乐、音效、克隆声音。 */
export function Audio() {
  const { state, project } = useApp();
  const [tab, setTab] = useState<Tab>("speech");
  if (!state || !project) return <main className="page" aria-busy="true" />;
  const model = pickModel(state, tab);
  const tasks = state.tasks.filter((t) => (t.kind === "speech" || t.kind === "music" || t.kind === "voice") && t.projectId === project.id).slice(0, 10);

  return (
    <main className="page">
      <div className="col main">
        <div className="row between" style={{ alignItems: "flex-end" }}>
          <div className="stack" style={{ gap: 4 }}>
            <span className="kicker">AUDIO</span>
            <h1 className="title-xl">声音</h1>
          </div>
          <Seg
            label="做什么"
            value={tab}
            onChange={setTab}
            options={[
              { value: "speech", label: "配音" },
              { value: "music", label: "音乐" },
              { value: "sfx", label: "音效" },
              { value: "clone", label: "克隆声音" },
              { value: "design", label: "设计音色" },
            ]}
          />
        </div>
        {!model && <Missing tab={tab} />}
        {tab === "speech" && <Speech state={state} projectId={project.id} model={model} />}
        {(tab === "music" || tab === "sfx") && <Music key={tab} kind={tab} projectId={project.id} model={model} />}
        {tab === "clone" && <Clone projectId={project.id} model={model} />}
        {tab === "design" && <Design projectId={project.id} model={model} />}
        <p className="meta">按画面自动配乐、现成的曲库和音效库没有做。</p>
      </div>
      <aside className="col side" style={{ flex: "1 1 320px" }}>
        <section className="card">
          <h2>做出来的</h2>
          {tasks.length === 0 && <p className="muted">生成的配音和音乐会出现在这里，可以直接试听。</p>}
        </section>
        {tasks.map((task) => (
          <VoiceResult key={task.id} taskId={task.id} state={state} projectId={project.id} />
        ))}
      </aside>
    </main>
  );
}

function Missing({ tab }: { tab: Tab }) {
  const text = {
    speech: "还没有能配音的模型。接一个文字转语音的模型（名字里通常带 tts），类别会自动认成配音。",
    music: "还没有能生成音乐的模型。音乐没有通用的接口格式：接好模型后，把它的类别设成音乐、勾上“生成音乐”，并写好它的接口格式。",
    sfx: "还没有能生成音效的模型。接好模型后，把它的类别设成音乐、勾上“生成音效”，并写好它的接口格式。",
    clone: "还没有能克隆声音的模型。克隆没有通用的接口格式：给一个配音类的模型勾上“克隆声音”，并写好它的接口格式（返回音色编号）。",
    design: "还没有能设计音色的模型。设计音色没有通用的接口格式：给一个配音类的模型勾上“设计音色”，并写好它的接口格式（描述用 {prompt}，返回音色编号）。",
  }[tab];
  return (
    <div className="notice warn row between">
      <span>{text}</span>
      <Link to="/settings/models" className="btn primary sm">
        去设置
      </Link>
    </div>
  );
}

function Speech({ state, projectId, model }: { state: AppState; projectId: string; model: ModelRecord | undefined }) {
  const [text, setText] = useState("");
  const [voice, setVoice] = useState("");
  const [speed, setSpeed] = useState(1);
  const [instructions, setInstructions] = useState("");
  const action = useAction();
  const builtin = voicesOf(model);
  const mine = state.assets.filter((a) => a.kind === "voice" && a.voice && !a.deletedAt && (a.projectId === null || a.projectId === projectId));
  const chosen = voice || builtin[0] || mine[0]?.id || "";
  // 绑了音色的角色：选一个，就用它的音色。
  const cast = state.assets.filter((a) => a.kind === "character" && a.voiceRef && !a.deletedAt && (a.projectId === null || a.projectId === projectId));
  const estimate = model ? estimateCost(model, text.trim().length / 1000) : null;

  return (
    <section className="card" aria-label="配音">
      <div className="field">
        <label htmlFor="a-text">稿子</label>
        <textarea id="a-text" className="input" style={{ height: 140, padding: "10px 12px", fontSize: 14 }} placeholder="零下十二度，也要喝口热的。" value={text} onChange={(e) => setText(e.target.value)} maxLength={4000} />
        <Helper text={text} purpose="speech" onUse={setText} />
      </div>
      <div className="stack">
        <span className="meta">
          音色{builtin.length ? `：模型自带 ${builtin.length} 个` : ""}
          {mine.length ? `，你自己的 ${mine.length} 个` : ""}
        </span>
        {cast.length > 0 && (
          <label className="pill" style={{ alignSelf: "flex-start" }}>
            按角色选
            <select value={cast.find((c) => c.voiceRef === chosen)?.id ?? ""} onChange={(e) => setVoice(cast.find((c) => c.id === e.target.value)?.voiceRef ?? "")}>
              <option value="">不按角色</option>
              {cast.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className="row" role="group" aria-label="音色">
          {builtin.map((v) => (
            <button key={v} type="button" className={`pill${chosen === v ? " on" : ""}`} aria-pressed={chosen === v} onClick={() => setVoice(v)}>
              {v}
            </button>
          ))}
          {mine.map((a) => (
            <button key={a.id} type="button" className={`pill${chosen === a.id ? " on" : ""}`} aria-pressed={chosen === a.id} onClick={() => setVoice(a.id)}>
              {a.name} · 克隆
            </button>
          ))}
        </div>
        {model && builtin.length === 0 && mine.length === 0 && <span className="muted">不知道这个模型有哪些音色。去“设置 · 模型与接口”里给它填上音色名，或者在下面直接写一个。</span>}
        {model && builtin.length === 0 && <input className="input" aria-label="音色名" placeholder="音色名" value={voice} onChange={(e) => setVoice(e.target.value)} />}
      </div>
      <div className="row">
        <label className="row" style={{ flexWrap: "nowrap", flex: "1 1 220px" }}>
          <span className="meta">语速</span>
          <input type="range" min={0.5} max={2} step={0.1} value={speed} onChange={(e) => setSpeed(Number(e.target.value))} style={{ flex: 1 }} />
          <Num>{speed.toFixed(1)}×</Num>
        </label>
        <input className="input" style={{ flex: "2 1 260px" }} aria-label="语气要求" placeholder="语气要求（可不填，不是每个模型都认），比如：平静，慢一点" value={instructions} onChange={(e) => setInstructions(e.target.value)} />
      </div>
      <div className="row between">
        <span className="muted">
          {model ? (
            <>
              <Num>{text.trim().length}</Num> 个字，会用 <b>{model.name}</b>，预计 <Money value={estimate?.amount ?? null} />
            </>
          ) : (
            "没有能用的配音模型"
          )}
        </span>
        <button type="button" className="btn" disabled={!model || !chosen || action.busy} title="用这个音色念一句固定的话，听听是什么声音。会按字数正常计费。" onClick={() => void action.run(() => call("POST", "/api/generate/speech", { projectId, prompt: SAMPLE_LINE, voice: chosen, speed, instructions }))}>
          试听这个音色
        </button>
        <button
          type="button"
          className="btn primary lg"
          disabled={!model || !text.trim() || !chosen || action.busy}
          onClick={() => void action.run(() => call("POST", "/api/generate/speech", { projectId, prompt: text, voice: chosen, speed, instructions }))}
        >
          生成配音
        </button>
      </div>
      <p className="meta">在句子里插停顿、笑声这类标记，各家模型的写法不一样，现在没有统一处理；想要停顿可以直接用标点和换行。</p>
      <ErrorNote error={action.error} />
    </section>
  );
}

function Music({ kind, projectId, model }: { kind: "music" | "sfx"; projectId: string; model: ModelRecord | undefined }) {
  const [prompt, setPrompt] = useState("");
  const [seconds, setSeconds] = useState(kind === "sfx" ? 5 : 30);
  const action = useAction();
  const estimate = model ? estimateCost(model, seconds) : null;
  return (
    <section className="card" aria-label={kind === "sfx" ? "音效" : "音乐"}>
      <div className="field">
        <label htmlFor="m-prompt">{kind === "sfx" ? "要什么声音" : "风格、乐器、情绪、速度"}</label>
        <textarea id="m-prompt" className="input" style={{ height: 96, padding: "10px 12px", fontSize: 14 }} placeholder={kind === "sfx" ? "山脊上的风声，偶尔有雪粒打在衣服上" : "晨光感的钢琴独奏，慢，温暖，没有人声"} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
        <Helper text={prompt} purpose="text" onUse={setPrompt} />
      </div>
      <div className="row between">
        <div className="row">
          <label className="pill">
            时长
            <select value={seconds} onChange={(e) => setSeconds(Number(e.target.value))}>
              {(kind === "sfx" ? [2, 5, 10, 20] : [15, 30, 60, 120, 180]).map((n) => (
                <option key={n} value={n}>
                  {n} 秒
                </option>
              ))}
            </select>
          </label>
          <span className="muted">
            {model ? (
              <>
                会用 <b>{model.name}</b>，预计 <Money value={estimate?.amount ?? null} />
              </>
            ) : null}
          </span>
        </div>
        <button type="button" className="btn primary lg" disabled={!model || !prompt.trim() || action.busy} onClick={() => void action.run(() => call("POST", "/api/generate/music", { projectId, prompt, seconds, kind }))}>
          生成{kind === "sfx" ? "音效" : "音乐"}
        </button>
      </div>
      <ErrorNote error={action.error} />
    </section>
  );
}

/** 试听用的那句话。短，带一个停顿和一个问句，能听出语气。 */
const SAMPLE_LINE = "你好，这是我的声音。今天想让我念点什么？";

/** 设计音色：不用录音，写一句话描述想要的声音。 */
function Design({ projectId, model }: { projectId: string; model: ModelRecord | undefined }) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const action = useAction();
  return (
    <section className="card" aria-label="设计音色">
      <p className="muted">写一句话描述想要的声音，让模型造一个出来。做好以后在右边存成音色，配音时就能选，也能绑到角色上。</p>
      {model && <div className="notice warn" style={{ fontWeight: 400 }}>这个功能是按你给模型写的调用格式去调的，没有用真的模型验证过。</div>}
      <div className="field">
        <label htmlFor="d-name">给这个声音起个名字</label>
        <input id="d-name" className="input" value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="d-desc">想要什么样的声音</label>
        <textarea id="d-desc" className="input" rows={3} placeholder="四十岁男性，低沉，语速慢，带一点沙哑，像深夜电台的主持人" value={description} onChange={(e) => setDescription(e.target.value)} />
      </div>
      <div className="row between">
        <span className="muted">{model ? <>会用 <b>{model.name}</b></> : "没有标了“设计音色”的配音模型"}</span>
        <button type="button" className="btn primary" disabled={!model || !name.trim() || !description.trim() || action.busy} onClick={() => void action.run(() => call("POST", "/api/generate/voice-design", { projectId, name, description }))}>
          设计这个音色
        </button>
      </div>
      <ErrorNote error={action.error} />
    </section>
  );
}

function Clone({ projectId, model }: { projectId: string; model: ModelRecord | undefined }) {
  const [sample, setSample] = useState<Uploaded>();
  const [name, setName] = useState("");
  const [consent, setConsent] = useState(false);
  const action = useAction();
  return (
    <section className="card" aria-label="克隆声音">
      <p className="muted">上传一段干净的人声（三十秒左右，没有背景音乐）。克隆出来的音色会存成资产，配音时可以选。</p>
      <AudioSlot label="录音" value={sample} onChange={setSample} />
      <div className="field">
        <label htmlFor="c-name">给这个声音起个名字</label>
        <input id="c-name" className="input" value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      <label className="row" style={{ flexWrap: "nowrap", alignItems: "flex-start" }}>
        <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} style={{ marginTop: 3, accentColor: "var(--ink)" }} />
        <span>这是我本人的声音，或者我已经拿到了声音主人的授权。</span>
      </label>
      <div className="row between">
        <span className="meta">录音会发给 {model?.name ?? "克隆模型"} 所在的服务。在浏览器里直接录音和自动降噪还没做。</span>
        <button
          type="button"
          className="btn primary"
          disabled={!model || !sample || !name.trim() || !consent || action.busy}
          onClick={() =>
            void action.run(async () => {
              await call("POST", "/api/generate/voice", { projectId, sample: sample!.url, name, consent });
              setSample(undefined);
              setName("");
              setConsent(false);
            })
          }
        >
          开始克隆
        </button>
      </div>
      <ErrorNote error={action.error} />
    </section>
  );
}

/** 一条结果。克隆成功的那条可以存成音色资产。 */
function VoiceResult({ taskId, state, projectId }: { taskId: string; state: AppState; projectId: string }) {
  const task = state.tasks.find((t) => t.id === taskId)!;
  const action = useAction();
  const saved = state.assets.find((a) => a.kind === "voice" && a.source?.taskId === task.id);
  return (
    <div className="stack">
      <ResultCard task={task} />
      {task.kind === "voice" && task.status === "succeeded" && (
        <div className="row">
          {saved ? (
            <span className="meta">已存为音色 {saved.code}，配音时可以选</span>
          ) : (
            <button type="button" className="btn sm primary" disabled={action.busy} onClick={() => void action.run(() => call("POST", "/api/assets", { projectId, kind: "voice", taskId: task.id, name: task.request.prompt }))}>
              存成音色，配音时用
            </button>
          )}
        </div>
      )}
      <ErrorNote error={action.error} />
    </div>
  );
}
