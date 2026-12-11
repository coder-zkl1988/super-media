/**
 * 节点画布的数据和改动规则。
 *
 * 画布是一份文档：节点、连线，加一个修订号。所有改动都写成“操作”（op）交给 applyOps，
 * 人在界面上拖一下、助手要改画布，走的是同一条路。applyOps 不碰存储、不调模型，
 * 一批操作要么全部生效要么都不生效。
 *
 * 做法参考了 infinite-canvas 的 packages/shared/src/canvas/ops。
 */

import { SHOT_SIZES, shotPrompt, type ShotSize } from "./story";

export type CanvasNodeType = "text" | "script" | "image" | "video" | "audio" | "note" | "group" | "shot" | "model";

export const NODE_TYPE_LABEL: Record<CanvasNodeType, string> = {
  text: "文本",
  script: "剧本",
  image: "图片",
  video: "视频",
  audio: "声音",
  note: "备忘",
  group: "分组",
  shot: "镜头",
  model: "模型",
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
  /** 镜头卡：景别和运镜。画面写在 text 里，时长写在 seconds 里，台词写在 line 里。 */
  shotSize?: string;
  camera?: string;
  line?: string;
  /** 镜头卡是从哪个剧本的哪个镜头带过来的。有这两项，画布上出的图和视频才能写回镜头表。 */
  scriptId?: string;
  shotId?: string;
  /** 图片节点拿上游的图当参考时，参考强度（0.1 到 1）。只是写进提示词的一句话，见 referenceHint。 */
  strength?: number;
}

export interface CanvasEdge {
  id: string;
  from: string;
  to: string;
}

export type CanvasBackground = "dots" | "grid" | "blank";
export const CANVAS_BACKGROUNDS: Array<{ value: CanvasBackground; label: string }> = [
  { value: "dots", label: "点阵" },
  { value: "grid", label: "网格" },
  { value: "blank", label: "空白" },
];

export interface CanvasDoc {
  id: string;
  projectId: string;
  title: string;
  /** 每成功改一次加一。 */
  revision: number;
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  /** 画布的底：点阵、网格线，或者空白。老数据里没有，按点阵算。 */
  background?: CanvasBackground;
  createdAt: string;
  updatedAt: string;
}

