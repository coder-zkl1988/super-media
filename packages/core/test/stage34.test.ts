import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BODIES,
  CAMERA_PRESETS,
  POSES,
  cameraAt,
  cameraHeight,
  cameraPitch,
  cameraPreset,
  chainMoves,
  focalFov,
  kelvinRgb,
  lightDirection,
  lightLabel,
  limbs,
  moveMessages,
  pathFromPoints,
  pathSeconds,
  readBody,
  readCameras,
  readLights,
  readMoveSteps,
  shotBrief,
  standingHeight,
  withHeight,
  withPitch,
  type StageCamera,
} from "../src/index";

const near = (a: number, b: number, eps = 0.01) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);
const body = (id: string) => BODIES.find((b) => b.id === id)!.body;

test("体型：设计稿的五种；女性肩窄胯宽，二头身的头差不多占一半身高，旧数据缺的项按 1", () => {
  assert.deepEqual(BODIES.map((b) => b.label), ["标准男性", "标准女性", "少年", "儿童", "二头身"]);
  const male = limbs(body("male"));
  const female = limbs(body("female"));
  assert.ok(female.shoulder / female.hip < male.shoulder / male.hip);
  near(standingHeight(body("male")), 1.76, 0.05);
  assert.ok(standingHeight(body("child")) < standingHeight(body("teen")));
  const chibi = body("chibi");
  const ratio = (2 * limbs(chibi).head) / standingHeight(chibi);
  assert.ok(ratio > 0.42 && ratio < 0.55, `头占 ${ratio}`);
  assert.deepEqual(readBody({ height: 1.1, build: 1.2, head: 1 }), { height: 1.1, build: 1.2, head: 1, legs: 1, shoulders: 1, hips: 1 });
  assert.equal(readBody({ head: 9 }).head, 5);
});

test("姿势：设计稿上的八个排在前面，看手机低着头、两手在胸前，倚靠往后靠", () => {
  assert.deepEqual(POSES.slice(0, 8).map((p) => p.label), ["站立", "行走", "跑步", "坐姿", "招手", "看手机", "蹲下", "倚靠"]);
  const phone = POSES.find((p) => p.id === "phone")!.pose;
  assert.ok(phone.nod! > 20 && phone.elbowL! > 80 && phone.elbowR! > 80);
  assert.ok(POSES.find((p) => p.id === "lean")!.pose.lean! < 0);
});

test("灯：最多四盏、至少一盏，数字夹回范围；色温变颜色，列表上写方向和冷暖", () => {
  assert.deepEqual(readLights(undefined).map((l) => [l.name, lightLabel(l)]), [["主光", "45° · 暖"]]);
  const lights = readLights([
    { id: "a", name: "主光", azimuth: -45, height: 200, kelvin: 99999, intensity: 3 },
    { id: "a", name: "重复的" },
    { id: "b", azimuth: 400.4, kelvin: 3100.6 },
    { id: "c" },
    { id: "d" },
    { id: "e" },
  ]);
  assert.equal(lights.length, 4);
  assert.deepEqual([lights[0]!.azimuth, lights[0]!.height, lights[0]!.kelvin, lights[0]!.intensity], [315, 90, 10000, 2]);
  assert.deepEqual([lights[1]!.name, lights[1]!.azimuth, lights[1]!.kelvin], ["灯 2", 40, 3100]);
  assert.equal(lightLabel(lights[0]!), "315° · 冷");
  const warm = kelvinRgb(3000);
  const cool = kelvinRgb(9000);
  assert.ok(warm[0] === 255 && warm[2] < 200, `暖光偏红黄 ${warm}`);
  assert.ok(cool[2] === 255 && cool[0] < 230, `冷光偏蓝 ${cool}`);
  const dir = lightDirection({ azimuth: 90, height: 0 });
  near(dir[0], 1);
  near(dir[1], 0);
});

test("机位：焦距换视角，改高度不改俯仰，改俯仰不挪机器", () => {
  near(focalFov(35), 37.8, 0.1);
  near(focalFov(24), 53.1, 0.1);
  const cam = { p: [0, 1.6, 4] as [number, number, number], target: [0, 1.25, 0] as [number, number, number] };
  near(cameraPitch(cam), -5, 0.1);
  const higher = withHeight(cam, 3);
  assert.equal(cameraHeight(higher), 3);
  near(cameraPitch(higher), -5, 0.1);
  const down = withPitch(cam, -30);
  assert.deepEqual(down.p, cam.p);
  near(cameraPitch(down), -30, 0.1);
  near(Math.hypot(down.target[0] - cam.p[0], down.target[2] - cam.p[2]), 4, 0.01);
  const cams = readCameras([{ id: "a", p: [0, 1, 3], target: [0, 1, 0], focal: 2000, roll: -90, dof: "nope", path: [{ t: 0, p: [0, 1, 3], target: [0, 1, 0] }] }, { id: "b", p: "x", target: [0, 0, 0] }]);
  assert.deepEqual([cams.length, cams[0]!.name, cams[0]!.focal, cams[0]!.roll, cams[0]!.dof, cams[0]!.path.length], [1, "机位 A", 400, -45, "deep", 1]);
});

