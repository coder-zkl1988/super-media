import assert from "node:assert/strict";
import { test } from "node:test";
import { StoryError, clampScenes, divideMessages, extractJson, mergeScene, paragraphs, quotedFrom, readDivision, readObjects, readReview, readShots, sceneText, shotPrompt, shotState, splitScene, type Scene, type Shot } from "../src/index";

const TEXT = ["清晨，雪山顶。云海在脚下翻涌。", "小满从雪坡后探出头，抖了抖耳朵上的雪。", "", "山脊上，阿岳回头招手，红色围巾被风吹起。", "小满奔向他。"].join("\n");

test("切段：空行不算，段落编号写进划场的提问里", () => {
  assert.equal(paragraphs(TEXT).length, 4);
  assert.match(divideMessages(TEXT)[0]!.content, /\[3\] 小满奔向他。/);
});

test("划场结果要连续、不重叠、盖住全文，否则整份不要", () => {
  const ok = readDivision('好的：```json\n{"scenes":[{"title":"雪山顶 · 清晨","start":0,"end":1},{"title":"","start":2,"end":3}]}\n```', 4);
  assert.deepEqual(ok, [{ title: "雪山顶 · 清晨", start: 0, end: 1 }, { title: "第 2 场", start: 2, end: 3 }]);
  assert.throws(() => readDivision('{"scenes":[{"title":"a","start":0,"end":1},{"title":"b","start":3,"end":3}]}', 4), /第 2 场范围不对/);
  assert.throws(() => readDivision('{"scenes":[{"title":"a","start":0,"end":2}]}', 4), /只盖到第 3 段/);
  assert.throws(() => readDivision('{"scenes":[{"title":"a","start":0,"end":9}]}', 4), /范围不对/);
  assert.throws(() => readDivision("我觉得可以分两场", 4), StoryError);
  assert.throws(() => extractJson("{坏的}"), /语法错误/);
});

test("手动拆场和并场；原文变短后范围不越界", () => {
  const scenes: Scene[] = [{ id: "a", title: "雪山顶", start: 0, end: 3, note: "" }];
  const split = splitScene(scenes, "a", 2, "b");
  assert.deepEqual(split.map((s) => [s.id, s.start, s.end]), [["a", 0, 1], ["b", 2, 3]]);
  assert.equal(sceneText({ text: TEXT }, split[1]!), "山脊上，阿岳回头招手，红色围巾被风吹起。\n小满奔向他。");
  assert.throws(() => splitScene(scenes, "a", 0, "b"), /中间/);
  const merged = mergeScene(split, "b");
  assert.deepEqual([merged.into, merged.scenes.map((s) => [s.start, s.end])], ["a", [[0, 3]]]);
  assert.throws(() => mergeScene(split, "a"), /第一场/);
  assert.deepEqual(clampScenes(split, 3).map((s) => [s.start, s.end]), [[0, 1], [2, 2]]);
  assert.deepEqual(clampScenes(split, 1).map((s) => [s.start, s.end]), [[0, 0]]);
});

test("认对象：出处在原文里找不到的不要", () => {
  const reply = JSON.stringify({
    objects: [
      { kind: "character", name: "阿岳", excerpt: "阿岳回头招手", look: "红色围巾" },
      { kind: "prop", name: "红色围巾", excerpt: "红色围巾被风\n吹起", look: "" },
      { kind: "character", name: "向导老陈", excerpt: "老陈在营地等他们", look: "络腮胡" },
      { kind: "weather", name: "风", excerpt: "被风吹起", look: "" },
      { kind: "character", name: "阿岳", excerpt: "阿岳回头招手", look: "重复的" },
    ],
  });
  const { objects, dropped } = readObjects(reply, TEXT);
  assert.deepEqual(objects.map((o) => o.name), ["阿岳", "红色围巾"]);
  assert.equal(dropped, 2, "编出来的人和不认识的类别都丢掉");
  assert.equal(quotedFrom(TEXT, "山脊上， 阿岳回头招手"), true, "空白不一样不算错");
  assert.equal(quotedFrom(TEXT, ""), false);
});