type NodePatch = Partial<Pick<CanvasNode, "title" | "w" | "h" | "text" | "prompt" | "ratio" | "count" | "modelId" | "taskId" | "pick" | "src" | "storyboard" | "order" | "seconds" | "audioKind" | "voice" | "shotSize" | "camera" | "line" | "scriptId" | "shotId" | "strength">>;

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
  shot: { w: 280, h: 190 },
  model: { w: 220, h: 96 },
};
const PAD = 20;
const PAD_TOP = 48;
const PATCH_KEYS = ["title", "w", "h", "text", "prompt", "ratio", "count", "modelId", "taskId", "pick", "src", "storyboard", "order", "seconds", "audioKind", "voice", "shotSize", "camera", "line", "scriptId", "shotId", "strength"] as const;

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
    } else if (key === "strength") {
      if (finite(value)) patch.strength = Math.round(Math.max(0.1, Math.min(1, value)) * 10) / 10;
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
        if (!(type in SIZE)) fail("节点类型只能是 text、script、image、video、audio、note、group、shot、model。");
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
    const problem = linkProblem(from, to);
    if (problem) throw new CanvasError(problem);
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
 * 一个节点真正要用的提示词和参考图。
 * 提示词 = 节点自己写的 + 上游文本节点的内容；上游的图片节点是参考图。
 *
 * 提示词里可以写 @ 加上游节点的标题来点名用它：
 * - @某个文本节点：在这个位置换成那段文字，不再接到最后面；
 * - @某个图片节点：换成“图 N”，N 是它在参考图里排第几张，这样可以说“把图 1 的人放进图 2 的场景”。
 * 没连上的节点 @ 了也没用，原样留着。
 */
export function composeNode(doc: CanvasDoc, node: CanvasNode): { prompt: string; texts: CanvasNode[]; images: CanvasNode[]; frames: CanvasNode[]; shot?: CanvasNode; modelId?: string; models: Array<{ modelId: string; direct: boolean }> } {
  const direct = parentsOf(doc, node.id);
  // 镜头卡是“转接头”：连到镜头卡上的参考图、文本和模型卡，镜头卡下游的每个节点都用得上。
  const shots = direct.filter((p) => p.type === "shot");
  const seen = new Set<string>();
  const parents = [...direct, ...shots.flatMap((s) => parentsOf(doc, s.id))].filter((p) => p.id !== node.id && !seen.has(p.id) && seen.add(p.id));
  const texts = parents.filter((p) => (p.type === "text" || p.type === "shot") && p.text?.trim());
  const images = parents.filter((p) => p.type === "image");
  // 模型卡：直接连在节点上的排前面。一张镜头卡上可以同时连图片模型和视频模型，下游各取各的，由调用方按种类挑。
  const models = parents.filter((p) => p.type === "model" && p.modelId && p.modelId !== "auto").map((p) => ({ modelId: p.modelId!, direct: direct.includes(p) }));
  // 配音节点念的是 text，其余节点用的是 prompt。
  let own = (node.type === "audio" && node.audioKind !== "music" ? node.text : node.prompt)?.trim() ?? "";
  const used = new Set<string>();
  const say = (t: CanvasNode): string => (t.type === "shot" ? shotCardText(t, node.type) : t.text!.trim());
  // 标题长的先换，免得“@角色设定”被“@角色”先吃掉一半。
  for (const parent of [...texts, ...images].sort((a, b) => b.title.length - a.title.length)) {
    const mention = `@${parent.title}`;
    if (!parent.title || !own.includes(mention)) continue;
    own = own.split(mention).join(parent.type === "image" ? `图 ${images.indexOf(parent) + 1}` : say(parent));
    used.add(parent.id);
  }
  const prompt = [own, ...texts.filter((t) => !used.has(t.id)).map(say)].filter(Boolean).join("\n\n");
  // frames：直接连在这个节点上的图。视频节点拿它们当首帧和尾帧；经镜头卡转过来的参考图不算。
  return { prompt, texts, images, frames: direct.filter((p) => p.type === "image"), shot: shots[0], modelId: models[0]?.modelId, models };
}

/**
 * 镜头卡交给下游的那段话。图片节点拿到的是“景别 + 画面”，配音节点拿到的是台词（没有台词就什么都不给），
 * 视频节点拿到的是画面（运镜和时长另外作为参数传）。
 */
export function shotCardText(card: CanvasNode, forType: CanvasNodeType): string {
  const text = card.text?.trim() ?? "";
  if (forType === "audio") return card.line?.trim() ?? "";
  if (forType === "image" && text && (SHOT_SIZES as readonly string[]).includes(card.shotSize ?? "")) return shotPrompt({ description: text, size: card.shotSize as ShotSize });
  return text;
}

/** 能不能从 from 连到 to。返回不能连的原因；能连返回空。 */
export function linkProblem(from: CanvasNode, to: CanvasNode): string {
  if (!["text", "image", "shot", "model"].includes(from.type)) return `“${from.title}”是${NODE_TYPE_LABEL[from.type]}，不能当上游。只有文本、图片、镜头卡和模型卡可以。`;
  if (!["image", "video", "audio", "shot"].includes(to.type)) return `“${to.title}”是${NODE_TYPE_LABEL[to.type]}，接不了上游。图片、视频、声音节点和镜头卡可以。`;
  if (to.type === "shot" && from.type === "shot") return "镜头卡不能连到另一张镜头卡上。";
  if (to.type === "audio" && from.type === "image") return "声音节点接不了图片，只能接文本、镜头卡和模型卡。";
  return "";
}

/** 复制出来的一小块画布：几个节点，和它们之间的连线。分组不带，节点带出来后不属于任何分组。 */
export interface CanvasClip {
  nodes: CanvasNode[];
  edges: CanvasEdge[];
}

export function copyNodes(doc: CanvasDoc, ids: string[]): CanvasClip {
  const nodes = doc.nodes.filter((n) => ids.includes(n.id) && n.type !== "group").map(({ groupId: _group, order: _order, ...rest }) => rest);
  const kept = new Set(nodes.map((n) => n.id));
  return { nodes, edges: doc.edges.filter((e) => kept.has(e.from) && kept.has(e.to)) };
}

/**
 * 把复制的那一块贴上来：换一批新编号，整体挪到 at（左上角对齐），连线照旧。
 * 返回的是没整理过的操作，要过 normalizeOps。数据可能来自别的画布或者导入的文件，所以每个字段都重新读一遍。
 */
export function pasteOps(clip: unknown, at: { x: number; y: number }, makeId: () => string): unknown[] {
  const from = (clip ?? {}) as { nodes?: unknown; edges?: unknown };
  const nodes = (Array.isArray(from.nodes) ? from.nodes : []).filter((n): n is Record<string, unknown> => typeof n === "object" && n !== null && typeof n.id === "string" && typeof n.type === "string" && n.type !== "group").slice(0, 100);
  if (!nodes.length) throw new CanvasError("没有可以粘贴的节点。");
  const left = Math.min(...nodes.map((n) => (finite(n.x) ? n.x : 0)));
  const top = Math.min(...nodes.map((n) => (finite(n.y) ? n.y : 0)));
  const fresh = new Map(nodes.map((n) => [n.id as string, `${String(n.type)}-${makeId()}`]));
  const added = nodes.map((n) => {
    const { groupId: _group, order: _order, ...rest } = n;
    return { ...rest, type: "add_node", nodeType: n.type, id: fresh.get(n.id as string), x: Math.round(at.x + (finite(n.x) ? n.x : 0) - left), y: Math.round(at.y + (finite(n.y) ? n.y : 0) - top) };
  });
  const edges = (Array.isArray(from.edges) ? from.edges : []).filter((e): e is { from: string; to: string } => typeof e?.from === "string" && typeof e?.to === "string" && fresh.has(e.from) && fresh.has(e.to));
  return [...added, ...edges.map((e) => ({ type: "connect", from: fresh.get(e.from), to: fresh.get(e.to) }))];
}

/** 导出一张画布：结构和文字都在，图片、视频、声音只是指向本机文件的地址，文件本身不在里面。 */
export function exportCanvas(doc: CanvasDoc, mediaOf: (node: CanvasNode) => string | undefined = () => undefined): { format: "super-media-canvas"; version: 1; title: string; background: CanvasBackground; nodes: CanvasNode[]; edges: CanvasEdge[] } {
  return {
    format: "super-media-canvas",
    version: 1,
    title: doc.title,
    background: doc.background ?? "dots",
    // 生成任务的编号换一台机器就没意义了，换成结果文件的地址；同一台机器上导回来还能看到图。
    nodes: doc.nodes.map(({ taskId: _task, ...node }) => ({ ...node, ...(node.src || !mediaOf({ ...node, taskId: _task }) ? {} : { src: mediaOf({ ...node, taskId: _task }) }) })),
    edges: doc.edges,
  };
}

/** 读一个导出的画布文件，换成“在一张空画布上重建它”的操作。分组先建节点再编组。 */
export function importOps(data: unknown, makeId: () => string): { title: string; background: CanvasBackground; ops: unknown[] } {
  const file = (data ?? {}) as Record<string, unknown>;
  if (file.format !== "super-media-canvas" || !Array.isArray(file.nodes)) throw new CanvasError("这不是本程序导出的画布文件。");
  const nodes = (file.nodes as unknown[]).filter((n): n is Record<string, unknown> => typeof n === "object" && n !== null && typeof (n as { id?: unknown }).id === "string" && typeof (n as { type?: unknown }).type === "string").slice(0, 300);
  const fresh = new Map(nodes.map((n) => [n.id as string, `${String(n.type)}-${makeId()}`]));
  const plain = nodes.filter((n) => n.type !== "group");
  const ops: unknown[] = plain.map((n) => {
    const { groupId: _group, taskId: _task, ...rest } = n;
    return { ...rest, type: "add_node", nodeType: n.type, id: fresh.get(n.id as string) };
  });
  for (const e of Array.isArray(file.edges) ? (file.edges as Array<{ from?: unknown; to?: unknown }>) : []) {
    if (typeof e?.from === "string" && typeof e?.to === "string" && fresh.has(e.from) && fresh.has(e.to) && nodes.find((n) => n.id === e.from)?.type !== "group") ops.push({ type: "connect", from: fresh.get(e.from), to: fresh.get(e.to) });
  }
  for (const g of nodes.filter((n) => n.type === "group")) {
    const members = plain.filter((n) => n.groupId === g.id).map((n) => fresh.get(n.id as string));
    if (members.length) ops.push({ type: "group", id: fresh.get(g.id as string), ids: members, title: typeof g.title === "string" ? g.title : "分组", storyboard: g.storyboard === true });
  }
  const background = CANVAS_BACKGROUNDS.find((b) => b.value === file.background)?.value ?? "dots";
  return { title: typeof file.title === "string" && file.title.trim() ? file.title.trim().slice(0, 80) : "导入的画布", background, ops };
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
    if (n.type === "shot") parts.push(`画面：${clip(n.text, 120) || "空"}`, `${n.shotSize ?? "没写景别"}，${n.seconds ?? 5} 秒${n.line ? `，台词：${clip(n.line, 60)}` : ""}`);
    if (n.type === "model") parts.push(`模型 ${n.modelId || "没选"}`);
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

/**
 * 输入框里光标前面是不是正在写一个 @：返回 @ 的位置和已经写了的那几个字。
 * @ 前面要是开头、空白或者标点（不认邮箱里的 @），@ 后面到光标之间不能有空白。
 */
export function mentionAt(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const at = before.lastIndexOf("@");
  if (at < 0) return null;
  const query = before.slice(at + 1);
  if (/\s/.test(query) || query.length > 30) return null;
  if (at > 0 && /[A-Za-z0-9_.]/.test(before[at - 1]!)) return null;
  return { start: at, query };
}

/** 能在这个节点的提示词里点名的上游：有字的文本、有画面描述的镜头卡、图片。按写了的字筛，名字开头对得上的排前面。 */
export function mentionChoices(doc: CanvasDoc, nodeId: string, query = ""): CanvasNode[] {
  const direct = parentsOf(doc, nodeId);
  const viaShots = direct.filter((p) => p.type === "shot").flatMap((s) => parentsOf(doc, s.id));
  const seen = new Set<string>();
  const usable = [...direct, ...viaShots].filter((p) => p.id !== nodeId && !seen.has(p.id) && seen.add(p.id) && p.title && ((p.type === "text" && p.text?.trim()) || (p.type === "shot" && p.text?.trim()) || p.type === "image"));
  const q = query.trim().toLowerCase();
  return usable.filter((p) => !q || p.title.toLowerCase().includes(q)).sort((a, b) => Number(!a.title.toLowerCase().startsWith(q)) - Number(!b.title.toLowerCase().startsWith(q)));
}

/** 把 @ 后面写了一半的字换成完整的 @标题，后面补一个空格。返回新的文字和光标位置。 */
export function insertMention(text: string, start: number, caret: number, title: string): { text: string; caret: number } {
  const piece = `@${title} `;
  return { text: text.slice(0, start) + piece + text.slice(caret).replace(/^ /, ""), caret: start + piece.length };
}

// ---- 第 33 阶段：参考强度、对节点说话、尺寸延展 ----

/**
 * 参考强度写成发给改图模型的一句话。OpenAI 兼容的改图接口没有“参考强度”这个参数，
 * 所以只能靠话：强的要求照着参考图的样子，弱的只借配色和光感。模型照不照办看模型。
 */
export function referenceHint(strength: number | undefined): string {
  if (strength === undefined) return "";
  if (strength >= 0.8) return "Follow the reference image closely: keep its subject, composition, palette, lighting and style.";
  if (strength >= 0.5) return "Use the reference image as a guide for style, palette and lighting; the composition may change.";
  if (strength >= 0.3) return "Take only loose inspiration from the reference image's palette and mood; everything else follows the text.";
  return "Barely use the reference image: borrow at most its overall colour feel.";
}

/** 一个节点的全部上游（沿着连线往回走，不含它自己）。 */
export function upstreamIds(doc: CanvasDoc, id: string): string[] {
  const seen = new Set<string>();
  const walk = (to: string) => {
    for (const edge of doc.edges) {
      if (edge.to === to && !seen.has(edge.from)) {
        seen.add(edge.from);
        walk(edge.from);
      }
    }
  };
  walk(id);
  seen.delete(id);
  return [...seen];
}

/**
 * 计划里动了范围以外的哪些节点。新加的节点（这一批里 add_node 的）不算；
 * 改、删、挪、连到范围外已有的节点都算。用在“对这个节点说”：只许改它和它的上游。
 */
export function opsOutsideScope(ops: CanvasOp[], scope: string[]): string[] {
  const allowed = new Set(scope);
  for (const op of ops) if (op.type === "add_node") allowed.add(op.node.id);
  const bad = new Set<string>();
  const check = (id: string | undefined) => {
    if (id && !allowed.has(id)) bad.add(id);
  };
  for (const op of ops) {
    if (op.type === "update_node") check(op.id);
    else if (op.type === "move_nodes") op.items.forEach((i) => check(i.id));
    else if (op.type === "delete_nodes") op.ids.forEach(check);
    else if (op.type === "connect") (check(op.edge.from), check(op.edge.to));
    else if (op.type === "disconnect") (check(op.from), check(op.to));
    else if (op.type === "group" || op.type === "set_group") op.ids.forEach(check);
    else if (op.type === "ungroup") check(op.id);
  }
  return [...bad];
}

/** “尺寸延展”出的几种尺寸。 */
export const SIZE_SPREAD: Array<{ title: string; ratio: string; use: string }> = [
  { title: "方图", ratio: "1:1", use: "信息流方图" },
  { title: "竖版", ratio: "9:16", use: "竖屏短视频封面、开屏" },
  { title: "横幅", ratio: "16:9", use: "横版视频封面、网页横幅" },
  { title: "封面", ratio: "3:4", use: "图文笔记封面" },
];

/**
 * 尺寸延展：在一张图片节点右边新建一个分镜组，里面每种尺寸一个图片节点，都连到这张图（拿它当参考），
 * 按序号整组执行。提示词要求主体、配色、风格不变，按新比例重新安排构图。
 */
export function sizeSpreadOps(doc: CanvasDoc, sourceId: string, makeId: () => string): unknown[] {
  const source = doc.nodes.find((n) => n.id === sourceId);
  if (!source || source.type !== "image") throw new CanvasError("尺寸延展要从一个图片节点开始。");
  const ids = SIZE_SPREAD.map(() => `image-${makeId()}`);
  const groupId = `group-${makeId()}`;
  // 放在画布上所有节点的下面，一排四个，不压着已有的节点。
  const y = Math.max(...doc.nodes.map((n) => n.y + n.h)) + 120;
  return [
    ...SIZE_SPREAD.map((s, i) => ({
      type: "add_node",
      nodeType: "image",
      id: ids[i],
      title: `${s.title} ${s.ratio}`,
      ratio: s.ratio,
      count: 1,
      strength: 0.9,
      prompt: `把参考图延展成 ${s.ratio}（${s.use}）：主体、配色、光感和风格不变，按新的比例重新安排构图，边上需要的地方补上画面，不要加字。`,
      x: source.x + i * 310,
      y,
    })),
    ...ids.map((id) => ({ type: "connect", from: sourceId, to: id })),
    { type: "group", id: groupId, ids, title: "尺寸延展", storyboard: true },
  ];
}
