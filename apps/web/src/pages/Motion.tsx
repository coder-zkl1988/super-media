import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import {
  BRAND_FONT_LABEL,
  DEFAULT_BRAND,
  MOTION_BLOCKS,
  MOTION_GROUPS,
  TEXT_STYLES,
  diffBlocks,
  drawMotion,
  layerKey,
  motionMarkup,
  readMotionMarkup,
  readMotionParams,
  slidePlan,
  splitNotes,
  type Brand,
  type BrandFont,
  type MotionField,
  type MotionGroup,
  type MotionParams,
  type Pen,
  type PlannedBlock,
  type Timeline,
} from "@super-media/core";
import { call, upload, useAction, useApp, type AppState } from "../api";
import { ErrorNote, Seg } from "../ui";
import { renderMotion } from "../motionRender";
import { fmt, rememberTimeline } from "./Edit";
import { Stage, subtitleOps, type Playback } from "./Finish";

/* ───────────────────────── 动效 ───────────────────────── */

/**
 * 动效：按设计稿分成十类，每个块填几个字就能用；能换入场风格、单独控制里面的每一层、直接改它的“网页写法”。
 * 下面是“别的来源也能变成动效”：网址、参考片、演示稿、代码改动。地址带 ?part=special 时先打开专项。
 */
export function MotionPage() {
  const [params] = useSearchParams();
  const special = params.get("part") === "special";
  // 从快速生成的“贴网址或设计稿”过来：直接打开“贴一个网址”。
  const page = params.get("part") === "page";
  return (
    <Stage
      title="动效"
      lead="标题、字幕、图表、路线、贴纸这些会动的图形，填几个字就能用；专项里是代码、公式、勾股定理和手绘小剧场。"
      below={(ctx) => (
        <>
          <MotionOnTimeline timeline={ctx.timeline} />
          <Sources timeline={ctx.timeline} state={ctx.state} play={ctx.play} page={page} />
        </>
      )}
    >
      {(ctx) => <MotionPanel {...ctx} special={special} />}
    </Stage>
  );
}

/** 现在要编辑的是哪个已经在时间线上的动效片段，或者从“别的来源”那边拿过来改的一段。页面里几个区域共用，所以用事件传。 */
const EDIT_EVENT = "super-media:edit-motion";
const LOAD_EVENT = "super-media:load-motion";

function MotionOnTimeline({ timeline }: { timeline: Timeline }) {
  const clips = timeline.clips.filter((c) => c.motion).sort((a, b) => a.start - b.start);
  if (!clips.length) return null;
  return (
    <section className="card" aria-label="时间线上的动效">
      <span className="name">时间线上的动效</span>
      <div className="row">
        {clips.map((c) => (
          <button key={c.id} type="button" className="btn sm" onClick={() => window.dispatchEvent(new CustomEvent(EDIT_EVENT, { detail: c.id }))}>
            {fmt(c.start)} {MOTION_BLOCKS.find((b) => b.id === c.motion!.block)?.label} · {c.name}
          </button>
        ))}
      </div>
      <span className="meta">点一个可以改它的内容，改完重新渲染，位置和长度不变。</span>
    </section>
  );
}

/** 一个字段的输入框。动效页和镜头表里的动效块共用。选项类的一选就算数（只调 onChange），打字的离开输入框时再调 onCommit 收拾。 */
export function FieldInput({ field, value, id, onChange, onCommit }: { field: MotionField; value: string | number | undefined; id: string; onChange: (v: string | number) => void; onCommit?: () => void }) {
  if (field.type === "choice")
    return (
      <select id={id} className="input" value={String(value ?? field.default)} onChange={(e) => onChange(e.target.value)}>
        {field.options!.map(([v, label]) => (
          <option key={v} value={v}>
            {label}
          </option>
        ))}
      </select>
    );
  if (field.type === "multi") {
    const on = String(value ?? "").split(",").filter(Boolean);
    return (
      <div className="row" id={id} role="group">
        {field.options!.map(([v, label]) => {
          const pressed = on.includes(v);
          return (
            <button key={v} type="button" className={`pill${pressed ? " on" : ""}`} aria-pressed={pressed} onClick={() => onChange((pressed ? on.filter((x) => x !== v) : [...on, v]).join(","))}>
              {pressed ? `${on.indexOf(v) + 1}. ` : ""}
              {label}
            </button>
          );
        })}
      </div>
    );
  }
  if (field.type === "lines" || field.type === "code")
    return <textarea id={id} className="input" spellCheck={false} style={field.type === "code" ? { height: 170, padding: "8px 12px", fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: 12.5, whiteSpace: "pre", overflowX: "auto" } : { height: 78, padding: "8px 12px" }} value={String(value ?? "")} onChange={(e) => onChange(e.target.value)} onBlur={onCommit} />;
  return <input id={id} className="input" type={field.type === "number" ? "number" : "text"} min={field.min} max={field.max} value={String(value ?? "")} onChange={(e) => onChange(field.type === "number" ? Number(e.target.value) : e.target.value)} onBlur={onCommit} />;
}

