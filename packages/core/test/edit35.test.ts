import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyTimelineOps,
  closeGapsOps,
  eased,
  emptyTimeline,
  findGaps,
  karaokeSteps,
  keyExpr,
  mainTrackId,
  normalizeTimelineOps,
  parseSrt,
  popChunks,
  readTranscription,
  searchWords,
  speakerRuns,
  valueAt,
  type Timeline,
} from "../src/index";

let n = 0;
const id = () => `x${(n += 1)}`;
const run = (t: Timeline, ops: unknown[]) => applyTimelineOps(t, normalizeTimelineOps(t, ops, id), "2026-12-10T00:00:00Z");
const near = (a: number, b: number, eps = 1e-3) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);
const base = () => emptyTimeline("t1", "p1", "片子", "2026-12-10T00:00:00Z");
const clipAt = (t: Timeline, name: string) => t.clips.find((c) => c.name === name)!;

test("关键帧缓入缓出：中间那一刻的值按缓动走，导出的表达式里也是；改值时保留原来的缓动，linear 去掉", () => {
  near(eased("in", 0.5), 0.25);
  near(eased("out", 0.5), 0.75);
  near(eased("inout", 0.25), 0.15625);
  near(eased(undefined, 0.3), 0.3);
  let t = run(base(), [{ type: "add_clip", id: "c", kind: "image", src: "/media/a.png", trackId: "v1", start: 0, duration: 4 }]);
  t = run(t, [
    { type: "set_key", id: "c", prop: "scale", t: 0, v: 1, ease: "in" },
    { type: "set_key", id: "c", prop: "scale", t: 2, v: 2 },
  ]);
  const clip = clipAt(t, "图片");
  near(valueAt(clip, "scale", 1), 1.25);
  assert.match(keyExpr(clip.keys.scale, 1, "T"), /\(\(T-0\)\/2\)\*\(\(T-0\)\/2\)/);
  t = run(t, [{ type: "set_key", id: "c", prop: "scale", t: 0, v: 1.2 }]);
  assert.equal(clipAt(t, "图片").keys.scale![0]!.ease, "in", "只改值，缓动留着");
  t = run(t, [{ type: "set_key", id: "c", prop: "scale", t: 0, v: 1.2, ease: "linear" }]);
  assert.equal(clipAt(t, "图片").keys.scale![0]!.ease, undefined);
  // 剪掉开头，关键帧挪了也还带着缓动。
  t = run(t, [{ type: "set_key", id: "c", prop: "scale", t: 2, v: 2, ease: "out" }, { type: "set_key", id: "c", prop: "scale", t: 3, v: 1 }, { type: "trim_clip", id: "c", edge: "start", to: 1 }]);
  assert.equal(clipAt(t, "图片").keys.scale!.find((k) => k.t === 1)!.ease, "out");
});

test("混合模式：加片段时带上，改成正常就去掉；声音没有混合模式", () => {
  let t = run(base(), [
    { type: "add_clip", id: "c", kind: "image", src: "/media/a.png", trackId: "v1", start: 0, duration: 2, blend: "screen" },
    { type: "add_clip", id: "s", kind: "audio", src: "/media/a.wav", trackId: "a1", start: 0, duration: 2, sourceDuration: 2 },
  ]);
  assert.equal(t.clips.find((c) => c.id === "c")!.blend, "screen");
  t = run(t, [{ type: "update_clip", id: "c", patch: { blend: "normal" } }]);
  assert.equal(t.clips.find((c) => c.id === "c")!.blend, undefined);
  assert.throws(() => run(t, [{ type: "update_clip", id: "s", patch: { blend: "multiply" } }]), /用不了混合模式/);
});

