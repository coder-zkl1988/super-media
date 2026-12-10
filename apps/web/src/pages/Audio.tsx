import { useRef, useState } from "react";
import { Link } from "react-router";
import { SPEECH_MARKS, SPEECH_VOICES, STOCK_PROVIDERS, estimateCost, selectModel, type Footage, type Mode, type ModelRecord, type Project, type StockHit, type StockProvider } from "@super-media/core";
import { call, upload, useAction, useApp, type AppState, type Uploaded } from "../api";
import { AudioSlot, Helper } from "../pickers";
import { Recorder } from "../recorder";
import { ErrorNote, Money, Num, Seg } from "../ui";
import { ResultCard } from "./QuickGenerate";
import { PlaceOnTimeline } from "./VideoGen";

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
        {(tab === "music" || tab === "sfx") && <Music key={tab} kind={tab} state={state} project={project} model={model} />}
        {tab === "clone" && <Clone projectId={project.id} model={model} ffmpeg={state.ffmpeg.available} />}
        {tab === "design" && <Design projectId={project.id} model={model} />}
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
  const box = useRef<HTMLTextAreaElement>(null);
  const [who, setWho] = useState("");
  const action = useAction();
  const builtin = voicesOf(model);
  const tags = !!model?.modes.includes("voice-tags");
  // 在光标的位置插一个停顿或语气标记。
  const insert = (token: string) => {
    const el = box.current;
    const at = el ? el.selectionStart : text.length;
    const end = el ? el.selectionEnd : text.length;
    const next = text.slice(0, at) + token + text.slice(end);
    setText(next);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(at + token.length, at + token.length);
    });
  };
  const marks = (text.match(/\[(停\s*\d+(?:\.\d+)?\s*秒|笑声|叹气|呼吸|咳嗽)\]/g) ?? []).length;
  const mine = state.assets.filter((a) => a.kind === "voice" && a.voice && !a.deletedAt && (a.projectId === null || a.projectId === projectId));
  const chosen = voice || builtin[0] || mine[0]?.id || "";
  // 绑了音色的角色：选一个，就用它的音色。
  const cast = state.assets.filter((a) => a.kind === "character" && a.voiceRef && !a.deletedAt && (a.projectId === null || a.projectId === projectId));
  const estimate = model ? estimateCost(model, text.trim().length / 1000) : null;
  // 按角色选了音色、那个角色设了音调的，配出来再调。
  const character = cast.find((c) => c.id === who && c.voiceRef === chosen);
  const pitch = character?.voicePitch;

  return (
    <section className="card" aria-label="配音">
      <div className="field">
        <label htmlFor="a-text">稿子</label>
        <textarea ref={box} id="a-text" className="input" style={{ height: 140, padding: "10px 12px", fontSize: 14 }} placeholder="零下十二度，也要喝口热的。" value={text} onChange={(e) => setText(e.target.value)} maxLength={4000} />
        <div className="row" role="group" aria-label="插停顿或语气" style={{ gap: 4 }}>
          <span className="meta">点句子里的位置，再点：</span>
          {SPEECH_MARKS.map((m) => (
            <button key={m.id} type="button" className="btn quiet sm" onClick={() => insert(m.token)}>
              {m.label}
            </button>
          ))}
        </div>
        {pitch ? <span className="meta">按“{character!.name}”的设定，配出来再调{pitch > 0 ? "高" : "低"} {Math.abs(pitch)} 个半音（本机用 ffmpeg）。</span> : null}
        {marks > 0 && model && (
          <span className="meta">
            {tags
              ? `${model.name} 标了“认语气标记”：停顿会写成 <break time="…" />，笑声、叹气这类写成 [laughs] 这样的标记发过去。`
              : `${model.name} 没标“认语气标记”：停顿会换成省略号（停多久不一定），笑声、叹气、呼吸、咳嗽念不出来，会去掉。模型认的话，去“设置 · 模型与接口”给它勾上。`}
          </span>
        )}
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
            <select value={cast.find((c) => c.voiceRef === chosen)?.id ?? ""} onChange={(e) => (setVoice(cast.find((c) => c.id === e.target.value)?.voiceRef ?? ""), setWho(e.target.value))}>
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
        <button type="button" className="btn" disabled={!model || !chosen || action.busy} title="用这个音色念一句固定的话，听听是什么声音。会按字数正常计费。" onClick={() => void action.run(() => call("POST", "/api/generate/speech", { projectId, prompt: SAMPLE_LINE, voice: chosen, speed, instructions, pitch }))}>
          试听这个音色
        </button>
        <button
          type="button"
          className="btn primary lg"
          disabled={!model || !text.trim() || !chosen || action.busy}
          onClick={() => void action.run(() => call("POST", "/api/generate/speech", { projectId, prompt: text, voice: chosen, speed, instructions, pitch }))}
        >
          生成配音
        </button>
      </div>
      <ErrorNote error={action.error} />
    </section>
  );
}

