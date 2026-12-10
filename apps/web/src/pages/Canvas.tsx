import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Link, useSearchParams } from "react-router";
import { ASSET_KIND_LABEL, CAMERA_MOVES, CANVAS_BACKGROUNDS, NODE_TYPE_LABEL, SHOT_SIZES, SIZE_SPREAD, composeNode, referenceHint, sizeSpreadOps, upstreamIds, insertMention, mentionAt, mentionChoices, copyNodes, parentsOf, type CanvasClip, storyboardMembers, linkProblem, type CanvasDoc, type CanvasNode, type CanvasNodeType, type ChatSession, type Task } from "@super-media/core";
import { call, upload, useAction, useApp, type AppState } from "../api";
import { Helper } from "../pickers";
import { ErrorNote, Icon, Media, Num, Seg, StatusTag, Sticker } from "../ui";
import { voicesOf } from "./Audio";
import { Thread } from "./Lab";
import { ResultCard } from "./QuickGenerate";

const RATIOS = ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"];
type View = { x: number; y: number; k: number };

/** 节点现在显示的图：直接放上来的，或者任务结果里的主图。 */
function imageOf(node: CanvasNode, tasks: Task[]): string | undefined {
  if (node.src) return node.src;
  const task = tasks.find((t) => t.id === node.taskId);
  return task?.outputs[(node.pick ?? 1) - 1]?.url ?? task?.outputs[0]?.url;
}

export function Canvas() {
  const { state, project } = useApp();
  // 从搜索框跳过来时地址里带着要打开哪张画布。
  const [params, setParams] = useSearchParams();
  const [picked, setPicked] = useState<string | null>(() => params.get("canvas"));
  useEffect(() => {
    const wanted = params.get("canvas");
    if (wanted) setPicked(wanted);
  }, [params]);
  // 快速生成“从模板开始 · 文字生图”：新开一张画布，放好一个文本节点连着一个出 4 张的图片节点。
  const starting = useRef(false);
  useEffect(() => {
    if (params.get("start") !== "text-image" || !project || starting.current) return;
    starting.current = true;
    setParams((p) => (p.delete("start"), p), { replace: true });
    void (async () => {
      const made = await call<CanvasDoc>("POST", "/api/canvases", { projectId: project.id, title: "文字生图" });
      await call("POST", `/api/canvases/${made.id}/ops`, {
        ops: [
          { type: "add_node", nodeType: "text", id: "start-text", title: "想要的画面", text: "", x: 80, y: 120 },
          { type: "add_node", nodeType: "image", id: "start-image", title: "出 4 张", count: 4, x: 420, y: 80 },
          { type: "connect", from: "start-text", to: "start-image" },
        ],
      });
      setPicked(made.id);
    })().catch(() => {
      starting.current = false;
    });
  }, [params, project, setParams]);
  const action = useAction();
  if (!state || !project) return <main className="lab" aria-busy="true" />;

  const docs = state.canvases.filter((c) => c.projectId === project.id);
  const doc = docs.find((c) => c.id === picked) ?? docs[0] ?? null;
  const create = () =>
    action.run(async () => {
      const made = await call<CanvasDoc>("POST", "/api/canvases", { projectId: project.id, title: "" });
      setPicked(made.id);
    });

  if (!doc) {
    return (
      <main className="page">
        <section className="card" style={{ flex: 1, alignItems: "flex-start" }}>
          <h1 className="title-xl">用节点搭一条生成流程</h1>
          <p className="muted">文本节点写提示词，连到图片节点上就会带进去；图片连到图片，上游那张会当参考。搭好的流程可以反复改、反复跑。</p>
          <button type="button" className="btn primary" onClick={() => void create()} disabled={action.busy}>
            <Icon name="plus" size={14} />
            新建一张画布
          </button>
          <ErrorNote error={action.error} />
        </section>
      </main>
    );
  }
  return <Board key={doc.id} doc={doc} docs={docs} state={state} onPick={setPicked} onCreate={() => void create()} />;
}

/** 复制的节点放在这里。同一个浏览器标签页里换一张画布也还在，所以能跨画布粘贴。 */
let clipboard: CanvasClip | null = null;

