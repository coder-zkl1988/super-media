import assert from "node:assert/strict";
import { test } from "node:test";
import { NO_GRADE, RAMP_PRESETS, curveAt, gradeTables, isGraded, maskCenterAt, speedAtSource, LOOKS, TimelineError, applyTimelineOps, cutOps, findFillers, findPauses, gradeFilters, readTranscription, subtitleLines, toSrt, trackFilters, wordsInClip, describeTimeline, describeTimelineOps, beatTimes, findBeats, toneCurve, adjustmentsAt, localAt, maskSizeAt, sourceAt, sourceUsed, speedAt, emptyTimeline, keyExpr, normalizeTimelineOps, renderPlan, renderSize, timelineDuration, valueAt, visibleAt, type Timeline } from "../src/index";

const NOW = "2026-01-01T00:00:00.000Z";
let seq = 0;
const makeId = () => `x${(seq += 1)}`;
const run = (t: Timeline, ops: unknown[]) => applyTimelineOps(t, normalizeTimelineOps(t, ops, makeId), NOW);
const blank = () => emptyTimeline("t1", "p1", "主片", NOW);
const video = (id: string, extra: Record<string, unknown> = {}) => ({ type: "add_clip", kind: "video", id, src: `/media/${id}.mp4`, sourceDuration: 10, hasAudio: true, ...extra });

test("加片段：没说放哪就接在轨道末尾；画面和声音不能放错轨", () => {
  let t = run(blank(), [video("a", { duration: 4 }), video("b", { duration: 3 }), { type: "add_clip", kind: "audio", id: "m", src: "/media/m.mp3", sourceDuration: 30, duration: 7, trackId: "a2" }]);
  assert.deepEqual(t.clips.map((c) => [c.id, c.trackId, c.start, c.duration]), [["a", "v1", 0, 4], ["b", "v1", 4, 3], ["m", "a2", 0, 7]]);
  assert.equal(t.revision, 1);
  assert.equal(timelineDuration(t), 7);
  assert.throws(() => run(t, [video("c", { trackId: "a1" })]), /不能放在声音轨/);
  assert.throws(() => run(t, [video("c", { start: 2 })]), /叠在一起了/);
  assert.throws(() => run(t, [{ type: "add_clip", kind: "video", id: "c", src: "http://evil/x.mp4" }]), /要有 src/);
  // 素材只有 10 秒，要 60 秒也只给到素材的长度。
  t = run(t, [video("long", { trackId: "v1", duration: 60, offset: 2 })]);
  assert.equal(t.clips.find((c) => c.id === "long")!.duration, 8);
});

test("修剪：剪开头会跟着改素材的起点，不能拉过素材的头尾", () => {
  let t = run(blank(), [video("a", { duration: 6, offset: 2 })]);
  t = run(t, [{ type: "trim_clip", id: "a", edge: "start", to: 1.5 }]);
  let a = t.clips[0]!;
  assert.deepEqual([a.start, a.duration, a.offset], [1.5, 4.5, 3.5]);
  t = run(t, [{ type: "trim_clip", id: "a", edge: "start", to: 0 }]);
  a = t.clips[0]!;
  assert.deepEqual([a.start, a.duration, a.offset], [0, 6, 2], "开头最多拉回到原来的位置再往前，受素材起点限制");
  t = run(t, [{ type: "trim_clip", id: "a", edge: "end", to: 99 }]);
  assert.equal(t.clips[0]!.duration, 8, "结尾最多拉到素材的末尾");
  assert.throws(() => run(t, [{ type: "trim_clip", id: "a", edge: "end", to: 0.05 }]), /不能剪到比/);
  t = run(t, [{ type: "slip_clip", id: "a", offset: 9 }]);
  assert.equal(t.clips[0]!.offset, 2, "错位不能超出素材");
});

test("切开、删除并合拢、关键帧跟着走", () => {
  let t = run(blank(), [video("a", { duration: 6 }), video("b", { duration: 2 }), { type: "set_key", id: "a", prop: "scale", t: 0, v: 1 }, { type: "set_key", id: "a", prop: "scale", t: 6, v: 2 }]);
  assert.equal(valueAt(t.clips[0]!, "scale", 3), 1.5);
  assert.equal(valueAt(t.clips[0]!, "opacity", 3), 1, "没做关键帧的属性是默认值");
  t = run(t, [{ type: "split_clip", id: "a", at: 4, newId: "a2" }]);
  const [a, , a2] = [t.clips.find((c) => c.id === "a")!, null, t.clips.find((c) => c.id === "a2")!];
  assert.deepEqual([a.duration, a2.start, a2.duration, a2.offset], [4, 4, 2, 4]);
  assert.throws(() => run(t, [{ type: "split_clip", id: "a", at: 0.01 }]), /太靠边/);
  t = run(t, [{ type: "delete_clips", ids: ["a"], ripple: true }]);
  assert.deepEqual(t.clips.map((c) => [c.id, c.start]), [["b", 2], ["a2", 0]], "后面的片段往前补上");
  t = run(t, [{ type: "set_key", id: "a2", prop: "scale", t: 2, v: null }]);
  assert.throws(() => run(t, [{ type: "set_key", id: "a2", prop: "opacity", t: 50, v: 0 }]), /超出了/);
});

test("锁住的轨道不能改；一批里有一个不行就都不生效", () => {
  let t = run(blank(), [video("a", { duration: 4 }), { type: "update_track", id: "v1", locked: true }]);
  assert.throws(() => run(t, [{ type: "trim_clip", id: "a", edge: "end", to: 2 }]), /锁住了/);
  assert.throws(() => run(t, [video("b")]), /没有能放这个片段的轨道|锁住了/);
  assert.throws(() => run(t, [{ type: "remove_track", id: "v1" }]), /锁住了/);
  t = run(t, [{ type: "update_track", id: "v1", locked: false }]);
  assert.throws(() => run(t, [{ type: "move_clip", id: "a", start: 10 }, { type: "move_clip", id: "不存在", start: 0 }]), TimelineError);
  assert.equal(t.clips[0]!.start, 0);
  assert.throws(() => normalizeTimelineOps(t, [{ type: "explode" }], makeId), /第 1 个操作不对/);
});