test("配音轨跟着主轨：挪主轨片段、波纹删、波纹剪、抽掉一段，台词一起动；跨边的不替你剪", () => {
  let t = run(base(), [
    { type: "add_clip", id: "m1", name: "镜头 1", kind: "image", src: "/media/1.png", trackId: "v1", start: 0, duration: 3 },
    { type: "add_clip", id: "m2", name: "镜头 2", kind: "image", src: "/media/2.png", trackId: "v1", start: 3, duration: 3 },
    { type: "add_clip", id: "m3", name: "镜头 3", kind: "image", src: "/media/3.png", trackId: "v1", start: 6, duration: 3 },
    { type: "add_clip", id: "l2", name: "台词 2", kind: "audio", src: "/media/l.wav", trackId: "a1", start: 3.2, duration: 2, sourceDuration: 2 },
    { type: "add_clip", id: "l3", name: "台词 3", kind: "audio", src: "/media/l.wav", trackId: "a1", start: 6.2, duration: 2, sourceDuration: 2 },
    { type: "add_clip", id: "bgm", name: "音乐", kind: "audio", src: "/media/m.wav", trackId: "a2", start: 0, duration: 9, sourceDuration: 9 },
  ]);
  assert.equal(mainTrackId(t), "v1");
  // 没设跟着：只动主轨。
  let moved = run(t, [{ type: "move_clip", id: "m3", start: 7 }]);
  assert.equal(clipAt(moved, "台词 3").start, 6.2);
  t = run(t, [{ type: "update_track", id: "a1", patch: { follow: true } }]);
  moved = run(t, [{ type: "move_clip", id: "m3", start: 7 }]);
  assert.deepEqual([clipAt(moved, "台词 3").start, clipAt(moved, "台词 2").start, clipAt(moved, "音乐").start], [7.2, 3.2, 0]);
  // 波纹删镜头 2：台词 2 整个在里面，一起去掉；台词 3 往前 3 秒；音乐不跟。
  const rippled = run(t, [{ type: "delete_clips", ids: ["m2"], ripple: true }]);
  assert.equal(rippled.clips.some((c) => c.id === "l2"), false);
  assert.deepEqual([clipAt(rippled, "镜头 3").start, clipAt(rippled, "台词 3").start, clipAt(rippled, "音乐").start], [3, 3.2, 0]);
  // 台词跨过了镜头 2 的结尾：停下来说清楚。
  const crossing = run(t, [{ type: "move_clip", id: "l2", start: 4.2 }]);
  assert.throws(() => run(crossing, [{ type: "delete_clips", ids: ["m2"], ripple: true }]), /跨过了要抽掉的“镜头 2”/);
  // 波纹剪短镜头 1 一秒：后面的镜头和台词都往前一秒。
  const trimmed = run(t, [{ type: "trim_clip", id: "m1", edge: "end", to: 2, ripple: true }]);
  assert.deepEqual([clipAt(trimmed, "镜头 2").start, clipAt(trimmed, "台词 2").start, clipAt(trimmed, "台词 3").start], [2, 2.2, 5.2]);
  // 只抽掉主轨上的一段：跟着的配音轨一起抽，音乐不动。
  const cut = run(t, [{ type: "remove_range", from: 3, to: 6, ripple: true, trackIds: ["v1"] }]);
  assert.equal(cut.clips.some((c) => c.id === "l2"), false);
  assert.deepEqual([clipAt(cut, "台词 3").start, clipAt(cut, "音乐").duration], [3.2, 9]);
});

test("找空隙、合拢：开头和中间的空隙都找到；跟着的轨在空隙里有东西就不合拢；不到一帧的不算", () => {
  let t = run(base(), [
    { type: "update_track", id: "a1", patch: { follow: true } },
    { type: "add_clip", id: "m1", name: "镜头 1", kind: "image", src: "/media/1.png", trackId: "v1", start: 0.5, duration: 2 },
    { type: "add_clip", id: "m2", name: "镜头 2", kind: "image", src: "/media/2.png", trackId: "v1", start: 3, duration: 2 },
    { type: "add_clip", id: "m3", name: "镜头 3", kind: "image", src: "/media/3.png", trackId: "v1", start: 6, duration: 2 },
    { type: "add_clip", id: "m4", name: "镜头 4", kind: "image", src: "/media/4.png", trackId: "v1", start: 8.02, duration: 1 },
    { type: "add_clip", id: "l", name: "旁白", kind: "audio", src: "/media/l.wav", trackId: "a1", start: 5.2, duration: 0.5, sourceDuration: 1 },
    { type: "add_clip", id: "l3", name: "台词 3", kind: "audio", src: "/media/l.wav", trackId: "a1", start: 6.1, duration: 1, sourceDuration: 1 },
  ]);
  const gaps = findGaps(t);
  assert.deepEqual(gaps.map((g) => [g.from, g.to, !!g.blocked]), [[0, 0.5, false], [2.5, 3, false], [5, 6, true]]);
  assert.match(gaps[2]!.blocked!, /配音这里有“旁白”/);
  const { ops, closed, skipped } = closeGapsOps(t);
  assert.deepEqual([closed, skipped.length], [2, 1]);
  t = run(t, ops);
  assert.deepEqual(["镜头 1", "镜头 2", "镜头 3", "旁白", "台词 3"].map((name) => clipAt(t, name).start), [0, 2, 5, 4.2, 5.1]);
});