function Music({ kind, state, project, model }: { kind: "music" | "sfx"; state: AppState; project: Project; model: ModelRecord | undefined }) {
  const [how, setHow] = useState<"make" | "find">("make");
  return (
    <section className="card" aria-label={kind === "sfx" ? "音效" : "音乐"}>
      <Seg
        label="生成还是找现成的"
        value={how}
        onChange={setHow}
        small
        options={[
          { value: "make", label: "生成" },
          { value: "find", label: "找现成的" },
        ]}
      />
      {how === "make" ? <MakeMusic kind={kind} state={state} project={project} model={model} /> : <FindAudio kind={kind} state={state} project={project} />}
    </section>
  );
}

function MakeMusic({ kind, state, project, model }: { kind: "music" | "sfx"; state: AppState; project: Project; model: ModelRecord | undefined }) {
  const [prompt, setPrompt] = useState("");
  const [seconds, setSeconds] = useState(kind === "sfx" ? 5 : 30);
  const [lyrics, setLyrics] = useState("");
  const [withLyrics, setWithLyrics] = useState(false);
  const [video, setVideo] = useState("");
  const [note, setNote] = useState("");
  const [brief, setBrief] = useState<{ mood: string; model: string } | null>(null);
  const action = useAction();
  const reading = useAction();
  const estimate = model ? estimateCost(model, seconds) : null;
  const hasEyes = state.models.some((m) => m.category === "chat" && m.enabled && m.modes.includes("vision"));
  const videos = state.tasks
    .filter((t) => t.kind === "video" && t.projectId === project.id && t.status === "succeeded")
    .flatMap((t) => (t.outputs[0] ? [{ url: t.outputs[(t.pick ?? 1) - 1]?.url ?? t.outputs[0].url, label: (t.request.video?.said ?? t.request.prompt).slice(0, 24) }] : []))
    .concat(state.exports.filter((e) => e.status === "succeeded" && e.url && state.timelines.some((t) => t.id === e.timelineId && t.projectId === project.id)).map((e) => ({ url: e.url!, label: `导出的成片 · ${e.title}` })))
    .slice(0, 16);
  const lyricsOk = !model || (model.protocol === "custom" && JSON.stringify(model.custom ?? {}).includes("{lyrics}"));
  const seconds_options = kind === "sfx" ? [2, 5, 10, 20] : [15, 30, 60, 120, 180];
  return (
    <>
      {kind === "music" && (
        <details className="sub-panel">
          <summary className="name">按画面生成配乐</summary>
          <span className="meta">选一段视频，取 4 帧给能看图的对话模型，它写一段音乐描述和速度，填到下面，你看过再点生成。</span>
          <div className="row" style={{ gap: 6 }}>
            <label className="pill">
              视频
              <select value={video} onChange={(e) => setVideo(e.target.value)}>
                <option value="">选一段…</option>
                {videos.map((v) => (
                  <option key={v.url} value={v.url}>
                    {v.label}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="btn sm"
              disabled={reading.busy}
              onClick={() => {
                const input = document.createElement("input");
                input.type = "file";
                input.accept = "video/*";
                input.onchange = () => {
                  const file = input.files?.[0];
                  if (file)
                    void reading.run(async () => {
                      const saved = await upload(file);
                      if (saved.kind !== "video") throw new Error("要一段视频。");
                      setVideo(saved.url);
                    });
                };
                input.click();
              }}
            >
              上传一段
            </button>
            <input className="input sm" style={{ flex: 1, minWidth: 160 }} placeholder="还想要什么（可不填）：比如不要鼓" value={note} onChange={(e) => setNote(e.target.value)} />
            <button
              type="button"
              className="btn sm primary"
              disabled={!video || !hasEyes || !state.ffmpeg.available || reading.busy}
              onClick={() =>
                void reading.run(async () => {
                  const got = await call<{ prompt: string; seconds: number; mood: string; model: string }>("POST", "/api/music/from-picture", { src: video, note, projectId: project.id });
                  setPrompt(got.prompt);
                  setSeconds(got.seconds);
                  setBrief({ mood: got.mood, model: got.model });
                })
              }
            >
              {reading.busy ? "在看…" : "看画面写描述"}
            </button>
          </div>
          {!hasEyes && <span className="meta">要一个能看图的对话模型。</span>}
          {brief && <span className="meta">{brief.model} 觉得这段画面：{brief.mood || "（没说）"}。描述和时长已经填到下面了。</span>}
          <ErrorNote error={reading.error} />
        </details>
      )}
      <div className="field">
        <label htmlFor="m-prompt">{kind === "sfx" ? "要什么声音" : "风格、乐器、情绪、速度"}</label>
        <textarea id="m-prompt" className="input" style={{ height: 96, padding: "10px 12px", fontSize: 14 }} placeholder={kind === "sfx" ? "山脊上的风声，偶尔有雪粒打在衣服上" : "晨光感的钢琴独奏，慢，温暖，没有人声"} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
        <Helper text={prompt} purpose="text" onUse={setPrompt} />
      </div>
      {kind === "music" && (
        <>
          <label className="row meta" style={{ gap: 6 }}>
            <input type="checkbox" checked={withLyrics} onChange={(e) => setWithLyrics(e.target.checked)} />
            按歌词生成（带人声唱出来）
          </label>
          {withLyrics && (
            <div className="field">
              <label htmlFor="m-lyrics">歌词</label>
              <textarea id="m-lyrics" className="input" style={{ height: 120, padding: "10px 12px" }} placeholder={"[主歌]\n雪落在山脊上\n你说你等了一夜\n[副歌]\n和你一起看日出"} value={lyrics} onChange={(e) => setLyrics(e.target.value)} maxLength={3000} />
              <span className="meta">
                {lyricsOk
                  ? "歌词通过调用格式里的 {lyrics} 发过去；[主歌]、[副歌] 这类段落标记认不认看模型。"
                  : `${model?.name} 的调用格式里没有 {lyrics}，歌词发不过去。去“设置 · 模型与接口”里把歌词用 {lyrics} 写进它的调用格式。`}
              </span>
            </div>
          )}
        </>
      )}
      <div className="row between">
        <div className="row">
          <label className="pill">
            时长
            <select value={seconds} onChange={(e) => setSeconds(Number(e.target.value))}>
              {[...new Set([...seconds_options, seconds])].sort((a, b) => a - b).map((n) => (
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
        <button
          type="button"
          className="btn primary lg"
          disabled={!model || !prompt.trim() || action.busy || (withLyrics && (!lyrics.trim() || !lyricsOk))}
          onClick={() => void action.run(() => call("POST", "/api/generate/music", { projectId: project.id, prompt, seconds, kind, lyrics: withLyrics ? lyrics : undefined }))}
        >
          生成{kind === "sfx" ? "音效" : "音乐"}
        </button>
      </div>
      <ErrorNote error={action.error} />
    </>
  );
}

/** 找现成的音乐（Jamendo）和音效（Freesound）：自己申请密钥，搜到的下载到本机，记下作者和许可。 */
function FindAudio({ kind, state, project }: { kind: "music" | "sfx"; state: AppState; project: Project }) {
  const [provider, setProvider] = useState<StockProvider>(kind === "music" ? "jamendo" : "freesound");
  const [query, setQuery] = useState("");
  const [key, setKey] = useState("");
  const [hits, setHits] = useState<Array<Omit<StockHit, "file">> | null>(null);
  const action = useAction();
  const info = STOCK_PROVIDERS[provider];
  const hint = state.stock[provider]?.hint;
  const mine = state.footage.filter((f) => f.projectId === project.id && f.kind === "audio");
  return (
    <div className="stack" style={{ gap: 8 }}>
      <div className="row" style={{ gap: 6 }}>
        <Seg label="从哪找" value={provider} onChange={(v) => (setProvider(v), setHits(null))} small options={[{ value: "jamendo", label: "Jamendo（音乐）" }, { value: "freesound", label: "Freesound（音效）" }]} />
        <span className="meta">{hint ? `密钥：${hint}` : "还没填密钥"}</span>
      </div>
      <form
        className="row"
        style={{ gap: 6 }}
        onSubmit={(e) => {
          e.preventDefault();
          void action.run(async () => (await call("PUT", `/api/stock/${provider}/key`, { key }), setKey("")));
        }}
      >
        <input className="input sm" style={{ flex: 1 }} type="password" autoComplete="off" aria-label={`${info.label} 的密钥`} placeholder={hint ? "换一个密钥" : `${info.label} 的密钥（${provider === "jamendo" ? "Client ID" : "API key"}）`} value={key} onChange={(e) => setKey(e.target.value)} />
        <button type="submit" className="btn sm" disabled={!key.trim() || action.busy}>
          存密钥
        </button>
        <a className="meta" href={info.keyUrl} target="_blank" rel="noreferrer">
          去申请
        </a>
      </form>
      <form
        className="row"
        style={{ gap: 6 }}
        onSubmit={(e) => {
          e.preventDefault();
          void action.run(async () => setHits(await call("POST", "/api/stock/search", { provider, query })));
        }}
      >
        <input className="input" style={{ flex: 1 }} aria-label="搜什么" placeholder={provider === "jamendo" ? "比如：piano morning calm" : "比如：wind snow mountain"} value={query} onChange={(e) => setQuery(e.target.value)} />
        <button type="submit" className="btn primary sm" disabled={!query.trim() || !hint || action.busy}>
          搜
        </button>
      </form>
      <span className="meta">两家都按关键词搜，英文词通常搜得更全。每一条有自己的知识共享许可：要署名的，放上时间线后会自动进导出时的清单；标了“不能商用”的别用在商业项目里。</span>
      <ErrorNote error={action.error} />
      {hits?.length === 0 && <p className="muted">没搜到。换个词试试。</p>}
      {hits?.map((h) => {
        const have = mine.find((f) => f.provider === h.provider && f.stockId === h.id);
        return (
          <div key={h.id} className="audio-hit">
            <div className="row between" style={{ gap: 6 }}>
              <span className="name">{h.title || "（没有名字）"}</span>
              <span className="meta">{Math.round(h.seconds)} 秒</span>
            </div>
            <span className="meta">
              {h.author} · {h.license}
              {h.credit ? " · 要署名" : ""}
              {h.commercial === false ? " · 不能商用" : h.commercial === null ? " · 能不能商用看原页面" : ""}
            </span>
            {h.preview && <audio src={h.preview} controls preload="none" style={{ width: "100%", height: 32 }} />}
            <div className="row" style={{ gap: 6 }}>
              {have ? (
                <span className="tag ok">已导入</span>
              ) : (
                <button type="button" className="btn sm" disabled={action.busy} onClick={() => void action.run(() => call("POST", "/api/stock/import", { projectId: project.id, provider: h.provider, id: h.id }))}>
                  导入
                </button>
              )}
              {h.pageUrl && (
                <a className="meta" href={h.pageUrl} target="_blank" rel="noreferrer">
                  原页面
                </a>
              )}
            </div>
          </div>
        );
      })}
      {mine.length > 0 && (
        <div className="stack" style={{ gap: 6 }}>
          <h3 className="sec-title">这个项目导入的音乐和音效</h3>
          {mine.slice(0, 12).map((f: Footage) => (
            <div key={f.id} className="audio-hit">
              <span className="name">{f.title || f.query}</span>
              <span className="meta">
                {f.author}（{STOCK_PROVIDERS[f.provider].label}）· {f.license}
                {f.credit ? " · 要署名" : ""}
              </span>
              <audio src={f.url} controls preload="none" style={{ width: "100%", height: 32 }} />
              <PlaceOnTimeline state={state} project={project} items={[{ src: f.url, name: f.title || "音乐" }]} />
            </div>
          ))}
        </div>
      )}
    </div>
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

function Clone({ projectId, model, ffmpeg }: { projectId: string; model: ModelRecord | undefined; ffmpeg: boolean }) {
  const [sample, setSample] = useState<Uploaded>();
  const [name, setName] = useState("");
  const [consent, setConsent] = useState(false);
  const [denoise, setDenoise] = useState(ffmpeg);
  const action = useAction();
  return (
    <section className="card" aria-label="克隆声音">
      <p className="muted">录 30 秒左右，或者上传一段干净的人声（没有背景音乐）。克隆出来的音色会存成资产，配音时可以选。</p>
      <div className="row" style={{ alignItems: "flex-start", gap: 12 }}>
        <Recorder label="开始录音（最长 60 秒）" onDone={setSample} />
        <AudioSlot label="或者上传" value={sample} onChange={setSample} />
      </div>
      {sample && <audio src={sample.url} controls preload="metadata" style={{ width: "100%" }} aria-label="要克隆的录音" />}
      <label className="row meta" style={{ gap: 6 }}>
        <input type="checkbox" checked={denoise && ffmpeg} disabled={!ffmpeg} onChange={(e) => setDenoise(e.target.checked)} />
        先在本机降噪再发（去低频嗡嗡声、压底噪、拉齐响度{ffmpeg ? "" : "；要先装 ffmpeg"}）
      </label>
      <div className="field">
        <label htmlFor="c-name">给这个声音起个名字</label>
        <input id="c-name" className="input" value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      <label className="row" style={{ flexWrap: "nowrap", alignItems: "flex-start" }}>
        <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} style={{ marginTop: 3, accentColor: "var(--ink)" }} />
        <span>这是我本人的声音，或者我已经拿到了声音主人的授权。</span>
      </label>
      <div className="row between">
        <span className="meta">录音会发给 {model?.name ?? "克隆模型"} 所在的服务。</span>
        <button
          type="button"
          className="btn primary"
          disabled={!model || !sample || !name.trim() || !consent || action.busy}
          onClick={() =>
            void action.run(async () => {
              const clean = denoise && ffmpeg ? (await call<{ url: string }>("POST", "/api/audio-tools/denoise", { src: sample!.url })).url : sample!.url;
              await call("POST", "/api/generate/voice", { projectId, sample: clean, name, consent });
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
