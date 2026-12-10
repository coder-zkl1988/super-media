import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { TransformControls } from "three/addons/controls/TransformControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { Link } from "react-router";
import { BODIES, BODY_RANGE, JOINTS, POSES, STAGE_KINDS, STAGE_MOVES, cameraAt, cameraMove, isStageKind, limbs, pathSeconds, pelvisHeight, presetPose, readBody, readPath, readPose, type Body, type CameraKey, type Pose, type StageKind, type StageMoveId } from "@super-media/core";
import { call, upload, useAction, useApp } from "../api";
import { ErrorNote, Seg } from "../ui";

/** 自带的几何体，加上用户导入的 .glb 模型（model）。 */
type Kind = StageKind | "model";
const KIND_LABEL = Object.fromEntries(STAGE_KINDS.map((k) => [k.kind, k.label])) as Record<StageKind, string>;
/** 存在浏览器里的场景：每样东西是什么、在哪、朝哪、多大；人偶还有姿势和体型；导入的模型记着文件地址和名字；再加一条运镜路径。 */
interface Saved {
  items: Array<{ id: string; kind: Kind; p: number[]; r: number[]; s: number[]; pose?: Pose; body?: Body; src?: string; name?: string }>;
  camera: { p: number[]; t: number[]; fov: number };
  sun: { azimuth: number; height: number };
  path?: CameraKey[];
}
const KEY = "super-media.stage3d";
/** 镜头的视角：按全画幅相机的焦距说，大家更熟。 */
const LENSES = [
  { label: "24mm 广角", fov: 53 },
  { label: "35mm", fov: 38 },
  { label: "50mm 标准", fov: 27 },
  { label: "85mm 长焦", fov: 16 },
];

const rad = (deg: number) => (deg * Math.PI) / 180;

/**
 * 按姿势和体型拼一个带关节的人偶：每个关节是一个空的组，转它就带着下面的肢体一起转。
 * 脸朝 +z。改了姿势或体型就整个重拼，零件很少，不值得去改已有的。
 */
function pose(group: THREE.Group, joints: Pose, body: Body): void {
  for (const child of [...group.children]) {
    child.traverse((o) => (o as THREE.Mesh).geometry?.dispose());
    group.remove(child);
  }
  const L = limbs(body);
  const skin = new THREE.MeshStandardMaterial({ color: 0xc9cdc9, roughness: 0.8 });
  const limb = (parent: THREE.Object3D, radius: number, length: number) => {
    const mesh = new THREE.Mesh(new THREE.CapsuleGeometry(radius, Math.max(0.01, length - radius * 2), 4, 10), skin);
    mesh.position.y = -length / 2;
    parent.add(mesh);
  };
  const joint = (parent: THREE.Object3D, x: number, y: number) => {
    const g = new THREE.Group();
    g.position.set(x, y, 0);
    parent.add(g);
    return g;
  };
  const pelvis = joint(group, 0, pelvisHeight(joints, body));
  const h = body.height;
  for (const [side, leg, out, knee] of [[1, joints.legL, joints.legOutL, joints.kneeL], [-1, joints.legR, joints.legOutR, joints.kneeR]] as const) {
    const hip = joint(pelvis, side * L.hip, 0);
    hip.rotation.set(-rad(leg), 0, side * rad(out));
    limb(hip, 0.075 * h * L.thick, L.thigh);
    const k = joint(hip, 0, -L.thigh);
    k.rotation.x = rad(knee);
    limb(k, 0.06 * h * L.thick, L.shin);
  }
  const spine = joint(pelvis, 0, 0);
  spine.rotation.set(rad(joints.lean), rad(joints.twist), 0);
  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.15 * h * L.thick, L.torso - 0.2 * h, 4, 12), skin);
  torso.position.y = L.torso / 2;
  torso.scale.z = 0.72;
  spine.add(torso);
  const neck = joint(spine, 0, L.torso + 0.03 * h);
  neck.rotation.set(rad(joints.nod), rad(joints.turn), 0);
  const head = new THREE.Mesh(new THREE.SphereGeometry(L.head, 16, 12), skin);
  head.position.y = L.head;
  neck.add(head);
  // 鼻子：一个小凸起，用来看出脸朝哪边。
  const nose = new THREE.Mesh(new THREE.ConeGeometry(L.head * 0.26, L.head * 0.7, 8), skin);
  nose.position.set(0, L.head * 0.92, L.head * 1.1);
  nose.rotation.x = Math.PI / 2;
  neck.add(nose);
  for (const [side, arm, out, elbow] of [[1, joints.armL, joints.armOutL, joints.elbowL], [-1, joints.armR, joints.armOutR, joints.elbowR]] as const) {
    const shoulder = joint(spine, side * L.shoulder, L.torso - 0.05 * h);
    shoulder.rotation.set(-rad(arm), 0, side * rad(out));
    limb(shoulder, 0.05 * h * L.thick, L.upperArm);
    const e = joint(shoulder, 0, -L.upperArm);
    e.rotation.x = -rad(elbow);
    limb(e, 0.043 * h * L.thick, L.foreArm);
  }
}

