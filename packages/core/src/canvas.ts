/**
 * 节点画布的数据和改动规则。
 *
 * 画布是一份文档：节点、连线，加一个修订号。所有改动都写成“操作”（op）交给 applyOps，
 * 人在界面上拖一下、助手要改画布，走的是同一条路。applyOps 不碰存储、不调模型，
 * 一批操作要么全部生效要么都不生效。
 *
 * 做法参考了 infinite-canvas 的 packages/shared/src/canvas/ops。
 */

export type CanvasNodeType = "text" | "script" | "image" | "video" | "audio" | "note" | "group";

export const NODE_TYPE_LABEL: Record<CanvasNodeType, string> = {
  text: "文本",
  script: "剧本",
  image: "图片",
  video: "视频",
  audio: "声音",
  note: "备忘",
  group: "分组",
};

export interface CanvasNode {
  id: string;
  type: CanvasNodeType;
  title: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** 属于哪个分组。 */
  groupId?: string;
  /** 文本和备忘的内容。文本会作为下游图片节点提示词的一部分，备忘只给人看。 */
  text?: string;
  /** 图片节点自己的提示词和参数。 */
  prompt?: string;
  ratio?: string;
  count?: number;
  /** 不填或 "auto" 表示让程序挑。 */
  modelId?: string;
  /** 最近一次生成的任务。图片从任务结果里取。 */
  taskId?: string;
  /** 一次出了多张时，哪一张是主图（从 1 数）。下游用的是主图。 */
  pick?: number;
  /** 直接放上来的图片（上传的、图片工具处理出来的），没有对应的生成任务。 */
  src?: string;
  /** 视频节点的时长（秒）；音乐节点要多长。 */
  seconds?: number;
  /** 声音节点是配音还是音乐。 */
  audioKind?: "speech" | "music";
  /** 配音用的音色：模型自带的名字，或者一个音色资产的 id。 */
  voice?: string;
  /** 分组是不是分镜组：成员按 order 的顺序整组执行。 */
  storyboard?: boolean;
  /** 在分镜组里的序号。 */
  order?: number;
}

export interface CanvasEdge {
  id: string;
  from: string;
  to: string;
}

export interface CanvasDoc {
  id: string;
  projectId: string;
  title: string;
  /** 每成功改一次加一。 */
  revision: number;
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  createdAt: string;
  updatedAt: string;
}

type NodePatch = Partial<Pick<CanvasNode, "title" | "w" | "h" | "text" | "prompt" | "ratio" | "count" | "modelId" | "taskId" | "pick" | "src" | "storyboard" | "order" | "seconds" | "audioKind" | "voice">>;

export type CanvasOp =
  | { type: "add_node"; node: CanvasNode }
  | { type: "update_node"; id: string; patch: NodePatch }
  | { type: "move_nodes"; items: Array<{ id: string; x?: number; y?: number; dx?: number; dy?: number }> }
  | { type: "delete_nodes"; ids: string[] }
  | { type: "connect"; edge: CanvasEdge }
  | { type: "disconnect"; id?: string; from?: string; to?: string }
  | { type: "group"; id: string; ids: string[]; title: string; storyboard?: boolean }
  | { type: "ungroup"; id: string }
  | { type: "set_group"; ids: string[]; groupId: string | null };

export class CanvasError extends Error {}

const SIZE: Record<CanvasNodeType, { w: number; h: number }> = {
  text: { w: 260, h: 150 },
  script: { w: 320, h: 260 },
  image: { w: 280, h: 340 },
  video: { w: 300, h: 320 },
  audio: { w: 260, h: 200 },
  note: { w: 220, h: 120 },
  group: { w: 360, h: 260 },
};
const PAD = 20;
const PAD_TOP = 48;
const PATCH_KEYS = ["title", "w", "h", "text", "prompt", "ratio", "count", "modelId", "taskId", "pick", "src", "storyboard", "order", "seconds", "audioKind", "voice"] as const;

