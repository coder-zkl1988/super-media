import assert from "node:assert/strict";
import { test } from "node:test";
import {
  VERSION_LIMIT,
  addVersion,
  applySuggestion,
  continuityMessages,
  continuityRules,
  mergeAssetFields,
  nextEpisode,
  readContinuity,
  readDraft,
  readEpisode,
  readSuggestions,
  scriptLabel,
  shotState,
  suggestMessages,
  suggestionScene,
  unsavedChanges,
  writeMessages,
  type Script,
  type Shot,
} from "../src/index";

const TEXT = ["清晨，雪山顶。云海在脚下翻涌。", "小满从雪坡后探出头，抖了抖耳朵上的雪。", "山脊上，阿岳回头招手，红色围巾被风吹起。", "小满奔向他。"].join("\n");

function script(over: Partial<Script> = {}): Script {
  return {
    id: "s1",
    projectId: "p1",
    title: "日出",
    text: TEXT,
    scenes: [
      { id: "a", title: "雪山顶 · 清晨", start: 0, end: 1, note: "" },
      { id: "b", title: "山脊 · 有风", start: 2, end: 3, note: "" },
    ],
    objects: [],
    shots: [],
    ratio: "16:9",
    stale: false,
    createdAt: "",
    updatedAt: "",
    ...over,
  };
}

const shot = (over: Partial<Shot>): Shot => ({ id: "x", sceneId: "a", excerpt: "", description: "画面", size: "中景", camera: "static", objectIds: [], line: "", seconds: 4, acceptance: [], ...over });

test("分集：下一集的编号、列表里的名字、第几集的读法", () => {
  assert.equal(nextEpisode([]), 1);
  assert.equal(nextEpisode([{ episode: 1 }, {}, { episode: 3 }]), 4);
  assert.equal(scriptLabel({ title: "日出", episode: 2 }), "第 2 集 · 日出");
  assert.equal(scriptLabel({ title: "门店广告" }), "门店广告");
  assert.equal(readEpisode(3), 3);
  assert.equal(readEpisode(null), undefined);
  assert.equal(readEpisode(""), undefined);
  for (const bad of [0, 1000, 1.5, "2", -1]) assert.throws(() => readEpisode(bad), /1 到 999/);
});

test("版本：存下原文、划场和镜头；算出现在有几处改动没存；最多留 30 个", () => {
  const s = script({ shots: [shot({ id: "k1" })] });
  assert.equal(unsavedChanges(s), 0, "没存过版本就不算");
  addVersion(s, "v1", "", "2026-12-10T00:00:00Z");
  assert.equal(s.versions![0]!.name, "划场 v1");
  assert.equal(unsavedChanges(s), 0);
  // 存的是一份拷贝，之后改了不影响它。
  s.scenes[0]!.title = "雪山顶 · 黎明";
  assert.equal(s.versions![0]!.scenes[0]!.title, "雪山顶 · 清晨");
  assert.equal(unsavedChanges(s), 1);
  s.text += "\n两个背影并肩坐下。";
  assert.equal(unsavedChanges(s), 2);
  s.scenes.push({ id: "c", title: "新的一场", start: 4, end: 4, note: "" });
  s.shots[0]!.description = "改了画面";
  s.shots.push(shot({ id: "k2" }));
  assert.equal(unsavedChanges(s), 5);
  // 生成出来的东西（关键帧、审看）不算改动。
  addVersion(s, "v2", "我的版本", "2026-12-10T01:00:00Z");
  s.shots[0]!.keyframeTaskId = "t1";
  assert.equal(unsavedChanges(s), 0);
  for (let i = 0; i < 40; i += 1) addVersion(s, `n${i}`, "", "");
  assert.equal(s.versions!.length, VERSION_LIMIT);
  assert.equal(s.versions!.at(-1)!.id, "n39");
});