test("换素材：新素材的长度不够放下这一段就不换", () => {
  const t = run(base(), [{ type: "add_clip", id: "c", kind: "video", src: "/media/a.mp4", trackId: "v1", start: 0, duration: 4, offset: 2, sourceDuration: 10 }]);
  const swapped = run(t, [{ type: "update_clip", id: "c", patch: { src: "/media/b.mp4", sourceDuration: 8, hasAudio: true } }]);
  assert.deepEqual([clipAt(swapped, "视频").src, clipAt(swapped, "视频").sourceDuration, clipAt(swapped, "视频").offset, clipAt(swapped, "视频").start], ["/media/b.mp4", 8, 2, 0]);
  assert.throws(() => run(t, [{ type: "update_clip", id: "c", patch: { src: "/media/b.mp4", sourceDuration: 5 } }]), /只有 5 秒/);
});

test("识别结果里的说话人：词上写的、段落上写的都认，统一成 A、B", () => {
  const words = readTranscription({
    words: [
      { word: "今天", start: 0, end: 0.4 },
      { word: "聊聊", start: 0.4, end: 0.9 },
      { word: "好啊", start: 1.2, end: 1.6 },
      { word: "嗯", start: 2, end: 2.2, speaker: "SPEAKER_07" },
    ],
    segments: [
      { start: 0, end: 1, speaker: "SPEAKER_03" },
      { start: 1.1, end: 1.8, speaker: "SPEAKER_07" },
    ],
  });
  assert.deepEqual(words.map((w) => w.speaker), ["A", "A", "B", "B"]);
  assert.deepEqual(speakerRuns(words), [{ from: 0, to: 1, speaker: "A" }, { from: 2, to: 3, speaker: "B" }]);
  assert.equal(readTranscription({ words: [{ word: "x", start: 0, end: 1 }] })[0]!.speaker, undefined);
});

test("搜一句话：跨词、跳过标点和空格，不分大小写", () => {
  const words = ["零下", "十二度，", "炉子", "点", "不着。", "炉子", "点不着"].map((text) => ({ text }));
  assert.deepEqual(searchWords(words, "炉子点不着"), [{ from: 2, to: 4 }, { from: 5, to: 6 }]);
  assert.deepEqual(searchWords(words, "十二度炉子"), [{ from: 1, to: 2 }]);
  assert.deepEqual(searchWords([{ text: "Hello" }, { text: "World!" }], "hello world"), [{ from: 0, to: 1 }]);
  assert.deepEqual(searchWords(words, "  ，"), []);
});

test("读 SRT 和 WebVTT：BOM、Windows 换行、省掉小时、标签、坏条目", () => {
  const srt = "﻿1\r\n00:00:01,000 --> 00:00:02,500\r\n<i>第一句</i>\r\n\r\n2\r\n00:00:03,000 --> 00:00:02,000\r\n时间反了\r\n\r\n3\r\n00:00:04,200 --> 00:00:06,000\r\n两行\r\n字幕\r\n";
  assert.deepEqual(parseSrt(srt), [
    { text: "第一句", start: 1, end: 2.5 },
    { text: "两行\n字幕", start: 4.2, end: 6 },
  ]);
  const vtt = "WEBVTT\n\n00:01.5 --> 00:03.25 align:start\n你好\n\nNOTE 注释\n\n01:00:00.000 --> 01:00:01.000\n一小时\n";
  assert.deepEqual(parseSrt(vtt), [
    { text: "你好", start: 1.5, end: 3.25 },
    { text: "一小时", start: 3600, end: 3601 },
  ]);
});

test("卡拉 OK 每个词一步、高亮到这个词；大字弹出一块最多几个字", () => {
  const words = [
    { text: "炉子", start: 0, end: 0.4 },
    { text: "点", start: 0.5, end: 0.7 },
    { text: "不着。", start: 0.7, end: 1.2 },
  ];
  assert.deepEqual(karaokeSteps(words), [
    { start: 0, end: 0.5, chars: 2, text: "炉子点不着" },
    { start: 0.5, end: 0.7, chars: 3, text: "炉子点不着" },
    { start: 0.7, end: 1.2, chars: 5, text: "炉子点不着" },
  ]);
  assert.deepEqual(karaokeSteps([{ text: "hello", start: 0, end: 1 }, { text: "world", start: 1, end: 2 }]).map((s) => s.chars), [5, 11]);
  const chunks = popChunks([...words, { text: "就坐在那儿", start: 1.3, end: 2 }, { text: "啃冻馒头", start: 2, end: 2.6 }], 6);
  assert.ok(chunks.every((c) => c.text.length <= 6), JSON.stringify(chunks));
  assert.deepEqual(chunks.map((c) => c.text), ["炉子点不着", "就坐在那儿", "啃冻馒头"]);
});