/** 占位道具：几块几何体拼的，尺寸按真实的大概大小，都立在地上。 */
function prop(kind: Exclude<Kind, "figure">): THREE.Object3D {
  const material = new THREE.MeshStandardMaterial({ color: 0x9aa09b, roughness: 0.9 });
  const group = new THREE.Group();
  const box = (w: number, hgt: number, d: number, x: number, y: number, z: number) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, hgt, d), material);
    mesh.position.set(x, y, z);
    group.add(mesh);
    return mesh;
  };
  const round = (geometry: THREE.BufferGeometry, x: number, y: number, z: number) => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, y, z);
    group.add(mesh);
    return mesh;
  };
  if (kind === "box") box(1, 1, 1, 0, 0.5, 0);
  else if (kind === "pillar") round(new THREE.CylinderGeometry(0.25, 0.25, 2, 20), 0, 1, 0);
  else if (kind === "chair") {
    box(0.45, 0.05, 0.45, 0, 0.45, 0);
    box(0.45, 0.5, 0.05, 0, 0.72, -0.2);
    for (const x of [-0.2, 0.2]) for (const z of [-0.2, 0.2]) box(0.04, 0.45, 0.04, x, 0.225, z);
  } else if (kind === "table") {
    box(1.4, 0.05, 0.8, 0, 0.75, 0);
    for (const x of [-0.62, 0.62]) for (const z of [-0.33, 0.33]) box(0.06, 0.75, 0.06, x, 0.375, z);
  } else if (kind === "wall") box(4, 2.6, 0.15, 0, 1.3, 0);
  else if (kind === "door") {
    box(0.1, 2.1, 0.15, -0.5, 1.05, 0);
    box(0.1, 2.1, 0.15, 0.5, 1.05, 0);
    box(1.1, 0.1, 0.15, 0, 2.15, 0);
  } else if (kind === "tree") {
    round(new THREE.CylinderGeometry(0.12, 0.16, 1.6, 12), 0, 0.8, 0);
    round(new THREE.SphereGeometry(1, 14, 10), 0, 2.4, 0);
  } else if (kind === "ball") round(new THREE.SphereGeometry(0.12, 16, 12), 0, 0.12, 0);
  else {
    box(1.8, 0.6, 4.2, 0, 0.6, 0);
    box(1.6, 0.55, 2, 0, 1.17, -0.2);
    for (const x of [-0.9, 0.9]) for (const z of [-1.3, 1.3]) round(new THREE.CylinderGeometry(0.33, 0.33, 0.22, 18), x, 0.33, z).rotation.z = Math.PI / 2;
  }
  return group;
}

/**
 * 读一个 .glb，包在一个组里：脚底落在地面、水平方向居中。
 * glTF 规定单位是米；尺寸明显不像米（最长边不到 5 厘米或超过 50 米）的，按 1.7 米高缩放，免得看不见或塞满整个场景。
 * 只要模型本身，不放它带的动画。
 */
async function loadModel(src: string): Promise<THREE.Group> {
  const gltf = await new GLTFLoader().loadAsync(src);
  const model = gltf.scene;
  const box = new THREE.Box3().setFromObject(model);
  const size = box.getSize(new THREE.Vector3());
  const longest = Math.max(size.x, size.y, size.z);
  if (!Number.isFinite(longest) || longest <= 0) throw new Error("这个模型里没有能显示的东西。");
  const scale = longest < 0.05 || longest > 50 ? 1.7 / (size.y > 0 ? size.y : longest) : 1;
  model.scale.multiplyScalar(scale);
  const fitted = new THREE.Box3().setFromObject(model);
  const center = fitted.getCenter(new THREE.Vector3());
  model.position.sub(new THREE.Vector3(center.x, fitted.min.y, center.z));
  const group = new THREE.Group();
  group.add(model);
  return group;
}

function make(kind: Exclude<Kind, "model">, joints: Pose, body: Body): THREE.Object3D {
  if (kind !== "figure") return prop(kind);
  const group = new THREE.Group();
  pose(group, joints, body);
  return group;
}

/**
 * 3D 导演台：摆几个人偶和道具，定好机位和光的方向，拍一张参考帧和一张深度图，
 * 存成资产后在生成时当参考图用。它只解决“构图和机位说不清”的问题，不渲染成品画面。
 */