test("让智能体写剧本：三种写法的要求不一样；读回来去掉代码块和 Markdown", () => {
  const original = writeMessages({ how: "original", title: "日出", outline: "小满等了一夜", brief: "三十秒" })[0]!.content;
  assert.match(original, /写一份短片剧本/);
  assert.match(original, /大纲：小满等了一夜/);
  assert.match(original, /要求：三十秒/);
  const adapt = writeMessages({ how: "adapt", title: "", outline: "", brief: "从前有座山" })[0]!.content;
  assert.match(adapt, /改编/);
  assert.match(adapt, /故事原文：\n从前有座山/);
  const reference = writeMessages({ how: "reference", title: "", outline: "", brief: "", reference: { name: "雪地广告", seconds: 30.4, cuts: 11, summary: "先慢后快", keep: ["开头三秒给产品"] } })[0]!.content;
  assert.match(reference, /参考片“雪地广告”：30 秒，12 个镜头/);
  assert.match(reference, /开头三秒给产品/);
  assert.match(reference, /不要照抄/);
  assert.equal(readDraft("```text\n## 第一场\n清晨，**雪山顶**。\n小满：你来了。\n```"), "第一场\n清晨，雪山顶。\n小满：你来了。");
  assert.throws(() => readDraft("```\n\n```"), /什么也没写出来/);
});

test("改句子：原文里找不到的、没改的、改成多行的都不要；接受时换掉第一次出现的那一句", () => {
  assert.match(suggestMessages(TEXT, "动作更有画面感")[0]!.content, /按这个要求改下面的剧本：动作更有画面感/);
  let n = 0;
  const reply = JSON.stringify({
    changes: [
      { from: "小满奔向他。", to: "小满奔向他，雪花飞溅，慢下来。", reason: "加动作" },
      { from: "小满跑了。", to: "随便", reason: "原文没有" },
      { from: "清晨，雪山顶。", to: "清晨，雪山顶。", reason: "没改" },
      { from: "云海在脚下翻涌。", to: "云海\n翻涌。", reason: "换行了" },
      { from: "小满奔向他。", to: "重复的", reason: "同一句" },
    ],
  });
  const { suggestions, dropped } = readSuggestions(reply, TEXT, () => `s${++n}`, "t");
  assert.deepEqual(
    suggestions.map((s) => [s.id, s.from, s.to]),
    [["s1", "小满奔向他。", "小满奔向他，雪花飞溅，慢下来。"]],
  );
  assert.equal(dropped, 4);
  assert.throws(() => readSuggestions('{"changes":[{"from":"没有这句","to":"x"}]}', TEXT, () => "x", "t"), /都找不到/);
  assert.throws(() => readSuggestions('{"changes":[]}', TEXT, () => "x", "t"), /不用改/);
  const next = applySuggestion(TEXT, suggestions[0]!);
  assert.ok(next.endsWith("小满奔向他，雪花飞溅，慢下来。"));
  assert.equal(next.split("\n").length, TEXT.split("\n").length, "段落数不变");
  assert.throws(() => applySuggestion(next, suggestions[0]!), /找不到这一句/);
  // 这一句落在哪一场。
  const s = script();
  assert.equal(suggestionScene(s.text, s.scenes, { from: "小满奔向他。" }), "b");
  assert.equal(suggestionScene(s.text, s.scenes, { from: "抖了抖耳朵" }), "a");
  assert.equal(suggestionScene(s.text, [], { from: "小满奔向他。" }), null);
  assert.equal(suggestionScene(s.text, s.scenes, { from: "没有这句" }), null);
});