export function emptyCanvas(id: string, projectId: string, title: string, now: string): CanvasDoc {
  return { id, projectId, title, revision: 0, nodes: [], edges: [], createdAt: now, updatedAt: now };
}

/** 新节点默认放在现有内容的右边，不盖住别的节点。 */
export function nextSpot(doc: CanvasDoc): { x: number; y: number } {
  if (doc.nodes.length === 0) return { x: 80, y: 80 };
  const right = Math.max(...doc.nodes.map((n) => n.x + n.w));
  const top = Math.min(...doc.nodes.map((n) => n.y));
  return { x: right + 60, y: top };
}

/** 在 (x, y) 附近找一块放得下 w×h 又不压着别的节点的地方：被占了就往下挪。 */
export function freeSpot(doc: CanvasDoc, x: number, y: number, w: number, h: number): { x: number; y: number } {
  const hits = (top: number) => doc.nodes.some((n) => n.type !== "group" && x < n.x + n.w + 20 && n.x < x + w + 20 && top < n.y + n.h + 20 && n.y < top + h + 20);
  let top = y;
  for (let i = 0; i < 80 && hits(top); i += 1) top += 40;
  return { x, y: top };
}

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function text(value: unknown, max: number): string | undefined {
  return typeof value === "string" ? value.slice(0, max) : undefined;
}

function readPatch(input: unknown): NodePatch {
  const raw = (input ?? {}) as Record<string, unknown>;
  const patch: NodePatch = {};
  for (const key of PATCH_KEYS) {
    const value = raw[key];
    if (value === undefined) continue;
    if (key === "w" || key === "h") {
      if (finite(value)) patch[key] = Math.max(80, Math.min(4000, value));
    } else if (key === "count" || key === "pick" || key === "order" || key === "seconds") {
      if (finite(value)) patch[key] = Math.max(1, Math.round(value));
    } else if (key === "audioKind") {
      if (value === "speech" || value === "music") patch.audioKind = value;
    } else if (key === "storyboard") {
      patch.storyboard = value === true;
    } else {
      const s = text(value, key === "text" || key === "prompt" ? 20_000 : 300);
      if (s !== undefined) patch[key] = s;
    }
  }
  if (patch.count !== undefined) patch.count = Math.min(8, patch.count);
  return patch;
}

/**
 * 把外面来的（界面或助手给的）松散数据整理成合法的操作。
 * 缺的编号在这里补，缺的位置和尺寸用默认值；看不懂的直接报错，不猜。
 */
