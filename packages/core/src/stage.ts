/**
 * 3D 导演台里不依赖画面的那部分：人偶的姿势和体型、能摆的东西、运镜路径。
 * 画面在网页里用 three 画；这里只管数字，所以能直接测。
 */

/** 人偶的关节。角度都是度。L 是人偶自己的左边。 */
export const JOINTS = [
  { key: "lean", label: "弯腰", min: -30, max: 90 },
  { key: "twist", label: "转身", min: -60, max: 60 },
  { key: "nod", label: "低头", min: -40, max: 50 },
  { key: "turn", label: "转头", min: -80, max: 80 },
  { key: "armL", label: "左臂前抬", min: -60, max: 180 },
  { key: "armOutL", label: "左臂外展", min: 0, max: 170 },
  { key: "elbowL", label: "左肘", min: 0, max: 150 },
  { key: "armR", label: "右臂前抬", min: -60, max: 180 },
  { key: "armOutR", label: "右臂外展", min: 0, max: 170 },
  { key: "elbowR", label: "右肘", min: 0, max: 150 },
  { key: "legL", label: "左腿前抬", min: -45, max: 120 },
  { key: "legOutL", label: "左腿外展", min: 0, max: 60 },
  { key: "kneeL", label: "左膝", min: 0, max: 150 },
  { key: "legR", label: "右腿前抬", min: -45, max: 120 },
  { key: "legOutR", label: "右腿外展", min: 0, max: 60 },
  { key: "kneeR", label: "右膝", min: 0, max: 150 },
] as const;
export type Joint = (typeof JOINTS)[number]["key"];
export type Pose = Record<Joint, number>;

const REST: Pose = { lean: 0, twist: 0, nod: 0, turn: 0, armL: 0, armOutL: 6, elbowL: 5, armR: 0, armOutR: 6, elbowR: 5, legL: 0, legOutL: 2, kneeL: 0, legR: 0, legOutR: 2, kneeR: 0 };

/** 现成的姿势。只写和站立不一样的关节。 */
export const POSES: Array<{ id: string; label: string; pose: Partial<Pose> }> = [
  { id: "stand", label: "站立", pose: {} },
  { id: "walk", label: "走", pose: { lean: 4, legL: 26, kneeL: 8, legR: -20, kneeR: 18, armL: -22, elbowL: 15, armR: 26, elbowR: 20 } },
  { id: "run", label: "跑", pose: { lean: 16, legL: 55, kneeL: 75, legR: -28, kneeR: 35, armL: -45, elbowL: 90, armR: 50, elbowR: 90 } },
  { id: "sit", label: "坐", pose: { legL: 90, kneeL: 90, legR: 90, kneeR: 90, armL: 25, elbowL: 45, armR: 25, elbowR: 45 } },
  { id: "squat", label: "蹲", pose: { lean: 28, legL: 110, kneeL: 140, legR: 110, kneeR: 140, armL: 45, elbowL: 30, armR: 45, elbowR: 30 } },
  { id: "kneel", label: "单膝跪", pose: { legL: 90, kneeL: 90, legR: 0, kneeR: 90, armL: 30, elbowL: 40 } },
  { id: "raise", label: "举手", pose: { armR: 170, elbowR: 10 } },
  { id: "point", label: "指向前", pose: { armR: 88, elbowR: 0, turn: 0 } },
  { id: "open", label: "张开双臂", pose: { armOutL: 88, armOutR: 88, elbowL: 0, elbowR: 0 } },
  { id: "akimbo", label: "叉腰", pose: { armOutL: 38, elbowL: 100, armOutR: 38, elbowR: 100 } },
  { id: "bow", label: "鞠躬", pose: { lean: 60, nod: 20 } },
  { id: "look-down", label: "低头看", pose: { nod: 38, lean: 8 } },
];

const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));
const num = (v: unknown, fallback: number): number => (typeof v === "number" && Number.isFinite(v) ? v : fallback);

/** 读一个姿势：缺的关节按站立，超范围的夹回去。 */
export function readPose(value: unknown): Pose {
  const input = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  const out = { ...REST };
  for (const j of JOINTS) out[j.key] = Math.round(clamp(num(input[j.key], REST[j.key]), j.min, j.max));
  return out;
}
export function presetPose(id: string): Pose {
  return readPose({ ...REST, ...(POSES.find((p) => p.id === id)?.pose ?? {}) });
}

