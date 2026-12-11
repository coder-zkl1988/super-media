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

/** 现成的姿势。只写和站立不一样的关节。前八个是设计稿上列的，排在前面。 */
export const POSES: Array<{ id: string; label: string; pose: Partial<Pose> }> = [
  { id: "stand", label: "站立", pose: {} },
  { id: "walk", label: "行走", pose: { lean: 4, legL: 26, kneeL: 8, legR: -20, kneeR: 18, armL: -22, elbowL: 15, armR: 26, elbowR: 20 } },
  { id: "run", label: "跑步", pose: { lean: 16, legL: 55, kneeL: 75, legR: -28, kneeR: 35, armL: -45, elbowL: 90, armR: 50, elbowR: 90 } },
  { id: "sit", label: "坐姿", pose: { legL: 90, kneeL: 90, legR: 90, kneeR: 90, armL: 25, elbowL: 45, armR: 25, elbowR: 45 } },
  { id: "wave", label: "招手", pose: { armR: 120, armOutR: 50, elbowR: 70, turn: 10 } },
  // 两只手在胸前捧着手机，低头看。
  { id: "phone", label: "看手机", pose: { nod: 34, lean: 4, armL: 40, armOutL: 12, elbowL: 100, armR: 44, armOutR: 12, elbowR: 104 } },
  { id: "squat", label: "蹲下", pose: { lean: 28, legL: 110, kneeL: 140, legR: 110, kneeR: 140, armL: 45, elbowL: 30, armR: 45, elbowR: 30 } },
  // 身子往后靠、一条腿弯着、两手抱在胸前。把人偶挪到墙或柱子跟前，背贴上去。
  { id: "lean", label: "倚靠", pose: { lean: -10, legR: 14, kneeR: 28, legOutR: 0, legL: -4, armL: 30, armOutL: 10, elbowL: 120, armR: 30, armOutR: 10, elbowR: 120 } },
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

/**
 * 体型：都是相对普通成年人的倍数。身高管整体大小；腿长、头只改比例（二头身就是腿短、头很大）；
 * 肩宽和胯宽分开，男女的差别主要在这两项。
 */
export interface Body {
  height: number;
  build: number;
  head: number;
  legs: number;
  shoulders: number;
  hips: number;
}
export const BODY_RANGE: Record<keyof Body, { label: string; min: number; max: number }> = {
  height: { label: "身高", min: 0.5, max: 1.3 },
  build: { label: "胖瘦", min: 0.7, max: 1.6 },
  head: { label: "头", min: 0.8, max: 5 },
  legs: { label: "腿长", min: 0.5, max: 1.2 },
  shoulders: { label: "肩宽", min: 0.7, max: 1.3 },
  hips: { label: "胯宽", min: 0.7, max: 1.4 },
};
/** 设计稿上的五种。高个子、壮这些用滑块调。 */
export const BODIES: Array<{ id: string; label: string; body: Body }> = [
  { id: "male", label: "标准男性", body: { height: 1.02, build: 1.05, head: 1, legs: 1, shoulders: 1.12, hips: 0.95 } },
  { id: "female", label: "标准女性", body: { height: 0.95, build: 0.92, head: 1, legs: 1.02, shoulders: 0.88, hips: 1.12 } },
  { id: "teen", label: "少年", body: { height: 0.86, build: 0.85, head: 1.08, legs: 0.98, shoulders: 0.92, hips: 0.95 } },
  { id: "child", label: "儿童", body: { height: 0.62, build: 0.9, head: 1.45, legs: 0.86, shoulders: 0.9, hips: 0.95 } },
  { id: "chibi", label: "二头身", body: { height: 0.6, build: 1.15, head: 4.6, legs: 0.6, shoulders: 0.9, hips: 1 } },
];
export function readBody(value: unknown): Body {
  const input = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  const out = { height: 1, build: 1, head: 1, legs: 1, shoulders: 1, hips: 1 };
  for (const key of Object.keys(BODY_RANGE) as Array<keyof Body>) out[key] = Math.round(clamp(num(input[key], 1), BODY_RANGE[key].min, BODY_RANGE[key].max) * 100) / 100;
  return out;
}

/** 人偶各段的长度（米）。身高 1 的人偶站直大约 1.72 米。 */
export function limbs(body: Body): { thigh: number; shin: number; torso: number; upperArm: number; foreArm: number; shoulder: number; hip: number; head: number; thick: number } {
  const h = body.height;
  const legs = body.legs ?? 1;
  return {
    thigh: 0.42 * h * legs,
    shin: 0.44 * h * legs,
    torso: 0.54 * h,
    upperArm: 0.29 * h,
    foreArm: 0.27 * h,
    shoulder: 0.2 * h * (0.6 + 0.4 * body.build) * (body.shoulders ?? 1),
    hip: 0.095 * h * (0.6 + 0.4 * body.build) * (body.hips ?? 1),
    head: 0.115 * h * body.head,
    thick: body.build,
  };
}

const rad = (deg: number): number => (deg * Math.PI) / 180;

/** 胯离地多高：让踩得最低的那只脚正好落在地上。坐、蹲的时候人偶会自己降下去。 */
export function pelvisHeight(pose: Pose, body: Body): number {
  const { thigh, shin } = limbs(body);
  const foot = 0.06 * body.height;
  const reach = (hip: number, out: number, knee: number) => Math.cos(rad(out)) * (thigh * Math.cos(rad(hip)) + shin * Math.cos(rad(hip - knee)));
  return Math.max(foot, reach(pose.legL, pose.legOutL, pose.kneeL), reach(pose.legR, pose.legOutR, pose.kneeR)) + foot;
}

/** 站直时从脚底到头顶有多高（米）。 */
export function standingHeight(body: Body): number {
  const L = limbs(body);
  return pelvisHeight(presetPose("stand"), body) + L.torso + 0.03 * body.height + 2 * L.head;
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

// ---------- 灯光 ----------

/** 一盏灯：从哪个方向打来（水平方向 0–359°，0 是 +z 那边；高度 5–90°）、色温、亮度（相对一盏标准的主光）。 */
export interface StageLight {
  id: string;
  name: string;
  azimuth: number;
  height: number;
  kelvin: number;
  intensity: number;
}
export const MAX_LIGHTS = 4;
/** 加灯时可以选的几种，各有常用的方向、冷暖和亮度。 */
export const LIGHT_ROLES: Array<Omit<StageLight, "id">> = [
  { name: "主光", azimuth: 45, height: 40, kelvin: 3800, intensity: 1 },
  { name: "补光", azimuth: 310, height: 20, kelvin: 6500, intensity: 0.35 },
  { name: "轮廓光", azimuth: 180, height: 35, kelvin: 6000, intensity: 0.8 },
  { name: "顶光", azimuth: 0, height: 85, kelvin: 5600, intensity: 0.6 },
];

const wrap360 = (deg: number): number => ((Math.round(deg) % 360) + 360) % 360;

/** 读灯：最多 4 盏，至少一盏（没有就给一盏主光），数字夹到范围里。 */
export function readLights(value: unknown): StageLight[] {
  const out: StageLight[] = [];
  for (const raw of Array.isArray(value) ? (value as Array<Record<string, unknown>>) : []) {
    if (!raw || typeof raw !== "object") continue;
    if (out.length >= MAX_LIGHTS) break;
    const id = typeof raw.id === "string" && raw.id ? raw.id.slice(0, 12) : `l${out.length + 1}`;
    if (out.some((l) => l.id === id)) continue;
    out.push({
      id,
      name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim().slice(0, 12) : `灯 ${out.length + 1}`,
      azimuth: wrap360(num(raw.azimuth, 45)),
      height: Math.round(clamp(num(raw.height, 40), 5, 90)),
      kelvin: Math.round(clamp(num(raw.kelvin, 5600), 2000, 10000) / 100) * 100,
      intensity: Math.round(clamp(num(raw.intensity, 1), 0, 2) * 20) / 20,
    });
  }
  return out.length ? out : [{ id: "key", ...LIGHT_ROLES[0]! }];
}

/** 色温换成颜色（0–255），常见的近似算法，1000K–40000K 之间够用。 */
export function kelvinRgb(kelvin: number): [number, number, number] {
  const t = clamp(kelvin, 1000, 40000) / 100;
  const r = t <= 66 ? 255 : 329.698727446 * Math.pow(t - 60, -0.1332047592);
  const g = t <= 66 ? 99.4708025861 * Math.log(t) - 161.1195681661 : 288.1221695283 * Math.pow(t - 60, -0.0755148492);
  const b = t >= 66 ? 255 : t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  return [r, g, b].map((c) => Math.round(clamp(c, 0, 255))) as [number, number, number];
}
export const warmth = (kelvin: number): "暖" | "中性" | "冷" => (kelvin < 4500 ? "暖" : kelvin > 6500 ? "冷" : "中性");
/** 列表上的一句：“45° · 暖”。 */
export const lightLabel = (light: StageLight): string => `${light.azimuth}° · ${warmth(light.kelvin)}`;
/** 灯在哪个方向（单位向量，从场景中心指向灯）。 */
export function lightDirection(light: Pick<StageLight, "azimuth" | "height">): Vec3 {
  const a = rad(light.azimuth);
  const h = rad(light.height);
  return [Math.cos(h) * Math.sin(a), Math.sin(h), Math.cos(h) * Math.cos(a)];
}

// ---------- 机位 ----------

/** 焦距按全画幅相机说（画面高 24 毫米），换成上下的视角（度）。 */
export const focalFov = (mm: number): number => Math.round(((2 * Math.atan(12 / clamp(mm, 8, 400)) * 180) / Math.PI) * 10) / 10;
export const FOCALS = [18, 24, 35, 50, 85, 135];
/** 景深：aperture 是网页里景深模糊用的强度，0 就是不模糊。 */
export const DOF_LEVELS = [
  { id: "deep", label: "全清楚", aperture: 0 },
  { id: "normal", label: "一般", aperture: 0.0008 },
  { id: "shallow", label: "浅", aperture: 0.002 },
  { id: "very-shallow", label: "很浅", aperture: 0.004 },
] as const;
export type DofLevel = (typeof DOF_LEVELS)[number]["id"];

/** 一个机位：在哪、看着哪、焦距、歪多少（荷兰角，度）、景深，加上它自己的运镜路径。 */
export interface StageCamera {
  id: string;
  name: string;
  p: Vec3;
  target: Vec3;
  focal: number;
  roll: number;
  dof: DofLevel;
  path: CameraKey[];
}
export const MAX_CAMERAS = 4;
export const CAMERA_NAMES = ["机位 A", "机位 B", "机位 C", "机位 D"];

export function readCameras(value: unknown): StageCamera[] {
  const out: StageCamera[] = [];
  for (const raw of Array.isArray(value) ? (value as Array<Record<string, unknown>>) : []) {
    if (!raw || typeof raw !== "object" || out.length >= MAX_CAMERAS) continue;
    const p = vec(raw.p);
    const target = vec(raw.target);
    if (!p || !target) continue;
    const id = typeof raw.id === "string" && raw.id ? raw.id.slice(0, 12) : `c${out.length + 1}`;
    if (out.some((c) => c.id === id)) continue;
    out.push({
      id,
      name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim().slice(0, 12) : CAMERA_NAMES[out.length]!,
      p,
      target,
      focal: Math.round(clamp(num(raw.focal, 35), 8, 400)),
      roll: Math.round(clamp(num(raw.roll, 0), -45, 45)),
      dof: DOF_LEVELS.some((d) => d.id === raw.dof) ? (raw.dof as DofLevel) : "deep",
      path: readPath(raw.path),
    });
  }
  return out;
}

const round3 = (v: Vec3): Vec3 => v.map((n) => Math.round(n * 1000) / 1000) as Vec3;
export const cameraHeight = (cam: Pick<StageCamera, "p">): number => Math.round(cam.p[1] * 100) / 100;
/** 俯仰：正的是仰拍，负的是俯拍。 */
export function cameraPitch(cam: Pick<StageCamera, "p" | "target">): number {
  const flat = Math.hypot(cam.target[0] - cam.p[0], cam.target[2] - cam.p[2]);
  return Math.round(((Math.atan2(cam.target[1] - cam.p[1], flat) * 180) / Math.PI) * 10) / 10;
}
/** 改高度：机器和看的点一起升降，俯仰不变。 */
export function withHeight<T extends Pick<StageCamera, "p" | "target">>(cam: T, height: number): T {
  const dy = clamp(height, 0.1, 30) - cam.p[1];
  return { ...cam, p: round3([cam.p[0], cam.p[1] + dy, cam.p[2]]), target: round3([cam.target[0], cam.target[1] + dy, cam.target[2]]) };
}
/** 改俯仰：机器不动，看的点上下挪（水平距离不变）。 */
export function withPitch<T extends Pick<StageCamera, "p" | "target">>(cam: T, degrees: number): T {
  const flat = Math.hypot(cam.target[0] - cam.p[0], cam.target[2] - cam.p[2]);
  const d = flat > 0.05 ? flat : 1;
  const dir = flat > 0.05 ? [(cam.target[0] - cam.p[0]) / flat, (cam.target[2] - cam.p[2]) / flat] : [0, -1];
  return { ...cam, target: round3([cam.p[0] + dir[0]! * d, cam.p[1] + Math.tan(rad(clamp(degrees, -85, 85))) * d, cam.p[2] + dir[1]! * d]) };
}

/** 摆机位时参考的人：站在哪、脸朝哪（绕竖轴转了多少弧度，0 是朝 +z）、多高。 */
export interface Subject {
  p: Vec3;
  yaw: number;
  height: number;
}
export const CAMERA_PRESETS = [
  { id: "front-medium", label: "正面中景" },
  { id: "over-shoulder", label: "过肩镜头" },
  { id: "high-wide", label: "俯拍全景" },
  { id: "side-follow", label: "侧面跟拍" },
  { id: "dutch", label: "荷兰角" },
] as const;
export type CameraPresetId = (typeof CAMERA_PRESETS)[number]["id"];

/**
 * 按现成的机位摆：围着选中的人（没有就是场景中间一个 1.7 米的人）。过肩镜头从第一个人的右肩后面看第二个人
 * （只有一个人就看他前面 2.5 米）；俯拍全景把所有人都框进去；荷兰角在现在的机位上歪 15°。
 */
export function cameraPreset(id: CameraPresetId, subjects: Subject[], current?: Pick<StageCamera, "p" | "target" | "focal">): Pick<StageCamera, "p" | "target" | "focal" | "roll"> {
  const a: Subject = subjects[0] ?? { p: [0, 0, 0], yaw: 0, height: 1.7 };
  const forward = (yaw: number): Vec3 => [Math.sin(yaw), 0, Math.cos(yaw)];
  const right = (dir: Vec3): Vec3 => [-dir[2], 0, dir[0]];
  const at = (base: Vec3, ...parts: Array<[Vec3, number]>): Vec3 => round3(parts.reduce<Vec3>((v, [d, k]) => [v[0] + d[0] * k, v[1] + d[1] * k, v[2] + d[2] * k], [...base] as Vec3));
  const up: Vec3 = [0, 1, 0];
  if (id === "dutch") {
    const base = current ?? cameraPreset("front-medium", subjects);
    return { p: base.p, target: base.target, focal: base.focal, roll: 15 };
  }
  if (id === "front-medium") {
    // 腰到头顶上一点占满画面高：画面高大约是身高的 0.7。
    const dist = (0.35 * a.height) / Math.tan(rad(focalFov(35) / 2));
    return { p: at(a.p, [forward(a.yaw), dist], [up, a.height * 0.9]), target: at(a.p, [up, a.height * 0.72]), focal: 35, roll: 0 };
  }
  if (id === "over-shoulder") {
    const b = subjects[1];
    let dir = forward(a.yaw);
    if (b) {
      const dx = b.p[0] - a.p[0];
      const dz = b.p[2] - a.p[2];
      const len = Math.hypot(dx, dz);
      if (len > 0.05) dir = [dx / len, 0, dz / len];
    }
    const look = b ? at(b.p, [up, b.height * 0.88]) : at(a.p, [dir, 2.5], [up, a.height * 0.88]);
    return { p: at(a.p, [dir, -0.6], [right(dir), 0.32], [up, a.height * 0.95]), target: look, focal: 50, roll: 0 };
  }
  if (id === "side-follow") {
    // 从人的右边、胸口高度看过去，前面留一点空（人往前走时画面里有地方）。
    const f = forward(a.yaw);
    return { p: at(a.p, [right(f), 3], [up, a.height * 0.6]), target: at(a.p, [f, 0.6], [up, a.height * 0.6]), focal: 50, roll: 0 };
  }
  // 俯拍全景：从第一个人前面斜上方 45° 往下看，焦距 24mm，所有人都在画面里。
  const all = subjects.length ? subjects : [a];
  const center: Vec3 = [all.reduce((s, x) => s + x.p[0], 0) / all.length, 0, all.reduce((s, x) => s + x.p[2], 0) / all.length];
  const radius = Math.max(1.5, ...all.map((x) => Math.hypot(x.p[0] - center[0], x.p[2] - center[2]) + x.height * 0.6));
  const dist = (radius / Math.tan(rad(focalFov(24) / 2))) * 1.15;
  const f = forward(a.yaw);
  return { p: at(center, [f, dist * Math.cos(rad(45))], [up, dist * Math.sin(rad(45))]), target: at(center, [up, 0.5]), focal: 24, roll: 0 };
}

/** 存成资产时写在说明里的一句：机位、景深和光，让看的人（和模型）知道这张参考图是怎么拍的。 */
export function shotBrief(cam: StageCamera, lights: StageLight[]): string {
  const pitch = cameraPitch(cam);
  const dof = DOF_LEVELS.find((d) => d.id === cam.dof)!;
  const parts = [`${cam.focal}mm`, `机器高 ${cameraHeight(cam)} 米`, pitch < -1 ? `俯拍 ${Math.abs(Math.round(pitch))}°` : pitch > 1 ? `仰拍 ${Math.round(pitch)}°` : "平视", `景深${dof.id === "deep" ? "很深（前后都清楚）" : dof.label}`];
  if (cam.roll) parts.push(`荷兰角 ${Math.abs(cam.roll)}°`);
  // 光从哪边来：和机器的方向比。灯在机器这边是顺光，在画面后面往镜头打是逆光；左右按画面说。
  const camAz = (Math.atan2(cam.p[0] - cam.target[0], cam.p[2] - cam.target[2]) * 180) / Math.PI;
  const side = (light: StageLight): string => {
    const d = ((((light.azimuth - camAz) % 360) + 540) % 360) - 180;
    const abs = Math.abs(d);
    if (light.height >= 75) return "从头顶打下来（顶光）";
    if (abs <= 30) return "从镜头这边打（顺光）";
    if (abs >= 150) return "从画面后面往镜头打（逆光）";
    // 站在机器的位置看过去：d 为正，灯在画面的右边。
    const lr = d > 0 ? "右" : "左";
    return abs <= 70 ? `从镜头${lr}边斜着打` : abs < 110 ? `从画面${lr}侧打（侧光）` : `从画面${lr}后方打（侧逆光）`;
  };
  const light = lights.map((l) => `${l.name}${side(l)}，${warmth(l.kelvin)}光`).join("；");
  return `${cam.name}：${parts.join("，")}。${light}。`;
}

// ---------- 画路径、一句话运镜 ----------

/**
 * 在地上画的一串点变成运镜路径：先用平滑的曲线（Catmull-Rom）连起来，再按长度均匀取点（最多 24 个），
 * 走得匀速（整条路径照样慢起慢停）。机器高度和视角照起点的；look 为 "target" 时一直看着原来的点，"ahead" 时看着前进的方向。
 */
export function pathFromPoints(points: Array<[number, number]>, start: Omit<CameraKey, "t">, seconds: number, look: "target" | "ahead" = "target"): CameraKey[] {
  const clean: Array<[number, number]> = [];
  for (const pt of points) {
    if (!Array.isArray(pt) || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) continue;
    const last = clean[clean.length - 1];
    if (!last || Math.hypot(pt[0] - last[0], pt[1] - last[1]) >= 0.05) clean.push([pt[0], pt[1]]);
  }
  if (clean.length < 2) return [];
  const dense: Array<[number, number]> = [];
  for (let i = 0; i < clean.length - 1; i += 1) {
    const p0 = clean[Math.max(0, i - 1)]!;
    const p1 = clean[i]!;
    const p2 = clean[i + 1]!;
    const p3 = clean[Math.min(clean.length - 1, i + 2)]!;
    for (let k = 0; k < 8; k += 1) {
      const u = k / 8;
      const u2 = u * u;
      const u3 = u2 * u;
      const cr = (a: number, b: number, c: number, d: number) => 0.5 * (2 * b + (-a + c) * u + (2 * a - 5 * b + 4 * c - d) * u2 + (-a + 3 * b - 3 * c + d) * u3);
      dense.push([cr(p0[0], p1[0], p2[0], p3[0]), cr(p0[1], p1[1], p2[1], p3[1])]);
    }
  }
  dense.push(clean[clean.length - 1]!);
  const lengths = [0];
  for (let i = 1; i < dense.length; i += 1) lengths.push(lengths[i - 1]! + Math.hypot(dense[i]![0] - dense[i - 1]![0], dense[i]![1] - dense[i - 1]![1]));
  const total = lengths[lengths.length - 1]!;
  if (total <= 0) return [];
  const count = Math.min(MOVE_MAX_KEYS, Math.max(2, Math.round(total / 0.5) + 1));
  const time = clamp(seconds, 1, MOVE_MAX_SECONDS);
  const sample = (d: number): [number, number] => {
    let i = 1;
    while (i < lengths.length - 1 && lengths[i]! < d) i += 1;
    const a = lengths[i - 1]!;
    const b = lengths[i]!;
    const u = b > a ? (d - a) / (b - a) : 0;
    return [mix(dense[i - 1]![0], dense[i]![0], u), mix(dense[i - 1]![1], dense[i]![1], u)];
  };
  const spots = Array.from({ length: count }, (_, i) => sample((total * i) / (count - 1)));
  const keys = spots.map((spot, i) => {
    let target: Vec3 = start.target;
    if (look === "ahead") {
      const next = spots[Math.min(count - 1, i + 1)]!;
      const prev = spots[Math.max(0, i - 1)]!;
      const dx = next[0] - prev[0];
      const dz = next[1] - prev[1];
      const len = Math.hypot(dx, dz) || 1;
      target = [spot[0] + (dx / len) * 3, start.target[1], spot[1] + (dz / len) * 3];
    }
    return { t: Math.round(((time * i) / (count - 1)) * 100) / 100, p: round3([spot[0], start.p[1], spot[1]]), target: round3(target), fov: start.fov };
  });
  return readPath(keys);
}

/** 一句话运镜能用的动作：现成的运镜加一个“停住”。 */
export const MOVE_STEPS = [...STAGE_MOVES, { id: "hold", label: "停住" }] as const;
export type MoveStepId = (typeof MOVE_STEPS)[number]["id"];
export interface MoveStep {
  move: MoveStepId;
  seconds: number;
}

/** 让对话模型把一句话拆成几步现成的运镜。只许用列出来的动作，回 JSON。 */
export function moveMessages(text: string, seconds: number): string {
  return [
    "你是摄影指导。把下面这句话描述的镜头运动，拆成按顺序做的几步，每一步只能从这些动作里选：",
    ...MOVE_STEPS.map((m) => `- ${m.id}：${m.label}`),
    `一共大约 ${Math.round(clamp(seconds, 1, MOVE_MAX_SECONDS))} 秒，最多 6 步，每步 1 到 10 秒。镜头从现在的机位出发，每一步从上一步停下的地方接着走。`,
    '只回 JSON，不要别的话：{"steps":[{"move":"push","seconds":2}]}',
    `这句话：${text.trim().slice(0, 200)}`,
  ].join("\n");
}

/** 读模型回的步骤：认不得的动作去掉，秒数夹到 1–10，加起来最多 30 秒、最多 8 步。一步都没有就报错。 */
export function readMoveSteps(raw: string): MoveStep[] {
  const body = raw.replace(/```(?:json)?/gi, "").trim();
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  let parsed: unknown;
  try {
    parsed = JSON.parse(start >= 0 && end > start ? body.slice(start, end + 1) : body);
  } catch {
    throw new Error("模型回的不是 JSON，没法照着走。");
  }
  const list = (parsed as { steps?: unknown })?.steps;
  const steps: MoveStep[] = [];
  let total = 0;
  for (const item of Array.isArray(list) ? (list as Array<Record<string, unknown>>) : []) {
    if (steps.length >= 8) break;
    if (!MOVE_STEPS.some((m) => m.id === item?.move)) continue;
    const secs = Math.round(clamp(num(item.seconds, 2), 1, 10) * 10) / 10;
    if (total + secs > MOVE_MAX_SECONDS) break;
    total += secs;
    steps.push({ move: item.move as MoveStepId, seconds: secs });
  }
  if (!steps.length) throw new Error("模型回的运镜里没有认得的动作。");
  return steps;
}

/** 几步运镜接成一条路径：每一步从上一步停下的地方出发。 */
export function chainMoves(steps: MoveStep[], start: Omit<CameraKey, "t">): CameraKey[] {
  const keys: CameraKey[] = [{ ...start, t: 0 }];
  let offset = 0;
  let here: Omit<CameraKey, "t"> = start;
  for (const step of steps) {
    if (step.move === "hold") {
      offset += step.seconds;
      keys.push({ ...here, t: Math.round(offset * 100) / 100 });
      continue;
    }
    const part = cameraMove(step.move, here, step.seconds);
    for (const key of part.slice(1)) keys.push({ ...key, t: Math.round((offset + key.t) * 100) / 100 });
    offset += pathSeconds(part);
    const last = part[part.length - 1]!;
    here = { p: last.p, target: last.target, fov: last.fov };
  }
  return readPath(keys);
}
