import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { TransformControls } from "three/addons/controls/TransformControls.js";
import { call, upload, useAction, useApp } from "../api";
import { ErrorNote, Seg } from "../ui";

type Kind = "figure" | "box" | "pillar";
const KIND_LABEL: Record<Kind, string> = { figure: "人偶", box: "方块", pillar: "柱子" };
/** 存在浏览器里的场景：每样东西是什么、在哪、朝哪、多大。 */
interface Saved {
  items: Array<{ id: string; kind: Kind; p: number[]; r: number[]; s: number[] }>;
  camera: { p: number[]; t: number[]; fov: number };
  sun: { azimuth: number; height: number };
}
const KEY = "super-media.stage3d";
/** 镜头的视角：按全画幅相机的焦距说，大家更熟。 */
const LENSES = [
  { label: "24mm 广角", fov: 53 },
  { label: "35mm", fov: 38 },
  { label: "50mm 标准", fov: 27 },
  { label: "85mm 长焦", fov: 16 },
];

/** 用几个简单的几何体拼一个人偶：能看出朝向、高矮和四肢的大概位置就够了。 */
function figure(): THREE.Group {
  const group = new THREE.Group();
  const skin = new THREE.MeshStandardMaterial({ color: 0xc9cdc9, roughness: 0.8 });
  const part = (geometry: THREE.BufferGeometry, x: number, y: number, z = 0) => {
    const mesh = new THREE.Mesh(geometry, skin);
    mesh.position.set(x, y, z);
    group.add(mesh);
    return mesh;
  };
  part(new THREE.CapsuleGeometry(0.17, 0.42, 4, 12), 0, 1.15);
  part(new THREE.SphereGeometry(0.115, 16, 12), 0, 1.62);
  // 鼻子：一个小凸起，用来看出脸朝哪边。
  part(new THREE.ConeGeometry(0.03, 0.08, 8), 0, 1.61, 0.13).rotation.x = Math.PI / 2;
  for (const side of [-1, 1]) {
    part(new THREE.CapsuleGeometry(0.055, 0.5, 4, 8), side * 0.25, 1.12);
    part(new THREE.CapsuleGeometry(0.07, 0.68, 4, 8), side * 0.1, 0.42);
  }
  return group;
}

function make(kind: Kind): THREE.Object3D {
  if (kind === "figure") return figure();
  const material = new THREE.MeshStandardMaterial({ color: 0x9aa09b, roughness: 0.9 });
  const mesh = kind === "box" ? new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), material) : new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.25, 2, 20), material);
  // 让它们立在地上，而不是一半埋在地里。
  mesh.geometry.translate(0, kind === "box" ? 0.5 : 1, 0);
  return mesh;
}

/**
 * 3D 导演台：摆几个人偶和道具，定好机位和光的方向，拍一张参考帧和一张深度图，
 * 存成资产后在生成时当参考图用。它只解决“构图和机位说不清”的问题，不渲染成品画面。
 */
