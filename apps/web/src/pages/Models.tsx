import { useEffect, useState } from "react";
import { CATEGORY_LABEL, CUSTOM_EXAMPLE, MODES_BY_CATEGORY, MODE_LABEL, PROTOCOLS, type Category, type ModelRecord, type Preference, type Settings } from "@super-media/core";
import { call, useAction, useApp, type AppState } from "../api";
import { ErrorNote, Seg, Switch } from "../ui";

const CATEGORY_ORDER: Category[] = ["image", "video", "speech", "music", "chat", "other"];

export function Models() {
  const { state } = useApp();
  if (!state) return <main className="page" aria-busy="true" />;
  return (
    <main className="page">
      <div className="col main">
        <div className="stack" style={{ gap: 4 }}>
          <span className="kicker">MODELS</span>
          <h1 className="title-xl">接上你自己的模型</h1>
          <p className="muted">填接口地址和密钥就能用。密钥只存在这台电脑上，不会发给浏览器，也不会发给我们。</p>
        </div>
        <Providers state={state} />
        <ModelTable state={state} />
      </div>
      <aside className="col side" style={{ flexBasis: 320 }}>
        <Preferences settings={state.settings} models={state.models} />
        <ContextPreview stamp={JSON.stringify(state.models.map((m) => [m.id, m.enabled, m.modes, m.verify.state]))} />
      </aside>
    </main>
  );
}

function Providers({ state }: { state: AppState }) {
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [name, setName] = useState("");
  const add = useAction();
  const act = useAction();

  const submit = () =>
    add.run(async () => {
      await call("POST", "/api/providers", { baseUrl, apiKey, name });
      setBaseUrl("");
      setApiKey("");
      setName("");
    });

  return (
    <section className="card">
      <h2>接口</h2>
      {state.providers.map((p) => (
        <div key={p.id} className="row between" style={{ padding: "6px 0", borderBottom: "1px solid var(--divider)" }}>
          <div className="stack" style={{ gap: 0 }}>
            <span className="name">{p.name}</span>
            <span className="meta">
              {p.baseUrl} · 密钥 {p.keyHint || "没填"} · {state.models.filter((m) => m.providerId === p.id).length} 个模型
            </span>
          </div>
          <div className="row" style={{ gap: 4 }}>
            <button type="button" className="btn sm" disabled={act.busy} onClick={() => void act.run(() => call("POST", `/api/providers/${p.id}/discover`))}>
              重新读模型列表
            </button>
            <button
              type="button"
              className="btn quiet sm"
              disabled={act.busy}
              onClick={() => {
                if (window.confirm(`删除接口“${p.name}”？它下面的模型记录和你填的单价也会一起删掉。`)) void act.run(() => call("DELETE", `/api/providers/${p.id}`));
              }}
            >
              删除
            </button>
          </div>
        </div>
      ))}
      <ErrorNote error={act.error} />
      <form
        className="stack"
        style={{ gap: 10 }}
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="row" style={{ alignItems: "flex-end" }}>
          <div className="field" style={{ flex: "2 1 260px" }}>
            <label htmlFor="base">接口地址，一般填到 /v1 为止</label>
            <input id="base" className="input" placeholder="https://你的接口地址/v1" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} autoComplete="off" />
          </div>
          <div className="field" style={{ flex: "2 1 200px" }}>
            <label htmlFor="key">API Key</label>
            <input id="key" className="input" type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} autoComplete="off" />
          </div>
          <div className="field" style={{ flex: "1 1 140px" }}>
            <label htmlFor="pname">起个名字（可不填）</label>
            <input id="pname" className="input" value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
          </div>
          <button type="submit" className="btn primary" style={{ height: 38 }} disabled={!baseUrl.trim() || !apiKey.trim() || add.busy}>
            {add.busy ? "正在连接" : "连接并读取模型"}
          </button>
        </div>
        <p className="meta">会先连一次确认地址和密钥没问题，再保存。兼容 OpenAI 格式的接口都可以，包括中转站和自己搭的服务。</p>
        <ErrorNote error={add.error} />
      </form>
    </section>
  );
}