test("哪一刻看得见什么：靠上的轨盖住靠下的，停用的轨不算", () => {
  let t = run(blank(), [{ type: "add_track", kind: "video", id: "v2", name: "字幕" }, video("bg", { duration: 6 }), { type: "add_clip", kind: "text", id: "title", src: "/media/t.png", trackId: "v2", start: 1, duration: 2, text: { content: "雪山醒了" } }]);
  assert.deepEqual(t.tracks.map((x) => x.id), ["v2", "v1", "a1", "a2"], "新的画面轨加在最上面");
  assert.deepEqual(visibleAt(t, 1.5).map((c) => c.id), ["bg", "title"], "从下往上");
  assert.deepEqual(visibleAt(t, 4).map((c) => c.id), ["bg"]);
  t = run(t, [{ type: "update_track", id: "v2", off: true }]);
  assert.deepEqual(visibleAt(t, 1.5).map((c) => c.id), ["bg"]);
  assert.match(describeTimeline(t), /轨 v2「字幕」（画面，已停用）/);
  assert.match(describeTimeline(t), /title \| text \| 「文字」 \| 1 到 3 秒 \| 文字“雪山醒了”/);
});

test("把操作说成人话", () => {
  const t = run(blank(), [video("a", { duration: 4, name: "阿岳回头" })]);
  const ops = normalizeTimelineOps(t, [{ type: "split_clip", id: "a", at: 2 }, { type: "update_clip", id: "a", transition: { type: "dissolve", duration: 0.5 } }, { type: "delete_clips", ids: ["a"], ripple: true }, { type: "set_key", id: "a", prop: "opacity", t: 1, v: 0.5 }], makeId);
  assert.deepEqual(describeTimelineOps(t, ops), ["在第 2 秒把“阿岳回头”切成两段", "修改“阿岳回头”：入场转场改成交叉溶解", "删掉 “阿岳回头”，后面的片段往前合拢", "“阿岳回头”在第 1 秒把不透明度设成 0.5"]);
});