export function Stage3D() {
  const { state, project } = useApp();
  const mount = useRef<HTMLDivElement>(null);
  const three = useRef<{ renderer: THREE.WebGLRenderer; scene: THREE.Scene; camera: THREE.PerspectiveCamera; orbit: OrbitControls; gizmo: TransformControls; sun: THREE.DirectionalLight; grid: THREE.GridHelper; poses: Map<string, Pose>; bodies: Map<string, Body>; items: Map<string, THREE.Object3D>; kinds: Map<string, Kind>; models: Map<string, { src: string; name: string }>; draw: () => void; save: () => void } | null>(null);
  const [list, setList] = useState<Array<{ id: string; kind: Kind; name?: string }>>([]);
  const file = useRef<HTMLInputElement>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [mode, setMode] = useState<"translate" | "rotate" | "scale">("translate");
  const [ratio, setRatio] = useState("16:9");
  const [fov, setFov] = useState(38);
  const [sun, setSun] = useState({ azimuth: 40, height: 50 });
  const [shots, setShots] = useState<Array<{ url: string; kind: "frame" | "depth" | "move"; seconds?: number; saved?: boolean }>>([]);
  // 选中的人偶的姿势和体型（界面上的滑块读这两个）。
  const [joints, setJoints] = useState<Pose>(presetPose("stand"));
  const [body, setBody] = useState<Body>(readBody({}));
  // 运镜路径，和现在正在放还是在录。
  const [path, setPath] = useState<CameraKey[]>([]);
  const pathRef = useRef<CameraKey[]>([]);
  const [moveId, setMoveId] = useState<StageMoveId>("push");
  const [moveSeconds, setMoveSeconds] = useState(4);
  const [running, setRunning] = useState<"" | "play" | "record">("");
  const [problem, setProblem] = useState("");
  const [lost, setLost] = useState(false);
  const action = useAction();
  const [rw, rh] = ratio.split(":").map(Number) as [number, number];

  useEffect(() => {
    const host = mount.current;
    if (!host) return;
    let renderer: THREE.WebGLRenderer;
    try {
      // preserveDrawingBuffer：拍照时要从画布上把图取下来。
      renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    } catch {
      setProblem("这个浏览器开不了 3D（WebGL）。换一个浏览器，或者在浏览器设置里打开硬件加速。");
      return;
    }
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    host.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x2a2f31);
    const camera = new THREE.PerspectiveCamera(38, 16 / 9, 0.1, 60);
    camera.position.set(3.2, 1.7, 4.2);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x556066, 1.1));
    const sunLight = new THREE.DirectionalLight(0xffffff, 2.4);
    scene.add(sunLight);
    const grid = new THREE.GridHelper(20, 20, 0x8a918c, 0x4a5052);
    scene.add(grid);
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(40, 40), new THREE.MeshStandardMaterial({ color: 0x3a4042, roughness: 1 }));
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -0.002;
    scene.add(ground);
    const orbit = new OrbitControls(camera, renderer.domElement);
    orbit.target.set(0, 1, 0);
    const gizmo = new TransformControls(camera, renderer.domElement);
    scene.add(gizmo.getHelper());
    const items = new Map<string, THREE.Object3D>();
    const kinds = new Map<string, Kind>();
    const poses = new Map<string, Pose>();
    const bodies = new Map<string, Body>();
    const models = new Map<string, { src: string; name: string }>();
    const draw = () => renderer.render(scene, camera);
    const save = () => {
      const data: Saved = { items: [...items.entries()].map(([id, o]) => ({ id, kind: kinds.get(id)!, p: o.position.toArray(), r: [o.rotation.x, o.rotation.y, o.rotation.z], s: o.scale.toArray(), ...(poses.has(id) ? { pose: poses.get(id)!, body: bodies.get(id)! } : {}), ...(models.get(id) ?? {}) })), path: pathRef.current, camera: { p: camera.position.toArray(), t: orbit.target.toArray(), fov: camera.fov }, sun: { azimuth: sunLight.userData.azimuth ?? 40, height: sunLight.userData.height ?? 50 } };
      try {
        localStorage.setItem(KEY, JSON.stringify(data));
      } catch {
        // 记不住就算了。
      }
    };
    orbit.addEventListener("change", () => (draw(), save()));
    gizmo.addEventListener("change", draw);
    gizmo.addEventListener("dragging-changed", (event) => {
      orbit.enabled = !(event as unknown as { value: boolean }).value;
      if (orbit.enabled) save();
    });
    const resize = () => {
      const w = host.clientWidth;
      const h = host.clientHeight;
      renderer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      draw();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(host);
    three.current = { renderer, scene, camera, orbit, gizmo, sun: sunLight, grid, poses, bodies, items, kinds, models, draw, save };

    // 上次摆的场景。没有就放一个人偶。
    let saved: Saved | null = null;
    try {
      saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as Saved | null;
    } catch {
      saved = null;
    }
    for (const item of saved?.items ?? [{ id: "a", kind: "figure" as Kind, p: [0, 0, 0], r: [0, 0, 0], s: [1, 1, 1] }]) {
      let object: THREE.Object3D;
      if (item.kind === "model") {
        // 导入的模型：先放一个空组占住位置，读完再把模型放进去。读不出来（文件被删了）就放一个线框方块提醒。
        if (typeof item.src !== "string" || !item.src.startsWith("/media/")) continue;
        const holder = new THREE.Group();
        const src = item.src;
        models.set(item.id, { src, name: typeof item.name === "string" ? item.name.slice(0, 40) : "模型" });
        loadModel(src)
          .then((loaded) => (holder.add(...loaded.children), draw()))
          .catch(() => {
            holder.add(new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.6, 0.6).translate(0, 0.3, 0), new THREE.MeshBasicMaterial({ color: 0xd9534f, wireframe: true })));
            setLost(true);
            draw();
          });
        object = holder;
      } else {
        if (!isStageKind(item.kind)) continue;
        const itemPose = readPose(item.pose);
        const itemBody = readBody(item.body);
        object = make(item.kind, itemPose, itemBody);
        if (item.kind === "figure") (poses.set(item.id, itemPose), bodies.set(item.id, itemBody));
      }
      object.position.fromArray(item.p);
      object.rotation.set(item.r[0] ?? 0, item.r[1] ?? 0, item.r[2] ?? 0);
      object.scale.fromArray(item.s);
      scene.add(object);
      items.set(item.id, object);
      kinds.set(item.id, item.kind);
    }
    if (saved?.camera) {
      camera.position.fromArray(saved.camera.p);
      orbit.target.fromArray(saved.camera.t);
      setFov(saved.camera.fov);
    }
    if (saved?.sun) setSun(saved.sun);
    pathRef.current = readPath(saved?.path);
    setPath(pathRef.current);
    orbit.update();
    setList([...kinds.entries()].map(([id, kind]) => ({ id, kind, name: models.get(id)?.name })));
    resize();
    return () => {
      observer.disconnect();
      orbit.dispose();
      gizmo.dispose();
      renderer.dispose();
      host.removeChild(renderer.domElement);
      three.current = null;
    };
  }, []);

  // 界面上的选择同步到场景里。
  useEffect(() => {
    const t = three.current;
    if (!t) return;
    const object = selected ? t.items.get(selected) : undefined;
    if (object) t.gizmo.attach(object);
    else t.gizmo.detach();
    if (selected && t.poses.has(selected)) (setJoints(t.poses.get(selected)!), setBody(t.bodies.get(selected)!));
    t.gizmo.setMode(mode);
    t.draw();
  }, [selected, mode, list]);
  useEffect(() => {
    const t = three.current;
    if (!t) return;
    t.camera.fov = fov;
    t.camera.updateProjectionMatrix();
    const a = (sun.azimuth * Math.PI) / 180;
    const h = (sun.height * Math.PI) / 180;
    t.sun.position.set(Math.cos(h) * Math.sin(a) * 10, Math.sin(h) * 10, Math.cos(h) * Math.cos(a) * 10);
    t.sun.userData = sun;
    t.draw();
    t.save();
  }, [fov, sun]);

  /** 导入自己的 .glb：传到本机媒体目录，读出来放在镜头看着的地方。 */
  const importModel = (picked: File) =>
    action.run(async () => {
      const t = three.current;
      if (!t) return;
      if (!/\.glb$/i.test(picked.name)) throw new Error("只支持 .glb（二进制的 glTF）。.gltf 带着外部贴图文件，浏览器里没法一起传，先在建模软件里导出成 .glb。");
      const saved = await upload(picked);
      if (saved.kind !== "model") throw new Error("这个文件不是 .glb 模型。");
      const object = await loadModel(saved.url).catch((error: unknown) => {
        throw new Error(`模型传上去了，但读不出来：${error instanceof Error ? error.message : String(error)}`);
      });
      const id = Math.random().toString(36).slice(2, 8);
      const name = picked.name.replace(/\.glb$/i, "").slice(0, 40) || "模型";
      object.position.set(t.orbit.target.x, 0, t.orbit.target.z);
      t.scene.add(object);
      t.items.set(id, object);
      t.kinds.set(id, "model");
      t.models.set(id, { src: saved.url, name });
      setList((l) => [...l, { id, kind: "model", name }]);
      setSelected(id);
      t.draw();
      t.save();
    });
  const add = (kind: Exclude<Kind, "model">) => {
    const t = three.current;
    if (!t) return;
    const id = Math.random().toString(36).slice(2, 8);
    const object = make(kind, presetPose("stand"), readBody({}));
    if (kind === "figure") (t.poses.set(id, presetPose("stand")), t.bodies.set(id, readBody({})));
    // 新东西放在镜头看着的那个点旁边，错开一点，别叠在一起。
    object.position.set(t.orbit.target.x + (t.items.size % 3) * 0.8 - 0.8, 0, t.orbit.target.z + Math.floor(t.items.size / 3) * 0.8);
    t.scene.add(object);
    t.items.set(id, object);
    t.kinds.set(id, kind);
    setList((l) => [...l, { id, kind }]);
    setSelected(id);
    t.save();
  };
  const remove = () => {
    const t = three.current;
    if (!t || !selected) return;
    t.gizmo.detach();
    const object = t.items.get(selected);
    if (object) t.scene.remove(object);
    t.items.delete(selected);
    t.kinds.delete(selected);
    t.poses.delete(selected);
    t.bodies.delete(selected);
    t.models.delete(selected);
    setList((l) => l.filter((x) => x.id !== selected));
    setSelected(null);
    t.save();
  };

  /** 改选中人偶的姿势或体型：重拼人偶，记下来。 */
  const shape = (nextPose: Pose, nextBody: Body) => {
    const t = three.current;
    if (!t || !selected || !t.poses.has(selected)) return;
    const a = readPose(nextPose);
    const b = readBody(nextBody);
    pose(t.items.get(selected) as THREE.Group, a, b);
    t.poses.set(selected, a);
    t.bodies.set(selected, b);
    setJoints(a);
    setBody(b);
    t.draw();
    t.save();
  };

  const here = (): Omit<CameraKey, "t"> => {
    const t = three.current!;
    const r = (v: THREE.Vector3) => v.toArray().map((n) => Math.round(n * 1000) / 1000) as [number, number, number];
    return { p: r(t.camera.position), target: r(t.orbit.target), fov: t.camera.fov };
  };
  const setKeys = (keys: CameraKey[]) => {
    pathRef.current = readPath(keys);
    setPath(pathRef.current);
    three.current?.save();
  };
  /** 把镜头放到路径上第 t 秒的位置。 */
  const aim = (keys: CameraKey[], seconds: number) => {
    const t = three.current;
    const at = cameraAt(keys, seconds);
    if (!t || !at) return;
    t.camera.position.fromArray(at.p);
    t.orbit.target.fromArray(at.target);
    t.camera.fov = at.fov;
    t.camera.updateProjectionMatrix();
    t.camera.lookAt(t.orbit.target);
    t.draw();
  };
  /** 沿路径走一遍。record 为真时同时把画面录成一段视频存到本机。走完镜头回到开始前的位置。 */
  const run = (record: boolean) =>
    action.run(async () => {
      const t = three.current;
      const keys = pathRef.current;
      const total = pathSeconds(keys);
      if (!t || total <= 0) return;
      const before = here();
      const helper = t.gizmo.getHelper();
      setRunning(record ? "record" : "play");
      t.orbit.enabled = false;
      helper.visible = false;
      if (record) t.grid.visible = false;
      let recorder: MediaRecorder | null = null;
      const chunks: Blob[] = [];
      try {
        if (record) {
          const type = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"].find((m) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(m));
          if (!type) throw new Error("这个浏览器不能把画面录成视频。可以先用“预览”看运镜，再换 Chrome 或 Edge 来录。");
          recorder = new MediaRecorder(t.renderer.domElement.captureStream(30), { mimeType: type, videoBitsPerSecond: 8_000_000 });
          recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
          aim(keys, 0);
          recorder.start();
        }
        await new Promise<void>((resolve) => {
          const started = performance.now();
          const frame = () => {
            if (!three.current) return resolve();
            const at = (performance.now() - started) / 1000;
            aim(keys, at);
            if (at >= total) resolve();
            else requestAnimationFrame(frame);
          };
          requestAnimationFrame(frame);
        });
        if (recorder) {
          const done = new Promise<void>((resolve) => (recorder!.onstop = () => resolve()));
          recorder.stop();
          await done;
          const saved = await upload(new Blob(chunks, { type: "video/webm" }));
          setShots((list) => [{ url: saved.url, kind: "move", seconds: total }, ...list]);
        }
      } finally {
        if (recorder && recorder.state !== "inactive") recorder.stop();
        if (three.current) {
          helper.visible = true;
          t.grid.visible = true;
          t.orbit.enabled = true;
          aim([{ ...before, t: 0 }], 0);
          t.orbit.update();
        }
        setRunning("");
      }
    });

  /** 按选的画幅渲染一张，从画布上取下来存到本机。深度图：近的亮、远的暗。 */
  const capture = (kind: "frame" | "depth") =>
    action.run(async () => {
      const t = three.current;
      if (!t) return;
      const width = rw >= rh ? 1280 : Math.round((1280 * rw) / rh);
      const height = rw >= rh ? Math.round((1280 * rh) / rw) : 1280;
      const size = t.renderer.getSize(new THREE.Vector2());
      const ratioBefore = t.renderer.getPixelRatio();
      const helper = t.gizmo.getHelper();
      const background = t.scene.background;
      const { near, far, aspect } = t.camera;
      helper.visible = false;
      t.grid.visible = false;
      t.renderer.setPixelRatio(1);
      t.renderer.setSize(width, height, false);
      t.camera.aspect = width / height;
      if (kind === "depth") {
        // 深度只在“最近的东西到最远的东西”这一段里分配灰度，不然整张图都是一个颜色。
        const box = new THREE.Box3();
        for (const object of t.items.values()) box.expandByObject(object);
        const sphere = box.getBoundingSphere(new THREE.Sphere());
        const distance = t.camera.position.distanceTo(sphere.center);
        t.camera.near = Math.max(0.05, distance - sphere.radius - 0.2);
        t.camera.far = distance + sphere.radius + 1.5;
        t.scene.overrideMaterial = new THREE.MeshDepthMaterial();
        t.scene.background = new THREE.Color(0x000000);
      }
      t.camera.updateProjectionMatrix();
      t.renderer.render(t.scene, t.camera);
      const blob = await new Promise<Blob | null>((resolve) => t.renderer.domElement.toBlob(resolve, "image/png"));
      // 拍完把视图恢复原样。
      t.scene.overrideMaterial = null;
      t.scene.background = background;
      helper.visible = true;
      t.grid.visible = true;
      t.camera.near = near;
      t.camera.far = far;
      t.camera.aspect = aspect;
      t.camera.updateProjectionMatrix();
      t.renderer.setPixelRatio(ratioBefore);
      t.renderer.setSize(size.x, size.y);
      t.draw();
      if (!blob) throw new Error("浏览器没能把这一帧取下来。");
      const saved = await upload(blob);
      setShots((list) => [{ url: saved.url, kind }, ...list]);
    });

  const keep = (shot: { url: string; kind: "frame" | "depth" | "move" }) =>
    action.run(async () => {
      await call("POST", "/api/assets", { projectId: project!.id, kind: "image", name: `${shot.kind === "depth" ? "深度图" : "机位参考"} ${new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}`, description: shot.kind === "depth" ? "3D 导演台拍的深度图：近的亮、远的暗。只表示远近和轮廓。" : "3D 导演台拍的机位参考：只表示构图、机位和人物位置，人偶和方块不是要画的内容。", image: shot.url });
      setShots((list) => list.map((x) => (x.url === shot.url ? { ...x, saved: true } : x)));
    });

  const keepMove = (shot: { url: string; seconds?: number }) =>
    action.run(async () => {
      await call("POST", "/api/assets", { projectId: project!.id, kind: "video", name: `运镜 ${new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}`, description: "3D 导演台录的运镜：只表示镜头怎么动、从哪拍到哪，人偶和方块不是要拍的内容。", video: shot.url, seconds: shot.seconds });
      setShots((list) => list.map((x) => (x.url === shot.url ? { ...x, saved: true } : x)));
    });

  if (!state || !project) return <main className="lab" aria-busy="true" />;
  return (
    <main className="lab">
      <div className="col" style={{ flex: "999 1 560px", gap: 10, minWidth: 0 }}>
        <section className="card">
          <div className="row between">
            <div className="row">
              {(Object.keys(KIND_LABEL) as StageKind[]).map((kind) => (
                <button key={kind} type="button" className="btn sm" onClick={() => add(kind)}>
                  + {KIND_LABEL[kind]}
                </button>
              ))}
              <button type="button" className="btn sm" disabled={action.busy || !!problem} title="导入自己的 .glb 模型，最多 50MB" onClick={() => file.current?.click()}>
                导入模型
              </button>
              <input
                ref={file}
                type="file"
                accept=".glb,model/gltf-binary"
                hidden
                onChange={(e) => {
                  const picked = e.target.files?.[0];
                  e.target.value = "";
                  if (picked) void importModel(picked);
                }}
              />
              <button type="button" className="btn quiet sm" disabled={!selected} onClick={remove}>
                删掉选中的
              </button>
            </div>
            <Seg
              label="怎么动选中的东西"
              value={mode}
              onChange={setMode}
              small
              options={[
                { value: "translate", label: "挪" },
                { value: "rotate", label: "转" },
                { value: "scale", label: "缩放" },
              ]}
            />
          </div>
          {problem ? <div className="notice warn">{problem}</div> : <div ref={mount} className="stage3d" style={{ aspectRatio: `${rw} / ${rh}`, maxWidth: `calc(64vh * ${rw} / ${rh})` }} aria-label="3D 场景。拖动空白处转镜头，滚轮推拉，右键拖动平移。" />}
          {selected && three.current?.poses.has(selected) && (
            <div className="stack" aria-label="选中人偶的姿势和体型">
              <div className="row" role="group" aria-label="姿势">
                <span className="meta">姿势</span>
                {POSES.map((preset) => (
                  <button key={preset.id} type="button" className="pill" onClick={() => shape(presetPose(preset.id), body)}>
                    {preset.label}
                  </button>
                ))}
              </div>
              <div className="row" role="group" aria-label="体型">
                <span className="meta">体型</span>
                {BODIES.map((preset) => (
                  <button key={preset.id} type="button" className="pill" onClick={() => shape(joints, preset.body)}>
                    {preset.label}
                  </button>
                ))}
              </div>
              <details>
                <summary>一个个关节调</summary>
                <div className="joint-grid">
                  {(Object.keys(BODY_RANGE) as Array<keyof Body>).map((key) => (
                    <label key={key} className="slider">
                      <span>{BODY_RANGE[key].label}</span>
                      <input type="range" min={BODY_RANGE[key].min} max={BODY_RANGE[key].max} step={0.01} value={body[key]} onChange={(e) => shape(joints, { ...body, [key]: Number(e.target.value) })} />
                      <span className="num">{body[key].toFixed(2)}</span>
                    </label>
                  ))}
                  {JOINTS.map((j) => (
                    <label key={j.key} className="slider">
                      <span>{j.label}</span>
                      <input type="range" min={j.min} max={j.max} value={joints[j.key]} onChange={(e) => shape({ ...joints, [j.key]: Number(e.target.value) }, body)} />
                      <span className="num">{joints[j.key]}°</span>
                    </label>
                  ))}
                </div>
              </details>
            </div>
          )}
          <div className="row">
            {list.map((item, i) => (
              <button key={item.id} type="button" className={`pill${item.id === selected ? " on" : ""}`} aria-pressed={item.id === selected} onClick={() => setSelected(item.id === selected ? null : item.id)}>
                {item.kind === "model" ? item.name ?? "模型" : KIND_LABEL[item.kind]} {i + 1}
              </button>
            ))}
          </div>
          {lost && <span className="meta">有导入的模型读不出来了（文件可能被删了），场景里先用红色线框方块占着位置。</span>}
          <span className="meta">拖动空白处转镜头，滚轮推拉，右键拖动平移。点下面的名字选中一样东西，再拖它身上的箭头。你看到的画面就是拍下来的画面。场景记在这个浏览器里。</span>
        </section>
      </div>
      <aside className="card side-panel wide" aria-label="机位、光和拍摄">
        <h2>机位和光</h2>
        <div className="row">
          <label className="pill">
            画幅
            <select value={ratio} onChange={(e) => setRatio(e.target.value)}>
              {["16:9", "9:16", "1:1", "3:4", "4:3", "21:9"].map((r) => (
                <option key={r}>{r}</option>
              ))}
            </select>
          </label>
          <label className="pill">
            镜头
            <select value={fov} onChange={(e) => setFov(Number(e.target.value))}>
              {LENSES.map((l) => (
                <option key={l.fov} value={l.fov}>
                  {l.label}
                </option>
              ))}
              {!LENSES.some((l) => l.fov === fov) && <option value={fov}>自定</option>}
            </select>
          </label>
        </div>
        <label className="slider">
          <span>光从哪</span>
          <input type="range" min={0} max={360} value={sun.azimuth} onChange={(e) => setSun({ ...sun, azimuth: Number(e.target.value) })} />
          <span className="num">{sun.azimuth}°</span>
        </label>
        <label className="slider">
          <span>光多高</span>
          <input type="range" min={5} max={85} value={sun.height} onChange={(e) => setSun({ ...sun, height: Number(e.target.value) })} />
          <span className="num">{sun.height}°</span>
        </label>
        <div className="hr" />
        <h2>运镜</h2>
        <div className="row">
          <label className="pill">
            现成的
            <select value={moveId} onChange={(e) => setMoveId(e.target.value as StageMoveId)}>
              {STAGE_MOVES.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          </label>
          <label className="pill">
            几秒
            <input type="number" min={1} max={30} value={moveSeconds} onChange={(e) => setMoveSeconds(Math.min(30, Math.max(1, Number(e.target.value) || 1)))} style={{ width: 44 }} />
          </label>
          <button type="button" className="btn sm" disabled={!!running || !!problem} onClick={() => setKeys(cameraMove(moveId, here(), moveSeconds))}>
            从现在的机位出发
          </button>
        </div>
        <div className="row">
          <button type="button" className="btn sm" disabled={!!running || !!problem || path.length >= 24} title="把现在的机位加到路径末尾，离上一个点隔上面填的秒数" onClick={() => setKeys([...path, { ...here(), t: path.length ? pathSeconds(path) + moveSeconds : 0 }])}>
            记下现在的机位
          </button>
          <button type="button" className="btn quiet sm" disabled={!!running || path.length === 0} onClick={() => setKeys([])}>
            清空
          </button>
        </div>
        {path.length > 0 && (
          <div className="row" aria-label="运镜路径上的点">
            {path.map((key, i) => (
              <span key={i} className="pill">
                <button type="button" className="mini" title="把镜头放到这个点" disabled={!!running} onClick={() => (aim([{ ...key, t: 0 }], 0), three.current?.orbit.update())}>
                  {key.t.toFixed(1)} 秒
                </button>
                <button type="button" className="mini" aria-label={`删掉第 ${i + 1} 个点`} disabled={!!running} onClick={() => setKeys(path.filter((_, n) => n !== i))}>
                  ×
                </button>
              </span>
            ))}
          </div>
        )}
        <div className="row">
          <button type="button" className="btn sm" disabled={!!running || path.length < 2} onClick={() => void run(false)}>
            {running === "play" ? "在放…" : "预览"}
          </button>
          <button type="button" className="btn sm" disabled={!!running || path.length < 2} onClick={() => void run(true)}>
            {running === "record" ? "在录…" : "录成视频"}
          </button>
          {path.length >= 2 && <span className="meta">一共 {pathSeconds(path).toFixed(1)} 秒</span>}
        </div>
        <span className="meta">至少两个点才能动。整条路径慢起慢停，点和点之间走直线；录的是这个窗口里的画面（没有网格），录多久就等多久。录下来的视频可以交给“视频生成 · 改已有的视频”里的动作迁移当运镜参考。</span>
        <div className="hr" />
        <h2>拍下来</h2>
        <div className="row">
          <button type="button" className="btn primary" disabled={action.busy || !!problem} onClick={() => void capture("frame")}>
            拍参考帧
          </button>
          <button type="button" className="btn" disabled={action.busy || !!problem || list.length === 0} onClick={() => void capture("depth")}>
            拍深度图
          </button>
        </div>
        <span className="meta">参考帧给生成模型看构图和机位；深度图（近的亮、远的暗）给支持深度控制的模型用。存成资产后，在生成时把它选成参考图，并在提示词里说清楚“照这个构图，人偶换成某某”。</span>
        <ErrorNote error={action.error} />
        {shots.map((shot) => (
          <article key={shot.url} className="stack" style={{ padding: "8px 0", borderTop: "1px solid var(--divider)" }}>
            {shot.kind === "move" ? <video src={shot.url} controls loop muted style={{ width: "100%", borderRadius: 8, background: "var(--ink)" }} /> : <img src={shot.url} alt={shot.kind === "depth" ? "深度图" : "参考帧"} style={{ width: "100%", borderRadius: 8, background: "var(--ink)" }} />}
            <div className="row">
              <span className="tag">{shot.kind === "move" ? "运镜" : shot.kind === "depth" ? "深度图" : "参考帧"}</span>
              {shot.kind === "move" ? (
                <>
                  <Link className="btn sm" to={`/story/video?video=${encodeURIComponent(shot.url)}&seconds=${shot.seconds ?? 5}&tool=motion`}>
                    拿去当运镜参考
                  </Link>
                  <button type="button" className="btn sm" disabled={action.busy || shot.saved} onClick={() => void keepMove(shot)}>
                    {shot.saved ? "已经在资产库里" : "存成视频资产"}
                  </button>
                </>
              ) : (
                <button type="button" className="btn sm" disabled={action.busy || shot.saved} onClick={() => void keep(shot)}>
                  {shot.saved ? "已经在资产库里" : "存成资产"}
                </button>
              )}
              <a className="btn quiet sm" href={shot.url} download>
                下载
              </a>
            </div>
          </article>
        ))}
        <div className="notice">人偶和道具都是几何体拼的占位模型：人偶能摆姿势、改高矮胖瘦，没有手指和表情。也可以导入你自己的 .glb 模型（最多 50MB，只放模型本身，不播它带的动画；尺寸明显不像米的会缩到 1.7 米高）；导入的文件存在本机，场景里记的是它的地址。它的用处是把“谁站哪、什么姿势、镜头从哪拍怎么动、光从哪来”定下来；生成出来的画面像不像，取决于你用的模型认不认参考图。</div>
      </aside>
    </main>
  );
}