test("拆镜头：出处对不上的清空并标记，不合法的景别运镜时长改成稳妥值", () => {
  const input = { text: "山脊上，阿岳回头招手，红色围巾被风吹起。\n小满奔向他。", title: "山脊", note: "", objects: [{ name: "阿岳", kind: "character" as const, look: "" }], maxSeconds: 6 };
  const shots = readShots(
    JSON.stringify({
      shots: [
        { excerpt: "阿岳回头招手", description: "阿岳站在山脊上回头招手", size: "中景", camera: "handheld", objects: ["阿岳", "路人"], line: "", seconds: 5, acceptance: ["阿岳面向镜头", "围巾是红色"] },
        { excerpt: "小满飞了起来", description: "小满奔向镜头", size: "大特写", camera: "zoom", objects: [], seconds: 99, acceptance: "不是列表" },
        { description: "" },
      ],
    }),
    input,
  );
  assert.equal(shots.length, 2);
  assert.deepEqual([shots[0]!.excerpt, shots[0]!.unquoted, shots[0]!.objects], ["阿岳回头招手", false, ["阿岳"]]);
  assert.deepEqual([shots[1]!.excerpt, shots[1]!.unquoted, shots[1]!.size, shots[1]!.camera, shots[1]!.seconds, shots[1]!.acceptance], ["", true, "中景", "static", 6, []]);
  assert.throws(() => readShots('{"shots":[]}', input), /没有拆出任何镜头/);
  assert.match(shotPrompt(shots[0]!), /medium shot/);
});

test("审看：每条要求都得有结论，漏掉的不当成通过", () => {
  const acceptance = ["阿岳面向镜头", "围巾是红色"];
  const pass = readReview('{"findings":[{"criterion":"围巾是红色","ok":true,"note":"红"},{"criterion":"阿岳面向镜头","ok":true,"note":"正面"}]}', acceptance);
  assert.equal(pass.verdict, "pass");
  assert.deepEqual(pass.findings.map((f) => f.criterion), acceptance, "按验收要求的顺序排");

  const fail = readReview('{"findings":[{"criterion":"人物是否面向镜头","ok":true,"note":"正面"},{"criterion":"围巾颜色","ok":false,"note":"围巾是蓝色的"},{"criterion":"没有明显的生成缺陷","ok":false,"note":"左手有六根手指"}]}', acceptance);
  assert.equal(fail.verdict, "fail");
  assert.deepEqual(fail.findings.map((f) => [f.criterion, f.ok]), [["阿岳面向镜头", true], ["围巾是红色", false], ["没有明显的生成缺陷", false]]);

  const partial = readReview('{"findings":[{"criterion":"阿岳面向镜头","ok":true,"note":"正面"}]}', acceptance);
  assert.equal(partial.verdict, "unknown");
  assert.equal(partial.findings[1]!.note, "模型没有给这一条的结论");
  assert.equal(readReview('{"findings":[{"criterion":"阿岳面向镜头","ok":true},{"criterion":"围巾是红色","ok":"看不清"}]}', acceptance).verdict, "unknown");
});

test("镜头的状态：审的是旧图不算数", () => {
  const shot: Shot = { id: "s", sceneId: "a", excerpt: "", description: "d", size: "中景", camera: "static", objectIds: [], line: "", seconds: 4, acceptance: [] };
  const status = (s: string) => () => s;
  assert.equal(shotState(shot, status("")), "没出图");
  assert.equal(shotState({ ...shot, keyframeTaskId: "t1" }, status("running")), "生成中");
  assert.equal(shotState({ ...shot, keyframeTaskId: "t1" }, status("failed")), "没成功");
  assert.equal(shotState({ ...shot, keyframeTaskId: "t1" }, status("succeeded")), "待审");
  const review = { at: "", taskId: "t1", verdict: "fail" as const, findings: [], index: 1 };
  assert.equal(shotState({ ...shot, keyframeTaskId: "t1", review }, status("succeeded")), "没过");
  assert.equal(shotState({ ...shot, keyframeTaskId: "t2", review }, status("succeeded")), "待审", "重新出图后，旧的审看结果不算");
  assert.equal(shotState({ ...shot, keyframeTaskId: "t1", review: { ...review, verdict: "pass" } }, status("succeeded")), "已就绪");
});
