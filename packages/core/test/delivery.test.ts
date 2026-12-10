import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_BRAND, DELIVERY_PRESETS, MOTION_BLOCKS, applyTimelineOps, deliveryFrame, deliveryName, diffTimelines, drawMotion, emptyTimeline, normalizeTimelineOps, readBrand, readMotionParams, readTranslation, reframeFilters, renderPlan, translateMessage, verifyDelivery, type Pen, type Timeline } from "../src/index";

const NOW = "2026-12-10T00:00:00.000Z";
let seq = 0;
const makeId = () => `id${(seq += 1)}`;
const run = (t: Timeline, ops: unknown[]) => applyTimelineOps(t, normalizeTimelineOps(t, ops, makeId), NOW);
const preset = (id: string) => DELIVERY_PRESETS.find((p) => p.id === id)!;

test("交付取景：画幅一样不动；不一样时裁满或者放全，并说清楚裁了多少", () => {
  const wide = { width: 1920, height: 1080 };
  assert.deepEqual(deliveryFrame(wide, preset("landscape"), "fill"), { canvas: { width: 1920, height: 1080 }, out: { width: 1920, height: 1080 }, reframed: false, note: null });
  assert.deepEqual(deliveryFrame({ width: 1280, height: 720 }, preset("master"), "fill").out, { width: 1280, height: 720 }, "母版跟时间线一样大");

  const fill = deliveryFrame(wide, preset("portrait"), "fill");
  assert.deepEqual([fill.canvas, fill.out], [{ width: 3414, height: 1920 }, { width: 1080, height: 1920 }], "先按高度合成一张大的，再取中间");
  assert.match(fill.note!, /左右一共裁掉 68%/);
  assert.deepEqual(reframeFilters(fill, "fill"), ["crop=1080:1920:(iw-1080)/2:(ih-1920)/2"]);

  const fit = deliveryFrame(wide, preset("portrait"), "fit");
  assert.deepEqual(fit.canvas, { width: 1080, height: 608 });
  assert.match(fit.note!, /上下各留 34% 的黑边/);
  assert.deepEqual(reframeFilters(fit, "fit"), ["pad=1080:1920:(ow-iw)/2:(oh-ih)/2:black"]);
  assert.match(deliveryFrame({ width: 1080, height: 1920 }, preset("landscape"), "fill").note!, /上下一共裁掉 68%/);

  assert.equal(deliveryName('露营: 第 1 集 / "终版"', preset("portrait"), fill.out), "露营-第-1-集-终版_竖屏-9-16_1080x1920.mp4");
});

test("交付的导出命令：按合成尺寸画，最后裁成要的画幅，画质和码率跟着规格走", () => {
  const t = run(emptyTimeline("t", "p", "片子", NOW, { width: 1920, height: 1080 }), [{ type: "add_clip", kind: "image", src: "/media/a.png", duration: 2 }]);
  const frame = deliveryFrame(t, preset("portrait"), "fill");
  const args = renderPlan(t, (s) => s, "o.mp4", { ...frame.canvas, fps: 24, finish: reframeFilters(frame, "fill"), crf: 19, audioKbps: 256, loudness: -14 }).args.join(" ");
  assert.ok(args.includes("color=c=black:s=3414x1920"));
  assert.match(args, /crop=1080:1920:\(iw-1080\)\/2:\(ih-1920\)\/2,format=yuv420p\[vout\]/);
  assert.ok(args.includes("-crf 19") && args.includes("-b:a 256k"));
});