function ModelTable({ state }: { state: AppState }) {
  const act = useAction();
  const [verifying, setVerifying] = useState<string | null>(null);
  const patch = (m: ModelRecord, body: Record<string, unknown>) => act.run(() => call("PATCH", `/api/models/${encodeURIComponent(m.id)}`, body));
  const verify = async (m: ModelRecord) => {
    setVerifying(m.id);
    await act.run(() => call("POST", `/api/models/${encodeURIComponent(m.id)}/verify`));
    setVerifying(null);
  };

  if (state.models.length === 0) {
    return (
      <section className="card">
        <h2>模型</h2>
        <p className="muted">连上一个接口后，这里会列出它下面的所有模型。</p>
      </section>
    );
  }

  return (
    <section className="card">
      <div className="card-head">
        <h2>模型</h2>
        <span className="meta">类别是按名字猜的，猜错了在这里改</span>
      </div>
      <ErrorNote error={act.error} />
      <div className="table-wrap">
        <div className="table" style={{ minWidth: 900 }}>
          <div className="tr head t-models">
            <span>模型</span>
            <span>类别</span>
            <span>能做什么</span>
            <span>质量</span>
            <span>速度</span>
            <span>单价 ¥</span>
            <span>验证</span>
            <span>启用</span>
          </div>
          {CATEGORY_ORDER.flatMap((category) => state.models.filter((m) => m.category === category)).map((m) => (
            <div key={m.id} className="tr t-models" style={{ opacity: m.enabled ? 1 : 0.6 }}>
              <div className="stack" style={{ gap: 0 }}>
                <span className="name" id={`n-${m.id}`}>{m.name}</span>
                <span className="meta">{state.providers.find((p) => p.id === m.providerId)?.name}{m.source === "guessed" ? " · 类别是猜的" : ""}</span>
                {needsProtocol(m) && <ProtocolEditor model={m} />}
              </div>
              <select className="input sm" aria-label={`${m.name} 的类别`} value={m.category} onChange={(e) => void patch(m, { category: e.target.value })}>
                {CATEGORY_ORDER.map((c) => (
                  <option key={c} value={c}>
                    {CATEGORY_LABEL[c]}
                  </option>
                ))}
              </select>
              <div className="checks">
                {MODES_BY_CATEGORY[m.category].length === 0 && <span className="meta">—</span>}
                {MODES_BY_CATEGORY[m.category].map((mode) => (
                  <label key={mode}>
                    <input type="checkbox" checked={m.modes.includes(mode)} onChange={(e) => void patch(m, { modes: e.target.checked ? [...m.modes, mode] : m.modes.filter((x) => x !== mode) })} />
                    {MODE_LABEL[mode]}
                  </label>
                ))}
              </div>
              <Stars label={`${m.name} 的质量`} value={m.quality} onChange={(quality) => void patch(m, { quality })} />
              <Stars label={`${m.name} 的速度`} value={m.speed} onChange={(speed) => void patch(m, { speed })} />
              <PriceInput model={m} onSave={(price) => void patch(m, { price })} />
              <div className="stack" style={{ gap: 4 }}>
                <span className={`tag ${m.verify.state === "verified" ? "ok" : m.verify.state === "failed" ? "bad" : ""}`} title={m.verify.detail}>
                  {m.verify.state === "verified" ? "已验证" : m.verify.state === "failed" ? "没通过" : "未验证"}
                </span>
                {m.category === "chat" ? (
                  <button type="button" className="btn sm" disabled={act.busy} onClick={() => void verify(m)}>
                    {verifying === m.id ? "测试中" : "测一下"}
                  </button>
                ) : (
                  m.verify.state === "unverified" && m.category !== "other" && <span className="meta">第一次生成成功后自动通过</span>
                )}
              </div>
              <Switch on={m.enabled} onChange={(enabled) => void patch(m, { enabled })} labelledBy={`n-${m.id}`} />
            </div>
          ))}
        </div>
      </div>
      <p className="meta">单价由你填：图片按每张，视频和音乐按每秒，配音按每千字，对话按每千 token。不填就估不了花费，也不会被上限拦住。质量和速度是 1 到 5 的相对分，自动选模型时用。</p>
    </section>
  );
}

/** 视频、配音、音乐没有通用的调用格式，要选一种；图片里放大、抠图这类专门的模型也要。 */
function needsProtocol(m: ModelRecord): boolean {
  return m.category === "video" || m.category === "speech" || m.category === "music" || (m.category === "image" && (m.protocol === "custom" || m.modes.some((mode) => ["upscale", "cutout", "layers", "vectorize", "panorama"].includes(mode))));
}