test("导出命令：一层层叠画面，声音混在一起；做不了的转场如实说", () => {
  let t = run(blank(), [
    video("a", { duration: 4 }),
    video("b", { duration: 3, offset: 2, transition: { type: "dissolve", duration: 0.5 } }),
    video("c", { duration: 2, transition: { type: "dissolve", duration: 0.5 } }),
    { type: "add_clip", kind: "audio", id: "m", src: "/media/m.mp3", sourceDuration: 30, duration: 9, trackId: "a2", volume: 0.5, fadeOut: 1, start: 1 },
    { type: "set_key", id: "a", prop: "opacity", t: 0, v: 0 },
    { type: "set_key", id: "a", prop: "opacity", t: 1, v: 1 },
  ]);
  const plan = renderPlan(t, (src) => `/data${src}`, "/out/x.mp4", { width: 1280, height: 720, fps: 24 });
  const graph = plan.args[plan.args.indexOf("-filter_complex") + 1]!;
  assert.equal(plan.duration, 10);
  assert.deepEqual(plan.args.slice(0, 6), ["-hide_banner", "-nostdin", "-f", "lavfi", "-i", "color=c=black:s=1280x720:r=24:d=10"]);
  assert.ok(plan.args.join(" ").includes("-ss 1.5 -t 3.5 -i /data/media/b.mp4"), "交叉溶解的片段提前半秒进来");
  assert.match(graph, /\[2:v\].*fade=t=in:st=0:d=0\.5:alpha=1,setpts=PTS-STARTPTS\+3\.5\/TB\[v2\]/);
  assert.match(graph, /\[p1_2\]scale=iw\/8:ih\/8,format=gray,geq=lum='255\*\(if\(lt\(T,0\),0,if\(lt\(T,1\),0\+\(1\)\*\(T-0\)\/1,1\)\)\)\*1'/);
  assert.match(graph, /\[p1_a\]\[p1_m\]blend=all_mode=multiply\[p1_k\];\[p1_0\]\[p1_k\]alphamerge,format=rgba/);
  assert.match(graph, /\[2:a\]atrim=start=0\.5,asetpts=PTS-STARTPTS,.*adelay=4000:all=1\[a2\]/);
  assert.match(graph, /\[4:a\]aresample=48000,aformat=channel_layouts=stereo,volume=0\.5,afade=t=out:st=8:d=1,adelay=1000:all=1\[a4\]/);
  assert.match(graph, /\[a1\]\[a2\]\[a3\]amix=inputs=3:normalize=0:duration=longest\[t0\];\[a4\]anull\[t1\];\[t0\]\[t1\]amix=inputs=2:normalize=0:duration=longest,apad,atrim=0:10\[aout\]/, "先在每条轨里混，再混到一起");
  assert.deepEqual(plan.notes, ["“视频”开头前面没有多余的素材，做不了交叉溶解，改成了淡入。把它的开头往后剪一点就可以了。"]);

  t = run(t, [{ type: "update_track", id: "a2", off: true }, { type: "delete_clips", ids: ["a", "b", "c"] }, { type: "add_clip", kind: "image", id: "p", src: "/media/p.png", duration: 2, mask: { shape: "ellipse", size: 0.6, feather: 0.1 } }]);
  const still = renderPlan(t, (src) => src, "o.mp4", { width: 720, height: 1280, fps: 30 });
  const g2 = still.args[still.args.indexOf("-filter_complex") + 1]!;
  assert.ok(still.args.join(" ").includes("-loop 1 -framerate 30 -t 2 -i /media/p.png"));
  assert.match(g2, /hypot\(\(X-W\/2\)\/\(0\.6\*W\/2\)/);
  assert.match(g2, /anull\[aout\]/, "没有声音时补一条静音的音轨");
  assert.deepEqual(still.notes, ["“音乐”停用了，没有导出。"]);
  assert.throws(() => renderPlan(blank(), (s) => s, "o.mp4", { width: 2, height: 2, fps: 24 }), /时间线是空的/);
});

test("关键帧表达式和导出尺寸", () => {
  assert.equal(keyExpr(undefined, 1, "t"), "1");
  assert.equal(keyExpr([{ t: 0, v: 0.5 }], 1, "t"), "0.5");
  assert.equal(keyExpr([{ t: 1, v: 0 }, { t: 3, v: 1 }], 1, "t"), "if(lt(t,1),0,if(lt(t,3),0+(1)*(t-1)/2,1))");
  assert.deepEqual(renderSize({ width: 1920, height: 1080 }, 720), { width: 1280, height: 720 });
  assert.deepEqual(renderSize({ width: 1080, height: 1920 }, 720), { width: 720, height: 1280 });
});

test("变速：用到的素材不变，时间线上的长度跟着变；修剪和切开按速度算素材", () => {
  let t = run(blank(), [video("a", { duration: 6, offset: 2 }), { type: "set_key", id: "a", prop: "scale", t: 6, v: 2 }]);
  t = run(t, [{ type: "set_speed", id: "a", speed: 2 }]);
  let a = t.clips[0]!;
  assert.deepEqual([a.duration, a.offset, a.speed, a.keys.scale![0]!.t], [3, 2, 2, 3]);
  t = run(t, [{ type: "trim_clip", id: "a", edge: "end", to: 99 }]);
  assert.equal(t.clips[0]!.duration, 4, "素材还剩 8 秒，2 倍速最多放 4 秒");
  t = run(t, [{ type: "split_clip", id: "a", at: 1, newId: "a2" }]);
  assert.equal(t.clips.find((c) => c.id === "a2")!.offset, 4, "切在第 1 秒，对应素材的第 2+1×2 秒");
  assert.throws(() => run(t, [{ type: "set_speed", id: "a", speed: 0.25 }]), /叠在一起了/, "变慢后撞上后面的片段");
  assert.throws(() => run(t, [{ type: "set_speed", id: "a", speed: 9 }]), /0\.25 到 4/);
  const plan = renderPlan(t, (s) => s, "o.mp4", { width: 640, height: 360, fps: 24 });
  const graph = plan.args[plan.args.indexOf("-filter_complex") + 1]!;
  assert.ok(plan.args.join(" ").includes("-ss 2 -t 2 -i /media/a.mp4"), "1 秒的片段要读 2 秒素材");
  assert.match(graph, /\[1:v\]setpts=\(PTS-STARTPTS\)\/2,fps=24/);
  assert.match(graph, /\[1:a\]aresample=48000,aformat=channel_layouts=stereo,atempo=2/);
});

test("调色、每轨效果链、响度都写进导出命令", () => {
  assert.deepEqual(gradeFilters(undefined), []);
  assert.deepEqual(gradeFilters({ exposure: 0, contrast: 0, saturation: 0, temperature: 0, tint: 0 }), []);
  assert.deepEqual(gradeFilters(LOOKS.find((l) => l.id === "mono")!.grade), ["eq=brightness=0:contrast=1.1:saturation=0"]);
  assert.match(gradeFilters({ exposure: 0, contrast: 0, saturation: 0, temperature: 1, tint: 0 })[0]!, /^colorbalance=rs=0\.125:gs=0:bs=-0\.125:rm=0\.25/);
  assert.deepEqual(trackFilters({ volume: 0.5, fx: { highpass: 80, denoise: 2, compress: true } }), ["highpass=f=80", "afftdn=nr=14:nf=-40", "acompressor=threshold=-20dB:ratio=3:attack=5:release=120:makeup=2", "volume=0.5"]);

  let t = run(blank(), [video("a", { duration: 4, color: { saturation: -1 } }), { type: "add_clip", kind: "audio", id: "m", src: "/media/m.mp3", sourceDuration: 30, duration: 4, trackId: "a2" }]);
  t = run(t, [{ type: "update_track", id: "a2", volume: 0.3, fx: { highpass: 120, denoise: 9 } }, { type: "set_master", grade: { contrast: 0.4 }, loudness: -14 }]);
  assert.deepEqual([t.loudness, t.grade!.contrast, t.tracks.find((x) => x.id === "a2")!.fx], [-14, 0.4, { highpass: 120, denoise: 0, compress: false }]);
  const graph = renderPlan(t, (s) => s, "o.mp4", { width: 640, height: 360, fps: 24 }).args.join(" ");
  assert.match(graph, /setsar=1,eq=brightness=0:contrast=1:saturation=0,format=rgba/, "片段自己的调色");
  assert.match(graph, /\]eq=brightness=0:contrast=1\.2:saturation=1,format=yuv420p\[vout\]/, "整条片子的调色叠在最后");
  assert.match(graph, /\[a2\]anull,highpass=f=120,volume=0\.3\[t1\]/);
  assert.match(graph, /amix=inputs=2:normalize=0:duration=longest,loudnorm=I=-14:TP=-1\.5:LRA=11,aresample=48000,apad/);
  assert.deepEqual(run(t, [{ type: "set_master", loudness: null }]).loudness, null);
});

test("文字剪辑：读转写结果、找停顿和口头禅、删词换成对时间线的操作", () => {
  const reply = { text: "嗯 今天 聊聊 露营", language: "chinese", words: [{ word: "嗯", start: 0.2, end: 0.5 }, { word: "今天", start: 0.6, end: 1 }, { word: " 聊聊 ", start: 1, end: 1.4 }, { word: "露营", start: 3, end: 3.6 }, { word: "坏的", start: 5, end: 4 }] };
  const words = readTranscription(reply);
  assert.deepEqual(words.map((w) => w.text), ["嗯", "今天", "聊聊", "露营"], "时间不对的词丢掉，空白去掉");
  assert.throws(() => readTranscription({ text: "只有文字" }), /没有给每个词的时间/);
  assert.deepEqual(findFillers(words).map((w) => w.text), ["嗯"]);
  assert.deepEqual(findPauses(words, 1), [{ from: 1.4, to: 3 }]);

  // 片段从素材的第 0.5 秒用起，在时间线的第 10 秒，后面紧跟着另一个片段。
  let t = run(blank(), [video("talk", { start: 10, offset: 0.5, duration: 4 }), video("next", { start: 14, duration: 2 })]);
  assert.deepEqual(wordsInClip(t.clips[0]!, words).map((w) => w.text), ["今天", "聊聊", "露营"], "只算完整落在片段里的词");
  const ops = cutOps(t, "talk", [{ from: 1.4, to: 3 }, { from: 0, to: 0.55 }], makeId);
  t = applyTimelineOps(t, normalizeTimelineOps(t, ops, makeId), NOW);
  const pieces = t.clips.filter((c) => c.name.startsWith("视频") && c.id !== "next").sort((a, b) => a.start - b.start);
  assert.deepEqual(pieces.map((c) => [c.start, c.duration, c.offset]), [[10, 0.85, 0.55], [10.85, 1.5, 3]], "留下的两段接在一起");
  assert.equal(t.clips.find((c) => c.id === "next")!.start, 12.35, "后面的片段往前补上剪掉的时间");
  assert.throws(() => cutOps(t, "next", [{ from: 0, to: 99 }], makeId), /整个片段都会被剪掉/);
});

