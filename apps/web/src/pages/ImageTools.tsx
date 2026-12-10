import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Link, useSearchParams } from "react-router";
import { IMAGE_TOOLS, estimateCost, imageVersions, lightPhrase, freeSpot, imageToolBlocked, parseRatio, selectModel, type ImageTool, type Task } from "@super-media/core";
import { call, upload, useAction, useApp, type AppState, type Uploaded } from "../api";
import { ErrorNote, Money, Num, Seg } from "../ui";
import { ResultCard } from "./QuickGenerate";

const GROUPS = ["修图", "变化", "拆解", "应用"] as const;
const RATIOS = ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"];

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("这张图读不出来，它可能已经被清理了。"));
    img.src = url;
  });
}

function toBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("浏览器没能导出这张图。"))), "image/png"));
}

/** 图片工具：对一张已有的图做处理。本地能算的直接算，其余交给能改图的模型。 */
export function ImageTools() {
  const { state, project } = useApp();
  const [params, setParams] = useSearchParams();
  // 地址里带 tool=工具（“从模板开始 · 商品图换背景”带的是 cutout）就先选它。
  const [toolId, setToolId] = useState(() => {
    const asked = new URLSearchParams(window.location.search).get("tool");
    return IMAGE_TOOLS.some((t) => t.id === asked) ? asked! : "inpaint";
  });
  const [local, setLocal] = useState<Uploaded[]>([]);
  const files = useRef<HTMLInputElement>(null);
  const picker = useAction();
  if (!state || !project) return <main className="lab" aria-busy="true" />;

  const src = params.get("src");
  const canvasId = params.get("canvas");
  const nodeId = params.get("node");
  const tool = IMAGE_TOOLS.find((t) => t.id === toolId)!;
  const setSrc = (url: string) => {
    const next = new URLSearchParams(params);
    next.set("src", url);
    setParams(next, { replace: true });
  };
  const recent = state.tasks.filter((t) => t.projectId === project.id && t.status === "succeeded").flatMap((t) => t.outputs.map((o) => o.url)).slice(0, 12);
  const editor = selectModel(state.models, { category: "image", mode: tool.mode ?? "image-edit", preference: state.settings.preference.image }).chosen?.model;
  // 这个项目里最近用图片工具处理出来的（画布上拿上游当参考的那种不算）。
  const results = state.tasks.filter((t) => t.projectId === project.id && t.request.edit && t.request.edit.tool !== "reference").slice(0, 8);
  const pickFile = (file: File) => picker.run(async () => setSrc((await upload(file)).url));

  return (
    <main className="lab">
      <aside className="card sessions" aria-label="工具列表">
        {GROUPS.map((group) => (
          <div key={group} className="stack" style={{ gap: 2 }}>
            <span className="meta">{group}</span>
            <div className="navlist">
              {IMAGE_TOOLS.filter((t) => t.group === group).map((t) => (
                <button key={t.id} type="button" aria-pressed={t.id === toolId} onClick={() => setToolId(t.id)}>
                  {t.label}
                  {t.how === "local" ? <span className="tag ok">不花钱</span> : imageToolBlocked(t, state.models) ? <span className="tag">{t.how === "model" ? "要专门模型" : "缺模型"}</span> : null}
                </button>
              ))}
            </div>
          </div>
        ))}
      </aside>

      <section className="card" style={{ flex: "999 1 480px", minWidth: 0 }}>
        <div className="row between">
          <div className="stack" style={{ gap: 0 }}>
            <h1 className="sec-title">{tool.label}</h1>
            <span className="meta">{tool.hint}</span>
          </div>
          <div className="row">
            {canvasId && (
              <Link className="btn sm" to="/canvas">
                回画布
              </Link>
            )}
            <button type="button" className="btn sm" onClick={() => files.current?.click()}>
              {src ? "换一张图" : "上传一张图"}
            </button>
            <input
              ref={files}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) void pickFile(file);
              }}
            />
          </div>
        </div>
        <ErrorNote error={picker.error} />
        {src ? (
          <Workbench key={`${src}|${tool.id}`} src={src} tool={tool} state={state} projectId={project.id} canvasId={canvasId} nodeId={nodeId} editor={editor?.name ?? null} onLocal={(made) => setLocal((list) => [...made, ...list])} />
        ) : (
          <div className="stack" style={{ gap: 10 }}>
            <p className="muted">先选一张要处理的图：上传一张，或者从这个项目最近生成的里面挑。</p>
            {recent.length > 0 && (
              <div className="assets-grid">
                {recent.map((url) => (
                  <button key={url} type="button" className="asset" onClick={() => setSrc(url)}>
                    <img className="thumb" src={url} alt="最近生成的图" loading="lazy" />
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      <aside className="card side-panel" aria-label="结果">
        {src && <Versions src={src} state={state} onUse={setSrc} />}
        <h2>处理出来的</h2>
        {local.length === 0 && results.length === 0 && <p className="muted">结果会出现在这里。可以拿结果接着处理。</p>}
        {local.map((item) => (
          <article key={item.url} className="card" style={{ padding: 0, gap: 6 }}>
            <a href={item.url} target="_blank" rel="noreferrer">
              <img className="shot" src={item.url} alt="本地处理的结果" style={{ aspectRatio: `${item.width} / ${item.height}` }} />
            </a>
            <div className="row between">
              <span className="meta">
                <Num>{item.width}</Num> × <Num>{item.height}</Num> · 本地处理，没花钱
              </span>
              <button type="button" className="btn sm" onClick={() => setSrc(item.url)}>
                接着处理这张
              </button>
            </div>
          </article>
        ))}
        {results.map((task) => (
          <Result key={task.id} task={task} onUse={setSrc} />
        ))}
      </aside>
    </main>
  );
}

function Result({ task, onUse }: { task: Task; onUse: (url: string) => void }) {
  return (
    <div className="stack">
      <ResultCard task={task} />
      {task.outputs.length > 0 && (
        <div className="row">
          {task.outputs.map((o, i) => (
            <button key={o.url} type="button" className="btn sm" onClick={() => onUse(o.url)}>
              接着处理{task.outputs.length > 1 ? `第 ${i + 1} 张` : "这张"}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

interface WorkbenchProps {
  src: string;
  tool: ImageTool;
  state: AppState;
  projectId: string;
  canvasId: string | null;
  nodeId: string | null;
  /** 会用哪个改图模型。没有就是 null。 */
  editor: string | null;
  onLocal: (made: Uploaded[]) => void;
}

function Workbench({ src, tool, state, projectId, canvasId, nodeId, editor, onLocal }: WorkbenchProps) {
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [prompt, setPrompt] = useState("");
  const [preset, setPreset] = useState(tool.presets?.[0]?.id ?? "");
  const [strength, setStrength] = useState(70);
  const [tone, setTone] = useState<"warm" | "neutral" | "cool">("neutral");
  const [light, setLight] = useState<{ x: number; y: number } | null>(null);
  const [count, setCount] = useState(1);
  const [brush, setBrush] = useState(48);
  const [painted, setPainted] = useState(false);
  const [ratio, setRatio] = useState("16:9");
  const [crop, setCrop] = useState({ x: 50, y: 50, scale: 100 });
  const [grid, setGrid] = useState({ rows: 3, cols: 3 });
  const [place, setPlace] = useState<"new" | "replace">("new");
  const mask = useRef<HTMLCanvasElement>(null);
  const action = useAction();

  useEffect(() => {
    let live = true;
    loadImage(src).then((loaded) => live && setImg(loaded), (error: Error) => live && setLoadError(error.message));
    return () => {
      live = false;
    };
  }, [src]);

  const model = state.models.find((m) => m.name === editor && m.modes.includes(tool.mode ?? "image-edit"));
  const missing = imageToolBlocked(tool, state.models);
  const estimate = model ? estimateCost(model, count) : null;

  /** 裁剪框在原图上的位置（像素）。 */
  const cropRect = useMemo(() => {
    if (!img) return null;
    const r = parseRatio(ratio) ?? 1;
    const full = img.naturalWidth / img.naturalHeight > r ? { w: img.naturalHeight * r, h: img.naturalHeight } : { w: img.naturalWidth, h: img.naturalWidth / r };
    const w = Math.round((full.w * crop.scale) / 100);
    const h = Math.round((full.h * crop.scale) / 100);
    return { x: Math.round(((img.naturalWidth - w) * crop.x) / 100), y: Math.round(((img.naturalHeight - h) * crop.y) / 100), w, h };
  }, [img, ratio, crop]);

  /** 扩图后的画幅：保持原图的像素大小，往不够的方向加边。 */
  const expanded = useMemo(() => {
    if (!img) return null;
    const r = parseRatio(ratio) ?? 1;
    const now = img.naturalWidth / img.naturalHeight;
    return r > now ? { w: Math.round(img.naturalHeight * r), h: img.naturalHeight } : { w: img.naturalWidth, h: Math.round(img.naturalWidth / r) };
  }, [img, ratio]);
  const sameRatio = !!img && !!expanded && expanded.w === img.naturalWidth && expanded.h === img.naturalHeight;

  const paint = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const canvas = mask.current;
    if (!canvas || e.buttons !== 1) return;
    const box = canvas.getBoundingClientRect();
    const ctx = canvas.getContext("2d")!;
    const scale = canvas.width / box.width;
    ctx.fillStyle = "#ff6b4a";
    ctx.beginPath();
    ctx.arc((e.clientX - box.left) * scale, (e.clientY - box.top) * scale, (brush / 2) * scale, 0, Math.PI * 2);
    ctx.fill();
    setPainted(true);
  };
  const clearMask = () => {
    const canvas = mask.current;
    canvas?.getContext("2d")!.clearRect(0, 0, canvas.width, canvas.height);
    setPainted(false);
  };

  /** 把涂抹层换成模型要的遮罩：不透明的地方保留，透明的地方是要改的。 */
  const exportMask = async (): Promise<string> => {
    const out = document.createElement("canvas");
    out.width = img!.naturalWidth;
    out.height = img!.naturalHeight;
    const ctx = out.getContext("2d")!;
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.globalCompositeOperation = "destination-out";
    ctx.drawImage(mask.current!, 0, 0, out.width, out.height);
    return (await upload(await toBlob(out))).url;
  };

  /** 结果要放到画布上时，先建好目标节点，返回它的编号。 */
  const target = async (label: string): Promise<string | undefined> => {
    if (!canvasId || !nodeId) return undefined;
    if (place === "replace") return nodeId;
    const id = `image-${Math.random().toString(36).slice(2, 8)}`;
    const doc = state.canvases.find((c) => c.id === canvasId);
    const from = doc?.nodes.find((n) => n.id === nodeId);
    // 放在原图右边；那里有别的节点就往下找空位，不压着它们。
    const spot = doc && from ? freeSpot(doc, from.x + from.w + 60, from.y, 280, 340) : {};
    await call("POST", `/api/canvases/${canvasId}/ops`, { ops: [{ type: "add_node", nodeType: "image", id, title: `${from?.title ?? "图片"} · ${label}`, ...spot }] });
    return id;
  };

  const runLocal = () =>
    action.run(async () => {
      const made: Uploaded[] = [];
      const cut = async (x: number, y: number, w: number, h: number) => {
        const out = document.createElement("canvas");
        out.width = w;
        out.height = h;
        out.getContext("2d")!.drawImage(img!, x, y, w, h, 0, 0, w, h);
        made.push(await upload(await toBlob(out)));
      };
      if (tool.id === "crop") await cut(cropRect!.x, cropRect!.y, cropRect!.w, cropRect!.h);
      else {
        const w = Math.floor(img!.naturalWidth / grid.cols);
        const h = Math.floor(img!.naturalHeight / grid.rows);
        for (let r = 0; r < grid.rows; r += 1) for (let c = 0; c < grid.cols; c += 1) await cut(c * w, r * h, w, h);
      }
      onLocal(made);
      // 从画布来的：裁剪的结果按用户选的放回去；切出来的多张都作为新节点。
      if (canvasId && nodeId) {
        const doc = state.canvases.find((c) => c.id === canvasId);
        const from = doc?.nodes.find((n) => n.id === nodeId);
        const ops = tool.id === "crop" && place === "replace" ? [{ type: "update_node", id: nodeId, src: made[0]!.url }] : made.map((m, i) => ({ type: "add_node", nodeType: "image", title: `${from?.title ?? "图片"} · ${tool.label}${made.length > 1 ? ` ${i + 1}` : ""}`, src: m.url }));
        await call("POST", `/api/canvases/${canvasId}/ops`, { ops });
      }
    });

  const runEdit = () =>
    action.run(async () => {
      let source = src;
      let maskUrl: string | undefined;
      if (tool.input === "mask") maskUrl = await exportMask();
      if (tool.input === "expand") {
        // 把原图放在更大的透明画布中间，透明的部分交给模型去补。
        const out = document.createElement("canvas");
        out.width = expanded!.w;
        out.height = expanded!.h;
        out.getContext("2d")!.drawImage(img!, Math.round((out.width - img!.naturalWidth) / 2), Math.round((out.height - img!.naturalHeight) / 2));
        source = (await upload(await toBlob(out))).url;
      }
      const node = await target(tool.label);
      await call("POST", "/api/image-tools", { tool: tool.id, source, mask: maskUrl, prompt, preset, strength: tool.id === "relight" ? strength : undefined, tone, light: tool.id === "relight" && light ? light : undefined, count, projectId, canvasId: node ? canvasId : undefined, nodeId: node });
      if (tool.input === "mask") clearMask();
    });

  if (loadError) return <ErrorNote error={{ message: loadError }} />;
  if (!img) return <div className="shot empty" aria-busy="true">正在读图</div>;

  const blocked =
    missing
      ? missing
        : tool.needsMask && !painted
          ? "先在图上涂出要处理的地方。"
          : tool.needsPrompt && !prompt.trim()
            ? "写一句想改成什么。"
            : tool.input === "expand" && sameRatio
              ? "这张图已经是这个比例了，换一个比例。"
              : null;

  return (
    <div className="tool-bench">
      <div className="tool-stage">
        <div className="tool-frame" style={{ aspectRatio: `${img.naturalWidth} / ${img.naturalHeight}` }}>
          <img src={src} alt="正在处理的图" draggable={false} />
          {tool.input === "mask" && <canvas ref={mask} className="mask" width={img.naturalWidth} height={img.naturalHeight} aria-label="涂抹区域，按住拖动来涂" onPointerDown={paint} onPointerMove={paint} />}
          {tool.input === "crop" && cropRect && (
            <div className="crop-box" style={{ left: `${(cropRect.x / img.naturalWidth) * 100}%`, top: `${(cropRect.y / img.naturalHeight) * 100}%`, width: `${(cropRect.w / img.naturalWidth) * 100}%`, height: `${(cropRect.h / img.naturalHeight) * 100}%` }} />
          )}
          {tool.input === "grid" && <div className="grid-lines" style={{ backgroundSize: `${100 / grid.cols}% ${100 / grid.rows}%` }} />}
        </div>
        <span className="meta">
          原图 <Num>{img.naturalWidth}</Num> × <Num>{img.naturalHeight}</Num>
          {tool.input === "expand" && expanded && !sameRatio && (
            <>
              ，扩成 <Num>{expanded.w}</Num> × <Num>{expanded.h}</Num>，原图在中间
            </>
          )}
          {tool.input === "crop" && cropRect && (
            <>
              ，裁出 <Num>{cropRect.w}</Num> × <Num>{cropRect.h}</Num>
            </>
          )}
        </span>
      </div>

      <div className="tool-params stack" style={{ gap: 10 }}>
        {missing && <div className="notice warn">{missing}</div>}

        {tool.input === "mask" && (
          <div className="row">
            <label className="pill">
              笔刷
              <input type="range" min={12} max={160} value={brush} onChange={(e) => setBrush(Number(e.target.value))} />
            </label>
            <button type="button" className="btn sm" disabled={!painted} onClick={clearMask}>
              清掉重涂
            </button>
          </div>
        )}

        {(tool.input === "crop" || tool.input === "expand") && (
          <label className="pill" style={{ alignSelf: "flex-start" }}>
            {tool.input === "crop" ? "裁成" : "扩成"}
            <select value={ratio} onChange={(e) => setRatio(e.target.value)}>
              {RATIOS.map((r) => (
                <option key={r}>{r}</option>
              ))}
            </select>
          </label>
        )}
        {tool.input === "crop" && (
          <>
            {(
              [
                ["scale", "大小", 20, 100],
                ["x", "左右", 0, 100],
                ["y", "上下", 0, 100],
              ] as const
            ).map(([key, label, min, max]) => (
              <label key={key} className="row" style={{ flexWrap: "nowrap" }}>
                <span className="meta" style={{ width: 32 }}>{label}</span>
                <input type="range" min={min} max={max} value={crop[key]} onChange={(e) => setCrop({ ...crop, [key]: Number(e.target.value) })} style={{ flex: 1 }} />
              </label>
            ))}
          </>
        )}
        {tool.input === "grid" && (
          <div className="row">
            {(["rows", "cols"] as const).map((key) => (
              <label key={key} className="pill">
                {key === "rows" ? "行" : "列"}
                <select value={grid[key]} onChange={(e) => setGrid({ ...grid, [key]: Number(e.target.value) })}>
                  {[1, 2, 3, 4].map((n) => (
                    <option key={n}>{n}</option>
                  ))}
                </select>
              </label>
            ))}
            <span className="meta">
              会切成 <Num>{grid.rows * grid.cols}</Num> 张
            </span>
          </div>
        )}

        {tool.presets && <Seg label={tool.label} value={preset} onChange={setPreset} small options={tool.presets.map((p) => ({ value: p.id, label: p.label }))} />}
        {tool.id === "relight" && (
          <>
            <label className="row" style={{ flexWrap: "nowrap" }}>
              <span className="meta" style={{ width: 32 }}>强度</span>
              <input type="range" min={0} max={100} value={strength} onChange={(e) => setStrength(Number(e.target.value))} style={{ flex: 1 }} />
              <Num>{strength}</Num>
            </label>
            <Seg
              label="色温"
              value={tone}
              onChange={setTone}
              small
              options={[
                { value: "warm", label: "暖" },
                { value: "neutral", label: "不变" },
                { value: "cool", label: "冷" },
              ]}
            />
            <LightPad value={light} onChange={setLight} image={src} />
          </>
        )}

        {tool.how === "edit" && !missing && (
          <div className="field">
            <label htmlFor="tool-prompt">{tool.needsPrompt ? "想改成什么" : "补充说明（可不填）"}</label>
            <textarea id="tool-prompt" className="input" style={{ height: 72, padding: "8px 12px" }} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder={tool.id === "inpaint" ? "比如：换成一只橘猫" : tool.id === "element" ? "比如：把杯子换成红色" : ""} />
          </div>
        )}

        {tool.how === "edit" && !missing && (
          <label className="pill" style={{ alignSelf: "flex-start" }}>
            出几张
            <select value={count} onChange={(e) => setCount(Number(e.target.value))}>
              {[1, 2, 3, 4].map((n) => (
                <option key={n} value={n}>
                  {n} 张
                </option>
              ))}
            </select>
          </label>
        )}

        {canvasId && nodeId && !missing && tool.id !== "split" && (
          <div className="stack">
            <span className="meta">结果放哪</span>
            <Seg
              label="结果放哪"
              value={place}
              onChange={setPlace}
              small
              options={[
                { value: "new", label: "画布上新建节点" },
                { value: "replace", label: "替换原来的节点" },
              ]}
            />
          </div>
        )}

        {!missing && (
          <div className="row between">
            <span className="meta">
              {tool.how === "local" ? "在浏览器里直接处理，不调模型，不花钱" : editor ? <>会用 <b>{editor}</b>，预计 <Money value={estimate?.amount ?? null} /></> : "没有能改图的模型"}
            </span>
            <button type="button" className="btn primary" disabled={!!blocked || action.busy} onClick={() => void (tool.how === "local" ? runLocal() : runEdit())}>
              {action.busy ? "处理中" : `应用${tool.label}`}
            </button>
          </div>
        )}
        {blocked && !missing && <span className="meta">{blocked}</span>}
        <ErrorNote error={action.error} />
      </div>
    </div>
  );
}

/**
 * 拖动光源：在缩小的图上放一个“太阳”，拖到哪光就从哪来。只是写进提示词的一句话（见 lightPhrase），
 * 模型照不照着打要看模型。
 */
function LightPad({ value, onChange, image }: { value: { x: number; y: number } | null; onChange: (v: { x: number; y: number } | null) => void; image: string }) {
  const pad = useRef<HTMLDivElement>(null);
  const place = (clientX: number, clientY: number) => {
    const box = pad.current!.getBoundingClientRect();
    const x = Math.round(Math.max(-1, Math.min(1, ((clientX - box.left) / box.width) * 2 - 1)) * 100) / 100;
    const y = Math.round(Math.max(-1, Math.min(1, ((clientY - box.top) / box.height) * 2 - 1)) * 100) / 100;
    onChange({ x, y });
  };
  const start = (e: ReactPointerEvent) => {
    place(e.clientX, e.clientY);
    const move = (m: PointerEvent) => place(m.clientX, m.clientY);
    const up = () => (window.removeEventListener("pointermove", move), window.removeEventListener("pointerup", up));
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  return (
    <div className="stack" style={{ gap: 4 }}>
      <span className="meta">拖动光源：在图上点或拖，光就从那边打过来</span>
      <div
        ref={pad}
        className="light-pad"
        style={{ backgroundImage: `url(${image})` }}
        role="slider"
        aria-label="光源位置"
        aria-valuetext={value ? lightPhrase(value) : "没定，按预设"}
        tabIndex={0}
        onPointerDown={start}
        onKeyDown={(e) => {
          const step = 0.1;
          const v = value ?? { x: 0, y: 0 };
          const moves: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
          const d = moves[e.key];
          if (!d) return;
          e.preventDefault();
          onChange({ x: Math.max(-1, Math.min(1, Math.round((v.x + d[0]) * 10) / 10)), y: Math.max(-1, Math.min(1, Math.round((v.y + d[1]) * 10) / 10)) });
        }}
      >
        {value && <span className="sun" style={{ left: `${((value.x + 1) / 2) * 100}%`, top: `${((value.y + 1) / 2) * 100}%` }} aria-hidden="true" />}
      </div>
      <span className="row between">
        <span className="meta">{value ? `会写进去：${lightPhrase(value)}` : "没定，光的方向按上面选的预设"}</span>
        {value && (
          <button type="button" className="btn quiet sm" onClick={() => onChange(null)}>
            不定
          </button>
        )}
      </span>
    </div>
  );
}

/** 这张图改过的版本：从原图到现在，加上拿它改出来的。点一个换成它，“对比原图”左右拖着看。 */
function Versions({ src, state, onUse }: { src: string; state: AppState; onUse: (url: string) => void }) {
  const versions = imageVersions(state.tasks, src);
  const [compare, setCompare] = useState(false);
  const [split, setSplit] = useState(50);
  const original = versions[0]!;
  if (versions.length < 2) return null;
  return (
    <section className="stack" style={{ gap: 8 }} aria-label="这张图改过的版本">
      <div className="row between">
        <h2>这张图改过的版本</h2>
        {original.url !== src && (
          <button type="button" className={`btn sm${compare ? " primary" : ""}`} aria-pressed={compare} onClick={() => setCompare((v) => !v)}>
            对比原图
          </button>
        )}
      </div>
      {compare && original.url !== src && (
        <div className="stack" style={{ gap: 4 }}>
          <div className="compare">
            <img src={src} alt="现在的" />
            <img src={original.url} alt="原图" style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }} />
            <span className="compare-line" style={{ left: `${split}%` }} aria-hidden="true" />
          </div>
          <label className="row" style={{ gap: 6 }}>
            <span className="meta">原图</span>
            <input type="range" min={0} max={100} value={split} onChange={(e) => setSplit(Number(e.target.value))} style={{ flex: 1 }} aria-label="对比的分界" />
            <span className="meta">现在</span>
          </label>
        </div>
      )}
      <div className="version-list">
        {versions.map((v) => (
          <button key={v.url} type="button" className={v.current ? "on" : undefined} aria-pressed={v.current} onClick={() => onUse(v.url)}>
            <img src={v.url} alt="" loading="lazy" />
            <span className="meta">{v.current ? `${v.label} · 现在` : v.label}</span>
          </button>
        ))}
      </div>
    </section>
  );
}