export function normalizeOps(doc: CanvasDoc, input: unknown, makeId: () => string): CanvasOp[] {
  if (!Array.isArray(input)) throw new CanvasError("操作要写成一个列表。");
  if (input.length > 200) throw new CanvasError("一次最多 200 个操作。");
  // 这一批里前面新加的节点会影响后面节点的默认位置，所以边整理边记。
  let spot = nextSpot(doc);
  const ids = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : typeof value === "string" ? [value] : []);

  return input.map((raw, index): CanvasOp => {
    const op = (raw ?? {}) as Record<string, unknown>;
    const fail = (why: string): never => {
      throw new CanvasError(`第 ${index + 1} 个操作不对：${why}`);
    };
    switch (op.type) {
      case "add_node": {
        const from = ((op.node as Record<string, unknown> | undefined) ?? op) as Record<string, unknown>;
        const type = (from.type === "add_node" ? from.nodeType : from.type) as CanvasNodeType;
        if (!(type in SIZE)) fail("节点类型只能是 text、script、image、video、audio、note、group。");
        const size = SIZE[type];
        const patch = readPatch(from);
        const node: CanvasNode = {
          ...patch,
          id: text(from.id, 80) || `${type}-${makeId()}`,
          type,
          title: patch.title || NODE_TYPE_LABEL[type],
          x: finite(from.x) ? from.x : spot.x,
          y: finite(from.y) ? from.y : spot.y,
          w: patch.w ?? size.w,
          h: patch.h ?? size.h,
        };
        if (!finite(from.x)) spot = { x: node.x + node.w + 40, y: node.y };
        return { type: "add_node", node };
      }
      case "update_node": {
        const id = text(op.id, 80) || fail("要写 id。");
        return { type: "update_node", id, patch: readPatch(op.patch ?? op) };
      }
      case "move_nodes": {
        const items = (Array.isArray(op.items) ? op.items : []).flatMap((item: Record<string, unknown>) => {
          if (typeof item?.id !== "string") return [];
          const out: { id: string; x?: number; y?: number; dx?: number; dy?: number } = { id: item.id };
          for (const key of ["x", "y", "dx", "dy"] as const) if (finite(item[key])) out[key] = item[key] as number;
          return [out];
        });
        if (items.length === 0) fail("items 里要有带 id 的项。");
        return { type: "move_nodes", items };
      }
      case "delete_nodes":
      case "delete_node": {
        const list = ids(op.ids ?? op.id);
        if (list.length === 0) fail("要写 ids。");
        return { type: "delete_nodes", ids: list };
      }
      case "connect":
      case "connect_nodes": {
        // 也认已经整理过的写法（edge 里带 from 和 to），这样存下来的计划可以原样再交回来执行。
        const edge = ((op.edge as Record<string, unknown> | undefined) ?? op) as Record<string, unknown>;
        const from = text(edge.from ?? edge.fromNodeId, 80) || fail("要写 from。");
        const to = text(edge.to ?? edge.toNodeId, 80) || fail("要写 to。");
        return { type: "connect", edge: { id: text(edge.id, 80) || `edge-${makeId()}`, from, to } };
      }
      case "disconnect": {
        const id = text(op.id, 80);
        const from = text(op.from, 80);
        const to = text(op.to, 80);
        if (!id && !(from && to)) fail("要写连线的 id，或者 from 和 to。");
        return { type: "disconnect", id, from, to };
      }
      case "group":
      case "group_nodes": {
        const list = ids(op.ids);
        if (list.length === 0) fail("要写 ids。");
        return { type: "group", id: text(op.id, 80) || `group-${makeId()}`, ids: list, title: text(op.title, 300) || "分组", storyboard: op.storyboard === true };
      }
      case "ungroup": {
        return { type: "ungroup", id: text(op.id, 80) || fail("要写分组的 id。") };
      }
      case "set_group": {
        const list = ids(op.ids);
        if (list.length === 0) fail("要写 ids。");
        return { type: "set_group", ids: list, groupId: typeof op.groupId === "string" ? op.groupId : null };
      }
      default:
        return fail(`不认识的操作类型“${String(op.type)}”。`);
    }
  });
}