const LENGTHS = [1, 1.2, 1.5, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12];

function download(href: string, name: string) {
  const a = document.createElement("a");
  a.href = href;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
}

function MotionPanel({ timeline, play, special }: { timeline: Timeline; state: AppState; play: Playback; special: boolean }) {
  const { project } = useApp();
  const [group, setGroup] = useState<MotionGroup>(special ? "专项" : "标题与片名");
  const [blockId, setBlockId] = useState(MOTION_BLOCKS.find((b) => b.group === group)!.id);
  const block = MOTION_BLOCKS.find((b) => b.id === blockId)!;
  const [params, setParams] = useState<MotionParams>(() => readMotionParams(blockId, {}));
  const [seconds, setSeconds] = useState(block.seconds);
  const [editing, setEditing] = useState<string | null>(null);
  const [tab, setTab] = useState<"effect" | "layers" | "code">("effect");
  const [draft, setDraft] = useState<string | null>(null);
  const [codeError, setCodeError] = useState<string | null>(null);
  const saved: Brand = { ...DEFAULT_BRAND, ...project?.brand };
  const [brand, setBrand] = useState<Brand>(saved);
  useEffect(() => setBrand(saved), [JSON.stringify(saved)]); // eslint-disable-line react-hooks/exhaustive-deps
  const [progress, setProgress] = useState<string | null>(null);
  const [gif, setGif] = useState<string | null>(null);
  const [still, setStill] = useState<"timeline" | "4k">("timeline");
  const action = useAction();
  const canvas = useRef<HTMLCanvasElement>(null);
  const codeFile = useRef<HTMLInputElement>(null);
  const [t, setT] = useState(1.2);
  const [looping, setLooping] = useState(true);
  const target = editing ? timeline.clips.find((c) => c.id === editing) : undefined;

  const load = (next: string, nextParams: MotionParams, nextSeconds: number) => {
    setGroup(MOTION_BLOCKS.find((b) => b.id === next)!.group);
    setBlockId(next);
    setParams(nextParams);
    setSeconds(nextSeconds);
    setDraft(null);
    setCodeError(null);
    setGif(null);
  };
  const choose = (next: string) => {
    load(next, readMotionParams(next, {}), MOTION_BLOCKS.find((b) => b.id === next)!.seconds);
    setEditing(null);
  };
  useEffect(() => {
    const onEdit = (e: Event) => {
      const clip = timeline.clips.find((c) => c.id === (e as CustomEvent<string>).detail);
      if (!clip?.motion) return;
      load(clip.motion.block, readMotionParams(clip.motion.block, clip.motion.params), clip.sourceDuration ?? clip.duration);
      setBrand(clip.motion.brand);
      setEditing(clip.id);
    };
    const onLoad = (e: Event) => {
      const one = (e as CustomEvent<PlannedBlock>).detail;
      load(one.block, one.params, one.seconds);
      setEditing(null);
      setTab("effect");
    };
    window.addEventListener(EDIT_EVENT, onEdit);
    window.addEventListener(LOAD_EVENT, onLoad);
    return () => {
      window.removeEventListener(EDIT_EVENT, onEdit);
      window.removeEventListener(LOAD_EVENT, onLoad);
    };
  }, [timeline.clips]);

  // 小预览：循环播放，或者停在拖到的那一刻。
  useEffect(() => {
    if (!looping) return;
    const started = performance.now() - t * 1000;
    let frame = requestAnimationFrame(function tick(now) {
      setT(((now - started) / 1000) % (seconds + 0.6));
      frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [looping, seconds]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const el = canvas.current;
    const ctx = el?.getContext("2d");
    if (!el || !ctx) return;
    ctx.clearRect(0, 0, el.width, el.height);
    if (t <= seconds) drawMotion(ctx as unknown as Pen, blockId, params, brand, el.width, el.height, t, seconds);
  }, [t, blockId, params, brand, seconds, timeline.width, timeline.height]);

  const set = (key: string, value: string | number) => setParams({ ...params, [key]: value });
  const tidy = (next = params) => setParams(readMotionParams(blockId, next));

  const add = () =>
    action.run(async () => {
      try {
        const made = await renderMotion({ block: blockId, params, brand, width: timeline.width, height: timeline.height, fps: timeline.fps, seconds, onProgress: setProgress });
        const motion = { block: blockId, params, brand };
        const name = motionName(blockId, params);
        if (target) {
          // 改已有的：原地换掉，位置、轨道和长度都不动（新渲染的比原来短就按新的）。
          await call("POST", `/api/timelines/${timeline.id}/ops`, { ops: [{ type: "delete_clips", ids: [target.id] }, { type: "add_clip", kind: "video", src: made.url, trackId: target.trackId, start: target.start, duration: Math.min(target.duration, made.seconds), sourceDuration: made.seconds, hasAudio: false, name, motion }] });
        } else {
          const start = Math.round(play.time * 100) / 100;
          // 动效要盖在画面上：放最上面那条画面轨，那段时间被占了就新开一条。
          const top = timeline.tracks.find((tr) => tr.kind === "video" && !tr.locked);
          const busy = top && timeline.clips.some((c) => c.trackId === top.id && start < c.start + c.duration && start + made.seconds > c.start);
          const trackId = !top || busy ? `v-fx-${Math.random().toString(36).slice(2, 8)}` : top.id;
          await call("POST", `/api/timelines/${timeline.id}/ops`, { ops: [...(!top || busy ? [{ type: "add_track", kind: "video", id: trackId, name: "动效" }] : []), { type: "add_clip", kind: "video", src: made.url, trackId, start, sourceDuration: made.seconds, hasAudio: false, name, motion }] });
        }
        setEditing(null);
      } finally {
        setProgress(null);
      }
    });

  /** 单张图：把预览停着的这一刻按时间线的尺寸（或 4K）画出来，直接下载。 */
  const saveStill = async () => {
    await document.fonts.ready;
    const scale = still === "4k" ? 3840 / Math.max(timeline.width, timeline.height) : 1;
    const work = document.createElement("canvas");
    work.width = Math.round(timeline.width * scale);
    work.height = Math.round(timeline.height * scale);
    drawMotion(work.getContext("2d") as unknown as Pen, blockId, params, brand, work.width, work.height, Math.min(t, seconds), seconds);
    const blob = await new Promise<Blob | null>((resolve) => work.toBlob(resolve, "image/png"));
    if (!blob) throw new Error("浏览器没能画出这一张。");
    const href = URL.createObjectURL(blob);
    download(href, `${block.label}-${Math.min(t, seconds).toFixed(1)}s.png`);
    setTimeout(() => URL.revokeObjectURL(href), 5000);
  };
  /** 动图：小一点、每秒 15 帧，透明的地方还是透明。 */
  const saveGif = () =>
    action.run(async () => {
      try {
        const k = Math.min(1, 960 / timeline.width);
        const made = await renderMotion({ block: blockId, params, brand, width: Math.round((timeline.width * k) / 2) * 2, height: Math.round((timeline.height * k) / 2) * 2, fps: 15, seconds, format: "gif", onProgress: setProgress });
        setGif(made.url);
      } finally {
        setProgress(null);
      }
    });

  const brandChanged = JSON.stringify(brand) !== JSON.stringify(saved);
  const styleField = block.fields.find((f) => f.key === "style");
  const markup = draft ?? motionMarkup(blockId, params, seconds);
  return (
    <div className="stack" style={{ gap: 12 }}>
      <div className="row" role="tablist" aria-label="动效分类">
        {MOTION_GROUPS.map((g) => (
          <button key={g} type="button" role="tab" aria-selected={g === group} className={`pill${g === group ? " on" : ""}`} onClick={() => (setGroup(g), choose(MOTION_BLOCKS.find((b) => b.group === g)!.id))}>
            {g}
          </button>
        ))}
      </div>
      {MOTION_BLOCKS.filter((b) => b.group === group).length > 1 && (
        <div className="row" aria-label={`${group}里的块`}>
          {MOTION_BLOCKS.filter((b) => b.group === group).map((b) => (
            <button key={b.id} type="button" className={`btn sm${b.id === blockId ? " primary" : ""}`} aria-pressed={b.id === blockId} onClick={() => choose(b.id)}>
              {b.label}
            </button>
          ))}
        </div>
      )}
      {group === "转场" && <span className="meta">这里的转场是一段盖在两个镜头接口上的图形。两个片段之间的叠化、划像这类转场在时间线里，选中后一个片段设“入场转场”。</span>}
      {styleField && (
        <div className="row" aria-label="入场风格">
          <span className="meta">入场</span>
          {TEXT_STYLES.map(([v, label]) => (
            <button key={v} type="button" className={`pill${params.style === v ? " on" : ""}`} aria-pressed={params.style === v} onClick={() => set("style", v)}>
              {label}
            </button>
          ))}
        </div>
      )}
      <div className="motion-stage" style={{ aspectRatio: `${timeline.width} / ${timeline.height}` }}>
        <canvas ref={canvas} width={Math.round(timeline.width / 2)} height={Math.round(timeline.height / 2)} aria-label={`${block.label}的预览`} />
      </div>
      <div className="row">
        <button type="button" className="btn sm" onClick={() => setLooping(!looping)}>
          {looping ? "停住" : "循环播放"}
        </button>
        <input className="scrub" style={{ flex: 1, width: "auto" }} type="range" aria-label="预览到第几秒" min={0} max={seconds} step={0.01} value={Math.min(t, seconds)} onChange={(e) => (setLooping(false), setT(Number(e.target.value)))} />
        <span className="num meta">{Math.min(t, seconds).toFixed(1)}s</span>
      </div>
      <span className="meta">{block.description} {params.paper === "paper" ? "这个块用纸当底，不透明。" : "背景是透明的，这里的灰格子只是衬底。"}同样的内容，每次渲染出来的每一帧都一样。</span>

      {target && <div className="notice">正在改时间线上的“{target.name}”。改完点下面的按钮重新渲染。</div>}
      <div>
        <Seg
          label="改哪一部分"
          value={tab}
          options={[
            { value: "effect", label: "效果" },
            { value: "layers", label: `图层${block.layers?.length ? ` ${block.layers.length}` : ""}` },
            { value: "code", label: "代码" },
          ]}
          onChange={setTab}
        />
      </div>

      {tab === "effect" && (
        <>
          {block.fields
            .filter((f) => f.key !== "style")
            .map((f) => (
              <div key={f.key} className="field">
                <label htmlFor={`mo-${f.key}`}>{f.label}</label>
                <FieldInput field={f} id={`mo-${f.key}`} value={params[f.key]} onChange={(v) => set(f.key, v)} onCommit={() => tidy()} />
                {f.key === "code" && (
                  <div className="row">
                    <button type="button" className="btn quiet sm" onClick={() => codeFile.current?.click()}>
                      从文件选
                    </button>
                    <input
                      ref={codeFile}
                      type="file"
                      hidden
                      accept=".py,.js,.ts,.tsx,.jsx,.go,.rs,.java,.kt,.swift,.c,.h,.cpp,.cs,.rb,.php,.sh,.sql,.json,.yaml,.yml,.toml,.md,.txt,.diff,.patch,text/*"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        e.target.value = "";
                        if (!file) return;
                        void file.text().then((code) => tidy({ ...params, code, title: file.name.slice(0, 60), ...(/\.(diff|patch)$/i.test(file.name) ? { mode: "diff" } : {}) }));
                      }}
                    />
                    <span className="meta">读你电脑上的一个文件，只读文字，不上传。</span>
                  </div>
                )}
                {f.hint && <span className="meta">{f.hint}</span>}
              </div>
            ))}
          <label className="pill" style={{ alignSelf: "flex-start" }}>
            长度
            <select value={seconds} onChange={(e) => setSeconds(Number(e.target.value))}>
              {[...new Set([...LENGTHS, seconds])].sort((a, b) => a - b).map((v) => (
                <option key={v} value={v}>
                  {v} 秒
                </option>
              ))}
            </select>
          </label>
          <BrandKit brand={brand} setBrand={setBrand} saved={saved} changed={brandChanged} busy={action.busy} projectId={project?.id} save={(b) => void action.run(() => call("PUT", `/api/projects/${project!.id}/brand`, b))} />
        </>
      )}

      {tab === "layers" &&
        (block.layers?.length ? (
          <div className="stack" style={{ gap: 6 }}>
            <span className="meta">这个块里的图层。藏起来的不画；“晚出来”是在原来的节奏上往后推几秒（负数是提前）；字可以单独换一种入场，不选就跟着整块。</span>
            {block.layers.map((layer) => {
              const hidden = params[layerKey(layer.id, "hide")] === 1;
              const delay = Number(params[layerKey(layer.id, "delay")]) || 0;
              const look = String(params[layerKey(layer.id, "style")] ?? "");
              return (
                <div key={layer.id} className="row layer-row">
                  <label className="pill">
                    <input type="checkbox" checked={!hidden} onChange={(e) => tidy({ ...params, [layerKey(layer.id, "hide")]: e.target.checked ? 0 : 1 })} />
                    {layer.label}
                  </label>
                  <label className="pill">
                    晚出来
                    <input type="number" step={0.1} min={-1} max={3} value={delay} style={{ width: 56 }} aria-label={`${layer.label}晚出来几秒`} onChange={(e) => tidy({ ...params, [layerKey(layer.id, "delay")]: Number(e.target.value) })} />秒
                  </label>
                  {layer.text && (
                    <label className="pill">
                      入场
                      <select value={look} aria-label={`${layer.label}的入场`} onChange={(e) => tidy({ ...params, [layerKey(layer.id, "style")]: e.target.value })}>
                        <option value="">跟着整块</option>
                        {TEXT_STYLES.map(([v, label]) => (
                          <option key={v} value={v}>
                            {label}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <span className="meta">这个块没有分开的图层，整块一起动。能分图层的是大标题、章节卡、引用、人名条和片尾。</span>
        ))}

      {tab === "code" && (
        <div className="stack" style={{ gap: 6 }}>
          <span className="meta">这个块写成一小段网页的样子，你可以直接改，也可以复制给智能体改好了再贴回来：字写在 data-field 里，每一层是一个 i 标签（data-delay 晚出来几秒、data-style 换入场、hidden 藏起来），section 上的 data-duration 是长度。程序只认这几样，别的写了也不会执行。</span>
          <textarea className="input" aria-label="这个块的网页写法" spellCheck={false} style={{ height: 210, padding: "8px 12px", fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: 12, whiteSpace: "pre", overflowX: "auto" }} value={markup} onChange={(e) => setDraft(e.target.value)} />
          <div className="row">
            <button
              type="button"
              className="btn sm primary"
              disabled={draft === null}
              onClick={() => {
                try {
                  const next = readMotionMarkup(blockId, draft!, params, seconds);
                  setParams(next.params);
                  setSeconds(next.seconds);
                  setDraft(null);
                  setCodeError(null);
                } catch (error) {
                  setCodeError((error as Error).message);
                }
              }}
            >
              照这段改
            </button>
            {draft !== null && (
              <button type="button" className="btn quiet sm" onClick={() => (setDraft(null), setCodeError(null))}>
                不改了
              </button>
            )}
          </div>
          {codeError && <div className="notice warn">{codeError}</div>}
        </div>
      )}

      <ErrorNote error={action.error} />
      <button type="button" className="btn primary" disabled={action.busy} onClick={() => void add()}>
        {progress ?? (target ? "重新渲染并换掉" : `渲染并加到时间线（第 ${play.time.toFixed(1)} 秒）`)}
      </button>
      <div className="row">
        <span className="meta">也可以存成</span>
        <label className="pill">
          单张图
          <select value={still} onChange={(e) => setStill(e.target.value as "timeline" | "4k")} aria-label="单张图的尺寸">
            <option value="timeline">
              {timeline.width}×{timeline.height}
            </option>
            <option value="4k">4K</option>
          </select>
        </label>
        <button type="button" className="btn sm" disabled={action.busy} onClick={() => void action.run(saveStill)}>
          存预览停着的这一刻
        </button>
        <button type="button" className="btn sm" disabled={action.busy} onClick={() => void saveGif()}>
          存成动图
        </button>
        {gif && (
          <a className="btn sm primary" href={gif} download={`${block.label}.gif`}>
            下载动图
          </a>
        )}
      </div>
      <span className="meta">放进时间线的是带透明底的视频；动图最多每秒 15 帧、最宽 960，颜色会少一些，用来发给别人看。</span>
    </div>
  );
}

function motionName(blockId: string, params: MotionParams): string {
  const block = MOTION_BLOCKS.find((b) => b.id === blockId)!;
  const first = block.fields.find((f) => f.type === "text" || f.type === "lines");
  return (first ? String(params[first.key] ?? "") : "").split("\n")[0]!.slice(0, 12) || block.label;
}

function BrandKit({ brand, setBrand, saved, changed, busy, projectId, save }: { brand: Brand; setBrand: (b: Brand) => void; saved: Brand; changed: boolean; busy: boolean; projectId?: string; save: (b: Brand) => void }) {
  return (
    <>
      <div className="hr" />
      <div className="stack">
        <span className="name">品牌套件</span>
        <span className="meta">这个项目里所有动效共用的颜色和字体。已经放上时间线的动效不会跟着变，要改得重新渲染。</span>
        <div className="row">
          {(
            [
              ["primary", "主色"],
              ["accent", "点缀"],
              ["onPrimary", "主色上的字"],
              ["text", "画面上的字"],
            ] as const
          ).map(([key, label]) => (
            <label key={key} className="pill">
              {label}
              <input type="color" value={brand[key]} onChange={(e) => setBrand({ ...brand, [key]: e.target.value })} style={{ width: 26, height: 20, border: "none", background: "none", padding: 0 }} />
            </label>
          ))}
          <label className="pill">
            字体
            <select value={brand.font} onChange={(e) => setBrand({ ...brand, font: e.target.value as BrandFont })}>
              {Object.entries(BRAND_FONT_LABEL).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="row">
          <button type="button" className="btn sm" disabled={!changed || !projectId || busy} onClick={() => save(brand)}>
            存成这个项目的品牌套件
          </button>
          {changed && (
            <button type="button" className="btn quiet sm" onClick={() => setBrand(saved)}>
              还原
            </button>
          )}
        </div>
        <span className="meta">字体用的是这台电脑上装的字体。换一台没装这个字体的电脑渲染，字形会不一样。</span>
      </div>
    </>
  );
}

/* ───────────────────────── 别的来源也能变成动效 ───────────────────────── */

/** 把几段动效一段接一段渲染出来，放到一条新的“动效”轨上，从 start 秒开始。 */
async function placeBlocks(timeline: Timeline, blocks: PlannedBlock[], brand: Brand, start: number, onProgress: (text: string) => void): Promise<void> {
  const trackId = `v-fx-${Math.random().toString(36).slice(2, 8)}`;
  const ops: unknown[] = [{ type: "add_track", kind: "video", id: trackId, name: "动效" }];
  let at = Math.round(start * 100) / 100;
  for (const [i, one] of blocks.entries()) {
    const made = await renderMotion({ block: one.block, params: one.params, brand, width: timeline.width, height: timeline.height, fps: timeline.fps, seconds: one.seconds, onProgress: (text) => onProgress(`第 ${i + 1} / ${blocks.length} 段：${text}`) });
    ops.push({ type: "add_clip", kind: "video", src: made.url, trackId, start: at, sourceDuration: made.seconds, hasAudio: false, name: motionName(one.block, one.params), motion: { block: one.block, params: one.params, brand } });
    at = Math.round((at + made.seconds) * 100) / 100;
  }
  await call("POST", `/api/timelines/${timeline.id}/ops`, { ops });
}

/** 排好的几段：每段能拿到上面去改，也能整串放进时间线。 */
function Planned({ blocks, timeline, play, onDone }: { blocks: PlannedBlock[]; timeline: Timeline; play: Playback; onDone: () => void }) {
  const { project } = useApp();
  const brand: Brand = { ...DEFAULT_BRAND, ...project?.brand };
  const action = useAction();
  const [progress, setProgress] = useState<string | null>(null);
  const total = blocks.reduce((n, b) => n + b.seconds, 0);
  return (
    <div className="stack" style={{ gap: 6 }}>
      {blocks.map((b, i) => (
        <div key={i} className="row between planned">
          <span>
            <span className="tag">{MOTION_BLOCKS.find((x) => x.id === b.block)?.label}</span> {motionName(b.block, b.params)} <span className="meta">{b.seconds} 秒</span>
          </span>
          <button type="button" className="btn quiet sm" onClick={() => (window.dispatchEvent(new CustomEvent(LOAD_EVENT, { detail: b })), window.scrollTo({ top: 0, behavior: "smooth" }))}>
            拿到上面改
          </button>
        </div>
      ))}
      <ErrorNote error={action.error} />
      <button
        type="button"
        className="btn primary sm"
        style={{ alignSelf: "flex-start" }}
        disabled={action.busy}
        onClick={() =>
          void action.run(async () => {
            try {
              await placeBlocks(timeline, blocks, brand, play.time, setProgress);
              onDone();
            } finally {
              setProgress(null);
            }
          })
        }
      >
        {progress ?? `一段接一段放进时间线（第 ${play.time.toFixed(1)} 秒起，共 ${Math.round(total * 10) / 10} 秒）`}
      </button>
    </div>
  );
}

function Sources({ timeline, state, play, page }: { timeline: Timeline; state: AppState; play: Playback; page: boolean }) {
  return (
    <section className="card" aria-label="别的来源也能变成动效">
      <span className="name">别的来源也能变成动效</span>
      <FromPage timeline={timeline} play={play} open={page} />
      <FromReference state={state} />
      <FromSlides />
      <FromDiff timeline={timeline} play={play} />
    </section>
  );
}

function FromPage({ timeline, play, open }: { timeline: Timeline; play: Playback; open: boolean }) {
  const [url, setUrl] = useState("");
  const box = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (open) box.current?.scrollIntoView({ block: "center" });
  }, [open]);
  const [result, setResult] = useState<{ info: { title: string; description: string; points: string[]; site: string }; blocks: PlannedBlock[] } | null>(null);
  const action = useAction();
  return (
    <details className="source" ref={box} open={open || undefined}>
      <summary>贴一个网址，做成产品介绍</summary>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          void action.run(async () => setResult(await call("POST", "/api/motion/from-page", { url })));
        }}
      >
        <input className="input" style={{ flex: 1 }} aria-label="网址" placeholder="https://" value={url} onChange={(e) => setUrl(e.target.value)} />
        <button type="submit" className="btn sm" disabled={action.busy || !url.trim()}>
          {action.busy ? "正在读…" : "读这一页"}
        </button>
      </form>
      <span className="meta">本机服务去取这一页，只读里面的文字（标题、简介、小标题），不执行网页里的脚本、不取图片；指向本机和内网的地址不取。要登录才能看、或者内容是脚本加载出来的页面读不到多少。读出来排成大标题、要点、片尾三段，不用模型。</span>
      <ErrorNote error={action.error} />
      {result && (
        <>
          <span className="meta">
            读到：{result.info.title}
            {result.info.description ? ` — ${result.info.description}` : ""}
            {result.info.points.length ? `；要点 ${result.info.points.length} 条` : "；没找到小标题，只做了标题和片尾"}
          </span>
          <Planned blocks={result.blocks} timeline={timeline} play={play} onDone={() => setResult(null)} />
        </>
      )}
    </details>
  );
}

function FromReference({ state }: { state: AppState }) {
  const { project } = useApp();
  const mine = state.references.filter((r) => r.projectId === project?.id && r.status !== "working");
  const [picked, setPicked] = useState("");
  const [made, setMade] = useState<{ timeline: Timeline; shots: number; measured: boolean } | null>(null);
  const [step, setStep] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const action = useAction();
  const make = (body: unknown) =>
    action.run(async () => {
      try {
        setStep("正在量切点、拆镜头…");
        setMade(await call("POST", "/api/timelines/from-reference", body));
      } finally {
        setStep(null);
      }
    });
  return (
    <details className="source">
      <summary>把参考片还原成能改的工程</summary>
      <span className="meta">按参考片的切点拆成一个个镜头放上一条新时间线，声音单独一条，每一刀打一个标记。然后在时间线里选中一个镜头点“换素材”换成自己的，节奏就照着参考片。只还原切点和声音：参考片里的字、特效、调色不会变成能改的东西。量切点用 ffmpeg，不用模型。</span>
      <div className="row">
        {mine.length > 0 && (
          <>
            <select className="input" style={{ flex: 1 }} aria-label="拆过的参考片" value={picked} onChange={(e) => setPicked(e.target.value)}>
              <option value="">选一条拆过的参考片…</option>
              {mine.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}（{r.seconds} 秒{r.stats ? `，${r.stats.shots} 个镜头` : ""}）
                </option>
              ))}
            </select>
            <button type="button" className="btn sm" disabled={!picked || action.busy || !state.ffmpeg.available} onClick={() => void make({ referenceId: picked })}>
              还原
            </button>
            <span className="meta">或者</span>
          </>
        )}
        <button type="button" className="btn sm" disabled={action.busy || !project || !state.ffmpeg.available} onClick={() => file.current?.click()}>
          {step ?? "选一条视频"}
        </button>
        <input
          ref={file}
          type="file"
          hidden
          accept="video/*"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (!f || !project) return;
            void action.run(async () => {
              setStep("正在传…");
              try {
                const saved = await upload(f);
                setStep("正在量切点、拆镜头…");
                setMade(await call("POST", "/api/timelines/from-reference", { projectId: project.id, src: saved.url, name: f.name.replace(/\.[^.]+$/, "") }));
              } finally {
                setStep(null);
              }
            });
          }}
        />
      </div>
      {!state.ffmpeg.available && <div className="notice warn">要装了 ffmpeg 才能量切点。</div>}
      <ErrorNote error={action.error} />
      {made && (
        <div className="notice">
          新时间线“{made.timeline.title}”：{made.shots} 个镜头{made.measured ? "（刚量的切点）" : "（用拆片时量好的切点）"}。{" "}
          <Link to="/edit" onClick={() => rememberTimeline(made.timeline.id)}>
            去时间线里换素材
          </Link>
        </div>
      )}
    </details>
  );
}

function FromSlides() {
  const { project } = useApp();
  const [files, setFiles] = useState<File[]>([]);
  const [notes, setNotes] = useState("");
  const [ratio, setRatio] = useState("16:9");
  const [made, setMade] = useState<Timeline | null>(null);
  const [step, setStep] = useState<string | null>(null);
  const action = useAction();
  const plan = files.length ? slidePlan(splitNotes(notes, files.length)) : [];
  const total = plan.reduce((n, p) => n + p.seconds, 0);
  const make = () =>
    action.run(async () => {
      try {
        const timeline = await call<Timeline>("POST", "/api/timelines", { projectId: project!.id, title: files[0]!.name.replace(/[-_ ]?\d*\.[^.]+$/, "") || "讲解视频", ratio });
        const ops: unknown[] = [];
        for (const [i, f] of files.entries()) {
          setStep(`正在传第 ${i + 1} / ${files.length} 页`);
          const saved = await upload(f);
          ops.push({ type: "add_clip", kind: "image", src: saved.url, trackId: "v1", start: plan[i]!.start, duration: plan[i]!.seconds, name: `第 ${i + 1} 页` });
        }
        const lines = plan.flatMap((p) => p.lines);
        if (lines.length) {
          setStep("正在做字幕…");
          ops.push(...(await subtitleOps(lines, timeline.width, timeline.height)));
        }
        setStep("正在放上时间线…");
        await call("POST", `/api/timelines/${timeline.id}/ops`, { ops });
        setMade(timeline);
        setFiles([]);
      } finally {
        setStep(null);
      }
    });
  return (
    <details className="source">
      <summary>把演示稿做成带讲解的视频</summary>
      <span className="meta">程序不直接读 .pptx / .key：先在 PowerPoint、Keynote 或 WPS 里“导出为图片”，把那些图选进来（按文件名排顺序），再把每一页的讲稿贴进来，一页一段，用单独一行的 --- 或空行隔开。每页停多久按讲稿的字数算（每秒约 4.5 个字，最少 3 秒），讲稿变成字幕。</span>
      <div className="row">
        <label className="btn sm">
          选导出的图片
          <input type="file" hidden multiple accept="image/*" onChange={(e) => (setFiles([...(e.target.files ?? [])].sort((a, b) => a.name.localeCompare(b.name, "zh", { numeric: true }))), (e.target.value = ""))} />
        </label>
        <span className="meta">{files.length ? `${files.length} 页` : "还没选"}</span>
        <label className="pill">
          画面
          <select value={ratio} onChange={(e) => setRatio(e.target.value)}>
            {["16:9", "4:3", "1:1", "9:16"].map((r) => (
              <option key={r}>{r}</option>
            ))}
          </select>
        </label>
      </div>
      <textarea className="input" aria-label="每一页的讲稿" placeholder={"第一页的讲稿\n---\n第二页的讲稿"} style={{ height: 110, padding: "8px 12px" }} value={notes} onChange={(e) => setNotes(e.target.value)} />
      {files.length > 0 && (
        <span className="meta">
          {plan.map((p, i) => `第 ${i + 1} 页 ${p.seconds} 秒`).join("，")}；一共 {Math.round(total * 10) / 10} 秒，字幕 {plan.reduce((n, p) => n + p.lines.length, 0)} 行。
        </span>
      )}
      <ErrorNote error={action.error} />
      <button type="button" className="btn sm primary" style={{ alignSelf: "flex-start" }} disabled={!files.length || !project || action.busy} onClick={() => void make()}>
        {step ?? "做成一条新时间线"}
      </button>
      {made && (
        <div className="notice">
          做好了：新时间线“{made.title}”。{" "}
          <Link to="/edit" onClick={() => rememberTimeline(made.id)}>
            打开看看
          </Link>
          {"；要配旁白，"}
          <Link to="/edit/delivery" onClick={() => rememberTimeline(made.id)}>
            去交付里“按字幕配音”
          </Link>
          （要接一个配音模型）。
        </div>
      )}
    </details>
  );
}

function FromDiff({ timeline, play }: { timeline: Timeline; play: Playback }) {
  const [diff, setDiff] = useState("");
  const [title, setTitle] = useState("这次更新");
  const [blocks, setBlocks] = useState<PlannedBlock[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  return (
    <details className="source">
      <summary>代码改动做成更新说明</summary>
      <span className="meta">贴一次改动（git diff 或 git show 的输出），排成：标题、改了哪些文件、每个文件一段改动前后对比（最多 4 个文件，每段最多 40 行）。只当文字读，不用模型。</span>
      <input className="input" aria-label="标题" value={title} onChange={(e) => setTitle(e.target.value)} />
      <textarea className="input" aria-label="改动" spellCheck={false} placeholder={"diff --git a/plan.py b/plan.py\n@@ -1,3 +1,3 @@\n-    return now.hour >= 15\n+    return now.hour >= 14"} style={{ height: 130, padding: "8px 12px", fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: 12, whiteSpace: "pre" }} value={diff} onChange={(e) => setDiff(e.target.value)} />
      <button
        type="button"
        className="btn sm"
        style={{ alignSelf: "flex-start" }}
        disabled={!diff.trim()}
        onClick={() => {
          try {
            setBlocks(diffBlocks(diff, title.trim() || "这次更新"));
            setError(null);
          } catch (e) {
            setBlocks(null);
            setError((e as Error).message);
          }
        }}
      >
        排成几段
      </button>
      {error && <div className="notice warn">{error}</div>}
      {blocks && <Planned blocks={blocks} timeline={timeline} play={play} onDone={() => setBlocks(null)} />}
    </details>
  );
}