test("导出后核对：一项一项列出来，不对的说清楚要的是什么", () => {
  const want = { width: 1080, height: 1920, fps: 24, seconds: 10, loudness: -14, silent: false };
  const good = verifyDelivery(want, { width: 1080, height: 1920, seconds: 10.02, fps: 24, videoCodec: "h264", audioCodec: "aac", loudness: -14.3, peak: -1.6 });
  assert.equal(good.ok, true);
  assert.deepEqual(good.checks.map((c) => c.text), ["1080×1920", "24 帧", "10.02 秒", "画面编码 h264", "声音编码 aac", "响度 -14.3 LUFS", "峰值 -1.6 dBFS"]);
  const bad = verifyDelivery(want, { width: 1920, height: 1080, seconds: 8, fps: 30, videoCodec: "h264", audioCodec: null, loudness: -20, peak: 0.4 });
  assert.deepEqual(bad.checks.filter((c) => !c.ok).map((c) => c.text), ["1920×1080（要的是 1080×1920）", "30 帧（要的是 24）", "8.00 秒（时间线是 10.00 秒）", "声音编码 没有", "响度 -20.0 LUFS（目标 -14）", "峰值 0.4 dBFS（超过 0，会爆音）"]);
  assert.equal(verifyDelivery(want, { width: 1080, height: 1920, seconds: 10, fps: 24, videoCodec: "h264", audioCodec: "aac" }).checks.at(-1)!.text, "响度量不出来");
  assert.equal(verifyDelivery({ ...want, silent: true }, { width: 1080, height: 1920, seconds: 10, fps: 24, videoCodec: "h264", audioCodec: "aac" }).ok, true, "本来就没声音的片子不算错");
});

/** 一支只记账的笔：记下画了什么，用来确认同样的输入画出同样的东西。 */
function recorder(): Pen & { log: string[] } {
  const log: string[] = [];
  const pen = { log, fillStyle: "", strokeStyle: "", lineWidth: 1, font: "", textAlign: "", textBaseline: "", globalAlpha: 1 } as Pen & { log: string[] };
  for (const name of ["save", "restore", "beginPath", "rect", "arc", "clip", "fill", "stroke", "fillRect", "fillText", "moveTo", "lineTo", "closePath", "translate", "rotate", "scale"] as const) {
    (pen as unknown as Record<string, unknown>)[name] = (...args: unknown[]) => void log.push(`${name}(${args.map((a) => (typeof a === "number" ? Math.round(a * 100) / 100 : a)).join(",")}) a=${Math.round(pen.globalAlpha * 100) / 100} ${name.startsWith("fill") ? String(pen.fillStyle) : ""}`);
  }
  pen.measureText = (text: string) => ({ width: text.length * 20 });
  return pen;
}

test("动效块：同样的参数和时间画出同样的一帧；每个块都能画；结尾会淡出", () => {
  for (const block of MOTION_BLOCKS) {
    const params = readMotionParams(block.id, {});
    const frames = [0, 0.5, block.seconds / 2, block.seconds - 0.1].map((t) => {
      const a = recorder();
      const b = recorder();
      drawMotion(a, block.id, params, DEFAULT_BRAND, 1920, 1080, t, block.seconds);
      drawMotion(b, block.id, params, DEFAULT_BRAND, 1920, 1080, t, block.seconds);
      assert.deepEqual(a.log, b.log, `${block.label} 在第 ${t} 秒两次画得不一样`);
      assert.equal(a.log.filter((l) => l.startsWith("save")).length, a.log.filter((l) => l.startsWith("restore")).length, `${block.label} 的 save 和 restore 没配对`);
      return a.log;
    });
    assert.ok(frames[2]!.some((l) => l.startsWith("fillText") || l.startsWith("fillRect")), `${block.label} 中间那一帧什么都没画`);
    assert.notDeepEqual(frames[0], frames[2], `${block.label} 没有动`);
    assert.ok(frames[3]!.every((l) => !l.startsWith("fill") || Number(/a=([\d.]+)/.exec(l)![1]) <= 0.26), `${block.label} 结尾没有淡出`);
  }
  assert.throws(() => drawMotion(recorder(), "nope", {}, DEFAULT_BRAND, 1920, 1080, 0, 1), /没有这个动效块/);
});