/** 应用一批操作，返回新文档（修订号加一）。任何一步不合法就整批不生效。 */
export function applyOps(doc: CanvasDoc, ops: CanvasOp[], now: string): CanvasDoc {
  let nodes = doc.nodes;
  let edges = doc.edges;
  const need = (id: string): CanvasNode => {
    const node = nodes.find((n) => n.id === id);
    if (!node) throw new CanvasError(`没有编号为 ${id} 的节点。`);
    return node;
  };

  for (const op of ops) {
    switch (op.type) {
      case "add_node": {
        if (nodes.some((n) => n.id === op.node.id)) throw new CanvasError(`节点编号 ${op.node.id} 已经有了。`);
        nodes = [...nodes, { ...op.node }];
        break;
      }
      case "update_node": {
        need(op.id);
        nodes = nodes.map((n) => (n.id === op.id ? { ...n, ...op.patch } : n));
        break;
      }
      case "move_nodes": {
        const moves = new Map<string, { dx: number; dy: number }>();
        for (const item of op.items) {
          const node = need(item.id);
          moves.set(item.id, { dx: item.x !== undefined ? item.x - node.x : (item.dx ?? 0), dy: item.y !== undefined ? item.y - node.y : (item.dy ?? 0) });
        }
        // 拖分组时成员跟着走；成员自己也在这一批里时按它自己的走。
        nodes = nodes.map((n) => {
          const move = moves.get(n.id) ?? (n.groupId ? moves.get(n.groupId) : undefined);
          return move ? { ...n, x: n.x + move.dx, y: n.y + move.dy } : n;
        });
        break;
      }
      case "delete_nodes": {
        op.ids.forEach(need);
        const gone = new Set(op.ids);
        nodes = nodes.filter((n) => !gone.has(n.id)).map((n) => (n.groupId && gone.has(n.groupId) ? { ...n, groupId: undefined, order: undefined } : n));
        edges = edges.filter((e) => !gone.has(e.from) && !gone.has(e.to));
        break;
      }
      case "connect": {
        need(op.edge.from);
        need(op.edge.to);
        if (!edges.some((e) => e.from === op.edge.from && e.to === op.edge.to)) edges = [...edges, { ...op.edge }];
        break;
      }
      case "disconnect": {
        edges = edges.filter((e) => (op.id ? e.id !== op.id : !(e.from === op.from && e.to === op.to)));
        break;
      }
      case "group": {
        if (nodes.some((n) => n.id === op.id)) throw new CanvasError(`节点编号 ${op.id} 已经有了。`);
        const members = op.ids.map(need);
        if (members.some((n) => n.type === "group")) throw new CanvasError("分组里不能再放分组。");
        const picked = new Set(op.ids);
        let order = 0;
        nodes = nodes.map((n) => (picked.has(n.id) ? { ...n, groupId: op.id, order: op.storyboard && (n.type === "image" || n.type === "video" || n.type === "audio") ? (order += 1) : undefined } : n));
        nodes = [{ id: op.id, type: "group", title: op.title, x: 0, y: 0, ...SIZE.group, storyboard: op.storyboard || undefined }, ...nodes];
        break;
      }
      case "ungroup": {
        if (need(op.id).type !== "group") throw new CanvasError(`${op.id} 不是分组。`);
        nodes = nodes.filter((n) => n.id !== op.id).map((n) => (n.groupId === op.id ? { ...n, groupId: undefined, order: undefined } : n));
        break;
      }
      case "set_group": {
        const group = op.groupId === null ? null : need(op.groupId);
        if (group && group.type !== "group") throw new CanvasError(`${op.groupId} 不是分组。`);
        const moved = op.ids.map(need);
        if (moved.some((n) => n.type === "group")) throw new CanvasError("分组里不能再放分组。");
        const picked = new Set(op.ids);
        let order = Math.max(0, ...nodes.filter((n) => group && n.groupId === group.id).map((n) => n.order ?? 0));
        nodes = nodes.map((n) => {
          if (!picked.has(n.id) || n.groupId === (group?.id ?? undefined)) return n;
          return { ...n, groupId: group?.id, order: group?.storyboard && (n.type === "image" || n.type === "video" || n.type === "audio") ? (order += 1) : undefined };
        });
        break;
      }
    }
  }

  // 整批做完后再统一检查，这样一批里先连线后加节点之类的顺序问题不会误报。
  const byId = new Map(nodes.map((n) => [n.id, n]));
  if (byId.size !== nodes.length) throw new CanvasError("有重复的节点编号。");
  for (const node of nodes) {
    if (node.groupId === undefined) continue;
    if (node.type === "group" || byId.get(node.groupId)?.type !== "group") throw new CanvasError(`节点 ${node.id} 的分组不对。`);
  }
  const seen = new Set<string>();
  for (const edge of edges) {
    const from = byId.get(edge.from);
    const to = byId.get(edge.to);
    if (!from || !to) throw new CanvasError("连线的一头不存在。");
    if (edge.from === edge.to) throw new CanvasError("节点不能连到自己。");
    if (from.type !== "text" && from.type !== "image") throw new CanvasError(`“${from.title}”是${NODE_TYPE_LABEL[from.type]}，不能当上游。只有文本和图片可以。`);
    if (to.type !== "image" && to.type !== "video" && to.type !== "audio") throw new CanvasError(`“${to.title}”是${NODE_TYPE_LABEL[to.type]}，接不了上游。图片、视频、声音节点可以。`);
    if (to.type === "audio" && from.type !== "text") throw new CanvasError("声音节点只能接文本当上游。");
    const key = `${edge.from}>${edge.to}`;
    if (seen.has(key) || edges.filter((e) => e.id === edge.id).length > 1) throw new CanvasError("有重复的连线。");
    seen.add(key);
  }
  if (hasCycle(nodes, edges)) throw new CanvasError("这样连会绕成一个圈，上游和下游分不清了。");

  // 分组的大小始终跟着成员走，不单独存一份会过时的范围。
  nodes = nodes.map((n) => {
    if (n.type !== "group") return n;
    const members = nodes.filter((m) => m.groupId === n.id);
    if (members.length === 0) return n;
    const left = Math.min(...members.map((m) => m.x)) - PAD;
    const top = Math.min(...members.map((m) => m.y)) - PAD_TOP;
    const right = Math.max(...members.map((m) => m.x + m.w)) + PAD;
    const bottom = Math.max(...members.map((m) => m.y + m.h)) + PAD;
    return n.x === left && n.y === top && n.w === right - left && n.h === bottom - top ? n : { ...n, x: left, y: top, w: right - left, h: bottom - top };
  });

  return { ...doc, nodes, edges, revision: doc.revision + 1, updatedAt: now };
}