/** 体型：身高、胖瘦、头的大小，都是相对普通成年人的倍数。 */
export interface Body {
  height: number;
  build: number;
  head: number;
}
export const BODY_RANGE: Record<keyof Body, { label: string; min: number; max: number }> = {
  height: { label: "身高", min: 0.5, max: 1.3 },
  build: { label: "胖瘦", min: 0.7, max: 1.6 },
  head: { label: "头", min: 0.8, max: 1.6 },
};
export const BODIES: Array<{ id: string; label: string; body: Body }> = [
  { id: "adult", label: "成年人", body: { height: 1, build: 1, head: 1 } },
  { id: "tall", label: "高个子", body: { height: 1.12, build: 0.95, head: 0.95 } },
  { id: "heavy", label: "壮", body: { height: 1.02, build: 1.4, head: 1 } },
  { id: "teen", label: "少年", body: { height: 0.85, build: 0.85, head: 1.1 } },
  { id: "child", label: "小孩", body: { height: 0.62, build: 0.9, head: 1.4 } },
];
export function readBody(value: unknown): Body {
  const input = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  const out = { height: 1, build: 1, head: 1 };
  for (const key of Object.keys(BODY_RANGE) as Array<keyof Body>) out[key] = Math.round(clamp(num(input[key], 1), BODY_RANGE[key].min, BODY_RANGE[key].max) * 100) / 100;
  return out;
}

/** 人偶各段的长度（米）。身高 1 的人偶站直大约 1.72 米。 */
export function limbs(body: Body): { thigh: number; shin: number; torso: number; upperArm: number; foreArm: number; shoulder: number; hip: number; head: number; thick: number } {
  const h = body.height;
  return { thigh: 0.42 * h, shin: 0.44 * h, torso: 0.54 * h, upperArm: 0.29 * h, foreArm: 0.27 * h, shoulder: 0.2 * h * (0.6 + 0.4 * body.build), hip: 0.095 * h * (0.6 + 0.4 * body.build), head: 0.115 * h * body.head, thick: body.build };
}

const rad = (deg: number): number => (deg * Math.PI) / 180;

/** 胯离地多高：让踩得最低的那只脚正好落在地上。坐、蹲的时候人偶会自己降下去。 */
export function pelvisHeight(pose: Pose, body: Body): number {
  const { thigh, shin } = limbs(body);
  const foot = 0.06 * body.height;
  const reach = (hip: number, out: number, knee: number) => Math.cos(rad(out)) * (thigh * Math.cos(rad(hip)) + shin * Math.cos(rad(hip - knee)));
  return Math.max(foot, reach(pose.legL, pose.legOutL, pose.kneeL), reach(pose.legR, pose.legOutR, pose.kneeR)) + foot;
}

/** 能摆的东西。人偶之外都是几块几何体拼的占位道具。 */
export const STAGE_KINDS = [
  { kind: "figure", label: "人偶" },
  { kind: "box", label: "方块" },
  { kind: "pillar", label: "柱子" },
  { kind: "chair", label: "椅子" },
  { kind: "table", label: "桌子" },
  { kind: "wall", label: "墙" },
  { kind: "door", label: "门框" },
  { kind: "tree", label: "树" },
  { kind: "ball", label: "球" },
  { kind: "car", label: "车" },
] as const;
export type StageKind = (typeof STAGE_KINDS)[number]["kind"];
export const isStageKind = (value: unknown): value is StageKind => STAGE_KINDS.some((k) => k.kind === value);

// ---------- 运镜 ----------

type Vec3 = [number, number, number];
/** 运镜路径上的一个点：第几秒、机器在哪、看着哪、视角多大。 */
export interface CameraKey {
  t: number;
  p: Vec3;
  target: Vec3;
  fov: number;
}
export const MOVE_MAX_SECONDS = 30;
export const MOVE_MAX_KEYS = 24;

const vec = (value: unknown): Vec3 | null => (Array.isArray(value) && value.length === 3 && value.every((n) => typeof n === "number" && Number.isFinite(n)) ? [value[0], value[1], value[2]] : null);

/** 读一条运镜路径：丢掉坏的点，按时间排好，第一个点从 0 秒开始，最长 30 秒。 */
export function readPath(value: unknown): CameraKey[] {
  if (!Array.isArray(value)) return [];
  const keys: CameraKey[] = [];
  for (const raw of value as Array<Record<string, unknown>>) {
    const p = vec(raw?.p);
    const target = vec(raw?.target);
    if (!p || !target || typeof raw.t !== "number" || !Number.isFinite(raw.t) || raw.t < 0) continue;
    keys.push({ t: raw.t, p, target, fov: clamp(num(raw.fov, 38), 5, 100) });
  }
  keys.sort((a, b) => a.t - b.t);
  const first = keys[0]?.t ?? 0;
  const out: CameraKey[] = [];
  for (const key of keys.slice(0, MOVE_MAX_KEYS)) {
    const t = Math.round((key.t - first) * 100) / 100;
    if (t > MOVE_MAX_SECONDS) break;
    // 同一时刻两个点：后一个算数。
    if (out.length && out[out.length - 1]!.t === t) out[out.length - 1] = { ...key, t };
    else out.push({ ...key, t });
  }
  return out;
}

export const pathSeconds = (keys: CameraKey[]): number => keys[keys.length - 1]?.t ?? 0;

const mix = (a: number, b: number, u: number): number => a + (b - a) * u;
const mix3 = (a: Vec3, b: Vec3, u: number): Vec3 => [mix(a[0], b[0], u), mix(a[1], b[1], u), mix(a[2], b[2], u)];

