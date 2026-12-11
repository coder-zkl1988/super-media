import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { TransformControls } from "three/addons/controls/TransformControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { BokehPass } from "three/addons/postprocessing/BokehPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { Link } from "react-router";
import {
  BODIES,
  BODY_RANGE,
  CAMERA_NAMES,
  CAMERA_PRESETS,
  DOF_LEVELS,
  FOCALS,
  JOINTS,
  LIGHT_ROLES,
  MAX_CAMERAS,
  MAX_LIGHTS,
  MOVE_STEPS,
  POSES,
  STAGE_KINDS,
  STAGE_MOVES,
  cameraAt,
  cameraHeight,
  cameraMove,
  cameraPitch,
  cameraPreset,
  focalFov,
  isStageKind,
  kelvinRgb,
  lightDirection,
  lightLabel,
  limbs,
  pathFromPoints,
  pathSeconds,
  pelvisHeight,
  presetPose,
  readBody,
  readCameras,
  readLights,
  readPath,
  readPose,
  shotBrief,
  standingHeight,
  withHeight,
  withPitch,
  type Body,
  type CameraKey,
  type CameraPresetId,
  type DofLevel,
  type MoveStep,
  type Pose,
  type StageCamera,
  type StageKind,
  type StageLight,
  type StageMoveId,
  type Subject,
} from "@super-media/core";
import { call, upload, useAction, useApp } from "../api";
import { ErrorNote, Seg } from "../ui";

/** 自带的几何体，加上用户导入的 .glb 模型（model）。 */
type Kind = StageKind | "model";
type Vec3 = [number, number, number];
type Pose3 = Omit<CameraKey, "t">;
const KIND_LABEL = Object.fromEntries(STAGE_KINDS.map((k) => [k.kind, k.label])) as Record<StageKind, string>;
/**
 * 存在浏览器里的场景：每样东西是什么、在哪、朝哪、多大；人偶还有姿势和体型；导入的模型记着文件地址和名字；
 * 导演视角在哪；几盏灯；几个机位（各带自己的运镜路径）。旧版本存的 sun（一盏光）和 path（一条路径）读进来时换成新的。
 */
interface Saved {
  items: Array<{ id: string; kind: Kind; p: number[]; r: number[]; s: number[]; pose?: Pose; body?: Body; src?: string; name?: string }>;
  camera: { p: number[]; t: number[]; fov: number };
  lights?: StageLight[];
  cameras?: StageCamera[];
  active?: string;
  sun?: { azimuth: number; height: number };
  path?: CameraKey[];
}
const KEY = "super-media.stage3d";

const rad = (deg: number) => (deg * Math.PI) / 180;
const r3 = (v: THREE.Vector3): Vec3 => v.toArray().map((n) => Math.round(n * 1000) / 1000) as Vec3;
const shade = (object: THREE.Object3D) => object.traverse((o) => ((o as THREE.Mesh).isMesh ? (((o as THREE.Mesh).castShadow = true), ((o as THREE.Mesh).receiveShadow = true)) : undefined));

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
  torso.scale.set((body.shoulders + body.hips) / 2, 1, 0.72);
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
  shade(group);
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
  shade(group);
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
  shade(group);
  return group;
}

function make(kind: Exclude<Kind, "model">, joints: Pose, body: Body): THREE.Object3D {
  if (kind !== "figure") return prop(kind);
  const group = new THREE.Group();
  pose(group, joints, body);
  return group;
}

/** 灯：按 want 增删改场景里的平行光（都投影子），导演视角里画一个带颜色的小球表示灯在哪个方向。 */
function syncLights(scene: THREE.Scene, helpers: THREE.Group, objs: Map<string, THREE.DirectionalLight>, want: StageLight[]): void {
  for (const [id, light] of objs) if (!want.some((l) => l.id === id)) (scene.remove(light), light.dispose(), objs.delete(id));
  for (const old of helpers.children.filter((c) => c.userData.light)) (helpers.remove(old), (old as THREE.Mesh).geometry.dispose());
  for (const l of want) {
    let light = objs.get(l.id);
    if (!light) {
      light = new THREE.DirectionalLight(0xffffff, 1);
      light.castShadow = true;
      light.shadow.mapSize.set(1024, 1024);
      Object.assign(light.shadow.camera, { left: -8, right: 8, top: 8, bottom: -8, near: 0.5, far: 40 });
      light.shadow.camera.updateProjectionMatrix();
      light.shadow.bias = -0.0005;
      scene.add(light);
      objs.set(l.id, light);
    }
    const [r, g, b] = kelvinRgb(l.kelvin);
    light.color.setRGB(r / 255, g / 255, b / 255, THREE.SRGBColorSpace);
    light.intensity = 2.4 * l.intensity;
    const d = lightDirection(l);
    light.position.set(d[0] * 14, d[1] * 14, d[2] * 14);
    const marker = new THREE.Mesh(new THREE.SphereGeometry(0.18, 12, 8), new THREE.MeshBasicMaterial({ color: light.color }));
    marker.position.set(d[0] * 6, d[1] * 6, d[2] * 6);
    marker.userData.light = l.id;
    helpers.add(marker);
  }
}

/** 换一条线的点：three 的 setFromPoints 不会把已有的缓冲区变大，所以每次换一个新的几何体。 */
function setLine(line: THREE.Line, points: THREE.Vector3[]): void {
  line.geometry.dispose();
  line.geometry = new THREE.BufferGeometry().setFromPoints(points);
}

/** 把 rw:rh 的框放进 w×h 里，尽量大。 */
const fit = (w: number, h: number, ratio: number) => (w / h > ratio ? { w: Math.round(h * ratio), h: Math.round(h) } : { w: Math.round(w), h: Math.round(w / ratio) });

interface Three {
  scene: THREE.Scene;
  grid: THREE.GridHelper;
  helpers: THREE.Group;
  director: { renderer: THREE.WebGLRenderer; camera: THREE.PerspectiveCamera; orbit: OrbitControls };
  view: { renderer: THREE.WebGLRenderer; composer: EffectComposer; pass: RenderPass; bokeh: BokehPass; orbit: OrbitControls };
  gizmo: TransformControls;
  lights: Map<string, THREE.DirectionalLight>;
  cams: Map<string, { camera: THREE.PerspectiveCamera; proxy: THREE.PerspectiveCamera; helper: THREE.CameraHelper }>;
  pathLine: THREE.Line;
  drawLine: THREE.Line;
  poses: Map<string, Pose>;
  bodies: Map<string, Body>;
  items: Map<string, THREE.Object3D>;
  kinds: Map<string, Kind>;
  models: Map<string, { src: string; name: string }>;
  draw: (override?: Pose3) => void;
  save: () => void;
}