test("字幕：按停顿和长度断句，能导出 SRT", () => {
  const words = [["零下", 0, 0.4], ["十二度，", 0.4, 1], ["也要", 1.1, 1.4], ["喝口", 1.4, 1.8], ["热的。", 1.8, 2.3], ["和你", 4, 4.4], ["一起", 4.4, 4.8], ["看日出", 4.8, 5.5]].map(([text, start, end]) => ({ text: text as string, start: start as number, end: end as number }));
  const lines = subtitleLines(words, 8);
  assert.deepEqual(lines.map((l) => [l.text, l.start, l.end]), [["零下十二度", 0, 1], ["也要喝口热的", 1.1, 2.3], ["和你一起看日出", 4, 5.5]], "逗号、句号和长停顿都断句，标点不进字幕");
  assert.equal(toSrt(lines).split("\n").slice(0, 3).join("|"), "1|00:00:00,000 --> 00:00:01,000|零下十二度");
});

test("响度分两遍：先只混声音量一遍，再按差多少整体加减", () => {
  let t = run(blank(), [video("a", { duration: 4 }), { type: "set_master", loudness: -16 }]);
  const size = { width: 640, height: 360, fps: 24 };
  const measure = renderPlan(t, (s) => s, "o.mp4", { ...size, measure: true }).args;
  const graph = measure[measure.indexOf("-filter_complex") + 1]!;
  assert.ok(!graph.includes("overlay") && !graph.includes("[vout]") && !graph.includes("loudnorm"), "量的时候不画画面，也不动响度");
  assert.match(graph, /atrim=0:4,ebur128=peak=true\[aout\]$/);
  assert.deepEqual(measure.slice(-5), ["-map", "[aout]", "-f", "null", "-"]);
  const final = renderPlan(t, (s) => s, "o.mp4", { ...size, gain: 5.25 }).args.join(" ");
  assert.match(final, /anull,volume=5\.25dB,alimiter=limit=0\.841:level=false:attack=5:release=80,apad/);
  assert.match(renderPlan(t, (s) => s, "o.mp4", { ...size, gain: 99 }).args.join(" "), /volume=30dB/, "最多加 30 分贝，免得把底噪推成主角");
});

const row = (t: Timeline) => t.clips.filter((c) => c.trackId === "v1").sort((a, b) => a.start - b.start).map((c) => [c.id, c.start, c.duration, c.offset]);
/** 三个挨着的片段，各 4 秒，各从素材的第 3 秒用起（素材 10 秒），前后都有余量。 */
const three = () => run(blank(), [video("a", { duration: 4, offset: 3 }), video("b", { duration: 4, offset: 3 }), video("c", { duration: 4, offset: 3 })]);

test("波纹修剪：剪短或拉长一头，后面的片段跟着挪，不留空也不重叠", () => {
  let t = run(three(), [{ type: "trim_clip", id: "a", edge: "end", to: 3, ripple: true }]);
  assert.deepEqual(row(t), [["a", 0, 3, 3], ["b", 3, 4, 3], ["c", 7, 4, 3]]);
  // 剪 b 的开头：b 留在原地，从素材更晚的地方开始，变短 1 秒；c 往前 1 秒。a 不动。
  t = run(t, [{ type: "trim_clip", id: "b", edge: "start", to: 4, ripple: true }]);
  assert.deepEqual(row(t), [["a", 0, 3, 3], ["b", 3, 3, 4], ["c", 6, 4, 3]]);
  // 往回拉开头：b 变长，c 往后。最多拉到素材的第 0 秒。
  t = run(t, [{ type: "trim_clip", id: "b", edge: "start", to: -100, ripple: true }]);
  assert.deepEqual(row(t), [["a", 0, 3, 3], ["b", 3, 7, 0], ["c", 10, 4, 3]]);
  // 不带 ripple 的老行为不变：后面的不动。
  t = run(three(), [{ type: "trim_clip", id: "a", edge: "end", to: 3 }]);
  assert.deepEqual(row(t), [["a", 0, 3, 3], ["b", 4, 4, 3], ["c", 8, 4, 3]]);
});

test("滚动：剪辑点左右挪，两边一长一短，总长不变，受两边素材余量限制", () => {
  let t = run(three(), [{ type: "roll_edit", id: "a", to: 5 }]);
  assert.deepEqual(row(t), [["a", 0, 5, 3], ["b", 5, 3, 4], ["c", 8, 4, 3]]);
  // a 的素材只剩到第 7 秒（10 − 3），再往右最多到 7。
  t = run(three(), [{ type: "roll_edit", id: "a", to: 99 }]);
  assert.deepEqual(row(t).slice(0, 2), [["a", 0, 7, 3], ["b", 7, 1, 6]]);
  // 往左：b 的素材前面只有 3 秒余量，剪辑点最多退到 1。
  t = run(three(), [{ type: "roll_edit", id: "a", to: 0 }]);
  assert.deepEqual(row(t).slice(0, 2), [["a", 0, 1, 3], ["b", 1, 7, 0]]);
  assert.equal(timelineDuration(t), 12);
  assert.throws(() => run(three(), [{ type: "roll_edit", id: "c", to: 9 }]), /没有紧挨着的片段/);
});