/**
 * 第 t 秒镜头在哪。整条路径慢起慢停（不是每一段都停一下），点和点之间走直线。
 * 路径上少于两个点时没有运动，返回那个点（或者空）。
 */
export function cameraAt(keys: CameraKey[], t: number, ease = true): CameraKey | null {
  if (keys.length === 0) return null;
  const total = pathSeconds(keys);
  if (keys.length === 1 || total <= 0) return { ...keys[0]!, t: 0 };
  let u = clamp(t / total, 0, 1);
  if (ease) u = u * u * (3 - 2 * u);
  const at = u * total;
  let i = 0;
  while (i < keys.length - 2 && keys[i + 1]!.t <= at) i += 1;
  const a = keys[i]!;
  const b = keys[i + 1]!;
  const local = b.t === a.t ? 1 : clamp((at - a.t) / (b.t - a.t), 0, 1);
  return { t: at, p: mix3(a.p, b.p, local), target: mix3(a.target, b.target, local), fov: mix(a.fov, b.fov, local) };
}

/** 现成的运镜：从现在的机位出发，算出一条路径。 */
export const STAGE_MOVES = [
  { id: "push", label: "推近" },
  { id: "pull", label: "拉远" },
  { id: "orbit-left", label: "向左环绕" },
  { id: "orbit-right", label: "向右环绕" },
  { id: "rise", label: "升" },
  { id: "drop", label: "降" },
  { id: "truck-left", label: "向左横移" },
  { id: "truck-right", label: "向右横移" },
  { id: "zoom-in", label: "变焦推近（机器不动）" },
] as const;
export type StageMoveId = (typeof STAGE_MOVES)[number]["id"];

export function cameraMove(id: StageMoveId, start: Omit<CameraKey, "t">, seconds: number): CameraKey[] {
  const total = clamp(seconds, 1, MOVE_MAX_SECONDS);
  const { p, target, fov } = start;
  const d: Vec3 = [p[0] - target[0], p[1] - target[1], p[2] - target[2]];
  const key = (t: number, np: Vec3, nt: Vec3 = target, nf = fov): CameraKey => ({ t: Math.round(t * 100) / 100, p: np.map((n) => Math.round(n * 1000) / 1000) as Vec3, target: nt.map((n) => Math.round(n * 1000) / 1000) as Vec3, fov: Math.round(nf * 10) / 10 });
  const along = (scale: number): Vec3 => [target[0] + d[0] * scale, target[1] + d[1] * scale, target[2] + d[2] * scale];
  if (id === "push") return [key(0, p), key(total, along(0.55))];
  if (id === "pull") return [key(0, p), key(total, along(1.7))];
  if (id === "zoom-in") return [key(0, p), key(total, p, target, Math.max(8, fov * 0.5))];
  if (id === "rise" || id === "drop") {
    const dist = Math.hypot(d[0], d[1], d[2]);
    const lift = (id === "rise" ? 1 : -1) * dist * 0.45;
    // 降的时候别钻到地底下。
    return [key(0, p), key(total, [p[0], Math.max(0.15, p[1] + lift), p[2]])];
  }
  if (id === "truck-left" || id === "truck-right") {
    // 水平面上垂直于视线的方向。
    const len = Math.hypot(d[0], d[2]) || 1;
    const side = id === "truck-left" ? 1 : -1;
    const step = Math.hypot(d[0], d[1], d[2]) * 0.5 * side;
    const s: Vec3 = [(-d[2] / len) * step, 0, (d[0] / len) * step];
    return [key(0, p), key(total, [p[0] + s[0], p[1], p[2] + s[2]], [target[0] + s[0], target[1], target[2] + s[2]])];
  }
  // 环绕：绕着看的那个点转 60 度，分成几小段，走出来才是弧线。
  const sweep = rad(60) * (id === "orbit-left" ? -1 : 1);
  const steps = 6;
  const keys: CameraKey[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const a = (sweep * i) / steps;
    keys.push(key((total * i) / steps, [target[0] + d[0] * Math.cos(a) + d[2] * Math.sin(a), p[1], target[2] - d[0] * Math.sin(a) + d[2] * Math.cos(a)]));
  }
  return keys;
}

/**
 * 认一个 .glb 文件（二进制的 glTF 2.0，所有东西装在一个文件里）：开头是“glTF”，版本 2，
 * 文件头里写的总长度和实际一样，第一块是 JSON。只看文件头，不解析里面的模型。
 * 分开放的 .gltf（外面还挂着 .bin 和贴图文件）不认，因为只传一个文件时那些文件找不到。
 */
export function readGlb(bytes: Uint8Array): { length: number } | null {
  if (bytes.length < 20) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== 0x46546c67 || view.getUint32(4, true) !== 2) return null;
  const length = view.getUint32(8, true);
  if (length !== bytes.length) return null;
  // 第一块：长度、类型（“JSON”）。
  if (view.getUint32(16, true) !== 0x4e4f534a || view.getUint32(12, true) + 20 > length) return null;
  return { length };
}
