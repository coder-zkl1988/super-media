import assert from "node:assert/strict";
import { test } from "node:test";
import { BODIES, STAGE_MOVES, JOINTS, POSES, cameraAt, cameraMove, isStageKind, limbs, pathSeconds, pelvisHeight, presetPose, readBody, readPath, readPose } from "../src/index";

const near = (a: number, b: number, eps = 0.01) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);

test("姿势：缺的关节按站立，超范围的夹回去；现成姿势都在范围里", () => {
  const p = readPose({ armR: 999, kneeL: -5, lean: "x" });
  assert.deepEqual([p.armR, p.kneeL, p.lean], [180, 0, 0]);
  for (const preset of POSES) {
    const pose = presetPose(preset.id);
    for (const j of JOINTS) assert.ok(pose[j.key] >= j.min && pose[j.key] <= j.max, `${preset.id}.${j.key}`);
    for (const key of Object.keys(preset.pose)) assert.equal(pose[key as keyof typeof pose], (preset.pose as Record<string, number>)[key], `${preset.id}.${key} 没被夹掉`);
  }
  assert.deepEqual(presetPose("没有这个"), presetPose("stand"));
});

test("体型和落地：站着时胯在腿长的高度，坐下和蹲下会降，小孩比大人矮", () => {
  const adult = readBody({});
  assert.deepEqual(readBody({ height: 9, build: 0.1, head: "x" }), { height: 1.3, build: 0.7, head: 1, legs: 1, shoulders: 1, hips: 1 });
  const { thigh, shin } = limbs(adult);
  const stand = pelvisHeight(presetPose("stand"), adult);
  near(stand, thigh + shin + 0.06, 0.02);
  const sit = pelvisHeight(presetPose("sit"), adult);
  near(sit, shin + 0.06, 0.02);
  assert.ok(pelvisHeight(presetPose("squat"), adult) < sit);
  // 单膝跪：一条腿踩着地，胯的高度由它定。
  near(pelvisHeight(presetPose("kneel"), adult), shin + 0.06, 0.02);
  // 两条腿都抬到水平以上：不会钻到地下。
  assert.ok(pelvisHeight(readPose({ legL: 120, legR: 120 }), adult) >= 0.12 - 1e-9);
  const child = BODIES.find((b) => b.id === "child")!.body;
  assert.ok(pelvisHeight(presetPose("stand"), child) < stand * 0.7);
  assert.equal(isStageKind("chair"), true);
  assert.equal(isStageKind("spaceship"), false);
});

test("运镜路径：读的时候丢掉坏点、排好序、从 0 秒开始；取中间时刻慢起慢停", () => {
  const keys = readPath([
    { t: 5, p: [0, 1, 4], target: [0, 1, 0], fov: 38 },
    { t: 1, p: [0, 1, 8], target: [0, 1, 0], fov: 38 },
    { t: 2, p: "x", target: [0, 1, 0] },
    { t: -1, p: [0, 0, 0], target: [0, 0, 0] },
    { t: 99, p: [0, 1, 1], target: [0, 1, 0], fov: 38 },
  ]);
  assert.deepEqual(keys.map((k) => [k.t, k.p[2]]), [[0, 8], [4, 4]]);
  assert.equal(pathSeconds(keys), 4);
  assert.equal(cameraAt([], 1), null);
  assert.deepEqual(cameraAt([keys[0]!], 3)!.p, [0, 1, 8]);
  near(cameraAt(keys, 0)!.p[2], 8);
  near(cameraAt(keys, 2)!.p[2], 6);
  near(cameraAt(keys, 4)!.p[2], 4);
  near(cameraAt(keys, 99)!.p[2], 4);
  // 慢起：前四分之一走的路不到四分之一；不要缓动时正好四分之一。
  assert.ok(8 - cameraAt(keys, 1)!.p[2] < 1);
  near(cameraAt(keys, 1, false)!.p[2], 7);
});

test("现成的运镜：推近离目标更近，环绕保持距离和高度，横移时看的点跟着走，降不会钻地", () => {
  const start = { p: [0, 1.5, 4] as [number, number, number], target: [0, 1, 0] as [number, number, number], fov: 38 };
  const dist = (k: { p: number[]; target: number[] }) => Math.hypot(k.p[0]! - k.target[0]!, k.p[1]! - k.target[1]!, k.p[2]! - k.target[2]!);
  for (const move of STAGE_MOVES) {
    const keys = cameraMove(move.id, start, 4);
    assert.deepEqual(readPath(keys), keys, `${move.id} 读回来不变`);
    assert.equal(pathSeconds(keys), 4);
    assert.deepEqual(keys[0]!.p, start.p);
  }
  assert.ok(dist(cameraMove("push", start, 4)[1]!) < dist(start) * 0.6);
  assert.ok(dist(cameraMove("pull", start, 4)[1]!) > dist(start) * 1.5);
  const orbit = cameraMove("orbit-right", start, 6);
  assert.equal(orbit.length, 7);
  const flat = (k: { p: number[] }) => Math.hypot(k.p[0]!, k.p[2]!);
  for (const k of orbit) (near(flat(k), 4, 0.01), assert.equal(k.p[1], 1.5));
  assert.ok(orbit[6]!.p[0]! > 3 && cameraMove("orbit-left", start, 6)[6]!.p[0]! < -3);
  const truck = cameraMove("truck-left", start, 4)[1]!;
  near(truck.p[0]! - start.p[0], truck.target[0]! - start.target[0]);
  assert.notEqual(truck.p[0], 0);
  assert.ok(cameraMove("drop", { ...start, p: [0, 0.3, 4] }, 4)[1]!.p[1]! >= 0.15);
  const zoom = cameraMove("zoom-in", start, 4)[1]!;
  assert.deepEqual([zoom.p, zoom.fov], [start.p, 19]);
  assert.equal(pathSeconds(cameraMove("push", start, 999)), 30);
});