test("滑移：中间的片段挪位置，自己不变，前后的片段跟着伸缩", () => {
  let t = run(three(), [{ type: "slide_clip", id: "b", start: 5 }]);
  assert.deepEqual(row(t), [["a", 0, 5, 3], ["b", 5, 4, 3], ["c", 9, 3, 4]]);
  t = run(three(), [{ type: "slide_clip", id: "b", start: 2 }]);
  assert.deepEqual(row(t), [["a", 0, 2, 3], ["b", 2, 4, 3], ["c", 6, 6, 1]]);
  // 往左最多 3 秒（c 的素材前面只有 3 秒），往右最多 3 秒（a 的素材后面只有 3 秒）。
  assert.deepEqual(row(run(three(), [{ type: "slide_clip", id: "b", start: 0 }]))[1], ["b", 1, 4, 3]);
  assert.deepEqual(row(run(three(), [{ type: "slide_clip", id: "b", start: 99 }]))[1], ["b", 7, 4, 3]);
  assert.throws(() => run(three(), [{ type: "slide_clip", id: "a", start: 1 }]), /前后都紧挨着/);
});

test("入点出点：提走留空，抽掉合拢；跨着的片段切开，锁住的轨不动", () => {
  let t = run(three(), [{ type: "add_clip", kind: "audio", id: "m", src: "/media/m.mp3", sourceDuration: 30, duration: 12, trackId: "a2" }, { type: "update_track", id: "a2", locked: true }, { type: "set_range", in: 6, out: 2 }]);
  assert.deepEqual(t.range, { in: 2, out: 6 });
  // 提走：2 到 6 秒空出来。a 剩前 2 秒，b 剩后 2 秒，位置不变。
  const lifted = run(t, [{ type: "remove_range", ripple: false }]);
  assert.deepEqual(row(lifted), [["a", 0, 2, 3], ["b", 6, 2, 5], ["c", 8, 4, 3]]);
  assert.deepEqual(lifted.range, { in: 2, out: 6 });
  // 抽掉：后面的往前 4 秒，入出点清掉。锁住的音乐轨原样。
  const cut = run(t, [{ type: "add_marker", t: 3, label: "要删的" }, { type: "add_marker", t: 9, label: "高潮" }, { type: "remove_range", ripple: true }]);
  assert.deepEqual(row(cut), [["a", 0, 2, 3], ["b", 2, 2, 5], ["c", 4, 4, 3]]);
  assert.equal(cut.range, null);
  assert.deepEqual(cut.markers!.map((m) => [m.label, m.t]), [["高潮", 5]]);
  assert.deepEqual(cut.clips.filter((c) => c.id === "m").map((c) => [c.start, c.duration]), [[0, 12]]);
  // 一个片段整个跨过这一段：切成两半，后一半拿到新编号，素材起点接得上。
  const one = run(run(blank(), [video("long", { duration: 10 })]), [{ type: "remove_range", from: 4, to: 6, ripple: true }]);
  const parts = row(one);
  assert.deepEqual(parts.map((p) => p.slice(1)), [[0, 4, 0], [4, 4, 6]]);
  assert.notEqual(parts[1]![0], "long");
  assert.throws(() => run(t, [{ type: "remove_range", ripple: true, trackIds: ["a2"] }]), /锁住了/);
  assert.throws(() => run(blank(), [{ type: "remove_range", ripple: true }]), /先设好入点和出点/);
});

test("标记：按时间排好，能改名、挪位置、删掉，也写进给助手看的说明里", () => {
  let t = run(three(), [{ type: "add_marker", id: "m2", t: 8, label: "片尾" }, { type: "add_marker", id: "m1", t: 3 }]);
  assert.deepEqual(t.markers, [{ id: "m1", t: 3, label: "标记" }, { id: "m2", t: 8, label: "片尾" }]);
  t = run(t, [{ type: "update_marker", id: "m1", t: 10, label: "高潮" }]);
  assert.deepEqual(t.markers!.map((m) => m.id), ["m2", "m1"]);
  assert.match(describeTimeline(t), /标记：m2 在 8 秒「片尾」；m1 在 10 秒「高潮」/);
  assert.match(describeTimelineOps(t, normalizeTimelineOps(t, [{ type: "roll_edit", id: "a", to: 5 }, { type: "remove_range", from: 1, to: 2, ripple: true }], makeId)).join("\n"), /剪辑点挪到第 5 秒\n去掉第 1 到 2 秒，后面的往前合拢/);
  t = run(t, [{ type: "remove_marker", id: "m2" }]);
  assert.equal(t.markers!.length, 1);
  assert.throws(() => run(t, [{ type: "remove_marker", id: "nope" }]), /没有编号为 nope 的标记/);
});

test("变速曲线：用到的素材不变，长度按曲线算；做了曲线的片段不能剪和切", () => {
  let t = run(blank(), [video("a", { duration: 8 })]);
  t = run(t, [{ type: "set_speed", id: "a", speed: 1, to: 2 }]);
  const a = t.clips[0]!;
  // 8 秒素材，速度 1→2：8 / (2−1) × ln 2 ≈ 5.545 秒。
  assert.deepEqual([a.duration, a.ramp, sourceUsed(a)], [5.545, { to: 2, used: 8 }, 8]);
  // 片段播到一半时，素材已经放了不到一半（前面慢后面快）；播完正好用完。
  assert.ok(sourceAt(a, a.duration / 2) < 4 && Math.abs(sourceAt(a, a.duration) - 8) < 0.01);
  assert.ok(Math.abs(localAt(a, sourceAt(a, 2)) - 2) < 1e-6);
  assert.ok(Math.abs(speedAt(a, 0) - 1) < 1e-6 && Math.abs(speedAt(a, a.duration) - 2) < 0.01);
  assert.throws(() => run(t, [{ type: "trim_clip", id: "a", edge: "end", to: 3 }]), /做了变速曲线，不能剪结尾/);
  assert.throws(() => run(t, [{ type: "split_clip", id: "a", at: 2 }]), /做了变速曲线，不能切开/);
  assert.match(describeTimeline(t), /变速曲线 1→2 倍速/);

  const plan = renderPlan(t, (s) => s, "out.mp4", { width: 1280, height: 720, fps: 24 });
  const graph = plan.args[plan.args.indexOf("-filter_complex") + 1]!;
  assert.match(graph, /setpts='\(8\/1\)\*log\(1\+1\*\(PTS-STARTPTS\)\*TB\/8\)\/TB'/);
  assert.match(graph, /asplit=8\[r1_0\]/);
  assert.match(graph, /concat=n=8:v=0:a=1,apad,atrim=end=5\.545/);
  assert.deepEqual(plan.args.slice(plan.args.indexOf("-t", 8), plan.args.indexOf("-t", 8) + 2), ["-t", "8"]);

  // 去掉曲线：回到匀速，长度按匀速算。
  t = run(t, [{ type: "set_speed", id: "a", speed: 2 }]);
  assert.deepEqual([t.clips[0]!.duration, t.clips[0]!.ramp], [4, undefined]);
});