function hasCycle(nodes: CanvasNode[], edges: CanvasEdge[]): boolean {
  const incoming = new Map(nodes.map((n) => [n.id, 0]));
  for (const e of edges) incoming.set(e.to, (incoming.get(e.to) ?? 0) + 1);
  const ready = [...incoming].filter(([, count]) => count === 0).map(([id]) => id);
  let visited = 0;
  while (ready.length) {
    const id = ready.pop()!;
    visited += 1;
    for (const e of edges) {
      if (e.from !== id) continue;
      const left = incoming.get(e.to)! - 1;
      incoming.set(e.to, left);
      if (left === 0) ready.push(e.to);
    }
  }
  return visited !== nodes.length;
}

/** 直接连到这个节点上的上游节点，按连线的先后。 */
export function parentsOf(doc: CanvasDoc, id: string): CanvasNode[] {
  return doc.edges.filter((e) => e.to === id).flatMap((e) => doc.nodes.find((n) => n.id === e.from) ?? []);
}

/**
 * 一个图片节点真正要用的提示词和参考图。
 * 提示词 = 节点自己写的 + 上游文本节点的内容；上游的图片节点是参考图。
 */
export function composeNode(doc: CanvasDoc, node: CanvasNode): { prompt: string; texts: CanvasNode[]; images: CanvasNode[] } {
  const parents = parentsOf(doc, node.id);
  const texts = parents.filter((p) => p.type === "text" && p.text?.trim());
  const images = parents.filter((p) => p.type === "image");
  // 配音节点念的是 text，其余节点用的是 prompt。
  const own = node.type === "audio" && node.audioKind !== "music" ? node.text : node.prompt;
  const prompt = [own?.trim(), ...texts.map((t) => t.text!.trim())].filter(Boolean).join("\n\n");
  return { prompt, texts, images };
}

/** 能生成东西的节点。 */
export function isRunnable(node: CanvasNode): boolean {
  return (node.type === "image" || node.type === "video" || node.type === "audio") && !node.src;
}

/** 分镜组里按序号排好的、能生成的节点。 */
export function storyboardMembers(doc: CanvasDoc, groupId: string): CanvasNode[] {
  return doc.nodes.filter((n) => n.groupId === groupId && (n.type === "image" || n.type === "video" || n.type === "audio")).sort((a, b) => (a.order ?? 1e9) - (b.order ?? 1e9) || a.x - b.x || a.y - b.y);
}