test("动效的参数和品牌套件：只留认识的字段，长度有上限，颜色不对就用默认的", () => {
  const p = readMotionParams("bars", { title: "  很长".repeat(40), items: "a:1\n\n b:2 \nc:3\nd:4\ne:5\nf:6\ng:7", evil: "<script>" });
  assert.deepEqual([String(p.title).length, p.items, "evil" in p], [60, "a:1\nb:2\nc:3\nd:4\ne:5\nf:6", false]);
  assert.deepEqual(readMotionParams("counter", { from: "3", to: 42.5 }), { from: 0, to: 42.5, unit: "米", label: "今晚营地的海拔" });
  assert.throws(() => readMotionParams("nope", {}), /没有这个动效块/);
  assert.deepEqual(readBrand({ primary: "#123456", accent: "red", font: "serif", extra: 1 }), { ...DEFAULT_BRAND, primary: "#123456", font: "serif" });

  // 动效片段记着它是怎么来的；导出时点名用能读透明通道的解码器。
  const t = run(emptyTimeline("t", "p", "片子", NOW, { width: 1920, height: 1080 }), [{ type: "add_clip", kind: "video", id: "m", src: "/media/m.webm", sourceDuration: 4, hasAudio: false, motion: { block: "title", params: { title: "你好" }, brand: { accent: "#ff0000" } } }]);
  assert.deepEqual(t.clips[0]!.motion, { block: "title", params: { title: "你好", subtitle: "零下十度也睡得暖", style: "rise" }, brand: { ...DEFAULT_BRAND, accent: "#ff0000" } });
  assert.ok(renderPlan(t, (s) => s, "o.mp4", { width: 640, height: 360, fps: 24 }).args.join(" ").includes("-t 4 -c:v libvpx-vp9 -i /media/m.webm"));
  assert.equal(run(t, [{ type: "add_clip", kind: "video", src: "/media/x.mp4", sourceDuration: 2, motion: { block: "nope" } }]).clips[1]!.motion, undefined);
});

test("两个版本对比：多了谁、少了谁、谁被挪了剪了改了", () => {
  const before = run(emptyTimeline("t", "p", "片子", NOW, { width: 1920, height: 1080 }), [
    { type: "add_clip", kind: "image", id: "a", src: "/media/a.png", duration: 3, name: "开头" },
    { type: "add_clip", kind: "image", id: "b", src: "/media/b.png", duration: 3, name: "中间" },
    { type: "add_clip", kind: "image", id: "c", src: "/media/c.png", duration: 3, name: "结尾" },
  ]);
  assert.deepEqual(diffTimelines(before, before), []);
  const after = run(before, [
    { type: "delete_clips", ids: ["b"], ripple: true },
    { type: "trim_clip", id: "a", edge: "end", to: 2 },
    { type: "update_clip", id: "c", color: { saturation: -1 }, name: "黑白结尾" },
    { type: "add_track", kind: "video", id: "v2", name: "字幕" },
    { type: "add_clip", kind: "image", id: "d", src: "/media/d.png", trackId: "v2", start: 1, duration: 1, name: "角标" },
    { type: "update_track", id: "a2", volume: 0.5 },
  ]);
  assert.deepEqual(diffTimelines(before, after), ["多了一条轨“字幕”", "“开头”：长度从 3 秒变成 2 秒", "多了“角标”：在字幕的第 1 秒，长 1 秒", "“黑白结尾”：从第 6 秒挪到第 3 秒，改名（原来叫“结尾”），改了调色", "少了“中间”（原来在主轨的第 3 秒）", "“音乐”这条轨的设置变了"]);
});

test("翻译字幕：一行对一行，少一行就算失败", () => {
  assert.match(translateMessage(["今天聊聊露营", "先说保暖"], "英文"), /翻译成英文。[\s\S]*\n1 今天聊聊露营\n2 先说保暖$/);
  assert.deepEqual(readTranslation({ lines: [{ n: 2, text: " Stay  warm first " }, { n: 1, text: "Let's talk camping" }, { n: 9, text: "多出来的" }] }, 2), ["Let's talk camping", "Stay warm first"]);
  assert.throws(() => readTranslation({ lines: [{ n: 1, text: "only one" }, { n: 2, text: "  " }] }, 2), /原文有 2 行，模型只给了 1 行/);
  assert.throws(() => readTranslation({ text: "不是这个格式" }, 2), /没有按要求回译文/);
});