test("调整层、抠像、蒙版关键帧：都写进导出命令", () => {
  let t = run(blank(), [
    video("a", { duration: 6 }),
    { type: "add_track", kind: "video", id: "v2", name: "调整" },
    { type: "add_clip", kind: "adjust", id: "adj", trackId: "v2", start: 1, duration: 3, color: { contrast: 0.4 } },
  ]);
  assert.equal(t.clips.find((c) => c.id === "adj")!.src, "");
  assert.deepEqual(visibleAt(t, 2).map((c) => c.id), ["a"], "调整层自己不是画面");
  assert.deepEqual(adjustmentsAt(t, 2).map((x) => [x.clip.id, x.level]), [["adj", 0]]);
  assert.equal(adjustmentsAt(t, 5).length, 0);
  assert.throws(() => run(t, [{ type: "set_key", id: "adj", prop: "x", t: 0, v: 0.1 }]), /调整层没有位置和大小/);

  assert.throws(() => run(t, [{ type: "set_key", id: "a", prop: "mask", t: 0, v: 0.2 }]), /还没有蒙版/);
  t = run(t, [
    { type: "update_clip", id: "a", chroma: { color: "#00FF00", similarity: 0.2 }, mask: { shape: "ellipse", size: 0.5, feather: 0.1 } },
    { type: "set_key", id: "a", prop: "mask", t: 0, v: 0.2 },
    { type: "set_key", id: "a", prop: "mask", t: 2, v: 1 },
  ]);
  const a = t.clips.find((c) => c.id === "a")!;
  assert.deepEqual(a.chroma, { color: "#00ff00", similarity: 0.2, blend: 0.08 });
  assert.ok(Math.abs(maskSizeAt(a, 1) - 0.6) < 1e-9);
  const plan = renderPlan(t, (s) => s, "out.mp4", { width: 1280, height: 720, fps: 24 });
  const graph = plan.args[plan.args.indexOf("-filter_complex") + 1]!;
  assert.match(graph, /format=yuva444p,chromakey=0x00ff00:0\.2:0\.08,despill=type=green,format=rgba/);
  assert.match(graph, /hypot\(\(X-W\/2\)\/\(\(.*T.*\)\*W\/2\)/, "蒙版的大小是一个跟着时间变的式子");
  assert.match(graph, /\]eq=brightness=0:contrast=1\.2:saturation=1:enable='between\(t,1,4\)'\[j1\]/);
  assert.equal(plan.args.filter((x) => x === "-i").length, 2, "调整层不占输入：只有底色和那一个视频");
  t = run(t, [{ type: "update_clip", id: "a", chroma: null }]);
  assert.equal(t.clips.find((c) => c.id === "a")!.chroma, undefined);
});

test("调色的分区明暗、三段均衡、限幅、音量线、编组：都写进导出命令", () => {
  const audio = (id: string, trackId: string) => ({ type: "add_clip", kind: "audio", id, src: `/media/${id}.wav`, sourceDuration: 6, duration: 6, trackId, start: 0 });
  let t = run(blank(), [
    video("a", { duration: 6, color: { shadows: 0.5, highs: -0.5 } }),
    audio("voice", "a1"),
    audio("music", "a2"),
    { type: "add_track", kind: "audio", id: "a3", name: "音效" },
    audio("fx", "a3"),
    { type: "add_bus", id: "talk", name: "人声组", fx: { compress: true, limit: true, eq: { low: -3, mid: 2.2, high: 0 } }, volume: 0.8 },
    { type: "update_track", id: "a1", bus: "talk", fx: { eq: { low: 0, mid: 0, high: 4 } } },
    { type: "update_track", id: "a3", bus: "talk" },
    { type: "set_key", id: "music", prop: "volume", t: 0, v: 1 },
    { type: "set_key", id: "music", prop: "volume", t: 2, v: 0.2 },
  ]);
  assert.deepEqual(toneCurve(t.clips[0]!.color), [0.06, 0.31, 0.5, 0.69, 0.94]);
  assert.equal(toneCurve({ exposure: 0.3, contrast: 0, saturation: 0, temperature: 0, tint: 0 }), null);
  assert.deepEqual(t.buses, [{ id: "talk", name: "人声组", volume: 0.8, fx: { highpass: 0, denoise: 0, compress: true, duck: undefined, eq: { low: -3, mid: 2, high: 0 }, limit: true } }]);
  assert.deepEqual(t.tracks.filter((x) => x.bus).map((x) => x.id), ["a1", "a3"]);
  assert.throws(() => run(t, [{ type: "update_track", id: "a2", bus: "nope" }]), /没有编号为 nope 的编组/);
  assert.throws(() => run(t, [{ type: "set_key", id: "music", prop: "x", t: 0, v: 0.1 }]), /音量线/);
  assert.throws(() => run(run(blank(), [video("s", { hasAudio: false })]), [{ type: "set_key", id: "s", prop: "volume", t: 0, v: 0.5 }]), /没有声音/);

  const graph = renderPlan(t, (s) => s, "out.mp4", { width: 1280, height: 720, fps: 24 }).args.join(" ");
  assert.match(graph, /curves=all='0\/0\.06 0\.25\/0\.31 0\.5\/0\.5 0\.75\/0\.69 1\/0\.94'/);
  assert.match(graph, /volume='if\(lt\(t,0\),1,if\(lt\(t,2\),1\+\(-0\.8\)\*\(t-0\)\/2,0\.2\)\)':eval=frame/);
  assert.match(graph, /treble=g=4:f=8000\[t\d\]/, "a1 自己的均衡在进编组之前");
  assert.match(graph, /amix=inputs=2:normalize=0:duration=longest,acompressor=[^;]*,bass=g=-3:f=100,equalizer=f=1000:t=q:w=1:g=2,volume=0\.8,alimiter=limit=0\.891[^;]*\[g0\]/);
  assert.match(graph, /\[g0\]amix=inputs=3|\[g0\]amix=inputs=3|amix=inputs=3:normalize=0:duration=longest,apad/, "总输出是：画面轨的原声、音乐、人声组三路");

  // 删掉编组：送过去的轨改回直接输出。
  t = run(t, [{ type: "remove_bus", id: "talk" }]);
  assert.deepEqual([t.buses, t.tracks.some((x) => x.bus)], [[], false]);
});