test("连贯性规则：人物换地方没交代、换场先给近景、挨着的镜头太像；过渡镜头算交代过，动效块不查", () => {
  const objects = [
    { id: "xm", kind: "character", name: "小满" },
    { id: "ay", kind: "character", name: "阿岳" },
    { id: "top", kind: "scene", name: "雪山顶" },
    { id: "ridge", kind: "scene", name: "山脊" },
  ];
  const shots = [
    shot({ id: "1", sceneId: "a", size: "远景", objectIds: ["top"] }),
    shot({ id: "2", sceneId: "a", size: "近景", camera: "push", objectIds: ["xm", "top"] }),
    shot({ id: "3", sceneId: "b", size: "近景", camera: "handheld", objectIds: ["ay", "ridge"] }),
    shot({ id: "4", sceneId: "b", size: "全景", camera: "follow", objectIds: ["xm", "ridge"] }),
    shot({ id: "5", sceneId: "b", size: "全景", camera: "follow", objectIds: ["xm", "ridge"] }),
    shot({ id: "6", sceneId: "b", size: "空镜", kind: "motion", objectIds: [] }),
  ];
  assert.deepEqual(continuityRules(shots, objects), [
    { from: 2, to: 3, problem: "小满从雪山顶到了山脊，位置没交代", source: "rule" },
    { from: 2, to: 3, problem: "换到新的一场，第一个镜头就是近景，没交代在哪", source: "rule" },
    { from: 4, to: 5, problem: "两个镜头景别、运镜和出场都一样，接在一起像跳了一下", source: "rule" },
  ]);
  // 中间加一个过渡镜头，第一条就不报了。
  const bridged = [...shots.slice(0, 2), shot({ id: "t", sceneId: "a", size: "全景", kind: "transition", objectIds: ["xm"] }), ...shots.slice(2)];
  assert.equal(
    continuityRules(bridged, objects).some((f) => f.problem.includes("位置没交代")),
    false,
  );
  // 过渡镜头自己把人带到了新地方，也不报。
  const carried = [...shots.slice(0, 2), shot({ id: "t", sceneId: "a", size: "全景", kind: "transition", objectIds: ["xm", "ridge"] }), ...shots.slice(2)];
  assert.equal(
    continuityRules(carried, objects).some((f) => f.problem.includes("位置没交代")),
    false,
  );
});

test("连贯性：让模型看的镜头表写清楚每个镜头；回来的镜号不对的不要", () => {
  const objects = [{ id: "xm", kind: "character", name: "小满" }];
  const shots = [shot({ description: "雪山日出", size: "远景" }), shot({ sceneId: "b", description: "小满奔跑", objectIds: ["xm"], line: "音乐起" }), shot({ sceneId: "b", kind: "motion", description: "片尾" })];
  const text = continuityMessages(shots, objects, (id) => (id === "a" ? "雪山顶" : "山脊"))[0]!.content;
  assert.match(text, /1\. \[雪山顶\] 远景，雪山日出/);
  assert.match(text, /2\. \[山脊\] 中景，小满奔跑；出场：小满；声音：音乐起/);
  assert.match(text, /3\. .*（动效块，不是实拍画面）/);
  const { findings, dropped } = readContinuity('{"findings":[{"from":1,"to":2,"problem":"时间从清晨跳到了正午"},{"from":2,"to":2,"problem":"x"},{"from":0,"to":1,"problem":"x"},{"from":2,"to":9,"problem":"x"},{"from":1,"to":3,"problem":""}]}', 3);
  assert.deepEqual(findings, [{ from: 1, to: 2, problem: "时间从清晨跳到了正午", source: "model" }]);
  assert.equal(dropped, 4);
});

test("动效块镜头：渲染好了就算就绪，不看关键帧", () => {
  const statusOf = () => undefined;
  assert.equal(shotState(shot({ kind: "motion", motion: { block: "title", params: {} } }), statusOf), "待渲染");
  assert.equal(shotState(shot({ kind: "motion", motion: { block: "title", params: {}, url: "/media/motion-1.webm", seconds: 4 } }), statusOf), "已就绪");
  assert.equal(shotState(shot({}), statusOf), "没出图");
});

test("合并资产：图、标签、造型并在一起；设定只在留下的那个没写时才用另一个的", () => {
  const keep: { images: string[]; tags: string[]; description: string; looks?: Array<{ id: string }>; voiceRef?: string } = { images: ["/media/a.png"], tags: ["主角"], description: "", looks: [{ id: "l1" }] };
  const drop = { images: ["/media/a.png", "/media/b.png"], tags: ["来自剧本"], description: "红色围巾", looks: [{ id: "l1" }, { id: "l2" }], voiceRef: "v1" };
  const merged = mergeAssetFields(keep, drop);
  assert.deepEqual(merged.images, ["/media/a.png", "/media/b.png"]);
  assert.deepEqual(merged.tags, ["主角", "来自剧本"]);
  assert.equal(merged.description, "红色围巾");
  assert.deepEqual(merged.looks?.map((l) => l.id), ["l1", "l2"]);
  assert.equal(merged.voiceRef, "v1");
  assert.equal(mergeAssetFields({ ...keep, description: "我写的" }, drop).description, "我写的");
  assert.equal(mergeAssetFields<typeof keep>({ images: [], tags: [], description: "" }, { images: [], tags: [], description: "" }).looks, undefined);
});