export function Stage3D() {
  const { state, project } = useApp();
  const mount = useRef<HTMLDivElement>(null);
  const three = useRef<{ renderer: THREE.WebGLRenderer; scene: THREE.Scene; camera: THREE.PerspectiveCamera; orbit: OrbitControls; gizmo: TransformControls; sun: THREE.DirectionalLight; grid: THREE.GridHelper; items: Map<string, THREE.Object3D>; kinds: Map<string, Kind>; draw: () => void; save: () => void } | null>(null);
  const [list, setList] = useState<Array<{ id: string; kind: Kind }>>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [mode, setMode] = useState<"translate" | "rotate" | "scale">("translate");
  const [ratio, setRatio] = useState("16:9");
  const [fov, setFov] = useState(38);
  const [sun, setSun] = useState({ azimuth: 40, height: 50 });
  const [shots, setShots] = useState<Array<{ url: string; kind: "frame" | "depth"; saved?: boolean }>>([]);
  const [problem, setProblem] = useState("");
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
    const draw = () => renderer.render(scene, camera);
    const save = () => {
      const data: Saved = { items: [...items.entries()].map(([id, o]) => ({ id, kind: kinds.get(id)!, p: o.position.toArray(), r: [o.rotation.x, o.rotation.y, o.rotation.z], s: o.scale.toArray() })), camera: { p: camera.position.toArray(), t: orbit.target.toArray(), fov: camera.fov }, sun: { azimuth: sunLight.userData.azimuth ?? 40, height: sunLight.userData.height ?? 50 } };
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
    three.current = { renderer, scene, camera, orbit, gizmo, sun: sunLight, grid, items, kinds, draw, save };

    // 上次摆的场景。没有就放一个人偶。
    let saved: Saved | null = null;
    try {
      saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as Saved | null;
    } catch {
      saved = null;
    }
    for (const item of saved?.items ?? [{ id: "a", kind: "figure" as Kind, p: [0, 0, 0], r: [0, 0, 0], s: [1, 1, 1] }]) {
      if (!(item.kind in KIND_LABEL)) continue;
      const object = make(item.kind);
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
    orbit.update();
    setList([...kinds.entries()].map(([id, kind]) => ({ id, kind })));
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

  const add = (kind: Kind) => {
    const t = three.current;
    if (!t) return;
    const id = Math.random().toString(36).slice(2, 8);
    const object = make(kind);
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
    setList((l) => l.filter((x) => x.id !== selected));
    setSelected(null);
    t.save();
  };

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

  const keep = (shot: { url: string; kind: "frame" | "depth" }) =>
    action.run(async () => {
      await call("POST", "/api/assets", { projectId: project!.id, kind: "image", name: `${shot.kind === "depth" ? "深度图" : "机位参考"} ${new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}`, description: shot.kind === "depth" ? "3D 导演台拍的深度图：近的亮、远的暗。只表示远近和轮廓。" : "3D 导演台拍的机位参考：只表示构图、机位和人物位置，人偶和方块不是要画的内容。", image: shot.url });
      setShots((list) => list.map((x) => (x.url === shot.url ? { ...x, saved: true } : x)));
    });

  if (!state || !project) return <main className="lab" aria-busy="true" />;
  return (
    <main className="lab">
      <div className="col" style={{ flex: "999 1 560px", gap: 10, minWidth: 0 }}>
        <section className="card">
          <div className="row between">
            <div className="row">
              {(Object.keys(KIND_LABEL) as Kind[]).map((kind) => (
                <button key={kind} type="button" className="btn sm" onClick={() => add(kind)}>
                  + {KIND_LABEL[kind]}
                </button>
              ))}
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
          <div className="row">
            {list.map((item, i) => (
              <button key={item.id} type="button" className={`pill${item.id === selected ? " on" : ""}`} aria-pressed={item.id === selected} onClick={() => setSelected(item.id === selected ? null : item.id)}>
                {KIND_LABEL[item.kind]} {i + 1}
              </button>
            ))}
          </div>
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
            <img src={shot.url} alt={shot.kind === "depth" ? "深度图" : "参考帧"} style={{ width: "100%", borderRadius: 8, background: "var(--ink)" }} />
            <div className="row">
              <span className="tag">{shot.kind === "depth" ? "深度图" : "参考帧"}</span>
              <button type="button" className="btn sm" disabled={action.busy || shot.saved} onClick={() => void keep(shot)}>
                {shot.saved ? "已经在资产库里" : "存成资产"}
              </button>
              <a className="btn quiet sm" href={shot.url} download>
                下载
              </a>
            </div>
          </article>
        ))}
        <div className="notice">这里只有几个简单的人偶和方块，没有姿势编辑、没有导入模型、不能录运镜。它的用处是把“谁站哪、镜头从哪拍、光从哪来”定下来；生成模型会不会照着参考图来，取决于你用的模型。</div>
      </aside>
    </main>
  );
}