test("节拍：从采样里找出每分钟多少拍；落在时间线上的位置跟着片段走", () => {
  // 每 0.5 秒一下短促的响声，就是每分钟 120 拍；第一下在 0.2 秒。
  const rate = 8000;
  const samples = new Float32Array(rate * 10);
  for (let beat = 0.2; beat < 10; beat += 0.5) for (let i = 0; i < 240; i += 1) samples[Math.round(beat * rate) + i] = Math.sin(i / 3) * (1 - i / 240);
  const found = findBeats(samples, rate)!;
  assert.ok(Math.abs(found.bpm - 120) < 1.5, `找到的是 ${found.bpm}`);
  assert.ok(Math.abs((found.first % 0.5) - 0.2) < 0.03, `第一拍在 ${found.first}`);
  assert.ok(found.confidence > 0.3);
  assert.equal(findBeats(new Float32Array(rate * 10), rate), null, "全程没声音");
  assert.equal(findBeats(samples.slice(0, rate), rate), null, "太短");

  let t = run(blank(), [{ type: "add_clip", kind: "audio", id: "m", src: "/media/m.mp3", sourceDuration: 30, offset: 1, duration: 4, start: 2, trackId: "a2" }, { type: "set_beats", clipId: "m", bpm: 120, first: 0.2 }]);
  // 片段用的是素材 1 到 5 秒，放在时间线 2 秒处：素材里 1.2、1.7… 的拍子落在 2.2、2.7…
  assert.deepEqual(beatTimes(t), [2.2, 2.7, 3.2, 3.7, 4.2, 4.7, 5.2, 5.7]);
  t = run(t, [{ type: "move_clip", id: "m", start: 10 }]);
  assert.equal(beatTimes(t)[0], 10.2);
  t = run(t, [{ type: "set_speed", id: "m", speed: 2 }]);
  assert.deepEqual(beatTimes(t).slice(0, 3), [10.1, 10.35, 10.6], "两倍速，拍子挤到一半的间隔");
  assert.match(describeTimeline(t), /节拍：每分钟 120 拍/);
  t = run(t, [{ type: "delete_clips", ids: ["m"] }]);
  assert.equal(t.beats, null, "片段删了，节拍跟着没了");
  assert.throws(() => run(t, [{ type: "set_beats", clipId: "nope", bpm: 100 }]), /没找到这个片段/);
});

