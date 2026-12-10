import assert from "node:assert/strict";
import { test } from "node:test";
import {
  LOOKS,
  VOICE_PRESETS,
  analyzeFrame,
  applyTimelineOps,
  emptyTimeline,
  fxOrder,
  gainToTarget,
  gradeFilters,
  gradeNeedsSplit,
  isGraded,
  normalizeTimelineOps,
  renderPlan,
  trackFilters,
  whiteBalance,
  type Timeline,
} from "../src/index";

let n = 0;
const id = () => `x${(n += 1)}`;
const run = (t: Timeline, ops: unknown[]) => applyTimelineOps(t, normalizeTimelineOps(t, ops, id), "2026-12-10T00:00:00Z");
/** 一帧全是一个颜色的像素，或者按比例混两种。 */
function frame(colors: Array<[[number, number, number], number]>, count = 1000): number[] {
  const out: number[] = [];
  for (const [rgb, share] of colors) for (let i = 0; i < Math.round(count * share); i += 1) out.push(rgb[0], rgb[1], rgb[2], 255);
  return out;
}

test("一键风格：设计稿上的八个都在；颗粒和暗角算调过色，写成 ffmpeg 滤镜", () => {
  assert.deepEqual(LOOKS.map((l) => l.label).sort(), ["复古", "午夜", "日落", "柔和日光", "电影感", "赛博", "青橙", "黑白"].sort());
  const t = run(emptyTimeline("t", "p", "片", "now"), [{ type: "add_clip", id: "c", kind: "image", src: "/media/a.png", trackId: "v1", start: 0, duration: 2, color: { exposure: 0, contrast: 0, saturation: 0, temperature: 0, tint: 0, grain: 0.5, vignette: 1.7 } }]);
  const color = t.clips[0]!.color!;
  assert.deepEqual([color.grain, color.vignette], [0.5, 1]);
  assert.equal(isGraded(color), true);
  assert.deepEqual(gradeFilters(color), ["noise=alls=14:allf=t+u", "vignette=angle=1.05"]);
});

