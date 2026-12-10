import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_AGENT,
  PROMPT_STEPS,
  agentPermissions,
  applyTimelineOps,
  diffItems,
  diffTimelines,
  divideMessages,
  normalizeTimelineOps,
  extractMessages,
  packMessages,
  packText,
  parseSkill,
  presetList,
  queueAhead,
  readCustomPreset,
  readPack,
  reviewFixText,
  selectModel,
  shotsMessages,
  skillSource,
  stepRules,
  videoArgs,
  type ModelRecord,
  type Timeline,
} from "../src/index";

function timeline(): Timeline {
  const now = "2026-12-10T00:00:00.000Z";
  return {
    id: "t",
    projectId: "p",
    title: "雪山",
    width: 1920,
    height: 1080,
    fps: 30,
    tracks: [
      { id: "v1", kind: "video", name: "主轨", locked: false, off: false },
      { id: "a1", kind: "audio", name: "配音", locked: false, off: false },
    ],
    clips: [],
    revision: 0,
    versions: [],
    comments: [],
    createdAt: now,
    updatedAt: now,
  } as unknown as Timeline;
}

/** 和服务端一样：先把操作理成标准的样子，再执行。 */
let n = 0;
function run(t: Timeline, ops: unknown[]): Timeline {
  return applyTimelineOps(t, normalizeTimelineOps(t, ops, () => `g${(n += 1)}`), "2026-12-10T00:00:01.000Z");
}

function start(): Timeline {
  return run(timeline(), [
    { type: "add_clip", kind: "image", id: "a", name: "开头", src: "/media/a.png", start: 0, duration: 2 },
    { type: "add_clip", kind: "video", id: "b", name: "日出", src: "/media/b.mp4", start: 2, duration: 2, sourceDuration: 10 },
  ]);
}

test("一处一处的差异：每一处都能单独撤回，撤完和原来一样；文字说明和原来的 diffTimelines 一样", () => {
  const before = start();
  const after = run(before, [
    { type: "move_clip", id: "b", start: 3 },
    { type: "set_speed", id: "b", speed: 1, to: 2 },
    { type: "add_track", kind: "video", id: "v2", name: "叠加" },
    { type: "add_clip", kind: "image", id: "c", src: "/media/c.png", trackId: "v2", start: 0, duration: 1 },
    { type: "delete_clips", ids: ["a"] },
    { type: "update_track", id: "a1", volume: 0.4, fx: { highpass: 80 } },
  ]);
  const items = diffItems(before, after);
  assert.deepEqual(items.map((i) => i.key).sort(), ["clip+:c", "clip-:a", "clip~:b", "track+:v2", "track~:a1"]);
  assert.deepEqual(diffTimelines(before, after), items.map((i) => i.text));
  assert.match(items.find((i) => i.key === "clip~:b")!.text, /从第 2 秒挪到第 3 秒/);

  // 任意顺序一处一处撤回，每撤一处只少这一处。
  for (const order of [["clip~:b", "clip-:a", "track+:v2", "track~:a1", "clip+:c"], ["track~:a1", "clip+:c", "track+:v2", "clip-:a", "clip~:b"]]) {
    let now = after;
    for (const [n, key] of order.entries()) {
      const item = diffItems(before, now).find((i) => i.key === key);
      if (!item) continue; // 撤掉轨道时它上面的片段也一起没了。
      now = run(now, item.revert);
      assert.ok(!diffItems(before, now).some((i) => i.key === key), `${key} 撤回了（第 ${n + 1} 步）`);
    }
    assert.deepEqual(diffItems(before, now), []);
    assert.equal(now.clips.find((c) => c.id === "b")!.ramp, undefined, "变速曲线也撤回了");
  }
});

test("少掉的轨道连同上面的片段一起放回来", () => {
  const before = run(start(), [{ type: "add_track", kind: "audio", id: "a2", name: "音乐" }, { type: "add_clip", kind: "audio", id: "m", src: "/media/m.mp3", trackId: "a2", start: 0, duration: 3, sourceDuration: 10 }]);
  const after = run(before, [{ type: "delete_clips", ids: ["m"] }, { type: "remove_track", id: "a2" }]);
  const clipItem = diffItems(before, after).find((i) => i.key === "clip-:m")!;
  const restored = run(after, clipItem.revert);
  assert.deepEqual(diffItems(before, restored), [], "放回片段时先把轨道加回原来的位置");
  assert.equal(restored.tracks.findIndex((t) => t.id === "a2"), before.tracks.findIndex((t) => t.id === "a2"));
});