function clip(value: string | undefined, max: number): string {
  const s = (value ?? "").replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

/** 给助手看的画布概览。status 由调用方按任务状态给出。 */
export function describeCanvas(doc: CanvasDoc, statusOf: (node: CanvasNode) => string, selected: string[] = []): string {
  if (doc.nodes.length === 0) return `画布「${doc.title}」是空的（修订 ${doc.revision}）。`;
  const lines = doc.nodes.map((n) => {
    const parts = [`${n.id}`, NODE_TYPE_LABEL[n.type] + (n.storyboard ? "（分镜组）" : ""), `「${n.title}」`, `位置 ${Math.round(n.x)},${Math.round(n.y)} 大小 ${Math.round(n.w)}×${Math.round(n.h)}`];
    if (n.groupId) parts.push(`在分组 ${n.groupId} 里${n.order ? `，第 ${n.order} 个` : ""}`);
    if (n.type === "text" || n.type === "note" || n.type === "script") parts.push(`内容：${clip(n.text, 120) || "空"}`);
    if (n.type === "image") parts.push(`提示词：${clip(n.prompt, 120) || "空"}`, `比例 ${n.ratio ?? "1:1"}，${n.count ?? 1} 张`, statusOf(n));
    if (n.type === "video") parts.push(`提示词：${clip(n.prompt, 120) || "空"}`, `比例 ${n.ratio ?? "16:9"}，${n.seconds ?? 5} 秒`, statusOf(n));
    if (n.type === "audio") parts.push(n.audioKind === "music" ? `音乐：${clip(n.prompt, 120) || "空"}，${n.seconds ?? 30} 秒` : `配音稿：${clip(n.text, 120) || "空"}，音色 ${n.voice || "没选"}`, statusOf(n));
    if (selected.includes(n.id)) parts.push("用户正选中它");
    return `- ${parts.join(" | ")}`;
  });
  const links = doc.edges.map((e) => `- ${e.from} → ${e.to}（连线 ${e.id}）`);
  return [`画布「${doc.title}」，修订 ${doc.revision}，${doc.nodes.length} 个节点。`, ...lines, links.length ? "连线（上游 → 下游）：" : "没有连线。", ...links].join("\n");
}

/** 把一批操作说成人话，给用户看“打算这样改画布”。 */
export function describeOps(doc: CanvasDoc, ops: CanvasOp[]): string[] {
  const titles = new Map(doc.nodes.map((n) => [n.id, n.title]));
  for (const op of ops) {
    if (op.type === "add_node") titles.set(op.node.id, op.node.title);
    if (op.type === "group") titles.set(op.id, op.title);
  }
  const name = (id: string) => `“${titles.get(id) ?? id}”`;
  const list = (ids: string[]) => ids.map(name).join("、");
  return ops.map((op) => {
    switch (op.type) {
      case "add_node": {
        const body = clip(op.node.prompt, 60) || clip(op.node.text, 60);
        return `新建${NODE_TYPE_LABEL[op.node.type]}节点${name(op.node.id)}${body ? `：${body}` : ""}`;
      }
      case "update_node": {
        const keys = Object.keys(op.patch);
        const what = keys.includes("prompt") ? `提示词改成：${clip(op.patch.prompt, 60)}` : keys.includes("text") ? `内容改成：${clip(op.patch.text, 60)}` : `改 ${keys.join("、")}`;
        return `修改${name(op.id)}，${what}`;
      }
      case "move_nodes":
        return `移动 ${list(op.items.map((i) => i.id))}`;
      case "delete_nodes":
        return `删除 ${list(op.ids)}`;
      case "connect":
        return `把${name(op.edge.from)}连到${name(op.edge.to)}`;
      case "disconnect":
        return op.from && op.to ? `断开${name(op.from)}到${name(op.to)}的连线` : "断开一条连线";
      case "group":
        return `把 ${list(op.ids)} 放进新的${op.storyboard ? "分镜组" : "分组"}${name(op.id)}`;
      case "ungroup":
        return `解散分组${name(op.id)}`;
      case "set_group":
        return op.groupId ? `把 ${list(op.ids)} 放进${name(op.groupId)}` : `把 ${list(op.ids)} 移出分组`;
    }
  });
}