test("多点变速曲线：中间加点，长度按每段算；时间换算来回对得上；导出命令按段接起来", () => {
  let t = run(blank(), [video("a", { duration: 8 })]);
  // 8 秒素材：前 40% 原速，到 50% 冲到 3 倍，到 60% 回原速，后面原速。
  t = run(t, [{ type: "set_speed", id: "a", speed: 1, to: 1, mid: [{ at: 0.6, speed: 1 }, { at: 0.4, speed: 1 }, { at: 0.5, speed: 3 }] }]);
  const a = t.clips[0]!;
  assert.deepEqual(a.ramp!.mid, [{ at: 0.4, speed: 1 }, { at: 0.5, speed: 3 }, { at: 0.6, speed: 1 }], "按位置排好");
  const middle = 2 * (0.8 / 2) * Math.log(3);
  assert.ok(Math.abs(a.duration - (3.2 + middle + 3.2)) < 0.002, `长度 ${a.duration}`);
  for (const local of [0, 1, 3.2, 3.5, 3.9, 5, 7]) assert.ok(Math.abs(localAt(a, sourceAt(a, local)) - local) < 1e-6, `第 ${local} 秒来回对不上`);
  assert.ok(Math.abs(sourceAt(a, 3.2) - 3.2) < 1e-9 && Math.abs(sourceAt(a, a.duration) - 8) < 0.01);
  assert.ok(Math.abs(speedAt(a, 3.2 + middle / 2) - 3) < 0.01, "中间那一刻最快");
  assert.ok(Math.abs(speedAtSource(a, 4) - 3) < 1e-9 && Math.abs(speedAtSource(a, 3.6) - 2) < 1e-9);
  assert.match(describeTimeline(t), /变速曲线 1→1→3→1→1 倍速/);

  const graph = (x: Timeline) => {
    const plan = renderPlan(x, (s) => s, "out.mp4", { width: 1280, height: 720, fps: 24 });
    return plan.args[plan.args.indexOf("-filter_complex") + 1]!;
  };
  const g = graph(t);
  assert.match(g, /setpts='if\(lt\(\(PTS-STARTPTS\)\*TB,3\.2\),\(PTS-STARTPTS\)\*TB\/1,if\(lt\(\(PTS-STARTPTS\)\*TB,4\),3\.2\+\(0\.8\/2\)\*log\(1\+2\*\(\(PTS-STARTPTS\)\*TB-3\.2\)\/0\.8\)/);
  assert.match(g, /asplit=16\[r1_0\]/, "四段曲线的声音切 16 段");

  // 中间的点和头尾都一样快：不算曲线。
  t = run(t, [{ type: "set_speed", id: "a", speed: 2, mid: [{ at: 0.5, speed: 2 }] }]);
  assert.deepEqual([t.clips[0]!.ramp, t.clips[0]!.duration], [undefined, 4]);
  assert.throws(() => run(t, [{ type: "set_speed", id: "a", speed: 1, to: 2, mid: [{ at: 1.2, speed: 2 }] }]), /位置 at 要在 0 到 1 之间/);
  assert.throws(() => run(t, [{ type: "set_speed", id: "a", speed: 1, mid: Array.from({ length: 7 }, (_, i) => ({ at: (i + 1) / 10, speed: 2 })) }]), /最多 6 个点/);
  for (const preset of RAMP_PRESETS) {
    const x = run(t, [{ type: "set_speed", id: "a", speed: preset.speed, to: preset.to, mid: preset.mid }]);
    assert.ok(x.clips[0]!.ramp && Math.abs(sourceAt(x.clips[0]!, x.clips[0]!.duration) - 8) < 0.01, preset.id);
  }
});

test("蒙版能挪：中心存下来，做了关键帧就跟着动，都写进导出命令", () => {
  let t = run(blank(), [video("a", { duration: 4 })]);
  t = run(t, [{ type: "update_clip", id: "a", mask: { shape: "ellipse", size: 0.4, feather: 0.1, x: 0.25, y: 0.5 } }]);
  assert.deepEqual(t.clips[0]!.mask, { shape: "ellipse", size: 0.4, feather: 0.1, x: 0.25 }, "正中的 y 不存");
  assert.deepEqual(maskCenterAt(t.clips[0]!, 1), { x: 0.25, y: 0.5 });
  const graph = (x: Timeline) => {
    const plan = renderPlan(x, (s) => s, "out.mp4", { width: 1280, height: 720, fps: 24 });
    return plan.args[plan.args.indexOf("-filter_complex") + 1]!;
  };
  assert.match(graph(t), /hypot\(\(X-0\.25\*W\)\/\(0\.4\*W\/2\),\(Y-H\/2\)\/\(0\.4\*H\/2\)\)/);
  t = run(t, [
    { type: "set_key", id: "a", prop: "maskX", t: 0, v: 0.2 },
    { type: "set_key", id: "a", prop: "maskX", t: 4, v: 0.8 },
    { type: "set_key", id: "a", prop: "maskY", t: 2, v: 1.5 },
  ]);
  assert.deepEqual(maskCenterAt(t.clips[0]!, 2), { x: 0.5, y: 1 }, "超出范围的值收到 0 到 1");
  const g = graph(t);
  assert.ok(g.includes("hypot((X-(if(lt(T,0),0.2,if(lt(T,4),0.2+(0.6)*(T-0)/4,0.8)))*W)/(0.4*W/2),(Y-(1)*H)/"), g);
  assert.doesNotMatch(g, /X-0\.25\*W/, "打了帧以后固定的中心不起作用");
  // 剪掉开头一秒：关键帧跟着往前挪。
  t = run(t, [{ type: "trim_clip", id: "a", edge: "start", to: 1 }]);
  assert.deepEqual(t.clips[0]!.keys.maskX!.map((k) => k.t), [0, 3]);
});

test("色轮和曲线：按通道算的查找表；暗部轮只动暗的地方，亮部轮只动亮的地方；导出成三条曲线", () => {
  const near = (a: number, b: number, eps = 0.002) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);
  // 暗部往蓝偏：黑的地方蓝通道抬起来，红绿压下去（到 0 为止）；白的地方不动。
  const cold = gradeTables({ ...NO_GRADE, wheels: { shadows: { hue: 240, amount: 1 } } })!;
  near(cold.b[0]!, 0.15);
  assert.deepEqual([cold.r[0], cold.g[0]], [0, 0]);
  assert.deepEqual([cold.r[16], cold.g[16], cold.b[16]], [1, 1, 1]);
  // 亮部往橙偏：亮的地方红多蓝少；黑的地方不动。
  const warm = gradeTables({ ...NO_GRADE, wheels: { highs: { hue: 30, amount: 1 } } })!;
  near(warm.r[8]!, 0.5 * (1 + 0.25 * Math.cos(Math.PI / 6)));
  near(warm.b[8]!, 0.5 * (1 + 0.25 * Math.cos((-210 * Math.PI) / 180)));
  near(warm.g[8]!, 0.5);
  assert.deepEqual([warm.r[0], warm.g[0], warm.b[0]], [0, 0, 0]);
  // 中间调轮两头不动。
  const mid = gradeTables({ ...NO_GRADE, wheels: { mids: { hue: 120, amount: 0.5 } } })!;
  assert.deepEqual([mid.g[0], mid.g[16]], [0, 1]);
  assert.ok(mid.g[8]! > 0.55 && mid.r[8]! < 0.5);

  // 曲线：单调插值，不会在两个点之间鼓出去。
  const pts = [{ x: 0, y: 0 }, { x: 0.5, y: 0.9 }, { x: 1, y: 1 }];
  let last = -1;
  for (let i = 0; i <= 100; i += 1) {
    const v = curveAt(pts, i / 100);
    assert.ok(v >= last - 1e-9 && v <= 1 + 1e-9, `第 ${i} 个点 ${v}`);
    last = v;
  }
  near(curveAt(pts, 0.5), 0.9);

  // 读的时候：排好序、补上两头、原样的直线不存、太多的点不要。
  let t = run(blank(), [video("a")]);
  t = run(t, [{ type: "update_clip", id: "a", color: { curves: { r: [{ x: 0.5, y: 0.65 }, { x: 0.25, y: 0.3 }], g: [{ x: 0, y: 0 }, { x: 1, y: 1 }] }, wheels: { highs: { hue: 390, amount: 2 }, mids: { hue: 10, amount: 0 } } } }]);
  const color = t.clips[0]!.color!;
  assert.deepEqual(color.curves, { r: [{ x: 0, y: 0 }, { x: 0.25, y: 0.3 }, { x: 0.5, y: 0.65 }, { x: 1, y: 1 }] });
  assert.deepEqual(color.wheels, { highs: { hue: 30, amount: 1 } });
  assert.ok(isGraded(color));
  assert.throws(() => run(t, [{ type: "update_clip", id: "a", color: { curves: { all: Array.from({ length: 13 }, (_, i) => ({ x: i / 12, y: i / 12 })) } } }]), /最多 12 个点/);

  const graph = (x: Timeline) => {
    const plan = renderPlan(x, (s) => s, "out.mp4", { width: 1280, height: 720, fps: 24 });
    return plan.args[plan.args.indexOf("-filter_complex") + 1]!;
  };
  assert.match(graph(t), /curves=r='0\/0 0\.063\/[\d.]+ [^']*1\/1':g='0\/0 [^']*':b='0\/0 [^']*'/);
  // 只动了分区明暗：还是原来那条五个点的曲线。
  t = run(t, [{ type: "update_clip", id: "a", color: { shadows: 0.5 } }]);
  assert.match(graph(t), /curves=all='0\/0\.06 /);
});