test("机位预设：正面中景在人前面、看胸口；过肩从第一个人右肩后看第二个人；俯拍往下看把人都框进去；侧面在右边；荷兰角歪 15°", () => {
  assert.deepEqual(CAMERA_PRESETS.map((p) => p.label), ["正面中景", "过肩镜头", "俯拍全景", "侧面跟拍", "荷兰角"]);
  const a = { p: [0, 0, 0] as [number, number, number], yaw: 0, height: 1.7 };
  const b = { p: [0, 0, 3] as [number, number, number], yaw: Math.PI, height: 1.6 };
  const front = cameraPreset("front-medium", [a]);
  assert.ok(front.p[2] > 1 && Math.abs(front.p[0]) < 1e-6, "人朝 +z，机器在 +z 那边");
  near(front.target[1], 1.7 * 0.72, 0.01);
  const ots = cameraPreset("over-shoulder", [a, b]);
  assert.ok(ots.p[2] < 0, "在第一个人身后");
  assert.ok(ots.p[0] < 0, "人朝 +z 时右肩在 -x 那边");
  near(ots.target[2], 3);
  near(ots.target[1], 1.6 * 0.88);
  const wide = cameraPreset("high-wide", [a, b]);
  assert.ok(cameraPitch(wide) < -30, `往下看 ${cameraPitch(wide)}`);
  assert.equal(wide.focal, 24);
  const side = cameraPreset("side-follow", [a]);
  near(side.p[0], -3);
  near(side.p[2], 0);
  const dutch = cameraPreset("dutch", [a], { p: [1, 2, 3], target: [0, 1, 0], focal: 85 });
  assert.deepEqual([dutch.p, dutch.focal, dutch.roll], [[1, 2, 3], 85, 15]);
  assert.equal(cameraPreset("front-medium", []).roll, 0);
});

test("参考图的说明：写清焦距、高度、俯仰、景深、荷兰角和光从哪边来", () => {
  const cam: StageCamera = { id: "a", name: "机位 A", p: [0, 1.6, 4], target: [0, 1.25, 0], focal: 35, roll: -12, dof: "very-shallow", path: [] };
  const lights = readLights([
    { name: "主光", azimuth: 45, height: 40, kelvin: 3800 },
    { name: "轮廓光", azimuth: 180, height: 30, kelvin: 7000 },
    { name: "补光", azimuth: 270, height: 20, kelvin: 5600 },
  ]);
  assert.equal(shotBrief(cam, lights), "机位 A：35mm，机器高 1.6 米，俯拍 5°，景深很浅，荷兰角 12°。主光从镜头右边斜着打，暖光；轮廓光从画面后面往镜头打（逆光），冷光；补光从画面左侧打（侧光），中性光。");
});

test("画路径：平滑、按长度均匀取点、高度照起点；看着原来的点或者看前面", () => {
  const start = { p: [0, 1.5, 5] as [number, number, number], target: [0, 1, 0] as [number, number, number], fov: 38 };
  assert.deepEqual(pathFromPoints([[0, 0]], start, 4), []);
  const keys = pathFromPoints([[-3, 4], [-3.01, 4.01], [0, 5], [3, 4]], start, 6);
  assert.ok(keys.length >= 3 && keys.length <= 24);
  assert.equal(pathSeconds(keys), 6);
  assert.deepEqual(keys[0]!.p, [-3, 1.5, 4]);
  assert.deepEqual(keys.at(-1)!.p, [3, 1.5, 4]);
  for (const k of keys) assert.deepEqual(k.target, [0, 1, 0]);
  // 中间经过 (0, 5) 附近。
  const mid = cameraAt(keys, 3, false)!;
  assert.ok(Math.abs(mid.p[0]) < 0.3 && mid.p[2] > 4.7, JSON.stringify(mid.p));
  const ahead = pathFromPoints([[0, 0], [0, 10]], start, 5, "ahead");
  assert.deepEqual(ahead[0]!.target, [0, 1, 3]);
  const long = pathFromPoints([[0, 0], [100, 0]], start, 5);
  assert.equal(long.length, 24);
});

test("一句话运镜：发给模型的话列出能用的动作；读回来的去掉认不得的，几步接成一条路径", () => {
  const prompt = moveMessages("先慢慢推近，停一下，再绕到左边", 8);
  assert.match(prompt, /orbit-left：向左环绕/);
  assert.match(prompt, /hold：停住/);
  assert.match(prompt, /一共大约 8 秒/);
  const steps = readMoveSteps('```json\n{"steps":[{"move":"push","seconds":3},{"move":"fly","seconds":2},{"move":"hold","seconds":1},{"move":"orbit-left","seconds":40}]}\n```');
  assert.deepEqual(steps, [{ move: "push", seconds: 3 }, { move: "hold", seconds: 1 }, { move: "orbit-left", seconds: 10 }]);
  assert.throws(() => readMoveSteps('{"steps":[{"move":"fly"}]}'), /没有认得的动作/);
  assert.throws(() => readMoveSteps("好的"), /不是 JSON/);
  const start = { p: [0, 1.5, 4] as [number, number, number], target: [0, 1, 0] as [number, number, number], fov: 38 };
  const path = chainMoves(steps, start);
  assert.equal(pathSeconds(path), 14);
  // 推近以后停 1 秒：第 3 秒和第 4 秒在同一个地方。
  const pushed = path.find((k) => k.t === 3)!;
  const held = path.find((k) => k.t === 4)!;
  assert.deepEqual(pushed.p, held.p);
  near(pushed.p[2], 0 + 4 * 0.55);
  // 环绕从推近后的位置开始，离看的点一直一样远。
  const end = path.at(-1)!;
  near(Math.hypot(end.p[0], end.p[2]), 2.2, 0.01);
});