const model = (id: string, extra: Partial<ModelRecord> = {}): ModelRecord =>
  ({ id, providerId: "p", name: id, category: "image", modes: ["text-to-image"], enabled: true, quality: 3, speed: 3, verify: { state: "verified" }, ...extra }) as ModelRecord;

test("每种活儿默认用谁：能用就排第一并写明；用不了就按偏好挑，也写明为什么", () => {
  const models = [model("good", { quality: 5 }), model("cheap", { quality: 2 }), model("off", { enabled: false })];
  assert.equal(selectModel(models, { category: "image", mode: "text-to-image", preference: "quality" }).chosen!.model.id, "good");
  const picked = selectModel(models, { category: "image", mode: "text-to-image", preference: "quality", prefer: "cheap" });
  assert.equal(picked.chosen!.model.id, "cheap");
  assert.match(picked.chosen!.reasons[0]!, /每种活儿默认用谁/);
  assert.deepEqual(picked.alternatives.map((a) => a.model.id), ["good"]);
  const fallback = selectModel(models, { category: "image", mode: "text-to-image", preference: "quality", prefer: "off" });
  assert.equal(fallback.chosen!.model.id, "good");
  assert.match(fallback.chosen!.reasons[0]!, /默认的那个这次用不了（已停用）/);
  assert.match(selectModel(models, { category: "image", mode: "text-to-image", preference: "quality", prefer: "gone" }).chosen!.reasons[0]!, /已经删掉了/);
});

test("自定编码预设：名字不能重、尺寸取双数、帧率只能是常用的；编码参数", () => {
  const id = () => "x1";
  assert.throws(() => readCustomPreset({ label: "  " }, [], id), /起个名字/);
  assert.throws(() => readCustomPreset({ label: "母版" }, [], id), /已经有叫“母版”/);
  assert.throws(() => readCustomPreset({ label: "我的" }, ["我的"], id), /已经有叫/);
  assert.throws(() => readCustomPreset({ label: "大", width: 9000, height: 100 }, [], id), /160 到 7680/);
  assert.throws(() => readCustomPreset({ label: "帧", fps: 33 }, [], id), /帧率只能选/);
  const p = readCustomPreset({ label: "审片", width: 1281, height: 721, codec: "h265", crf: 99, videoKbps: 50, fps: 25, audioKbps: 111, loudness: -50 }, [], id);
  assert.deepEqual(p, { id: "my-x1", label: "审片", width: 1282, height: 722, codec: "h265", crf: 40, videoKbps: 200, fps: 25, audioKbps: 192, loudness: -30 });
  const same = readCustomPreset({ label: "原样" }, [], id);
  assert.deepEqual([same.width, same.height, same.fps, same.codec, same.videoKbps], [null, null, null, "h264", undefined]);
  const list = presetList([p]);
  assert.equal(list.at(-1)!.note, "1282×722 · H.265 · 200 kbps · 25 帧 · 声音 192 kbps · 响度 -30 LUFS");
  assert.ok(list.at(-1)!.custom && !list[0]!.custom);
  assert.deepEqual(videoArgs({ crf: 18 }), ["-c:v", "libx264", "-preset", "veryfast", "-crf", "18"], "不设编码时和原来一样");
  assert.deepEqual(videoArgs({ codec: "h265", videoKbps: 3000 }), ["-c:v", "libx265", "-tag:v", "hvc1", "-preset", "fast", "-b:v", "3000k", "-maxrate", "3000k", "-bufsize", "6000k"]);
});