function Board({ doc, docs, state, onPick, onCreate }: { doc: CanvasDoc; docs: CanvasDoc[]; state: AppState; onPick: (id: string) => void; onCreate: () => void }) {
  const [view, setView] = useState<View>({ x: 40, y: 40, k: 1 });
  const [selected, setSelected] = useState<string[]>([]);
  const [drag, setDrag] = useState<{ ids: string[]; dx: number; dy: number } | null>(null);
  const [link, setLink] = useState<{ from: string; x: number; y: number } | null>(null);
  const [side, setSide] = useState<"props" | "assistant" | "history">("props");
  /** 框选模式：开着的时候在空白处拖是画框选节点，不是平移。按住 Shift 拖也一样。 */
  const [marqueeMode, setMarqueeMode] = useState(false);
  const [marquee, setMarquee] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [map, setMap] = useState(true);
  const [copied, setCopied] = useState(clipboard?.nodes.length ?? 0);
  const stage = useRef<HTMLDivElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const action = useAction();

  // 拖动时先在本地挪，松手后把结果交给服务端；服务端的新版本回来后本地的偏移就不要了。
  useEffect(() => setDrag(null), [doc.revision]);
  useEffect(() => setSelected((ids) => ids.filter((id) => doc.nodes.some((n) => n.id === id))), [doc.nodes]);

  const ops = (list: unknown[]) => action.run(() => call("POST", `/api/canvases/${doc.id}/ops`, { ops: list }));
  const post = (path: string) => action.run(() => call("POST", `/api/canvases/${doc.id}${path}`));
  const shown = useMemo(() => {
    if (!drag) return doc.nodes;
    const moving = new Set(drag.ids);
    return doc.nodes.map((n) => (moving.has(n.id) || (n.groupId && moving.has(n.groupId)) ? { ...n, x: n.x + drag.dx, y: n.y + drag.dy } : n));
  }, [doc.nodes, drag]);
  const byId = new Map(shown.map((n) => [n.id, n]));
  const single = selected.length === 1 ? doc.nodes.find((n) => n.id === selected[0]) : undefined;

  /** 屏幕上的点换成画布里的坐标。 */
  const toWorld = (clientX: number, clientY: number) => {
    const box = stage.current!.getBoundingClientRect();
    return { x: (clientX - box.left - view.x) / view.k, y: (clientY - box.top - view.y) / view.k };
  };
  const centre = () => {
    const box = stage.current?.getBoundingClientRect();
    return box ? { x: (box.width / 2 - view.x) / view.k, y: (box.height / 2 - view.y) / view.k } : { x: 80, y: 80 };
  };
  const zoom = (k: number) => {
    const box = stage.current!.getBoundingClientRect();
    const next = Math.min(2, Math.max(0.25, k));
    const cx = box.width / 2;
    const cy = box.height / 2;
    setView((v) => ({ k: next, x: cx - ((cx - v.x) / v.k) * next, y: cy - ((cy - v.y) / v.k) * next }));
  };

  /** 把所有节点放进视野里。 */
  const fit = () => {
    const box = stage.current?.getBoundingClientRect();
    if (!box || doc.nodes.length === 0) return setView({ x: 40, y: 40, k: 1 });
    const left = Math.min(...doc.nodes.map((n) => n.x));
    const top = Math.min(...doc.nodes.map((n) => n.y));
    const right = Math.max(...doc.nodes.map((n) => n.x + n.w));
    const bottom = Math.max(...doc.nodes.map((n) => n.y + Math.max(n.h, 320)));
    const k = Math.min(1, Math.max(0.25, Math.min((box.width - 80) / (right - left), (box.height - 80) / (bottom - top))));
    setView({ k, x: (box.width - (right - left) * k) / 2 - left * k, y: Math.max(30, (box.height - (bottom - top) * k) / 2) - top * k });
  };
  // 打开画布时先看到全貌。
  useEffect(fit, []); // eslint-disable-line react-hooks/exhaustive-deps

  const add = (type: CanvasNodeType, extra: Record<string, unknown> = {}) => {
    const c = centre();
    const id = `${type}-${Math.random().toString(36).slice(2, 8)}`;
    // 稍微错开一点，连着加几个不会完全叠在一起。
    const jitter = (doc.nodes.length % 5) * 24;
    void ops([{ type: "add_node", nodeType: type, id, x: Math.round(c.x - 130 + jitter), y: Math.round(c.y - 100 + jitter), ...extra }]).then((ok) => ok && setSelected([id]));
  };
  const addUpload = (file: File) =>
    action.run(async () => {
      const saved = await upload(file);
      const c = centre();
      await call("POST", `/api/canvases/${doc.id}/ops`, { ops: [{ type: "add_node", nodeType: "image", title: file.name.replace(/\.[^.]+$/, "").slice(0, 40) || "上传的图片", src: saved.url, x: Math.round(c.x - 140), y: Math.round(c.y - 150) }] });
    });

  /** 按上下游分列排开：没有上游的在最左，每往下游一层右移一列。分组里的节点不动。 */
  const tidy = () => {
    const free = doc.nodes.filter((n) => n.type !== "group" && !n.groupId);
    const depth = new Map<string, number>();
    const depthOf = (id: string): number => {
      if (depth.has(id)) return depth.get(id)!;
      const d = Math.max(-1, ...doc.edges.filter((e) => e.to === id).map((e) => depthOf(e.from))) + 1;
      depth.set(id, d);
      return d;
    };
    const columns = new Map<number, CanvasNode[]>();
    for (const n of free) columns.set(depthOf(n.id), [...(columns.get(depthOf(n.id)) ?? []), n]);
    const items: Array<{ id: string; x: number; y: number }> = [];
    let x = 80;
    for (const d of [...columns.keys()].sort((a, b) => a - b)) {
      let y = 80;
      const column = columns.get(d)!.sort((a, b) => a.y - b.y);
      for (const n of column) {
        items.push({ id: n.id, x, y });
        y += n.h + 40;
      }
      x += Math.max(...column.map((n) => n.w)) + 80;
    }
    if (items.length) void ops([{ type: "move_nodes", items }]);
  };

  const copy = () => {
    const clip = copyNodes(doc, selected);
    if (!clip.nodes.length) return;
    clipboard = clip;
    setCopied(clip.nodes.length);
  };
  const paste = () => {
    if (!clipboard) return;
    const c = centre();
    const before = new Set(doc.nodes.map((n) => n.id));
    void action.run(async () => {
      const next = await call<CanvasDoc>("POST", `/api/canvases/${doc.id}/paste`, { clip: clipboard, x: Math.round(c.x - 140), y: Math.round(c.y - 120) });
      setSelected(next.nodes.filter((n) => !before.has(n.id)).map((n) => n.id));
    });
  };
  const duplicate = () => {
    const clip = copyNodes(doc, selected);
    if (!clip.nodes.length) return;
    const left = Math.min(...clip.nodes.map((n) => n.x));
    const top = Math.min(...clip.nodes.map((n) => n.y));
    const before = new Set(doc.nodes.map((n) => n.id));
    void action.run(async () => {
      const next = await call<CanvasDoc>("POST", `/api/canvases/${doc.id}/paste`, { clip, x: left + 40, y: top + 40 });
      setSelected(next.nodes.filter((n) => !before.has(n.id)).map((n) => n.id));
    });
  };

  /** 在空白处拖出一个框，框到的节点都选中。按住 Shift 是在原来选中的基础上加。 */
  const startMarquee = (e: ReactPointerEvent) => {
    const from = toWorld(e.clientX, e.clientY);
    const keep = e.shiftKey && marqueeMode ? selected : [];
    let box = { x: from.x, y: from.y, w: 0, h: 0 };
    const move = (m: PointerEvent) => {
      const to = toWorld(m.clientX, m.clientY);
      box = { x: Math.min(from.x, to.x), y: Math.min(from.y, to.y), w: Math.abs(to.x - from.x), h: Math.abs(to.y - from.y) };
      setMarquee(box);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      setMarquee(null);
      if (box.w < 4 && box.h < 4) return setSelected(keep);
      const hit = doc.nodes.filter((n) => n.type !== "group" && n.x < box.x + box.w && n.x + n.w > box.x && n.y < box.y + box.h && n.y + n.h > box.y).map((n) => n.id);
      setSelected([...new Set([...keep, ...hit])]);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const startPan = (e: ReactPointerEvent) => {
    if (e.target !== e.currentTarget && !(e.target as HTMLElement).classList.contains("world")) return;
    if (e.button === 0 && (marqueeMode || e.shiftKey)) return startMarquee(e);
    setSelected([]);
    const from = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y };
    const move = (m: PointerEvent) => setView((v) => ({ ...v, x: from.vx + m.clientX - from.x, y: from.vy + m.clientY - from.y }));
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const startDrag = (e: ReactPointerEvent, node: CanvasNode) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const ids = e.shiftKey ? (selected.includes(node.id) ? selected.filter((id) => id !== node.id) : [...selected, node.id]) : selected.includes(node.id) ? selected : [node.id];
    setSelected(ids);
    if (e.shiftKey) return;
    const from = { x: e.clientX, y: e.clientY };
    let moved = { dx: 0, dy: 0 };
    const move = (m: PointerEvent) => {
      moved = { dx: Math.round((m.clientX - from.x) / view.k), dy: Math.round((m.clientY - from.y) / view.k) };
      if (Math.abs(moved.dx) + Math.abs(moved.dy) > 2) setDrag({ ids, ...moved });
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      if (Math.abs(moved.dx) + Math.abs(moved.dy) <= 2) return setDrag(null);
      // 成员跟着分组走，所以同时选中分组和它的成员时只发分组的移动。
      const movingGroups = new Set(ids.filter((id) => doc.nodes.find((n) => n.id === id)?.type === "group"));
      const items = ids.filter((id) => !movingGroups.has(doc.nodes.find((n) => n.id === id)?.groupId ?? "")).map((id) => ({ id, ...moved }));
      void ops([{ type: "move_nodes", items }]).then((ok) => !ok && setDrag(null));
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const startLink = (e: ReactPointerEvent, node: CanvasNode) => {
    e.stopPropagation();
    e.preventDefault();
    setLink({ from: node.id, ...toWorld(e.clientX, e.clientY) });
    const move = (m: PointerEvent) => setLink({ from: node.id, ...toWorld(m.clientX, m.clientY) });
    const up = (m: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      setLink(null);
      const target = (document.elementFromPoint(m.clientX, m.clientY) as HTMLElement | null)?.closest<HTMLElement>("[data-node]")?.dataset.node;
      if (target && target !== node.id) void ops([{ type: "connect", from: node.id, to: target }]);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const onKey = (e: React.KeyboardEvent) => {
    const tag = (e.target as HTMLElement).tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if ((e.key === "Delete" || e.key === "Backspace") && selected.length) {
      e.preventDefault();
      void ops([{ type: "delete_nodes", ids: selected }]);
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
      e.preventDefault();
      void post("/undo");
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
      e.preventDefault();
      setSelected(doc.nodes.filter((n) => n.type !== "group").map((n) => n.id));
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c" && selected.length) copy();
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "v" && clipboard) {
      e.preventDefault();
      paste();
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "d" && selected.length) {
      e.preventDefault();
      duplicate();
    }
    if (e.key === "Escape") setSelected([]);
  };

  const groupable = selected.length >= 1 && selected.every((id) => doc.nodes.find((n) => n.id === id)?.type !== "group");
  const group = (storyboard: boolean) => void ops([{ type: "group", ids: selected, title: storyboard ? "分镜组" : "分组", storyboard }]);

  return (
    <main className="lab canvas-page" onKeyDown={onKey}>
      <aside className="card sessions" aria-label="画布列表">
        <button type="button" className="btn" onClick={onCreate}>
          <Icon name="plus" size={14} />
          新画布
        </button>
        <div className="navlist">
          {docs.map((d) => (
            <button key={d.id} type="button" aria-pressed={d.id === doc.id} onClick={() => onPick(d.id)}>
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{d.title}</span>
              <Num>{d.nodes.filter((n) => n.type !== "group").length}</Num>
            </button>
          ))}
        </div>
        <div className="hr" />
        <span className="meta">往画布上加</span>
        <div className="row" style={{ gap: 6 }}>
          <button type="button" className="btn sm" onClick={() => add("text")}>
            文本
          </button>
          <button type="button" className="btn sm" onClick={() => add("script")}>
            剧本
          </button>
          <button type="button" className="btn sm" onClick={() => add("image", { ratio: "1:1", count: 1 })}>
            图片
          </button>
          <button type="button" className="btn sm" onClick={() => add("video", { ratio: "16:9", seconds: 5 })}>
            视频
          </button>
          <button type="button" className="btn sm" onClick={() => add("audio", { audioKind: "speech", title: "配音" })}>
            配音
          </button>
          <button type="button" className="btn sm" onClick={() => add("audio", { audioKind: "music", title: "音乐", seconds: 30 })}>
            音乐
          </button>
          <button type="button" className="btn sm" onClick={() => add("note")}>
            备忘
          </button>
          <button type="button" className="btn sm" title="一个镜头：画面、景别、运镜、台词、时长。连到图片、视频、声音节点上，它们就按这个镜头生成" onClick={() => add("shot", { shotSize: "中景", camera: "static", seconds: 5 })}>
            镜头卡
          </button>
          <button type="button" className="btn sm" title="选一个模型，连到几个节点上，它们就都用这个模型；换模型只改这一处" onClick={() => add("model")}>
            模型卡
          </button>
          <button type="button" className="btn sm" onClick={() => files.current?.click()}>
            上传图片
          </button>
          <input
            ref={files}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void addUpload(file);
            }}
          />
        </div>
        <span className="meta">剧本节点可以把一段文字拆成一个分镜组。</span>
        <Shelf state={state} projectId={doc.projectId} onAdd={(src, title) => {
          const c = centre();
          void ops([{ type: "add_node", nodeType: "image", title, src, x: Math.round(c.x - 140), y: Math.round(c.y - 150) }]);
        }} />
        <ShotBridge doc={doc} state={state} />
        <CanvasMenu doc={doc} />
      </aside>

      <section className="card stage-card" aria-label={`画布 ${doc.title}`}>
        <div className="row between">
          <div className="row">
            <h1 className="sec-title">{doc.title}</h1>
            <span className="meta">
              <Num>{doc.nodes.filter((n) => n.type !== "group").length}</Num> 个节点 · 改动自动保存
            </span>
          </div>
          <div className="row" style={{ gap: 6 }}>
            <button type="button" className="btn sm" disabled={!state.canvasUndo.includes(doc.id) || action.busy} onClick={() => void post("/undo")}>
              撤销
            </button>
            <button type="button" className={`btn sm${marqueeMode ? " primary" : ""}`} aria-pressed={marqueeMode} title="开着的时候，在空白处拖是画框选节点。不开也可以按住 Shift 拖。" onClick={() => setMarqueeMode(!marqueeMode)}>
              框选
            </button>
            <button type="button" className="btn sm" disabled={!selected.length} title="快捷键 Ctrl/⌘ + C。原地复制一份用 Ctrl/⌘ + D" onClick={copy}>
              复制
            </button>
            <button type="button" className="btn sm" disabled={!copied || action.busy} title="贴到画面中间。可以换一张画布再贴。快捷键 Ctrl/⌘ + V" onClick={paste}>
              粘贴{copied ? ` ${copied}` : ""}
            </button>
            <button type="button" className="btn sm" disabled={doc.nodes.length === 0} onClick={tidy}>
              整理
            </button>
            <button type="button" className="btn sm" disabled={!groupable} onClick={() => group(false)}>
              分组
            </button>
            <button type="button" className="btn sm" disabled={!groupable} onClick={() => group(true)}>
              分镜组
            </button>
            <button type="button" className="btn sm" disabled={selected.length === 0} onClick={() => void ops([{ type: "delete_nodes", ids: selected }])}>
              删除
            </button>
            <button type="button" className="btn sm" disabled={doc.nodes.length === 0} onClick={fit}>
              看全部
            </button>
            <span className="row" style={{ gap: 2 }}>
              <button type="button" className="btn sm" aria-label="缩小" onClick={() => zoom(view.k - 0.15)}>
                −
              </button>
              <button type="button" className="btn sm" aria-label="回到原始大小" onClick={() => zoom(1)}>
                <Num>{Math.round(view.k * 100)}%</Num>
              </button>
              <button type="button" className="btn sm" aria-label="放大" onClick={() => zoom(view.k + 0.15)}>
                +
              </button>
            </span>
          </div>
        </div>
        <ErrorNote error={action.error} />
        <div
          ref={stage}
          className={`stage bg-${doc.background ?? state.settings.canvasBackground ?? "dots"}${marqueeMode ? " marquee" : ""}`}
          tabIndex={0}
          aria-label={marqueeMode ? "画布，拖空白处框选" : "画布，拖空白处平移，按住 Shift 拖是框选"}
          onPointerDown={startPan}
          onWheel={(e) => {
            if (e.ctrlKey || e.metaKey) zoom(view.k - e.deltaY * 0.002);
            else setView((v) => ({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY }));
          }}
          // 从左边的素材栏拖过来：在放下的地方加一个图片节点。
          onDragOver={(e) => e.dataTransfer.types.includes(SHELF_TYPE) && e.preventDefault()}
          onDrop={(e) => {
            const raw = e.dataTransfer.getData(SHELF_TYPE);
            if (!raw) return;
            e.preventDefault();
            const item = JSON.parse(raw) as { src: string; title: string };
            const at = toWorld(e.clientX, e.clientY);
            void ops([{ type: "add_node", nodeType: "image", title: item.title, src: item.src, x: Math.round(at.x - 140), y: Math.round(at.y - 40) }]);
          }}
        >
          <div className="world" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})` }}>
            <svg className="edges" aria-hidden="true">
              {doc.edges.map((edge) => {
                const a = byId.get(edge.from);
                const b = byId.get(edge.to);
                return a && b ? <path key={edge.id} d={curve(a.x + a.w, a.y + a.h / 2, b.x, b.y + b.h / 2)} /> : null;
              })}
              {link && byId.get(link.from) && <path className="draft" d={curve(byId.get(link.from)!.x + byId.get(link.from)!.w, byId.get(link.from)!.y + byId.get(link.from)!.h / 2, link.x, link.y)} />}
            </svg>
            {shown.map((node) => (
              <NodeView
                key={node.id}
                node={node}
                doc={doc}
                state={state}
                selected={selected.includes(node.id)}
                onDrag={(e) => startDrag(e, node)}
                onLink={(e) => startLink(e, node)}
                onSelect={() => setSelected([node.id])}
                ops={ops}
              />
            ))}
          </div>
          {marquee && <div className="marquee-box" style={{ left: marquee.x * view.k + view.x, top: marquee.y * view.k + view.y, width: marquee.w * view.k, height: marquee.h * view.k }} aria-hidden="true" />}
          {doc.nodes.length > 0 && (map ? <Minimap nodes={shown} view={view} stage={stage.current} selected={selected} onJump={(x, y) => setView((v) => ({ ...v, x, y }))} onHide={() => setMap(false)} /> : <button type="button" className="btn sm minimap-show" onPointerDown={(e) => e.stopPropagation()} onClick={() => setMap(true)}>小地图</button>)}
          {doc.nodes.length === 0 && <p className="stage-empty">画布是空的。从左边加一个文本和一个图片节点，把文本右边的圆点拖到图片上连起来；或者让右边的助手帮你搭。</p>}
        </div>
      </section>

      <aside className="card side-panel" aria-label="属性和助手">
        <Seg
          label="右侧面板"
          value={side}
          onChange={setSide}
          small
          options={[
            { value: "props", label: selected.length ? `属性 ${selected.length}` : "属性" },
            { value: "assistant", label: "助手" },
            { value: "history", label: "历史" },
          ]}
        />
        {side === "history" ? (
          <History doc={doc} state={state} onPlace={(src, title, kind) => {
            const c = centre();
            void ops([{ type: "add_node", nodeType: kind, title, src, x: Math.round(c.x - 140), y: Math.round(c.y - 150) }]);
          }} />
        ) : side === "props" ? (
          single ? (
            <Inspector key={single.id} node={single} doc={doc} state={state} ops={ops} onTalk={() => setSide("assistant")} />
          ) : (
            <p className="muted">{selected.length > 1 ? `选中了 ${selected.length} 个节点。可以一起拖、分组或删除；按住 Shift 点节点可以加选。` : "点一个节点看它的属性。按住 Shift 点可以多选。"}</p>
          )
        ) : (
          <Assistant doc={doc} state={state} selected={selected} />
        )}
      </aside>
    </main>
  );
}

function curve(x1: number, y1: number, x2: number, y2: number): string {
  const bend = Math.max(40, Math.abs(x2 - x1) / 2);
  return `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`;
}

type Ops = (list: unknown[]) => Promise<boolean>;

function NodeView({ node, doc, state, selected, onDrag, onLink, onSelect, ops }: { node: CanvasNode; doc: CanvasDoc; state: AppState; selected: boolean; onDrag: (e: ReactPointerEvent) => void; onLink: (e: ReactPointerEvent) => void; onSelect: () => void; ops: Ops }) {
  const action = useAction();
  const style = { left: node.x, top: node.y, width: node.w, height: node.type === "group" ? node.h : undefined, minHeight: node.type === "group" ? undefined : node.h };
  const head = (
    <div className="node-head" onPointerDown={onDrag}>
      <span className="tag">{node.storyboard ? "分镜组" : NODE_TYPE_LABEL[node.type]}</span>
      <span className="node-title">{node.title}</span>
      {node.order !== undefined && <span className="tag ink">#{node.order}</span>}
    </div>
  );

  if (node.type === "group") {
    const running = state.canvasRuns.includes(`${doc.id}:${node.id}`);
    const members = storyboardMembers(doc, node.id);
    return (
      <div className={`node group${selected ? " on" : ""}`} style={style} data-group={node.id}>
        <div className="node-head" onPointerDown={onDrag}>
          <span className="tag">{node.storyboard ? "分镜组" : "分组"}</span>
          <span className="node-title">{node.title}</span>
          {node.storyboard && members.length > 0 && (
            <button
              type="button"
              className="btn sm primary"
              style={{ marginLeft: "auto" }}
              disabled={action.busy}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => void action.run(() => call("POST", `/api/canvases/${doc.id}/groups/${node.id}/${running ? "stop" : "run"}`))}
            >
              {running ? "停止" : "整组执行"}
            </button>
          )}
        </div>
        <ErrorNote error={action.error} />
      </div>
    );
  }

  const task = state.tasks.find((t) => t.id === node.taskId);
  const image = imageOf(node, state.tasks);
  const busy = task?.status === "queued" || task?.status === "running";
  const output = task?.outputs[(task.pick ?? node.pick ?? 1) - 1] ?? task?.outputs[0];
  const waiting = <div className={`shot empty${node.type === "audio" ? " slim" : ""}`}>{busy ? (task?.step ?? "排队中") : task?.status === "awaiting_approval" ? "等你确认" : task?.status === "failed" ? "没成功" : "还没生成"}</div>;
  const summary =
    node.type === "audio" && node.audioKind !== "music"
      ? node.text || (parentsOf(doc, node.id).some((p) => p.type === "shot") ? "念镜头卡的台词" : parentsOf(doc, node.id).some((p) => p.type === "text") ? "念上游文本节点的内容" : "没写稿子（可以连一个文本节点）")
      : node.prompt || (node.src ? "直接放上来的图片" : parentsOf(doc, node.id).some((p) => p.type === "shot") ? "按镜头卡生成" : "没写提示词");
  const params = node.type === "video" ? `${node.ratio ?? "16:9"} · ${node.seconds ?? 5} 秒` : node.type === "audio" ? (node.audioKind === "music" ? `音乐 · ${node.seconds ?? 30} 秒` : `配音 · ${node.voice ? (state.assets.find((a) => a.id === node.voice)?.name ?? node.voice) : "没选音色"}`) : `${node.ratio ?? "1:1"} · ${node.count ?? 1} 张`;
  return (
    <div className={`node ${node.type}${selected ? " on" : ""}`} style={style} data-node={node.id} onPointerDown={(e) => e.stopPropagation()} onClick={onSelect}>
      {head}
      {node.type === "image" || node.type === "video" || node.type === "audio" ? (
        <>
          {node.type === "image" ? image ? <img className="shot" src={image} alt={node.title} draggable={false} /> : waiting : output ? <Media output={output} alt={node.title} /> : waiting}
          {task?.status === "running" && (
            <div className="bar busy" aria-hidden="true">
              <div />
            </div>
          )}
          <p className="node-text">{summary}</p>
          <div className="row between">
            {task ? <StatusTag task={task} /> : <span className="meta">{params}</span>}
            {!node.src && (
              <button
                type="button"
                className="btn sm"
                disabled={busy || action.busy}
                onClick={(e) => {
                  e.stopPropagation();
                  void action.run(() => call("POST", `/api/canvases/${doc.id}/nodes/${node.id}/run`));
                }}
              >
                {task ? "再生成" : "生成"}
              </button>
            )}
          </div>
          <ErrorNote error={action.error} />
        </>
      ) : node.type === "model" ? (
        <ModelCard node={node} doc={doc} state={state} ops={ops} />
      ) : (
        <>
          <NodeText node={node} ops={ops} />
          {node.type === "shot" && (
            <p className="meta" style={{ margin: 0 }}>
              {node.shotSize ?? "没写景别"} · {CAMERA_MOVES.find((c) => c.id === node.camera)?.label ?? "没写运镜"} · {node.seconds ?? 5} 秒{node.line ? ` · “${node.line.slice(0, 18)}”` : ""}
            </p>
          )}
        </>
      )}
      {(node.type === "text" || node.type === "image" || node.type === "shot" || node.type === "model") && <button type="button" className="port" aria-label={`从“${node.title}”拖出连线`} title="拖到一个图片节点上，把它连成下游" onPointerDown={onLink} />}
    </div>
  );
}

/** 模型卡：卡上直接选模型。按种类分开列，连着的下游用不了的种类也照样能选，跑的时候会说清楚。 */
function ModelCard({ node, doc, state, ops }: { node: CanvasNode; doc: CanvasDoc; state: AppState; ops: Ops }) {
  const LABEL: Record<string, string> = { image: "图片", video: "视频", speech: "配音", music: "音乐" };
  const models = state.models.filter((m) => m.enabled && m.category in LABEL);
  const chosen = models.find((m) => m.id === node.modelId);
  const used = doc.edges.filter((e) => e.from === node.id).length;
  return (
    <>
      <select className="input sm" aria-label="这张卡用哪个模型" value={chosen?.id ?? ""} onPointerDown={(e) => e.stopPropagation()} onChange={(e) => void ops([{ type: "update_node", id: node.id, modelId: e.target.value, title: models.find((m) => m.id === e.target.value)?.name.slice(0, 40) ?? node.title }])}>
        <option value="">{node.modelId && !chosen ? "原来选的模型不在了" : "选一个模型"}</option>
        {Object.keys(LABEL).map((category) => {
          const list = models.filter((m) => m.category === category);
          return list.length ? (
            <optgroup key={category} label={LABEL[category]}>
              {list.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </optgroup>
          ) : null;
        })}
      </select>
      <span className="meta">{chosen ? `${LABEL[chosen.category]}模型 · ` : ""}{used ? `连着 ${used} 个节点` : "还没连到节点上"}</span>
    </>
  );
}

/** 镜头卡的台词。 */
function LineField({ node, patch }: { node: CanvasNode; patch: (fields: Record<string, unknown>) => void }) {
  const [line, setLine] = useState(node.line ?? "");
  useEffect(() => setLine(node.line ?? ""), [node.line]);
  return (
    <div className="field">
      <label htmlFor="n-line">台词、旁白或音效（可以不写）</label>
      <input id="n-line" className="input" value={line} onChange={(e) => setLine(e.target.value)} onBlur={() => line !== (node.line ?? "") && patch({ line })} />
    </div>
  );
}

/** 镜头表和画布之间来回：把镜头带过来，把画布上的结果写回去。 */
function ShotBridge({ doc, state }: { doc: CanvasDoc; state: AppState }) {
  const scripts = state.scripts.filter((s) => s.projectId === doc.projectId && s.shots.length > 0);
  const [scriptId, setScriptId] = useState("");
  const [sceneId, setSceneId] = useState("");
  const [said, setSaid] = useState("");
  const action = useAction();
  const script = scripts.find((s) => s.id === scriptId) ?? scripts[0];
  const linked = doc.nodes.filter((n) => n.type === "shot" && n.shotId).length;
  if (!script && linked === 0) return <span className="meta">镜头表里有镜头以后，可以把它们带到画布上（每个镜头一张镜头卡，连着参考图、关键帧和视频）。</span>;
  const shots = script ? script.shots.filter((s) => !sceneId || s.sceneId === sceneId) : [];
  return (
    <div className="stack" style={{ gap: 6 }}>
      <div className="hr" />
      <span className="meta">镜头表</span>
      {script && (
        <>
          <div className="row" style={{ gap: 6 }}>
            {scripts.length > 1 && (
              <select className="input sm" aria-label="哪个剧本" value={script.id} onChange={(e) => (setScriptId(e.target.value), setSceneId(""))}>
                {scripts.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.title || "没起名的剧本"}
                  </option>
                ))}
              </select>
            )}
            <select className="input sm" aria-label="哪一场" value={sceneId} onChange={(e) => setSceneId(e.target.value)}>
              <option value="">全部场次</option>
              {script.scenes.filter((sc) => script.shots.some((s) => s.sceneId === sc.id)).map((sc) => (
                <option key={sc.id} value={sc.id}>
                  {sc.title}
                </option>
              ))}
            </select>
          </div>
          <button
            type="button"
            className="btn sm"
            style={{ alignSelf: "flex-start" }}
            disabled={action.busy || shots.length === 0 || shots.length > 20}
            onClick={() => void action.run(async () => (await call("POST", `/api/canvases/${doc.id}/shots`, { scriptId: script.id, shotIds: shots.map((s) => s.id) }), setSaid(`带过来 ${shots.length} 个镜头`)))}
          >
            把 {shots.length} 个镜头带到画布上
          </button>
          {shots.length > 20 && <span className="meta">一次最多带 20 个，先选一场。</span>}
        </>
      )}
      {linked > 0 && (
        <button
          type="button"
          className="btn sm"
          style={{ alignSelf: "flex-start" }}
          disabled={action.busy}
          title="镜头卡上改过的画面、景别、运镜、台词、时长，和它连着的关键帧、视频，写回镜头表"
          onClick={() => void action.run(async () => {
            const r = await call<{ updated: number; missing: number }>("POST", `/api/canvases/${doc.id}/shots/sync`);
            setSaid(`写回了 ${r.updated} 个镜头${r.missing ? `，有 ${r.missing} 张卡对应的镜头已经不在镜头表里了` : r.updated === 0 ? "（没有新的变化）" : ""}`);
          })}
        >
          把 {linked} 张镜头卡写回镜头表
        </button>
      )}
      {said && <span className="meta">{said}</span>}
      <ErrorNote error={action.error} />
    </div>
  );
}

/** 文本和备忘直接在节点上改，离开输入框时保存。 */
function NodeText({ node, ops }: { node: CanvasNode; ops: Ops }) {
  const [text, setText] = useState(node.text ?? "");
  useEffect(() => setText(node.text ?? ""), [node.text]);
  return (
    <textarea
      className="node-input"
      aria-label={`${node.title}的内容`}
      placeholder={node.type === "note" ? "写给自己或同事看的，不会发给模型" : node.type === "script" ? "贴一段剧本，然后在右边点“拆成分镜组”" : node.type === "shot" ? "这个镜头的画面里看得见什么" : "写提示词。连到图片节点上会带进去"}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => text !== (node.text ?? "") && void ops([{ type: "update_node", id: node.id, text }])}
    />
  );
}

function Inspector({ node, doc, state, ops, onTalk }: { node: CanvasNode; doc: CanvasDoc; state: AppState; ops: Ops; onTalk: () => void }) {
  const [title, setTitle] = useState(node.title);
  const [prompt, setPrompt] = useState(node.prompt ?? "");
  useEffect(() => setTitle(node.title), [node.title]);
  useEffect(() => setPrompt(node.prompt ?? ""), [node.prompt]);
  const action = useAction();
  const patch = (fields: Record<string, unknown>) => void ops([{ type: "update_node", id: node.id, ...fields }]);
  const task = state.tasks.find((t) => t.id === node.taskId);
  const parents = parentsOf(doc, node.id);
  const candidates = doc.nodes.filter((n) => n.id !== node.id && !parents.includes(n) && ["text", "image", "shot", "model"].includes(n.type) && !linkProblem(n, node));
  const groups = doc.nodes.filter((n) => n.type === "group");
  const image = imageOf(node, state.tasks);
  const models = state.models.filter((m) => m.category === "image" && m.enabled);
  const composed = node.type === "image" || node.type === "video" || node.type === "audio" ? composeNode(doc, node) : null;

  return (
    <div className="stack" style={{ gap: 10 }}>
      <div className="field">
        <label htmlFor="n-title">{NODE_TYPE_LABEL[node.type]}节点的名字</label>
        <input id="n-title" className="input" value={title} onChange={(e) => setTitle(e.target.value)} onBlur={() => title.trim() && title !== node.title && patch({ title })} />
      </div>

      {node.type === "script" && (
        <>
          <p className="muted">把这段文字拆成镜头，在画布上建一个分镜组，每个镜头一个图片节点，可以整组执行。要认真做一整集（划场、认角色、验收审看），去“分镜 · 剧本划场”。</p>
          <button type="button" className="btn primary sm" style={{ alignSelf: "flex-start" }} disabled={action.busy || !node.text?.trim()} onClick={() => void action.run(() => call("POST", `/api/canvases/${doc.id}/nodes/${node.id}/breakdown`))}>
            {action.busy ? "正在拆" : "拆成分镜组"}
          </button>
        </>
      )}

      {node.type === "group" && (
        <>
          <p className="muted">{node.storyboard ? "分镜组：里面的图片节点按序号一个个执行，某一个没成功不影响后面的，可以单独再试。" : "普通分组：只是把节点圈在一起，方便一起拖。"}</p>
          <div className="row">
            <button type="button" className="btn sm" onClick={() => patch({ storyboard: !node.storyboard })}>
              {node.storyboard ? "改成普通分组" : "改成分镜组"}
            </button>
            <button type="button" className="btn sm" onClick={() => void ops([{ type: "ungroup", id: node.id }])}>
              解散分组
            </button>
          </div>
        </>
      )}

      {node.type === "audio" && node.audioKind !== "music" && <SpeechFields node={node} state={state} patch={patch} />}

      {(node.type === "video" || (node.type === "audio" && node.audioKind === "music")) && (
        <>
          <div className="field">
            <label htmlFor="n-prompt2">{node.type === "video" ? "画面里发生什么" : "风格、乐器、情绪"}</label>
            <MentionField id="n-prompt2" doc={doc} node={node} value={prompt} onChange={setPrompt} onSave={(v) => v !== (node.prompt ?? "") && patch({ prompt: v })} />
          </div>
          <Helper text={prompt} purpose={node.type === "video" ? "video" : "text"} onUse={(next) => (setPrompt(next), patch({ prompt: next }))} />
          <Mentions doc={doc} node={node} prompt={prompt} onInsert={(next) => (setPrompt(next), patch({ prompt: next }))} />
          <div className="row">
            {node.type === "video" && (
              <label className="pill">
                比例
                <select value={node.ratio ?? "16:9"} onChange={(e) => patch({ ratio: e.target.value })}>
                  {RATIOS.map((r) => (
                    <option key={r}>{r}</option>
                  ))}
                </select>
              </label>
            )}
            <label className="pill">
              时长
              <select value={node.seconds ?? (node.type === "video" ? 5 : 30)} onChange={(e) => patch({ seconds: Number(e.target.value) })}>
                {(node.type === "video" ? [3, 4, 5, 6, 8, 10, 12, 15] : [15, 30, 60, 120]).map((n) => (
                  <option key={n} value={n}>
                    {n} 秒
                  </option>
                ))}
              </select>
            </label>
            {node.type === "video" && (
              <label className="pill">
                候选
                <select value={node.count ?? 1} onChange={(e) => patch({ count: Number(e.target.value) })}>
                  {[1, 2, 3, 4].map((n) => (
                    <option key={n} value={n}>
                      {n} 个
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
        </>
      )}

      {node.type === "shot" && (
        <>
          <div className="row">
            <label className="pill">
              景别
              <select value={node.shotSize ?? ""} onChange={(e) => patch({ shotSize: e.target.value })}>
                {!node.shotSize && <option value="">没写</option>}
                {SHOT_SIZES.map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
            </label>
            <label className="pill">
              运镜
              <select value={node.camera ?? "static"} onChange={(e) => patch({ camera: e.target.value })}>
                {CAMERA_MOVES.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="pill">
              时长
              <select value={node.seconds ?? 5} onChange={(e) => patch({ seconds: Number(e.target.value) })}>
                {[...new Set([3, 4, 5, 6, 8, 10, 12, 15, node.seconds ?? 5])].sort((a, b) => a - b).map((n) => (
                  <option key={n} value={n}>
                    {n} 秒
                  </option>
                ))}
              </select>
            </label>
          </div>
          <Helper text={node.text ?? ""} purpose="image" onUse={(next) => patch({ text: next })} />
          <LineField node={node} patch={patch} />
          <p className="meta">连到图片节点：按“景别 + 画面”出图。连到视频节点：按画面出视频，运镜和时长用这张卡的。连到配音节点：念台词。连到这张卡上的参考图、文本和模型卡，下游的节点都用得上。{node.shotId ? "这张卡是从镜头表带过来的，左边可以把结果写回去。" : ""}</p>
        </>
      )}

      {node.type === "model" && <p className="meta">在卡上选一个模型，再把它连到图片、视频、声音节点或者镜头卡上。连上以后那些节点自己选的模型不算数，以这张卡为准。直接连到节点上时，模型的种类要和节点对得上（图片模型接不到视频节点上）；连到镜头卡上时，下游的节点各取种类对得上的那张，所以一张镜头卡可以同时连一张图片模型卡和一张视频模型卡。</p>}

      {node.type === "image" && !node.src && (
        <>
          <div className="field">
            <label htmlFor="n-prompt">提示词</label>
            <MentionField id="n-prompt" doc={doc} node={node} value={prompt} onChange={setPrompt} onSave={(v) => v !== (node.prompt ?? "") && patch({ prompt: v })} />
          </div>
          <Helper text={prompt} purpose="image" onUse={(next) => (setPrompt(next), patch({ prompt: next }))} />
          <Mentions doc={doc} node={node} prompt={prompt} onInsert={(next) => (setPrompt(next), patch({ prompt: next }))} />
          <div className="row">
            <label className="pill">
              比例
              <select value={node.ratio ?? "1:1"} onChange={(e) => patch({ ratio: e.target.value })}>
                {RATIOS.map((r) => (
                  <option key={r}>{r}</option>
                ))}
              </select>
            </label>
            <label className="pill">
              数量
              <select value={node.count ?? 1} onChange={(e) => patch({ count: Number(e.target.value) })}>
                {[1, 2, 3, 4].map((n) => (
                  <option key={n} value={n}>
                    {n} 张
                  </option>
                ))}
              </select>
            </label>
            <label className="pill">
              模型
              <select value={node.modelId || "auto"} onChange={(e) => patch({ modelId: e.target.value })}>
                <option value="auto">自动</option>
                {models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </>
      )}

      {(node.type === "image" || node.type === "video" || node.type === "audio" || node.type === "shot") && (
        <div className="stack">
          <span className="meta">{node.type === "shot" ? "上游（参考图、文本、模型卡：这个镜头下游的节点都用）" : node.type === "video" ? "上游（文本会拼进提示词；一张图是首帧，两张是首帧和尾帧）" : node.type === "audio" ? "上游（文本会接在后面）" : "上游（文本会拼进提示词，图片当参考）"}</span>
          {parents.length === 0 && <span className="muted">还没有连上游。</span>}
          {parents.map((p) => (
            <div key={p.id} className="row between">
              <span className="row" style={{ gap: 6 }}>
                <span className="tag">{NODE_TYPE_LABEL[p.type]}</span>
                {p.title}
              </span>
              <button type="button" className="btn quiet sm" onClick={() => void ops([{ type: "disconnect", from: p.id, to: node.id }])}>
                断开
              </button>
            </div>
          ))}
          {!node.src && candidates.length > 0 && (
            <label className="pill" style={{ alignSelf: "flex-start" }}>
              连一个上游
              <select value="" onChange={(e) => e.target.value && void ops([{ type: "connect", from: e.target.value, to: node.id }])}>
                <option value="">选节点</option>
                {candidates.map((c) => (
                  <option key={c.id} value={c.id}>
                    {NODE_TYPE_LABEL[c.type]} · {c.title}
                  </option>
                ))}
              </select>
            </label>
          )}
          {composed && composed.texts.length > 0 && (
            <details>
              <summary className="meta">看拼好的提示词</summary>
              <pre className="raw" style={{ marginTop: 6 }}>{composed.prompt}</pre>
            </details>
          )}
        </div>
      )}

      {node.type !== "group" && groups.length > 0 && (
        <label className="pill" style={{ alignSelf: "flex-start" }}>
          所在分组
          <select value={node.groupId ?? ""} onChange={(e) => void ops([{ type: "set_group", ids: [node.id], groupId: e.target.value || null }])}>
            <option value="">不在分组里</option>
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.title}
              </option>
            ))}
          </select>
        </label>
      )}
      {node.order !== undefined && (
        <label className="pill" style={{ alignSelf: "flex-start" }}>
          组内序号
          <select value={node.order} onChange={(e) => patch({ order: Number(e.target.value) })}>
            {Array.from({ length: Math.max(node.order, storyboardMembers(doc, node.groupId!).length) }, (_, i) => (
              <option key={i} value={i + 1}>
                {i + 1}
              </option>
            ))}
          </select>
        </label>
      )}

      {(node.type === "image" || node.type === "video" || node.type === "audio") && (
        <div className="row">
          {!node.src && (
            <button type="button" className="btn primary sm" disabled={action.busy || task?.status === "running" || task?.status === "queued"} onClick={() => void action.run(() => call("POST", `/api/canvases/${doc.id}/nodes/${node.id}/run`))}>
              {task ? "再生成一次" : "生成"}
            </button>
          )}
          {image && node.type === "image" && (
            <Link className="btn sm" to={`/canvas/image-tools?src=${encodeURIComponent(image)}&canvas=${doc.id}&node=${node.id}`}>
              用图片工具处理
            </Link>
          )}
          {image && node.type === "image" && (
            <button
              type="button"
              className="btn sm"
              title={`在右边建一个分镜组：${SIZE_SPREAD.map((s) => `${s.title} ${s.ratio}`).join("、")}，都拿这张图当参考，可以整组执行`}
              onClick={() => void ops(sizeSpreadOps(doc, node.id, () => Math.random().toString(36).slice(2, 8)))}
            >
              尺寸延展
            </button>
          )}
        </div>
      )}
      {node.type === "image" && !node.src && composed && composed.images.length > 0 && (
        <div className="field">
          <label htmlFor={`n-strength-${node.id}`}>
            参考强度 <Num>{(node.strength ?? 0.6).toFixed(1)}</Num>
            {node.strength === undefined ? "（没设，按模型默认）" : ""}
          </label>
          <input id={`n-strength-${node.id}`} type="range" min={0.1} max={1} step={0.1} value={node.strength ?? 0.6} onChange={(e) => patch({ strength: Number(e.target.value) })} />
          <span className="meta">上游的“{composed.images[0]!.title}”当参考。接口没有参考强度这个参数，会写成一句话加在提示词后面：{referenceHint(node.strength ?? 0.6)}</span>
        </div>
      )}
      {(node.type === "image" || node.type === "video" || node.type === "audio" || node.type === "text") && <TalkToNode node={node} doc={doc} state={state} onSent={onTalk} />}
      <ErrorNote error={action.error} />

      {task && task.kind === "image" && task.outputs.length > 1 && (
        <div className="stack">
          <span className="meta">点一张设为主图，下游用的是主图</span>
          <div className="row" style={{ gap: 6 }}>
            {task.outputs.map((o, i) => (
              <button key={o.url} type="button" className={`thumb-pick${(node.pick ?? 1) === i + 1 ? " on" : ""}`} aria-pressed={(node.pick ?? 1) === i + 1} aria-label={`第 ${i + 1} 张`} onClick={() => patch({ pick: i + 1 })}>
                <img src={o.url} alt="" />
              </button>
            ))}
          </div>
        </div>
      )}
      {task && <ResultCard task={task} />}
    </div>
  );
}

/** 配音节点的稿子和音色。 */
function SpeechFields({ node, state, patch }: { node: CanvasNode; state: AppState; patch: (fields: Record<string, unknown>) => void }) {
  const [text, setText] = useState(node.text ?? "");
  useEffect(() => setText(node.text ?? ""), [node.text]);
  const tts = state.models.find((m) => m.category === "speech" && m.enabled && m.modes.includes("tts"));
  const voices = [...voicesOf(tts).map((v) => ({ value: v, label: v })), ...state.assets.filter((a) => a.kind === "voice" && !a.deletedAt).map((a) => ({ value: a.id, label: `${a.name}（克隆）` }))];
  return (
    <>
      <div className="field">
        <label htmlFor="n-say">要念的稿子</label>
        <textarea id="n-say" className="input" style={{ height: 96, padding: "8px 12px" }} value={text} onChange={(e) => setText(e.target.value)} onBlur={() => text !== (node.text ?? "") && patch({ text })} />
      </div>
      <Helper text={text} purpose="speech" onUse={(next) => (setText(next), patch({ text: next }))} />
      <label className="pill" style={{ alignSelf: "flex-start" }}>
        音色
        <select value={node.voice ?? ""} onChange={(e) => patch({ voice: e.target.value })}>
          <option value="">选一个</option>
          {voices.map((v) => (
            <option key={v.value} value={v.value}>
              {v.label}
            </option>
          ))}
        </select>
      </label>
      {!tts && <span className="meta">还没有能配音的模型。</span>}
    </>
  );
}

/** 画布的助手：这张画布专用的一段对话，发消息时带上当前选中的节点。 */
function Assistant({ doc, state, selected }: { doc: CanvasDoc; state: AppState; selected: string[] }) {
  const action = useAction();
  const session = state.chats.find((c) => c.canvasId === doc.id);
  const names = selected.flatMap((id) => doc.nodes.find((n) => n.id === id)?.title ?? []);
  if (!state.assistantModelId) {
    return (
      <div className="notice warn stack">
        <span>助手需要一个能调用工具的对话模型。接好后在模型列表里点“测一下”。</span>
        <Link to="/settings/models" className="btn primary sm">
          去接模型
        </Link>
      </div>
    );
  }
  if (!session) {
    return (
      <div className="stack" style={{ gap: 10 }}>
        <p className="muted">助手能看到这张画布上的节点和连线。它想改画布时会先把打算怎么改给你看，你点了“照这样做”才会动。</p>
        <button type="button" className="btn primary" disabled={action.busy} onClick={() => void action.run(() => call<ChatSession>("POST", "/api/chats", { projectId: doc.projectId, canvasId: doc.id }))}>
          叫助手来
        </button>
        <ErrorNote error={action.error} />
      </div>
    );
  }
  return (
    <>
      <span className="meta">{names.length ? `正在看：${names.join("、")}` : "没选节点时，助手看的是整张画布"}</span>
      <Thread session={session} state={state} selected={selected} compact hint="比如：搭一个出产品主图的流程；或者选中一个节点说“把它延展成三个尺寸”。" />
    </>
  );
}

/** 提示词下面的一排小按钮：点一下把“@上游节点的标题”加到提示词末尾。 */
function Mentions({ doc, node, prompt, onInsert }: { doc: CanvasDoc; node: CanvasNode; prompt: string; onInsert: (next: string) => void }) {
  const usable = mentionChoices(doc, node.id);
  if (!usable.length) return null;
  return (
    <div className="row" style={{ gap: 4 }}>
      <span className="meta">点名用上游（也可以在上面直接打 @）：</span>
      {usable.map((p) => (
        <button key={p.id} type="button" className={`pill${prompt.includes(`@${p.title}`) ? " on" : ""}`} title={p.type === "image" ? "在提示词里写 @标题，会换成“图 几”，可以说“把图 1 的人放进图 2 的场景”" : "在提示词里写 @标题，那段文字就在那个位置展开，不再接到最后"} onClick={() => onInsert(prompt.includes(`@${p.title}`) ? prompt : `${prompt}${prompt && !prompt.endsWith(" ") ? " " : ""}@${p.title}`)}>
          @{p.title}
        </button>
      ))}
    </div>
  );
}

/**
 * 写提示词的框：打 @ 的时候在下面列出能点名的上游，上下键挑、回车或 Tab 选、Esc 关。离开输入框时保存。
 */
function MentionField({ id, doc, node, value, onChange, onSave }: { id: string; doc: CanvasDoc; node: CanvasNode; value: string; onChange: (v: string) => void; onSave: (v: string) => void }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [open, setOpen] = useState<{ start: number; query: string } | null>(null);
  const [pick, setPick] = useState(0);
  const choices = open ? mentionChoices(doc, node.id, open.query).slice(0, 8) : [];
  const look = (el: HTMLTextAreaElement) => {
    const m = mentionAt(el.value, el.selectionStart);
    setOpen(m);
    setPick(0);
  };
  const choose = (title: string) => {
    const el = ref.current;
    if (!el || !open) return;
    const next = insertMention(el.value, open.start, el.selectionStart, title);
    onChange(next.text);
    setOpen(null);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(next.caret, next.caret);
    });
  };
  return (
    <div style={{ position: "relative" }}>
      <textarea
        ref={ref}
        id={id}
        className="input"
        style={{ height: 96, padding: "8px 12px" }}
        value={value}
        aria-autocomplete="list"
        aria-expanded={choices.length > 0}
        aria-controls={`${id}-mentions`}
        onChange={(e) => (onChange(e.target.value), look(e.target))}
        onKeyUp={(e) => !["ArrowUp", "ArrowDown", "Enter", "Tab", "Escape"].includes(e.key) && look(e.currentTarget)}
        onClick={(e) => look(e.currentTarget)}
        onKeyDown={(e) => {
          if (!choices.length) return;
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            setPick((p) => (p + (e.key === "ArrowDown" ? 1 : choices.length - 1)) % choices.length);
          } else if (e.key === "Enter" || e.key === "Tab") {
            e.preventDefault();
            choose(choices[Math.min(pick, choices.length - 1)]!.title);
          } else if (e.key === "Escape") {
            e.preventDefault();
            setOpen(null);
          }
        }}
        onBlur={(e) => {
          // 点列表里的一项时输入框会先失焦，晚一点再关，让点击先生效。
          const v = e.target.value;
          setTimeout(() => setOpen(null), 150);
          onSave(v);
        }}
      />
      {choices.length > 0 && (
        <ul id={`${id}-mentions`} role="listbox" className="mention-list" aria-label="能点名的上游">
          {choices.map((c, i) => (
            <li key={c.id} role="option" aria-selected={i === pick} className={i === pick ? "on" : ""} onMouseDown={(e) => (e.preventDefault(), choose(c.title))}>
              <span className="tag">{NODE_TYPE_LABEL[c.type]}</span> {c.title}
            </li>
          ))}
        </ul>
      )}
      {open && choices.length === 0 && <span className="meta">没有叫“{open.query}”的上游。能点名的是连到这个节点（或者它的镜头卡）上的文本、镜头卡和图片。</span>}
    </div>
  );
}

/**
 * 小地图：整张画布缩在一个角上，方框是现在看到的范围。点哪里就把那里挪到画面中间；按住方框拖，看到的范围跟着走。
 * 拖的时候小地图的比例先定住不变，不然方框一动，小地图跟着重新算范围，会抖。
 */
function Minimap({ nodes, view, stage, selected, onJump, onHide }: { nodes: CanvasNode[]; view: View; stage: HTMLDivElement | null; selected: string[]; onJump: (x: number, y: number) => void; onHide: () => void }) {
  const W = 168;
  const H = 112;
  const box = stage?.getBoundingClientRect();
  const seen = box ? { x: -view.x / view.k, y: -view.y / view.k, w: box.width / view.k, h: box.height / view.k } : null;
  const drag = useRef<{ left: number; top: number; k: number; dx: number; dy: number } | null>(null);
  const live = (() => {
    const left = Math.min(...nodes.map((n) => n.x), seen?.x ?? Infinity);
    const top = Math.min(...nodes.map((n) => n.y), seen?.y ?? Infinity);
    const right = Math.max(...nodes.map((n) => n.x + n.w), seen ? seen.x + seen.w : -Infinity);
    const bottom = Math.max(...nodes.map((n) => n.y + n.h), seen ? seen.y + seen.h : -Infinity);
    return { left, top, k: Math.min(W / Math.max(1, right - left), H / Math.max(1, bottom - top)) };
  })();
  const { left, top, k } = drag.current ?? live;
  // 小地图上的一点对应画布上的哪里；把画布上的 (wx, wy) 挪到画面中间。
  const world = (e: { clientX: number; clientY: number }, at: DOMRect, m: { left: number; top: number; k: number }) => ({ x: m.left + (e.clientX - at.left) / m.k, y: m.top + (e.clientY - at.top) / m.k });
  const centre = (wx: number, wy: number) => box && onJump(box.width / 2 - wx * view.k, box.height / 2 - wy * view.k);
  return (
    <div className="minimap" onPointerDown={(e) => e.stopPropagation()}>
      <svg
        width={W}
        height={H}
        role="img"
        aria-label="小地图，点一下跳到那里，拖方框挪动看到的范围"
        style={{ cursor: drag.current ? "grabbing" : "pointer", touchAction: "none" }}
        onPointerDown={(e) => {
          e.stopPropagation();
          if (!box || !seen) return;
          const at = e.currentTarget.getBoundingClientRect();
          const p = world(e, at, live);
          const inside = p.x >= seen.x && p.x <= seen.x + seen.w && p.y >= seen.y && p.y <= seen.y + seen.h;
          const middle = { x: seen.x + seen.w / 2, y: seen.y + seen.h / 2 };
          // 按在方框里：记住按的地方离方框中心多远，拖的时候保持这个距离；按在外面：先跳过去，再接着拖。
          drag.current = { ...live, dx: inside ? middle.x - p.x : 0, dy: inside ? middle.y - p.y : 0 };
          try {
            e.currentTarget.setPointerCapture(e.pointerId);
          } catch {
            // 拿不到也能拖，只是拖出小地图以后就不跟了。
          }
          if (!inside) centre(p.x, p.y);
        }}
        onPointerMove={(e) => {
          if (!drag.current) return;
          const p = world(e, e.currentTarget.getBoundingClientRect(), drag.current);
          centre(p.x + drag.current.dx, p.y + drag.current.dy);
        }}
        onPointerUp={() => (drag.current = null)}
        onPointerCancel={() => (drag.current = null)}
      >
        {nodes.map((n) => (
          <rect key={n.id} x={(n.x - left) * k} y={(n.y - top) * k} width={Math.max(2, n.w * k)} height={Math.max(2, n.h * k)} className={n.type === "group" ? "group" : selected.includes(n.id) ? "on" : ""} rx={1} />
        ))}
        {seen && <rect className="seen" x={(seen.x - left) * k} y={(seen.y - top) * k} width={seen.w * k} height={seen.h * k} />}
      </svg>
      <button type="button" className="mini" title="收起小地图" aria-label="收起小地图" onClick={onHide}>
        <Sticker name="cross" size={18} />
      </button>
    </div>
  );
}

function CanvasMenu({ doc }: { doc: CanvasDoc }) {
  const [title, setTitle] = useState(doc.title);
  const { state } = useApp();
  const action = useAction();
  const picker = useRef<HTMLInputElement>(null);
  const download = () =>
    action.run(async () => {
      const data = await call("GET", `/api/canvases/${doc.id}/export`);
      const link = document.createElement("a");
      link.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
      link.download = `${doc.title}.canvas.json`;
      link.click();
      URL.revokeObjectURL(link.href);
    });
  const load = (file: File) =>
    action.run(async () => {
      let data: unknown;
      try {
        data = JSON.parse(await file.text());
      } catch {
        throw new Error("这个文件不是 JSON，读不了。要选之前从这里导出的 .canvas.json 文件。");
      }
      await call("POST", "/api/canvases/import", { projectId: doc.projectId, data });
    });
  useEffect(() => setTitle(doc.title), [doc.title]);
  return (
    <div className="stack" style={{ marginTop: "auto" }}>
      <label htmlFor="c-title" className="meta">
        这张画布的名字
      </label>
      <input id="c-title" className="input" value={title} onChange={(e) => setTitle(e.target.value)} onBlur={() => title.trim() && title !== doc.title && void action.run(() => call("PATCH", `/api/canvases/${doc.id}`, { title }))} />
      <label className="pill" style={{ alignSelf: "flex-start" }}>
        画布的底
        <select value={doc.background ?? state?.settings.canvasBackground ?? "dots"} onChange={(e) => void action.run(() => call("PATCH", `/api/canvases/${doc.id}`, { background: e.target.value }))}>
          {CANVAS_BACKGROUNDS.map((b) => (
            <option key={b.value} value={b.value}>
              {b.label}
            </option>
          ))}
        </select>
      </label>
      <div className="row" style={{ gap: 6 }}>
        <button type="button" className="btn sm" disabled={action.busy} title="存成一个文件：节点、连线和文字都在；图片和视频只记了地址，文件本身不在里面" onClick={() => void download()}>
          <Sticker name="download" size={18} />
          导出
        </button>
        <button type="button" className="btn sm" disabled={action.busy} title="选一个之前导出的画布文件，建成一张新画布" onClick={() => picker.current?.click()}>
          <Sticker name="upload" size={18} />
          导入
        </button>
        <input
          ref={picker}
          type="file"
          accept=".json,application/json"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void load(file);
          }}
        />
      </div>
      <button
        type="button"
        className="btn quiet sm"
        onClick={() => {
          if (window.confirm(`删除画布“${doc.title}”？节点和连线会一起删掉，找不回来。已经生成的图还在任务里。`)) void action.run(() => call("DELETE", `/api/canvases/${doc.id}`));
        }}
      >
        删除这张画布
      </button>
      <ErrorNote error={action.error} />
    </div>
  );
}

const SHELF_TYPE = "application/x-super-media-shelf";

/** 左边的素材栏：这个项目生成过的图和带图的资产，点一下或拖到画布上就是一个图片节点。 */
function Shelf({ state, projectId, onAdd }: { state: AppState; projectId: string; onAdd: (src: string, title: string) => void }) {
  const [tab, setTab] = useState<"results" | "assets">("results");
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const results = state.tasks
    .filter((t) => t.kind === "image" && t.status === "succeeded" && t.projectId === projectId)
    .flatMap((t) => t.outputs.map((o, i) => ({ key: `${t.id}-${i}`, src: o.url, title: t.request.prompt.slice(0, 16) || "生成的图", hint: t.request.prompt })))
    .filter((r) => !q || r.hint.toLowerCase().includes(q))
    .slice(0, 24);
  const assets = state.assets
    .filter((a) => !a.deletedAt && a.images[0] && (a.projectId === null || a.projectId === projectId))
    .filter((a) => !q || `${a.name} ${a.description} ${a.tags.join(" ")}`.toLowerCase().includes(q))
    .map((a) => ({ key: a.id, src: a.images[0]!, title: a.name, hint: `${ASSET_KIND_LABEL[a.kind]} · ${a.name}` }))
    .slice(0, 24);
  const list = tab === "results" ? results : assets;
  return (
    <div className="stack" style={{ gap: 6 }}>
      <div className="hr" />
      <Seg
        label="素材栏"
        value={tab}
        onChange={setTab}
        small
        options={[
          { value: "results", label: "生成结果" },
          { value: "assets", label: "资产" },
        ]}
      />
      <input className="input sm" style={{ width: "100%" }} aria-label="搜素材" placeholder="搜提示词或名字" value={query} onChange={(e) => setQuery(e.target.value)} />
      <div className="shelf">
        {list.map((item) => (
          <button
            key={item.key}
            type="button"
            draggable
            title={`${item.hint}（拖到画布上，或者点一下放在中间）`}
            onDragStart={(e) => e.dataTransfer.setData(SHELF_TYPE, JSON.stringify({ src: item.src, title: item.title }))}
            onClick={() => onAdd(item.src, item.title)}
          >
            <img src={item.src} alt={item.title} loading="lazy" />
          </button>
        ))}
      </div>
      {list.length === 0 && <span className="meta">{tab === "results" ? "这个项目还没有生成过图。" : "还没有带图的资产。"}</span>}
      <span className="meta">拖到画布上继续用。</span>
    </div>
  );
}

/** 对这个节点说一句话：交给助手，只许它改这个节点和它的上游。 */
function TalkToNode({ node, doc, state, onSent }: { node: CanvasNode; doc: CanvasDoc; state: AppState; onSent: () => void }) {
  const [said, setSaid] = useState("");
  const action = useAction();
  const upstream = upstreamIds(doc, node.id).length;
  if (!state.assistantModelId) return null;
  const send = () =>
    action.run(async () => {
      const session = state.chats.find((c) => c.canvasId === doc.id) ?? (await call<ChatSession>("POST", "/api/chats", { projectId: doc.projectId, canvasId: doc.id }));
      await call("POST", `/api/chats/${session.id}/messages`, { text: said, nodeId: node.id });
      setSaid("");
      onSent();
    });
  return (
    <form
      className="stack"
      style={{ gap: 4 }}
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <label htmlFor={`talk-${node.id}`} className="meta">
        对这个节点说（只改它{upstream ? `和它上游的 ${upstream} 个节点` : ""}，别的不动）
      </label>
      <div className="row" style={{ gap: 6 }}>
        <input id={`talk-${node.id}`} className="input sm" style={{ flex: 1 }} placeholder="比如：背景换成黄昏，主体别动" value={said} onChange={(e) => setSaid(e.target.value)} />
        <button type="submit" className="btn sm" disabled={!said.trim() || action.busy}>
          说
        </button>
      </div>
      <ErrorNote error={action.error} />
    </form>
  );
}

/** 历史：这张画布上生成过的东西，能放回画布、照原样再来一次。 */
function History({ doc, state, onPlace }: { doc: CanvasDoc; state: AppState; onPlace: (src: string, title: string, kind: "image" | "video" | "audio") => void }) {
  const action = useAction();
  const done = state.tasks.filter((t) => t.canvasId === doc.id).slice(0, 30);
  if (done.length === 0) return <p className="muted">这张画布上还没有生成过东西。</p>;
  return (
    <div className="stack" style={{ gap: 10 }}>
      <span className="meta">这张画布上生成过的，最近的在前面。节点删了这里也还在。</span>
      {done.map((t) => {
        const node = doc.nodes.find((n) => n.id === t.nodeId);
        const out = t.outputs[(t.pick ?? 1) - 1] ?? t.outputs[0];
        const kind = t.kind === "video" ? "video" : t.kind === "image" ? "image" : "audio";
        return (
          <article key={t.id} className="history-item">
            {out && t.kind === "image" ? <img src={out.url} alt="" loading="lazy" /> : out ? <Media output={out} alt={t.request.prompt} /> : <div className="shot empty slim">{t.step ?? (t.status === "failed" ? "没成功" : t.status)}</div>}
            <div className="stack" style={{ gap: 2, minWidth: 0 }}>
              <span className="row" style={{ gap: 4 }}>
                <StatusTag task={t} />
                <span className="meta">{node ? `在“${node.title}”上` : "节点已经删了"}</span>
              </span>
              <span className="meta" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={t.request.prompt}>
                {t.request.prompt}
              </span>
              <span className="row" style={{ gap: 4 }}>
                {out && (t.kind === "image" || t.kind === "video" || t.kind === "speech" || t.kind === "music") && (
                  <button type="button" className="btn sm" onClick={() => onPlace(out.url, `历史 · ${t.request.prompt.slice(0, 10)}`, kind)}>
                    放回画布
                  </button>
                )}
                {t.kind !== "voice" && (
                  <button type="button" className="btn quiet sm" disabled={action.busy} title={node ? "照原样再来一次，结果回到那个节点" : "照原样再来一次"} onClick={() => void action.run(() => call("POST", `/api/tasks/${t.id}/again`))}>
                    重试
                  </button>
                )}
              </span>
            </div>
          </article>
        );
      })}
      <ErrorNote error={action.error} />
    </div>
  );
}