/**
 * 3D 导演台：摆几个人偶和道具，打几盏灯，架几个机位，拍参考帧、深度图，录运镜。
 * 左边大画面是导演视角（随便转着看、摆东西），角上的小画面是选中的机位拍到的（就是拍下来的样子），点小画面可以对调。
 * 它只解决“构图、机位、光说不清”的问题，不渲染成品画面。
 */
export function Stage3D() {
  const { state, project } = useApp();
  const box = useRef<HTMLDivElement>(null);
  const directorHost = useRef<HTMLDivElement>(null);
  const viewHost = useRef<HTMLDivElement>(null);
  const three = useRef<Three | null>(null);
  const [list, setList] = useState<Array<{ id: string; kind: Kind; name?: string }>>([]);
  const file = useRef<HTMLInputElement>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [mode, setMode] = useState<"translate" | "rotate" | "scale">("translate");
  const [ratio, setRatio] = useState("16:9");
  const [size, setSize] = useState({ w: 800, h: 480 });
  const [big, setBig] = useState<"director" | "camera">("director");
  // 灯和机位：界面读 state，three 里的画面读 ref（事件回调里拿得到最新的）。
  const [lights, setLightsState] = useState<StageLight[]>(readLights([]));
  const lightsRef = useRef(lights);
  const [lightId, setLightId] = useState<string>(lights[0]!.id);
  const [cams, setCamsState] = useState<StageCamera[]>([]);
  const camsRef = useRef<StageCamera[]>([]);
  const [active, setActiveState] = useState("a");
  const activeRef = useRef("a");
  const [shots, setShots] = useState<Array<{ url: string; kind: "frame" | "depth" | "move"; seconds?: number; saved?: boolean; brief?: string }>>([]);
  // 选中的人偶的姿势和体型（界面上的滑块读这两个）。
  const [joints, setJoints] = useState<Pose>(presetPose("stand"));
  const [body, setBody] = useState<Body>(readBody({}));
  const [moveId, setMoveId] = useState<StageMoveId>("push");
  const [moveSeconds, setMoveSeconds] = useState(4);
  const secondsRef = useRef(4);
  const [drawing, setDrawing] = useState(false);
  const drawingRef = useRef(false);
  const [look, setLook] = useState<"target" | "ahead">("target");
  const lookRef = useRef<"target" | "ahead">("target");
  const [sentence, setSentence] = useState("");
  const [planned, setPlanned] = useState<{ steps: MoveStep[]; model: string } | null>(null);
  const [running, setRunning] = useState<"" | "play" | "record">("");
  const [problem, setProblem] = useState("");
  const [lost, setLost] = useState(false);
  const action = useAction();
  const [rw, rh] = ratio.split(":").map(Number) as [number, number];
  const ratioRef = useRef(rw / rh);
  const ready = !!state && !!project;
  ratioRef.current = rw / rh;
  secondsRef.current = moveSeconds;
  lookRef.current = look;
  drawingRef.current = drawing;

  const cam = cams.find((c) => c.id === active) ?? cams[0];
  const activeCam = (): StageCamera | undefined => camsRef.current.find((c) => c.id === activeRef.current) ?? camsRef.current[0];
  const setCams = (next: StageCamera[]) => {
    camsRef.current = readCameras(next);
    setCamsState(camsRef.current);
    three.current?.draw();
    three.current?.save();
  };
  const patchCam = (patch: Partial<StageCamera>) => setCams(camsRef.current.map((c) => (c.id === activeRef.current ? { ...c, ...patch } : c)));
  const setActive = (id: string) => {
    activeRef.current = id;
    setActiveState(id);
    three.current?.draw();
    three.current?.save();
  };
  const setLights = (next: StageLight[]) => {
    lightsRef.current = readLights(next);
    setLightsState(lightsRef.current);
  };

  useEffect(() => {
    const dHost = directorHost.current;
    const vHost = viewHost.current;
    if (!dHost || !vHost) return;
    let dRenderer: THREE.WebGLRenderer;
    let vRenderer: THREE.WebGLRenderer;
    try {
      dRenderer = new THREE.WebGLRenderer({ antialias: true });
      // preserveDrawingBuffer：拍照时要从机位的画布上把图取下来。
      vRenderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    } catch {
      setProblem("这个浏览器开不了 3D（WebGL）。换一个浏览器，或者在浏览器设置里打开硬件加速。");
      return;
    }
    for (const r of [dRenderer, vRenderer]) {
      r.setPixelRatio(Math.min(2, window.devicePixelRatio));
      r.shadowMap.enabled = true;
      r.shadowMap.type = THREE.PCFSoftShadowMap;
    }
    dHost.appendChild(dRenderer.domElement);
    vHost.appendChild(vRenderer.domElement);
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x2a2f31);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x556066, 0.7));
    const grid = new THREE.GridHelper(20, 20, 0x8a918c, 0x4a5052);
    scene.add(grid);
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(40, 40), new THREE.MeshStandardMaterial({ color: 0x3a4042, roughness: 1 }));
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -0.002;
    ground.receiveShadow = true;
    scene.add(ground);
    // 只在导演视角里看得到的东西：机位的框、灯的位置、运镜路径。
    const helpers = new THREE.Group();
    scene.add(helpers);
    const lineOf = (color: number) => new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color }));
    const pathLine = lineOf(0xf2c94c);
    const drawLine = lineOf(0x7bd88f);
    helpers.add(pathLine, drawLine);

    const dCamera = new THREE.PerspectiveCamera(45, 16 / 9, 0.1, 80);
    dCamera.position.set(5.5, 4, 6.5);
    const dOrbit = new OrbitControls(dCamera, dRenderer.domElement);
    dOrbit.target.set(0, 0.8, 0);
    const gizmo = new TransformControls(dCamera, dRenderer.domElement);
    scene.add(gizmo.getHelper());
    const firstCam = new THREE.PerspectiveCamera(38, 16 / 9, 0.1, 80);
    const composer = new EffectComposer(vRenderer);
    const pass = new RenderPass(scene, firstCam);
    const bokeh = new BokehPass(scene, firstCam, { focus: 4, aperture: 0, maxblur: 0.012 });
    composer.addPass(pass);
    composer.addPass(bokeh);
    composer.addPass(new OutputPass());
    const vOrbit = new OrbitControls(firstCam, vRenderer.domElement);

    const items = new Map<string, THREE.Object3D>();
    const kinds = new Map<string, Kind>();
    const poses = new Map<string, Pose>();
    const bodies = new Map<string, Body>();
    const models = new Map<string, { src: string; name: string }>();
    const lightObjs = new Map<string, THREE.DirectionalLight>();
    const camObjs = new Map<string, { camera: THREE.PerspectiveCamera; proxy: THREE.PerspectiveCamera; helper: THREE.CameraHelper }>();

    /** 机位：每个一台相机和一个线框（导演视角里看得到）。override 是放运镜时临时的位置。 */
    const syncCams = (override?: Pose3) => {
      const want = camsRef.current;
      for (const [id, obj] of camObjs) if (!want.some((c) => c.id === id)) (helpers.remove(obj.helper), obj.helper.dispose(), camObjs.delete(id));
      for (const c of want) {
        let obj = camObjs.get(c.id);
        if (!obj) {
          const camera = c.id === want[0]!.id && ![...camObjs.values()].some((o) => o.camera === firstCam) ? firstCam : new THREE.PerspectiveCamera();
          // 导演视角里画的机位框用一台只有 1 米远的替身相机，不然框会一直画到 80 米外。
          const proxy = new THREE.PerspectiveCamera();
          const helper = new THREE.CameraHelper(proxy);
          helpers.add(helper);
          obj = { camera, proxy, helper };
          camObjs.set(c.id, obj);
        }
        const here = override && c.id === activeCam()?.id ? override : { p: c.p, target: c.target, fov: focalFov(c.focal) };
        const camera = obj.camera;
        camera.position.fromArray(here.p);
        camera.fov = here.fov;
        camera.aspect = ratioRef.current;
        camera.near = 0.1;
        camera.far = 80;
        camera.updateProjectionMatrix();
        camera.lookAt(new THREE.Vector3(...here.target));
        camera.rotateZ(rad(c.roll));
        camera.updateMatrixWorld();
        obj.proxy.position.copy(camera.position);
        obj.proxy.quaternion.copy(camera.quaternion);
        Object.assign(obj.proxy, { fov: camera.fov, aspect: camera.aspect, near: 0.05, far: 1 });
        obj.proxy.updateProjectionMatrix();
        obj.proxy.updateMatrixWorld();
        obj.helper.update();
        (obj.helper.material as THREE.LineBasicMaterial).opacity = c.id === activeCam()?.id ? 1 : 0.35;
        (obj.helper.material as THREE.LineBasicMaterial).transparent = true;
      }
      // 选中机位的运镜路径画在地上方（机器走过的地方）。
      const path = activeCam()?.path ?? [];
      setLine(pathLine, path.map((k) => new THREE.Vector3(...k.p)));
    };

    const renderDirector = () => dRenderer.render(scene, dCamera);
    /** 机位看到的：不画网格、机位框、灯球和箭头；景深不是“全清楚”时用景深模糊。 */
    const renderView = () => {
      const c = activeCam();
      const obj = c && camObjs.get(c.id);
      if (!c || !obj) return;
      const gizmoHelper = gizmo.getHelper();
      helpers.visible = false;
      gizmoHelper.visible = false;
      grid.visible = false;
      const dof = DOF_LEVELS.find((d) => d.id === c.dof)!;
      if (dof.aperture > 0) {
        pass.camera = obj.camera;
        bokeh.camera = obj.camera;
        const u = bokeh.uniforms as Record<"focus" | "aperture" | "maxblur", { value: number }>;
        u.focus.value = obj.camera.position.distanceTo(new THREE.Vector3(...c.target));
        u.aperture.value = dof.aperture;
        u.maxblur.value = 0.012;
        composer.render();
      } else vRenderer.render(scene, obj.camera);
      helpers.visible = true;
      gizmoHelper.visible = true;
      grid.visible = true;
    };
    const draw = (override?: Pose3) => {
      syncCams(override);
      renderDirector();
      renderView();
    };
    const save = () => {
      const data: Saved = {
        items: [...items.entries()].map(([id, o]) => ({ id, kind: kinds.get(id)!, p: o.position.toArray(), r: [o.rotation.x, o.rotation.y, o.rotation.z], s: o.scale.toArray(), ...(poses.has(id) ? { pose: poses.get(id)!, body: bodies.get(id)! } : {}), ...(models.get(id) ?? {}) })),
        camera: { p: dCamera.position.toArray(), t: dOrbit.target.toArray(), fov: dCamera.fov },
        lights: lightsRef.current,
        cameras: camsRef.current,
        active: activeRef.current,
      };
      try {
        localStorage.setItem(KEY, JSON.stringify(data));
      } catch {
        // 记不住就算了。
      }
    };
    dOrbit.addEventListener("change", () => (renderDirector(), save()));
    gizmo.addEventListener("change", () => (renderDirector(), renderView()));
    gizmo.addEventListener("dragging-changed", (event) => {
      dOrbit.enabled = !(event as unknown as { value: boolean }).value && !drawingRef.current;
      if (dOrbit.enabled) save();
    });
    // 在机位画面上拖：直接转这个机位（围着它看的点转、滚轮推拉）。
    vOrbit.addEventListener("change", () => {
      const c = activeCam();
      if (!c) return;
      const obj = vOrbit.object as THREE.PerspectiveCamera;
      camsRef.current = camsRef.current.map((x) => (x.id === c.id ? { ...x, p: r3(obj.position), target: r3(vOrbit.target) } : x));
      draw();
    });
    vOrbit.addEventListener("end", () => (setCamsState(camsRef.current), save()));

    // 画路径：在导演视角的地面上按住拖。
    const ray = new THREE.Raycaster();
    const floor = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    let stroke: Array<[number, number]> | null = null;
    const onFloor = (e: PointerEvent): [number, number] | null => {
      const rect = dRenderer.domElement.getBoundingClientRect();
      ray.setFromCamera(new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1), dCamera);
      const hit = ray.ray.intersectPlane(floor, new THREE.Vector3());
      return hit ? [hit.x, hit.z] : null;
    };
    const showStroke = () => setLine(drawLine, (stroke ?? []).map(([x, z]) => new THREE.Vector3(x, 0.03, z)));
    dRenderer.domElement.addEventListener("pointerdown", (e) => {
      if (!drawingRef.current) return;
      const at = onFloor(e);
      if (!at) return;
      stroke = [at];
      dRenderer.domElement.setPointerCapture(e.pointerId);
    });
    dRenderer.domElement.addEventListener("pointermove", (e) => {
      if (!stroke) return;
      const at = onFloor(e);
      const last = stroke[stroke.length - 1]!;
      if (at && Math.hypot(at[0] - last[0], at[1] - last[1]) >= 0.2) (stroke.push(at), showStroke(), renderDirector());
    });
    dRenderer.domElement.addEventListener("pointerup", () => {
      if (!stroke) return;
      const c = activeCam();
      const points = stroke;
      stroke = null;
      showStroke();
      if (c && points.length >= 2) {
        const keys = pathFromPoints(points, { p: c.p, target: c.target, fov: focalFov(c.focal) }, secondsRef.current, lookRef.current);
        camsRef.current = camsRef.current.map((x) => (x.id === c.id ? { ...x, path: keys } : x));
        setCamsState(camsRef.current);
        save();
      }
      drawingRef.current = false;
      setDrawing(false);
      draw();
    });

    const resize = () => {
      dRenderer.setSize(dHost.clientWidth, dHost.clientHeight);
      dCamera.aspect = dHost.clientWidth / Math.max(1, dHost.clientHeight);
      dCamera.updateProjectionMatrix();
      vRenderer.setSize(vHost.clientWidth, vHost.clientHeight);
      composer.setSize(vHost.clientWidth, vHost.clientHeight);
      draw();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(dHost);
    observer.observe(vHost);
    three.current = { scene, grid, helpers, director: { renderer: dRenderer, camera: dCamera, orbit: dOrbit }, view: { renderer: vRenderer, composer, pass, bokeh, orbit: vOrbit }, gizmo, lights: lightObjs, cams: camObjs, pathLine, drawLine, poses, bodies, items, kinds, models, draw, save };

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
    if (saved?.camera?.p && saved.camera.t) {
      dCamera.position.fromArray(saved.camera.p);
      dOrbit.target.fromArray(saved.camera.t);
    }
    // 灯：旧版本只有一盏（sun），换成一盏主光。
    lightsRef.current = readLights(saved?.lights ?? (saved?.sun ? [{ id: "key", name: "主光", azimuth: saved.sun.azimuth, height: saved.sun.height, kelvin: 5600, intensity: 1 }] : []));
    setLightsState(lightsRef.current);
    setLightId(lightsRef.current[0]!.id);
    // 机位：旧版本的镜头就是机位 A，旧的运镜路径给它。
    let loaded = readCameras(saved?.cameras);
    if (!loaded.length) {
      const fov = saved?.camera?.fov ?? 38;
      loaded = readCameras([{ id: "a", name: CAMERA_NAMES[0], p: saved?.camera?.p ?? [3.2, 1.7, 4.2], target: saved?.camera?.t ?? [0, 1, 0], focal: Math.round(12 / Math.tan(rad(fov) / 2)), path: saved?.path ?? [] }]);
    }
    camsRef.current = loaded;
    setCamsState(loaded);
    activeRef.current = loaded.some((c) => c.id === saved?.active) ? saved!.active! : loaded[0]!.id;
    setActiveState(activeRef.current);
    syncLights(scene, helpers, lightObjs, lightsRef.current);
    dOrbit.update();
    setList([...kinds.entries()].map(([id, kind]) => ({ id, kind, name: models.get(id)?.name })));
    resize();
    return () => {
      observer.disconnect();
      dOrbit.dispose();
      vOrbit.dispose();
      gizmo.dispose();
      composer.dispose();
      dRenderer.dispose();
      vRenderer.dispose();
      dHost.removeChild(dRenderer.domElement);
      vHost.removeChild(vRenderer.domElement);
      three.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);

  // 两块画面的大小：大的占满，小的放在右下角；机位画面总是按画幅的比例。
  useEffect(() => {
    const host = box.current;
    if (!host) return;
    const observer = new ResizeObserver(() => setSize({ w: host.clientWidth, h: host.clientHeight }));
    observer.observe(host);
    return () => observer.disconnect();
  }, [ready]);

  // 界面上的选择同步到场景里。
  useEffect(() => {
    const t = three.current;
    if (!t) return;
    const object = selected && !drawing ? t.items.get(selected) : undefined;
    if (object) t.gizmo.attach(object);
    else t.gizmo.detach();
    if (selected && t.poses.has(selected)) (setJoints(t.poses.get(selected)!), setBody(t.bodies.get(selected)!));
    t.gizmo.setMode(mode);
    t.director.orbit.enabled = !drawing;
    t.draw();
  }, [selected, mode, list, drawing]);
  // 机位画面上能直接拖：控制的是选中的机位。
  useEffect(() => {
    const t = three.current;
    const obj = t && cam && t.cams.get(cam.id);
    if (!t || !obj) return;
    t.view.orbit.object = obj.camera;
    t.view.orbit.target.set(...cam.target);
    t.view.orbit.enabled = !running;
  }, [cam, running]);
  useEffect(() => {
    const t = three.current;
    if (!t) return;
    t.draw();
  }, [ratio, size, big]);
  useEffect(() => {
    const t = three.current;
    if (!t) return;
    syncLights(t.scene, t.helpers, t.lights, lights);
    t.draw();
    t.save();
  }, [lights]);

  /** 导入自己的 .glb：传到本机媒体目录，读出来放在导演视角看着的地方。 */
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
      object.position.set(t.director.orbit.target.x, 0, t.director.orbit.target.z);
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
    // 新东西放在导演视角看着的那个点旁边，错开一点，别叠在一起。
    object.position.set(t.director.orbit.target.x + ((t.items.size + 1) % 3) * 0.9 - 0.9, 0, t.director.orbit.target.z + Math.floor(t.items.size / 3) * 0.9);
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

  /** 摆机位时参考的人：选中的人偶排第一，其他人偶跟在后面。 */
  const subjects = (): Subject[] => {
    const t = three.current;
    if (!t) return [];
    const ids = [...t.poses.keys()].sort((a, b) => (a === selected ? -1 : b === selected ? 1 : 0));
    return ids.map((id) => {
      const o = t.items.get(id)!;
      return { p: r3(o.position), yaw: o.rotation.y, height: standingHeight(t.bodies.get(id)!) * o.scale.y };
    });
  };
  const here = (): Pose3 => {
    const c = activeCam()!;
    return { p: c.p, target: c.target, fov: focalFov(c.focal) };
  };
  const setKeys = (keys: CameraKey[]) => patchCam({ path: readPath(keys) });
  const fromDirector = (): Pick<StageCamera, "p" | "target"> => {
    const t = three.current!;
    return { p: r3(t.director.camera.position), target: r3(t.director.orbit.target) };
  };
  const addCam = () => {
    const used = new Set(camsRef.current.map((c) => c.name));
    const id = Math.random().toString(36).slice(2, 8);
    setCams([...camsRef.current, { id, name: CAMERA_NAMES.find((n) => !used.has(n)) ?? `机位 ${camsRef.current.length + 1}`, ...fromDirector(), focal: 35, roll: 0, dof: "deep", path: [] }]);
    setActive(id);
  };
  const removeCam = () => {
    if (camsRef.current.length <= 1) return;
    const rest = camsRef.current.filter((c) => c.id !== activeRef.current);
    activeRef.current = rest[0]!.id;
    setActiveState(rest[0]!.id);
    setCams(rest);
  };
  const directorToCam = () => {
    const t = three.current;
    const c = activeCam();
    if (!t || !c) return;
    t.director.camera.position.set(...c.p);
    t.director.orbit.target.set(...c.target);
    t.director.orbit.update();
  };

  /** 沿选中机位的路径走一遍。record 为真时把机位画面录成一段视频存到本机。走完机位回到原来的地方。 */
  const run = (record: boolean) =>
    action.run(async () => {
      const t = three.current;
      const keys = activeCam()?.path ?? [];
      const total = pathSeconds(keys);
      if (!t || total <= 0) return;
      setRunning(record ? "record" : "play");
      t.director.orbit.enabled = false;
      let recorder: MediaRecorder | null = null;
      const chunks: Blob[] = [];
      const canvas = t.view.renderer.domElement;
      try {
        if (record) {
          const type = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"].find((m) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(m));
          if (!type) throw new Error("这个浏览器不能把画面录成视频。可以先用“预览”看运镜，再换 Chrome 或 Edge 来录。");
          // 录的时候机位画布按 1280 的长边出图，屏幕上看起来大小不变。
          const out = rw >= rh ? { w: 1280, h: Math.round((1280 * rh) / rw) } : { w: Math.round((1280 * rw) / rh), h: 1280 };
          t.view.renderer.setPixelRatio(1);
          t.view.renderer.setSize(out.w, out.h, false);
          t.view.composer.setPixelRatio(1);
          t.view.composer.setSize(out.w, out.h);
          recorder = new MediaRecorder(canvas.captureStream(30), { mimeType: type, videoBitsPerSecond: 8_000_000 });
          recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
          t.draw(cameraAt(keys, 0)!);
          recorder.start();
        }
        await new Promise<void>((resolve) => {
          const started = performance.now();
          const frame = () => {
            if (!three.current) return resolve();
            const at = (performance.now() - started) / 1000;
            t.draw(cameraAt(keys, at)!);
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
          const host = viewHost.current!;
          t.view.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
          t.view.renderer.setSize(host.clientWidth, host.clientHeight);
          t.view.composer.setPixelRatio(Math.min(2, window.devicePixelRatio));
          t.view.composer.setSize(host.clientWidth, host.clientHeight);
          t.director.orbit.enabled = true;
          t.draw();
        }
        setRunning("");
      }
    });

  /** 按画幅用选中的机位渲染一张，从画布上取下来存到本机。深度图：近的亮、远的暗。 */
  const capture = (kind: "frame" | "depth") =>
    action.run(async () => {
      const t = three.current;
      const c = activeCam();
      const obj = c && t?.cams.get(c.id);
      if (!t || !c || !obj) return;
      const width = rw >= rh ? 1280 : Math.round((1280 * rw) / rh);
      const height = rw >= rh ? Math.round((1280 * rh) / rw) : 1280;
      const { renderer, composer } = t.view;
      const host = viewHost.current!;
      const ratioBefore = renderer.getPixelRatio();
      renderer.setPixelRatio(1);
      renderer.setSize(width, height, false);
      composer.setPixelRatio(1);
      composer.setSize(width, height);
      let blob: Blob | null = null;
      if (kind === "depth") {
        // 深度按离镜头的直线距离算（不是透视深度，那样机器在场景里面时整张图都发黑），
        // 只在“画面里最近的东西到最远的东西”这一段分配灰度：近的白、远的黑，地面远处是黑的。
        const camera = obj.camera;
        const forward = camera.getWorldDirection(new THREE.Vector3());
        let nearest = Infinity;
        let farthest = 0;
        for (const object of t.items.values()) {
          const sphere = new THREE.Box3().setFromObject(object).getBoundingSphere(new THREE.Sphere());
          const d = sphere.center.clone().sub(camera.position).dot(forward);
          if (d + sphere.radius <= 0) continue;
          nearest = Math.min(nearest, d - sphere.radius);
          farthest = Math.max(farthest, d + sphere.radius);
        }
        if (!Number.isFinite(nearest)) (nearest = 0.5), (farthest = 10);
        const background = t.scene.background;
        t.scene.overrideMaterial = new THREE.ShaderMaterial({
          uniforms: { uNear: { value: Math.max(0.05, nearest) }, uFar: { value: Math.max(nearest + 0.5, farthest + 0.5) } },
          vertexShader: "varying float vDepth; void main() { vec4 mv = modelViewMatrix * vec4(position, 1.0); vDepth = -mv.z; gl_Position = projectionMatrix * mv; }",
          fragmentShader: "uniform float uNear; uniform float uFar; varying float vDepth; void main() { float d = clamp((vDepth - uNear) / (uFar - uNear), 0.0, 1.0); gl_FragColor = vec4(vec3(1.0 - d), 1.0); }",
        });
        t.scene.background = new THREE.Color(0x000000);
        t.helpers.visible = false;
        t.gizmo.getHelper().visible = false;
        t.grid.visible = false;
        renderer.render(t.scene, camera);
        blob = await new Promise<Blob | null>((resolve) => renderer.domElement.toBlob(resolve, "image/png"));
        t.scene.overrideMaterial?.dispose();
        t.scene.overrideMaterial = null;
        t.scene.background = background;
        t.helpers.visible = true;
        t.gizmo.getHelper().visible = true;
        t.grid.visible = true;
      } else {
        t.draw();
        blob = await new Promise<Blob | null>((resolve) => renderer.domElement.toBlob(resolve, "image/png"));
      }
      // 拍完把画面恢复原样。
      renderer.setPixelRatio(ratioBefore);
      renderer.setSize(host.clientWidth, host.clientHeight);
      composer.setPixelRatio(ratioBefore);
      composer.setSize(host.clientWidth, host.clientHeight);
      t.draw();
      if (!blob) throw new Error("浏览器没能把这一帧取下来。");
      const saved = await upload(blob);
      setShots((list) => [{ url: saved.url, kind, brief: shotBrief(c, lightsRef.current) }, ...list]);
    });

  const keep = (shot: { url: string; kind: "frame" | "depth" | "move"; brief?: string }) =>
    action.run(async () => {
      const brief = shot.brief ? ` ${shot.brief}` : "";
      await call("POST", "/api/assets", { projectId: project!.id, kind: "image", name: `${shot.kind === "depth" ? "深度图" : "机位参考"} ${new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}`, description: shot.kind === "depth" ? `3D 导演台拍的深度图：近的亮、远的暗。只表示远近和轮廓。${brief}` : `3D 导演台拍的机位参考：只表示构图、机位和人物位置，人偶和方块不是要画的内容。${brief}`, image: shot.url });
      setShots((list) => list.map((x) => (x.url === shot.url ? { ...x, saved: true } : x)));
    });

  const keepMove = (shot: { url: string; seconds?: number }) =>
    action.run(async () => {
      await call("POST", "/api/assets", { projectId: project!.id, kind: "video", name: `运镜 ${new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}`, description: "3D 导演台录的运镜：只表示镜头怎么动、从哪拍到哪，人偶和方块不是要拍的内容。", video: shot.url, seconds: shot.seconds });
      setShots((list) => list.map((x) => (x.url === shot.url ? { ...x, saved: true } : x)));
    });

  /** 说一句话：对话模型把它拆成几步现成的运镜，路径在本机从现在的机位算出来。 */
  const plan = () =>
    action.run(async () => {
      const res = await call<{ steps: MoveStep[]; path: CameraKey[]; model: string }>("POST", "/api/stage/move", { text: sentence, camera: here(), seconds: moveSeconds });
      setKeys(res.path);
      setPlanned({ steps: res.steps, model: res.model });
    });

  if (!state || !project) return <main className="lab" aria-busy="true" />;
  const hasChat = state.models.some((m) => m.category === "chat" && m.enabled);
  const light = lights.find((l) => l.id === lightId) ?? lights[0]!;
  const patchLight = (patch: Partial<StageLight>) => setLights(lights.map((l) => (l.id === light.id ? { ...l, ...patch } : l)));
  const path = cam?.path ?? [];
  const frame = fit(size.w, size.h, rw / rh);
  const inset = (() => {
    const w = Math.round(size.w * 0.34);
    const h = big === "director" ? Math.round(w / (rw / rh)) : Math.round(w / (size.w / Math.max(1, size.h)));
    const k = Math.min(1, (size.h * 0.48) / Math.max(1, h));
    return { w: Math.round(w * k), h: Math.round(h * k) };
  })();
  const directorStyle = big === "director" ? { inset: 0 } : { right: 10, bottom: 10, width: inset.w, height: inset.h };
  const viewStyle = big === "camera" ? { left: (size.w - frame.w) / 2, top: (size.h - frame.h) / 2, width: frame.w, height: frame.h } : { right: 10, bottom: 10, width: inset.w, height: inset.h };
  const busy = !!running || !!problem;
  const figureSelected = !!selected && !!three.current?.poses.has(selected);
  return (
    <main className="lab">
      <aside className="card side-panel stage-left" aria-label="角色、道具和灯光">
        <h2>场景里有</h2>
        <div className="row">
          {(Object.keys(KIND_LABEL) as StageKind[]).map((kind) => (
            <button key={kind} type="button" className="btn sm" disabled={!!problem} onClick={() => add(kind)}>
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
        </div>
        <div className="stack" style={{ gap: 4 }}>
          {list.map((item, i) => (
            <button key={item.id} type="button" className={`scene-item${item.id === selected ? " on" : ""}`} aria-pressed={item.id === selected} onClick={() => setSelected(item.id === selected ? null : item.id)}>
              <span>{item.kind === "model" ? item.name ?? "模型" : KIND_LABEL[item.kind]} {i + 1}</span>
              {item.id === selected && <span className="tag">选中</span>}
            </button>
          ))}
          {list.length === 0 && <span className="meta">场景是空的，从上面加一个人偶。</span>}
        </div>
        {selected && (
          <button type="button" className="btn quiet sm" onClick={remove}>
            删掉选中的
          </button>
        )}
        {figureSelected && (
          <div className="stack" aria-label="选中人偶的体型和姿势">
            <div className="hr" />
            <span className="meta">体型</span>
            <div className="row" role="group" aria-label="体型">
              {BODIES.map((preset) => (
                <button key={preset.id} type="button" className={`pill${JSON.stringify(readBody(preset.body)) === JSON.stringify(body) ? " on" : ""}`} onClick={() => shape(joints, preset.body)}>
                  {preset.label}
                </button>
              ))}
            </div>
            <span className="meta">姿势</span>
            <div className="row" role="group" aria-label="姿势">
              {POSES.map((preset) => (
                <button key={preset.id} type="button" className="pill" onClick={() => shape(presetPose(preset.id), body)}>
                  {preset.label}
                </button>
              ))}
            </div>
            <span className="meta">倚靠要自己把人偶挪到墙或柱子跟前；看手机没有手机，只是捧着手低头。</span>
            <details>
              <summary>一个个调（体型和关节）</summary>
              <div className="joint-grid one">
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
        <div className="hr" />
        <div className="row between">
          <h2>灯光</h2>
          <select className="btn sm" aria-label="加一盏灯" value="" disabled={lights.length >= MAX_LIGHTS} onChange={(e) => {
            const role = LIGHT_ROLES.find((r) => r.name === e.target.value);
            if (!role) return;
            const id = Math.random().toString(36).slice(2, 8);
            setLights([...lights, { id, ...role }]);
            setLightId(id);
          }}>
            <option value="">{lights.length >= MAX_LIGHTS ? `最多 ${MAX_LIGHTS} 盏` : "+ 加一盏"}</option>
            {LIGHT_ROLES.map((r) => (
              <option key={r.name} value={r.name}>
                {r.name}
              </option>
            ))}
          </select>
        </div>
        <div className="stack" style={{ gap: 4 }}>
          {lights.map((l) => {
            const [r, g, b] = kelvinRgb(l.kelvin);
            return (
              <button key={l.id} type="button" className={`scene-item${l.id === light.id ? " on" : ""}`} aria-pressed={l.id === light.id} onClick={() => setLightId(l.id)}>
                <span className="row" style={{ gap: 6 }}>
                  <span className="light-dot" style={{ background: `rgb(${r} ${g} ${b})` }} />
                  {l.name}
                </span>
                <span className="meta">{lightLabel(l)}</span>
              </button>
            );
          })}
        </div>
        <label className="slider">
          <span>方向</span>
          <input type="range" min={0} max={359} value={light.azimuth} onChange={(e) => patchLight({ azimuth: Number(e.target.value) })} />
          <span className="num">{light.azimuth}°</span>
        </label>
        <label className="slider">
          <span>高度</span>
          <input type="range" min={5} max={90} value={light.height} onChange={(e) => patchLight({ height: Number(e.target.value) })} />
          <span className="num">{light.height}°</span>
        </label>
        <label className="slider">
          <span>冷暖</span>
          <input type="range" min={2000} max={10000} step={100} value={light.kelvin} onChange={(e) => patchLight({ kelvin: Number(e.target.value) })} className="kelvin" />
          <span className="num">{light.kelvin}K</span>
        </label>
        <label className="slider">
          <span>亮度</span>
          <input type="range" min={0} max={2} step={0.05} value={light.intensity} onChange={(e) => patchLight({ intensity: Number(e.target.value) })} />
          <span className="num">{light.intensity.toFixed(2)}</span>
        </label>
        {lights.length > 1 && (
          <button type="button" className="btn quiet sm" onClick={() => (setLights(lights.filter((l) => l.id !== light.id)), setLightId(lights.find((l) => l.id !== light.id)!.id))}>
            去掉这盏
          </button>
        )}
        <span className="meta">方向的 0° 是场景的正前方（人偶刚放下时脸朝的那边）。导演视角里的彩色小球是灯在哪；每盏灯都投影子。</span>
      </aside>

      <div className="col" style={{ flex: "999 1 520px", gap: 10, minWidth: 0 }}>
        <section className="card">
          <div className="row between">
            <Seg
              label="怎么动选中的东西"
              value={mode}
              onChange={setMode}
              small
              options={[
                { value: "translate", label: "移动" },
                { value: "rotate", label: "旋转" },
                { value: "scale", label: "缩放" },
              ]}
            />
            <div className="row">
              <button type="button" className={`btn sm${drawing ? " primary" : ""}`} disabled={busy} aria-pressed={drawing} onClick={() => setDrawing(!drawing)} title="在导演视角的地面上按住拖，画出机位要走的路线">
                {drawing ? "在画路径…（按住拖）" : "画路径"}
              </button>
              <Seg
                label="大画面"
                value={big}
                onChange={setBig}
                small
                options={[
                  { value: "director", label: "导演视角" },
                  { value: "camera", label: "机位视角" },
                ]}
              />
            </div>
          </div>
          {problem && <div className="notice warn">{problem}</div>}
          <div ref={box} className="stage-views" hidden={!!problem}>
            <div ref={directorHost} className={`stage-view${big === "director" ? "" : " inset"}`} style={directorStyle} aria-label="导演视角：拖动空白处转着看，滚轮推拉，右键拖动平移。" onClick={() => big === "camera" && setBig("director")}>
              <span className="stage-view-label">导演视角{drawing ? " · 在地上按住拖，画机位走的路线" : ""}</span>
            </div>
            <div ref={viewHost} className={`stage-view${big === "camera" ? "" : " inset"}`} style={viewStyle} aria-label={`${cam?.name ?? "机位"}看到的画面，拖动可以转这个机位`} onClick={() => big === "director" && setBig("camera")}>
              <span className="stage-view-label">
                {cam?.name ?? "机位"} 看到的 · {cam?.focal}mm
              </span>
            </div>
          </div>
          {lost && <span className="meta">有导入的模型读不出来了（文件可能被删了），场景里先用红色线框方块占着位置。</span>}
          <span className="meta">导演视角随便转，看整个场景、摆东西（点左边的名字选中，再拖它身上的箭头）；角上的小画面是选中的机位拍到的，就是拍下来的样子，点它放大。在机位画面上拖动是转这个机位。场景记在这个浏览器里。</span>
        </section>
      </div>

      <aside className="card side-panel wide" aria-label="机位、运镜和拍摄">
        <div className="row between">
          <div className="seg sm" role="group" aria-label="机位">
            {cams.map((c) => (
              <button key={c.id} type="button" aria-pressed={c.id === active} onClick={() => setActive(c.id)}>
                {c.name}
              </button>
            ))}
          </div>
          <div className="row">
            <button type="button" className="btn sm" disabled={busy || cams.length >= MAX_CAMERAS} title="在导演视角现在的位置加一个机位" onClick={addCam}>
              + 机位
            </button>
            {cams.length > 1 && (
              <button type="button" className="btn quiet sm" disabled={busy} onClick={removeCam}>
                删掉
              </button>
            )}
          </div>
        </div>
        {cam && (
          <>
            <div className="row" role="group" aria-label="现成的机位">
              {CAMERA_PRESETS.map((preset) => (
                <button key={preset.id} type="button" className={`pill${preset.id === "dutch" && cam.roll ? " on" : ""}`} disabled={busy} title={preset.id === "over-shoulder" ? "从选中人偶的右肩后面看另一个人偶" : preset.id === "dutch" ? "在现在的机位上歪 15°" : undefined} onClick={() => patchCam(cameraPreset(preset.id as CameraPresetId, subjects(), cam))}>
                  {preset.label}
                </button>
              ))}
            </div>
            <label className="pill">
              焦距
              <select value={cam.focal} onChange={(e) => patchCam({ focal: Number(e.target.value) })}>
                {[...new Set([...FOCALS, cam.focal])].sort((a, b) => a - b).map((f) => (
                  <option key={f} value={f}>
                    {f}mm
                  </option>
                ))}
              </select>
            </label>
            <label className="slider">
              <span>高度</span>
              <input type="range" min={0.2} max={8} step={0.05} value={cameraHeight(cam)} disabled={busy} onChange={(e) => patchCam(withHeight(cam, Number(e.target.value)))} />
              <span className="num">{cameraHeight(cam).toFixed(1)} m</span>
            </label>
            <label className="slider">
              <span>俯仰</span>
              <input type="range" min={-80} max={60} value={Math.round(cameraPitch(cam))} disabled={busy} onChange={(e) => patchCam(withPitch(cam, Number(e.target.value)))} />
              <span className="num">{Math.round(cameraPitch(cam))}°</span>
            </label>
            <label className="slider">
              <span>歪斜</span>
              <input type="range" min={-30} max={30} value={cam.roll} disabled={busy} onChange={(e) => patchCam({ roll: Number(e.target.value) })} />
              <span className="num">{cam.roll}°</span>
            </label>
            <div className="row">
              <span className="meta">景深</span>
              <Seg label="景深" value={cam.dof} onChange={(v: DofLevel) => patchCam({ dof: v })} small options={DOF_LEVELS.map((d) => ({ value: d.id, label: d.label }))} />
            </div>
            <span className="meta">景深是网页里画的模糊（对准机位看的那个点），只为了看个大概；拍参考帧会带着这个模糊。</span>
            <div className="row">
              <button type="button" className="btn sm" disabled={busy} onClick={() => patchCam(fromDirector())}>
                机位放到导演视角这里
              </button>
              <button type="button" className="btn quiet sm" disabled={busy} onClick={directorToCam}>
                导演视角跳到机位
              </button>
            </div>
          </>
        )}
        <div className="hr" />
        <h2>运镜</h2>
        <div className="row">
          <input className="input" style={{ flex: 1, minWidth: 0 }} aria-label="说一句话让镜头自己走" placeholder="说一句：先慢慢推近，停一下，再绕到左边" value={sentence} maxLength={200} onChange={(e) => setSentence(e.target.value)} />
          <button type="button" className="btn sm" disabled={busy || action.busy || !sentence.trim() || !hasChat} title={hasChat ? "对话模型把这句话拆成几步现成的运镜，路径在本机算" : "要一个对话模型"} onClick={() => void plan()}>
            让它自己走
          </button>
        </div>
        {!hasChat && <span className="meta">说一句话让镜头走要一个对话模型（设置 · 模型与接口）。下面现成的运镜和画路径不用模型。</span>}
        {planned && (
          <span className="meta">
            {planned.model} 排的：{planned.steps.map((s) => `${MOVE_STEPS.find((m) => m.id === s.move)!.label} ${s.seconds} 秒`).join(" → ")}
          </span>
        )}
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
          <button type="button" className="btn sm" disabled={busy || !cam} onClick={() => (setKeys(cameraMove(moveId, here(), moveSeconds)), setPlanned(null))}>
            从现在的机位出发
          </button>
        </div>
        <div className="row">
          <button type="button" className={`btn sm${drawing ? " primary" : ""}`} disabled={busy || !cam} aria-pressed={drawing} onClick={() => setDrawing(!drawing)}>
            {drawing ? "在画…" : "画路径"}
          </button>
          <Seg
            label="画路径时看哪"
            value={look}
            onChange={setLook}
            small
            options={[
              { value: "target", label: "一直看着原来的点" },
              { value: "ahead", label: "看着前进方向" },
            ]}
          />
        </div>
        <div className="row">
          <button type="button" className="btn sm" disabled={busy || path.length >= 24 || !cam} title="把机位现在的位置加到路径末尾，离上一个点隔上面填的秒数" onClick={() => setKeys([...path, { ...here(), t: path.length ? pathSeconds(path) + moveSeconds : 0 }])}>
            记下现在的机位
          </button>
          <button type="button" className="btn quiet sm" disabled={busy || path.length === 0} onClick={() => (setKeys([]), setPlanned(null))}>
            清空
          </button>
        </div>
        {path.length > 0 && (
          <div className="row path-keys" aria-label="运镜路径上的点">
            {path.map((key, i) => (
              <span key={i} className="pill">
                <button type="button" className="mini" title="把机位放到这个点" disabled={busy} onClick={() => patchCam({ p: key.p, target: key.target })}>
                  {key.t.toFixed(1)} 秒
                </button>
                <button type="button" className="mini" aria-label={`删掉第 ${i + 1} 个点`} disabled={busy} onClick={() => setKeys(path.filter((_, n) => n !== i))}>
                  ×
                </button>
              </span>
            ))}
          </div>
        )}
        <div className="row">
          <button type="button" className="btn sm" disabled={busy || path.length < 2} onClick={() => void run(false)}>
            {running === "play" ? "在放…" : "预览"}
          </button>
          <button type="button" className="btn sm" disabled={busy || path.length < 2} onClick={() => void run(true)}>
            {running === "record" ? "在录…" : "录运镜"}
          </button>
          {path.length >= 2 && <span className="meta">一共 {pathSeconds(path).toFixed(1)} 秒</span>}
        </div>
        <span className="meta">每个机位有自己的路径（导演视角里的黄线）。至少两个点才能动，整条路径慢起慢停。画路径时机器高度和焦距照现在的。录的是机位画面，录多久就等多久。</span>
        <div className="hr" />
        <h2>拍出来给谁用</h2>
        <div className="row">
          <label className="pill">
            画幅
            <select value={ratio} onChange={(e) => setRatio(e.target.value)}>
              {["16:9", "9:16", "1:1", "3:4", "4:3", "21:9"].map((r) => (
                <option key={r}>{r}</option>
              ))}
            </select>
          </label>
          <button type="button" className="btn primary" disabled={action.busy || busy || !cam} onClick={() => void capture("frame")}>
            拍成参考帧
          </button>
          <button type="button" className="btn" disabled={action.busy || busy || list.length === 0 || !cam} onClick={() => void capture("depth")}>
            拍深度图
          </button>
        </div>
        <span className="meta">参考帧给生成模型看构图和机位；深度图（近的亮、远的暗）锁住构图，给支持深度控制的模型用；录的运镜给“改已有的视频”里的动作迁移当参考。存成资产时，说明里会写上焦距、高度、俯仰、景深和光从哪边来。</span>
        <ErrorNote error={action.error} />
        {shots.map((shot) => (
          <article key={shot.url} className="stack" style={{ padding: "8px 0", borderTop: "1px solid var(--divider)" }}>
            {shot.kind === "move" ? <video src={shot.url} controls loop muted style={{ width: "100%", borderRadius: 8, background: "var(--ink)" }} /> : <img src={shot.url} alt={shot.kind === "depth" ? "深度图" : "参考帧"} style={{ width: "100%", borderRadius: 8, background: "var(--ink)" }} />}
            {shot.brief && <span className="meta">{shot.brief}</span>}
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
        <div className="notice">人偶和道具都是几何体拼的占位模型：人偶能摆姿势、改体型，没有手指和表情。也可以导入你自己的 .glb 模型（最多 50MB，只放模型本身，不播它带的动画；尺寸明显不像米的会缩到 1.7 米高）。它的用处是把“谁站哪、什么姿势、镜头从哪拍怎么动、光从哪来”定下来；生成出来的画面像不像，取决于你用的模型认不认参考图。设计稿里的“用手机当相机”没做：本机服务只听这台电脑，手机连不进来。</div>
      </aside>
    </main>
  );
}