function ProtocolEditor({ model }: { model: ModelRecord }) {
  const [text, setText] = useState(model.custom ? JSON.stringify(model.custom, null, 2) : "");
  const [voices, setVoices] = useState(model.limits.voices?.join("，") ?? "");
  const [maxSeconds, setMaxSeconds] = useState(model.limits.maxSeconds ? String(model.limits.maxSeconds) : "");
  const act = useAction();
  const patch = (body: Record<string, unknown>) => act.run(() => call("PATCH", `/api/models/${encodeURIComponent(model.id)}`, body));
  const protocol = model.protocol ? PROTOCOLS[model.protocol] : undefined;
  const options = Object.values(PROTOCOLS).filter((p) => p.id === "custom" || p.modes.some((mode) => MODES_BY_CATEGORY[model.category].includes(mode)));
  const saveCustom = () =>
    act.run(async () => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new Error("这不是合法的 JSON。检查一下引号和逗号。");
      }
      await call("PATCH", `/api/models/${encodeURIComponent(model.id)}`, { custom: parsed });
    });

  return (
    <details className="protocol">
      <summary className="meta">接口格式：{protocol?.label ?? "还没选"}</summary>
      <div className="stack" style={{ gap: 8, marginTop: 6 }}>
        <select className="input" aria-label={`${model.name} 的接口格式`} value={model.protocol ?? ""} onChange={(e) => void patch({ protocol: e.target.value })}>
          <option value="">还没选</option>
          {options.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
        {protocol && <span className="meta">{protocol.note}</span>}
        {model.protocol === "custom" && (
          <>
            <textarea className="input raw-edit" aria-label={`${model.name} 的自定义格式`} spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} placeholder="用 JSON 写：请求发到哪、带什么、结果在哪" />
            <div className="row">
              <button type="button" className="btn sm primary" disabled={act.busy || !text.trim()} onClick={() => void saveCustom()}>
                保存格式
              </button>
              <button type="button" className="btn sm" onClick={() => setText(JSON.stringify(CUSTOM_EXAMPLE, null, 2))}>
                填入一份示例
              </button>
            </div>
            <span className="meta">
              可以用的占位符：{"{model} {prompt} {seconds} {ratio} {size} {voice} {image} {image_base64} {images} {audio} {video} {video_base64} {tool} {from} {to} {jobId}"}。{"{video}"} 到 {"{to}"} 是“改已有的视频”用的：那段视频、用的是哪个工具、只动第几秒到第几秒。jobId 和 poll 用来查询要等的任务；结果直接在返回里的接口不用写。resultType 可以是 url、base64、text、file。保存时会检查，写错了当场告诉你。
            </span>
          </>
        )}
        {model.category === "speech" && (
          <label className="stack">
            <span className="meta">音色名，用逗号分开。不填就用这种格式自带的那一组</span>
            <input className="input" value={voices} onChange={(e) => setVoices(e.target.value)} onBlur={() => voices !== (model.limits.voices?.join("，") ?? "") && void patch({ limits: { voices: voices.split(/[,，]/) } })} />
          </label>
        )}
        {model.category === "video" && (
          <label className="row">
            <span className="meta">一段最长几秒</span>
            <input className="input sm" inputMode="numeric" placeholder="不限" value={maxSeconds} onChange={(e) => setMaxSeconds(e.target.value)} onBlur={() => void patch({ limits: { maxSeconds: maxSeconds.trim() ? Number(maxSeconds) : null } })} />
          </label>
        )}
        <ErrorNote error={act.error} />
      </div>
    </details>
  );
}

