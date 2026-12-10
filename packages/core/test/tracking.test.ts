import assert from "node:assert/strict";
import { test } from "node:test";
import { keyExpr, simplifyPath, trackPoint } from "../src/index";

const W = 160;
const H = 90;
/** 暗底上一个带花纹的方块，中心在 (cx, cy)。 */
function frame(cx: number, cy: number, noise = 0, seed = 1): Uint8Array {
  const f = new Uint8Array(W * H);
  let s = seed;
  for (let i = 0; i < f.length; i += 1) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    f[i] = 30 + (noise ? s % noise : 0);
  }
  for (let y = -8; y <= 8; y += 1) for (let x = -8; x <= 8; x += 1) {
    const px = Math.round(cx) + x;
    const py = Math.round(cy) + y;
    if (px >= 0 && px < W && py >= 0 && py < H) f[py * W + px] = (x + 8) % 4 < 2 !== (y + 8) % 4 < 2 ? 230 : 120;
  }
  return f;
}

test("跟踪：跟着一个往右下走的方块；有点噪点也跟得住", () => {
  const frames = Array.from({ length: 20 }, (_, i) => frame(30 + i * 4, 30 + i * 1.5, 12, i + 1));
  const result = trackPoint(frames, W, H, { x: 30 / W, y: 30 / H }, 0.25);
  assert.equal(result.lostAt, undefined);
  assert.equal(result.points.length, 20);
  const last = result.points.at(-1)!;
  assert.ok(Math.abs(last.x * W - (30 + 19 * 4)) <= 2 && Math.abs(last.y * H - (30 + 19 * 1.5)) <= 2, JSON.stringify(last));
});

test("跟踪：方块突然没了就算跟丢，停在那里；起点是平的就说没法跟", () => {
  const frames = [frame(40, 40), frame(44, 40), frame(48, 40), new Uint8Array(W * H).fill(30), frame(56, 40)];
  const result = trackPoint(frames, W, H, { x: 40 / W, y: 40 / H }, 0.25);
  assert.equal(result.lostAt, 3);
  assert.equal(result.points.length, 3);
  const flat = trackPoint([new Uint8Array(W * H).fill(80), frame(40, 40)], W, H, { x: 0.8, y: 0.8 }, 0.25);
  assert.equal(flat.flat, true);
  // 动得太快（一帧走出搜索范围）：跟丢，而不是跳到别处。
  const fast = trackPoint([frame(30, 45), frame(120, 45)], W, H, { x: 30 / W, y: 45 / H }, 0.25);
  assert.equal(fast.lostAt, 1);
});

test("精简跟踪结果：走直线的只剩头尾，拐弯的地方留下；很多帧的表达式排成树", () => {
  const line = Array.from({ length: 30 }, (_, i) => ({ t: i / 10, x: 0.1 + i * 0.01, y: 0.5 }));
  assert.deepEqual(simplifyPath(line).map((p) => p.t), [0, 2.9]);
  const bend = Array.from({ length: 30 }, (_, i) => ({ t: i / 10, x: 0.1 + Math.min(i, 15) * 0.02, y: 0.5 + Math.max(0, i - 15) * 0.02 }));
  assert.deepEqual(simplifyPath(bend).map((p) => p.t), [0, 1.5, 2.9]);
  const keys = Array.from({ length: 16 }, (_, i) => ({ t: i, v: i % 2 }));
  const expr = keyExpr(keys, 0, "T");
  assert.ok(expr.startsWith("if(lt(T,0),0,if(gte(T,15),1,if(lt(T,8),"), expr.slice(0, 80));
  const depth = Math.max(...[...expr].reduce((acc, ch) => (acc.push((acc.at(-1) ?? 0) + (ch === "(" ? 1 : ch === ")" ? -1 : 0)), acc), [] as number[]));
  assert.ok(depth < 30, `嵌套深度 ${depth}`);
});