test("只调一部分：调整层按颜色选、带蒙版、有暗角时拆开做，按颜色选写成 colorkey，蒙版按时间算", () => {
  let t = run(emptyTimeline("t", "p", "片", "now", { width: 640, height: 360 }), [
    { type: "add_clip", kind: "image", src: "/media/a.png", trackId: "v1", start: 0, duration: 4 },
    { type: "add_track", kind: "video", id: "v2", name: "调" },
    { type: "add_clip", id: "adj", kind: "adjust", trackId: "v2", start: 1, duration: 2, color: { exposure: 0.3, contrast: 0, saturation: 0, temperature: 0, tint: 0, qualify: { color: "#3366CC", range: 0.5 } } },
  ]);
  const adj = t.clips.find((c) => c.id === "adj")!;
  assert.deepEqual(adj.color!.qualify, { color: "#3366cc", range: 0.5 });
  assert.equal(gradeNeedsSplit(adj), true);
  let plan = renderPlan(t, (s) => s, "/tmp/out.mp4", { width: 640, height: 360, fps: 24 });
  let graph = plan.args[plan.args.indexOf("-filter_complex") + 1]!;
  assert.match(graph, /colorkey=0x3366cc:0\.3:0\.2/);
  assert.match(graph, /overlay=eof_action=pass:enable='between\(t,1,3\)'\[j1\]/);
  t = run(t, [{ type: "update_clip", id: "adj", patch: { mask: { shape: "ellipse", size: 0.4, feather: 0.1 } } }, { type: "set_key", id: "adj", prop: "maskX", t: 0, v: 0.2 }, { type: "set_key", id: "adj", prop: "maskX", t: 2, v: 0.8 }]);
  plan = renderPlan(t, (s) => s, "/tmp/out.mp4", { width: 640, height: 360, fps: 24 });
  graph = plan.args[plan.args.indexOf("-filter_complex") + 1]!;
  assert.match(graph, /scale=80:45,format=gray,geq=lum='255\*clip\(\(1-hypot\(\(X-\(.*T-1.*\)\*W\)/);
  assert.match(graph, /scale=640:360,format=gray/);
  // 什么都没有的调整层还是原来那样按时间开关。
  const plain = run(emptyTimeline("t", "p", "片", "now"), [{ type: "add_clip", kind: "image", src: "/media/a.png", trackId: "v1", start: 0, duration: 4 }, { type: "add_track", kind: "video", id: "v2", name: "调" }, { type: "add_clip", kind: "adjust", trackId: "v2", start: 0, duration: 2, color: { exposure: 0.3, contrast: 0, saturation: 0, temperature: 0, tint: 0 } }]);
  const simple = renderPlan(plain, (s) => s, "/tmp/out.mp4", { width: 640, height: 360, fps: 24 });
  assert.match(simple.args[simple.args.indexOf("-filter_complex") + 1]!, /eq=brightness=0\.09:contrast=1:saturation=1:enable='between\(t,0,2\)'/);
});

test("自动分析：过曝、死黑、偏蓝、偏暗、肤色，并给出建议怎么调", () => {
  const clean = analyzeFrame(frame([[[120, 120, 120], 1]]), 1000, 1);
  assert.deepEqual(clean.notes, ["没有过曝", "暗部有细节", "没看出明显的问题"]);
  const blue = analyzeFrame(frame([[[90, 110, 150], 0.9], [[255, 255, 255], 0.1]]), 1000, 1);
  assert.ok(blue.notes.includes("整体偏蓝"), blue.notes.join());
  assert.match(blue.notes[0]!, /有 10% 的地方过曝了/);
  assert.ok(blue.fix.temperature! > 0 && blue.fix.highs! < 0);
  const dark = analyzeFrame(frame([[[2, 2, 2], 0.5], [[60, 60, 60], 0.5]]), 1000, 1);
  assert.ok(dark.notes.some((x) => /暗部压死了/.test(x)) && dark.notes.includes("整体偏暗"));
  assert.ok(dark.fix.exposure! > 0 && dark.fix.shadows! > 0);
  const skin = analyzeFrame(frame([[[210, 150, 120], 0.3], [[120, 120, 120], 0.7]]), 1000, 1);
  assert.ok(skin.notes.includes("肤色正常"), skin.notes.join());
  assert.deepEqual(analyzeFrame([], 0, 0).notes, ["这一刻没有画面。"]);
  assert.equal(analyzeFrame(frame([[[255, 0, 0], 0.5], [[0, 0, 255], 0.5]]), 1000, 1).notes[0], "没有过曝", "纯红纯蓝不算过曝");
  // 透明的黑边（竖的画面放在横的片子里）不算暗部压死。
  const letterbox = [...frame([[[0, 0, 0], 0.6]]).map((v, i) => (i % 4 === 3 ? 0 : v)), ...frame([[[120, 120, 120], 0.4]])];
  assert.deepEqual(analyzeFrame(letterbox, 1000, 1).notes, ["没有过曝", "暗部有细节", "没看出明显的问题"]);
});

test("吸一下白色：偏蓝的白点要往暖调，偏绿的要往品红调，正好白的不动", () => {
  assert.deepEqual(whiteBalance([200, 200, 200]), { temperature: 0, tint: 0 });
  const blue = whiteBalance([180, 200, 230]);
  assert.ok(blue.temperature > 0.6, JSON.stringify(blue));
  const green = whiteBalance([200, 230, 200]);
  assert.ok(green.tint > 0.5 && Math.abs(green.temperature) < 0.01, JSON.stringify(green));
  assert.deepEqual(whiteBalance([0, 255, 0]), { temperature: 0, tint: 1 }, "夹在 −1 到 1");
});

test("一键人声、混响、切高频、效果链顺序；拉平到标准响度的音量", () => {
  assert.deepEqual(VOICE_PRESETS.map((p) => p.label), ["干净人声", "播客", "电台", "低沉", "电话", "电影感"]);
  const phone = VOICE_PRESETS.find((p) => p.id === "phone")!.fx;
  let t = run(emptyTimeline("t", "p", "片", "now"), [{ type: "update_track", id: "a1", patch: { fx: { ...phone, reverb: 2, order: ["eq", "eq", "bogus", "compress"] } } }]);
  const fx = t.tracks.find((x) => x.id === "a1")!.fx!;
  assert.deepEqual(fx.order, ["eq", "compress"]);
  assert.deepEqual(fxOrder(fx), ["eq", "compress", "highpass", "lowpass", "denoise", "reverb"]);
  const chain = trackFilters({ fx, volume: 0.5 });
  assert.deepEqual(chain.map((f) => f.split("=")[0]), ["equalizer", "acompressor", "highpass", "lowpass", "aecho", "volume"]);
  assert.equal(chain[3], "lowpass=f=3400");
  t = run(t, [{ type: "update_track", id: "a1", patch: { fx: { highpass: 0, denoise: 0, compress: false, lowpass: 50 } } }]);
  assert.equal(t.tracks.find((x) => x.id === "a1")!.fx!.lowpass, 1000, "切高频最低 1000 赫兹");
  assert.equal(gainToTarget(-22, -16), 1.995);
  assert.equal(gainToTarget(-10, -16), 0.501);
  assert.equal(gainToTarget(-60, -14), 4, "最多放大 4 倍");
});