function Stars({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  return (
    <select className="input sm" style={{ fontFamily: "var(--font-num)", fontSize: 14.5 }} aria-label={label} value={value} onChange={(e) => onChange(Number(e.target.value))}>
      {[1, 2, 3, 4, 5].map((n) => (
        <option key={n} value={n}>
          {n}
        </option>
      ))}
    </select>
  );
}

function PriceInput({ model, onSave }: { model: ModelRecord; onSave: (price: number | null) => void }) {
  const [text, setText] = useState(model.price ? String(model.price.amount) : "");
  useEffect(() => setText(model.price ? String(model.price.amount) : ""), [model.price?.amount]);
  const commit = () => {
    const trimmed = text.trim();
    const next = trimmed === "" ? null : Number(trimmed);
    if (next !== null && (!Number.isFinite(next) || next < 0)) return setText(model.price ? String(model.price.amount) : "");
    if (next !== (model.price?.amount ?? null)) onSave(next);
  };
  return <input className="input sm" inputMode="decimal" aria-label={`${model.name} 的单价`} placeholder="没填" value={text} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />;
}

/** 每种活儿在“默认用谁”里叫什么。对话模型拆剧本、当助手都用它。 */
const JOBS = [
  { key: "image", label: "图片" },
  { key: "video", label: "视频" },
  { key: "speech", label: "配音" },
  { key: "music", label: "音乐和音效" },
  { key: "chat", label: "拆剧本和助手" },
] as const;

function Preferences({ settings, models }: { settings: Settings; models: ModelRecord[] }) {
  const act = useAction();
  const put = (body: Partial<Settings>) => act.run(() => call("PUT", "/api/settings", body));
  const options: Array<{ value: Preference; label: string }> = [
    { value: "quality", label: "质量优先" },
    { value: "balanced", label: "均衡" },
    { value: "cost", label: "省钱" },
  ];
  return (
    <section className="card">
      <div className="stack" style={{ gap: 2 }}>
        <h2>每种活儿默认用谁</h2>
        <span className="meta">选“自动”时，按你要的偏好挑最合适的。定了某一个，它用不了时也会按偏好自动换，任务中心里写明原因。</span>
      </div>
      {JOBS.map(({ key, label }) => {
        const own = models.filter((m) => m.category === key);
        const picked = settings.defaultModels?.[key] ?? "";
        return (
          <div key={key} className="job-row">
            <span style={{ fontWeight: 500 }}>{label}</span>
            <select className="input sm" aria-label={`${label}默认用哪个模型`} value={picked} onChange={(e) => void put({ defaultModels: { ...settings.defaultModels, [key]: e.target.value || null } } as unknown as Partial<Settings>)}>
              <option value="">自动</option>
              {own.map((m) => (
                <option key={m.id} value={m.id} disabled={!m.enabled}>
                  {m.name}
                  {m.enabled ? "" : "（已停用）"}
                </option>
              ))}
            </select>
            <Seg small label={`${label}偏好`} value={settings.preference[key]} options={options} onChange={(value) => void put({ preference: { ...settings.preference, [key]: value } })} />
          </div>
        );
      })}
      <p className="meta">改动只影响之后的新任务。</p>
      <div className="hr" />
      <h2>花钱之前</h2>
      <LimitRow id="single" label="单次超过这个数先问我" value={settings.singleLimit} onSave={(singleLimit) => void put({ singleLimit })} />
      <LimitRow id="month" label="每月预算" value={settings.monthlyBudget} onSave={(monthlyBudget) => void put({ monthlyBudget })} />
      <div className="row between">
        <span id="rw" style={{ fontWeight: 500 }}>生成前先把提示词写细</span>
        <Switch on={settings.rewritePrompts} onChange={(rewritePrompts) => void put({ rewritePrompts })} labelledBy="rw" />
      </div>
      <p className="meta">上限只对填了单价的模型起作用。留空表示不限。</p>
      <ErrorNote error={act.error} />
    </section>
  );
}

function LimitRow({ id, label, value, onSave }: { id: string; label: string; value: number | null; onSave: (v: number | null) => void }) {
  const [text, setText] = useState(value === null ? "" : String(value));
  useEffect(() => setText(value === null ? "" : String(value)), [value]);
  const commit = () => {
    const trimmed = text.trim();
    const next = trimmed === "" ? null : Number(trimmed);
    if (next !== null && (!Number.isFinite(next) || next < 0)) return setText(value === null ? "" : String(value));
    if (next !== value) onSave(next);
  };
  return (
    <div className="row between">
      <label htmlFor={id} style={{ fontWeight: 500 }}>
        {label}
      </label>
      <span className="row" style={{ gap: 4 }}>
        <span className="num">¥</span>
        <input id={id} className="input sm" inputMode="decimal" placeholder="不限" value={text} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />
      </span>
    </div>
  );
}

/** 把发给大模型的系统提示原样给用户看：它现在知道什么，一目了然。 */
function ContextPreview({ stamp }: { stamp: string }) {
  const [system, setSystem] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    let live = true;
    call<{ system: string }>("GET", "/api/context")
      .then((r) => live && setSystem(r.system))
      .catch(() => live && setSystem("读不出来，本地服务可能没在运行。"));
    return () => {
      live = false;
    };
  }, [open, stamp]);
  return (
    <section className="card">
      <div className="card-head">
        <div className="stack" style={{ gap: 0 }}>
          <h2>大模型现在知道什么</h2>
          <span className="meta">每次请求前现拼的，上面一改这里就变</span>
        </div>
        <button type="button" className="btn sm" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "收起" : "看一眼"}
        </button>
      </div>
      {open && <pre className="raw">{system ?? "正在读取"}</pre>}
    </section>
  );
}
