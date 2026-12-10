import assert from "node:assert/strict";
import { test } from "node:test";
import { LOOKS, TimelineError, applyTimelineOps, cutOps, findFillers, findPauses, gradeFilters, readTranscription, subtitleLines, toSrt, trackFilters, wordsInClip, describeTimeline, describeTimelineOps, emptyTimeline, keyExpr, normalizeTimelineOps, renderPlan, renderSize, timelineDuration, valueAt, visibleAt, type Timeline } from "../src/index";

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
  assert.match(graph, /\[1:v\].*geq=.*a='alpha\(X,Y\)\*\(if\(lt\(T,0\),0,if\(lt\(T,1\),0\+\(1\)\*\(T-0\)\/1,1\)\)\)\*1'/);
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