test("流程每步的提示词：换掉的是“怎么做”，检查要用的几句和原文一直在", () => {
  const text = "雪山顶上。\n\n小满奔向他。";
  const plain = divideMessages(text)[0]!.content;
  const own = divideMessages(text, "【我的说明】按地点划场就行。")[0]!.content;
  assert.ok(plain.startsWith(PROMPT_STEPS[0]!.rules));
  assert.ok(own.startsWith("【我的说明】") && !own.includes(PROMPT_STEPS[0]!.rules));
  for (const content of [plain, own]) {
    assert.match(content, /场必须按顺序、连续、不重叠/);
    assert.match(content, /只回 JSON/);
    assert.match(content, /\[1\] 小满奔向他。/);
  }
  assert.equal(divideMessages(text, "   ")[0]!.content, plain, "空的说明等于没改");
  const extract = extractMessages(text, [{ kind: "character", name: "小满" }], "【认对象】")[0]!.content;
  assert.match(extract, /^【认对象】\n- 这些已经在资产库里了.*小满（character）/);
  const shots = shotsMessages({ text, title: "雪山", note: "慢一点", objects: [], maxSeconds: 8 }, "【拆镜头】")[0]!.content;
  for (const fixed of [/这一场叫“雪山”/, /size：只能是/, /camera：只能是/, /seconds：这个镜头几秒，整数，2 到 8/, /导演对这一场的要求：慢一点/, /"shots"/]) assert.match(shots, fixed);
  assert.match(shotsMessages({ text, title: "雪山", note: "", objects: [], maxSeconds: 8 })[0]!.content, /拆成镜头/, "默认说明里还有“拆成镜头”");
  assert.equal(stepRules("shots"), PROMPT_STEPS[2]!.rules);
  assert.equal(stepRules("shots", { versions: [{ text: "第一版" }, { text: "第二版" }], use: 1 }), "第二版");
  assert.equal(stepRules("shots", { versions: [{ text: "第一版" }], use: -1 }), PROMPT_STEPS[2]!.rules);
});

test("界面里写的技能：存成文件头加正文，读回来分类还在；分类不认识就归“通用”", () => {
  const made = skillSource({ name: "口播 剪辑", description: "去口误\n加字幕", when: "口播视频", category: "专业影视", body: "1. 先转文字。\n2. 删掉口误。\n3. 加字幕。" });
  assert.match(made.id, /^my-/);
  const back = parseSkill(made.id, made.source)!;
  assert.deepEqual([back.name, back.description, back.when, back.category], ["口播 剪辑", "去口误 加字幕", "口播视频", "专业影视"]);
  assert.equal(parseSkill("x", skillSource({ name: "a", description: "b", category: "乱写", body: "x".repeat(25) }).source)!.category, "通用");
  assert.equal(skillSource({ name: "Ad", description: "b", body: "x".repeat(25) }).id, skillSource({ name: "ad", description: "c", body: "y".repeat(25) }).id, "同一个名字（不分大小写）是同一个文件");
  assert.throws(() => skillSource({ name: "a", description: "", body: "x".repeat(25) }), /一句话/);
});

test("排队位置、按审片意见改的那句话、发布包的标题简介、智能体权限默认值", () => {
  const tasks = [
    { id: "4", status: "queued" as const, createdAt: "2026-12-10T00:00:04Z" },
    { id: "3", status: "running" as const, createdAt: "2026-12-10T00:00:03Z" },
    { id: "2", status: "queued" as const, createdAt: "2026-12-10T00:00:02Z" },
    { id: "1", status: "queued" as const, createdAt: "2026-12-10T00:00:01Z" },
  ];
  assert.deepEqual(tasks.map((t) => queueAhead(tasks, t)), [2, null, 1, 0]);

  const said = reviewFixText([
    { t: 65.25, text: "这里太暗", done: false },
    { t: 3, text: "开头加标题", done: true },
    { t: 12, text: "音乐太响", done: false },
  ]);
  assert.match(said, /按下面这 2 条审片意见改/);
  assert.match(said, /- 0:12\.0 音乐太响\n- 1:05\.3 这里太暗/);
  assert.doesNotMatch(said, /开头加标题/);
  assert.match(said, /不要自己把意见标成已处理/);

  const ask = packMessages({ title: "雪山之约", seconds: 26.4, platforms: ["竖屏 9:16"], texts: ["和你一起看日出"], clips: ["日出"] })[0]!.content;
  assert.match(ask, /片名：雪山之约\n时长：26 秒/);
  assert.match(ask, /不要编片子里没有的/);
  assert.deepEqual(readPack('好的 {"titles":["a"," b ",3,"c","d"],"descriptions":["x"]}'), { titles: ["a", "b", "c"], descriptions: ["x"] });
  assert.throws(() => readPack("写不出来"), /没有按格式/);
  assert.equal(packText({ titles: ["a"], descriptions: ["x"] }, "", ""), "标题（挑一版）\n1. a\n\n简介（挑一版）\n1. x\n\n署名清单（贴到简介里）\n没有需要署名的内容。");
  assert.match(packText(null, "音乐：晨光", "没接对话模型"), /^没接对话模型\n\n署名清单（贴到简介里）\n音乐：晨光$/);

  assert.deepEqual(agentPermissions({} as never), DEFAULT_AGENT);
  assert.deepEqual(agentPermissions({ agent: { canvas: false } } as never), { ...DEFAULT_AGENT, canvas: false });
});
