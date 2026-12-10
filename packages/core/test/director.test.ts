import assert from "node:assert/strict";
import { test } from "node:test";
import { narrationOf, parseExpr, proposalMessage, readConcepts, readCuts, readEnergy, readMotionParams, readReferenceReport, readResearch, readScriptText, referenceBrief, referenceMessage, referenceStats, researchMessage, sampleTimes, scriptMessage, tokenize } from "../src/index";

let n = 0;
const makeId = () => `c${(n += 1)}`;

test("式子：自己解析，不执行代码；写错了说是哪个字符", () => {
  const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} 不等于 ${b}`);
  near(parseExpr("sin(x) * x / 2")(Math.PI / 2), Math.PI / 4);
  near(parseExpr("2x^2 - 3x + 1")(2), 3);
  near(parseExpr("-x^2")(3), -9);
  near(parseExpr("(x+1)(x-1)")(4), 15);
  near(parseExpr("2 pi + e ^ 0")(0), 2 * Math.PI + 1);
  near(parseExpr("sqrt(abs(x)) × 3 ÷ 2")(-16), 6);
  near(parseExpr("exp(ln(x))")(5), 5);
  assert.ok(Number.isNaN(parseExpr("sqrt(x)")(-1)), "算不出来的点是 NaN，画的时候断开");
  assert.throws(() => parseExpr("alert(1)"), /第 1 个字符“a”看不懂/);
  assert.throws(() => parseExpr("x + "), /没写完/);
  assert.throws(() => parseExpr("x; y"), /“;”看不懂/);
  assert.throws(() => parseExpr("constructor"), /看不懂/);
  assert.throws(() => parseExpr(""), /是空的/);
});

test("代码着色和代码参数：缩进留着，长度有上限", () => {
  assert.deepEqual(tokenize('    if n < 0:  # 冷').map((t) => [t.kind, t.text]), [["word", "    "], ["key", "if"], ["word", " n < "], ["num", "0"], ["word", ":  "], ["note", "# 冷"]]);
  assert.deepEqual(tokenize('bag = "冬季款"').at(-1), { kind: "text", text: '"冬季款"' });
  const p = readMotionParams("code", { code: "a\n\tb   \n" + "x".repeat(100) + "\n".repeat(30) });
  assert.equal(p.code, `a\n    b\n${"x".repeat(64)}`);
});

test("导演：研究、方案、稿子都要核对，不合格就不往下走", () => {
  assert.match(researchMessage("讲讲冬天露营怎么保暖", 30), /大约 30 秒[\s\S]*不能上网查资料[\s\S]*unsure/);
  assert.match(researchMessage("x", 30, "参考片“a”"), /照这个方向：\n参考片“a”/);
  const research = readResearch({ audience: "第一次冬天露营的人", questions: ["会不会冻醒"], points: ["睡袋温标", "防潮垫", "热水袋"], angles: ["清单式", "踩坑式"], unsure: ["R 值的具体数字"], extra: 1 });
  assert.deepEqual(Object.keys(research), ["audience", "questions", "points", "angles", "unsure"]);
  assert.throws(() => readResearch({ audience: "人", points: ["只有一个"], angles: ["a", "b"] }), /研究的结果不够用/);

  assert.match(proposalMessage("讲保暖", 30, research, "太平了"), /上一轮的方案用户不满意，他说：太平了[\s\S]*30 秒大概 6 个上下/);
  const concepts = readConcepts({ concepts: [{ title: "三件事", hook: "零下十度你带对了吗", outline: ["睡袋", "垫子"], look: "暖色插画", shots: 6, why: "好记", price: 0.01 }, { title: "缺开头", outline: ["a", "b"], shots: 4 }, { title: "踩坑", hook: "我冻醒过三次", outline: ["错一", "错二", "对的"], look: "手持纪实", shots: "7", why: "有代入感" }] }, makeId);
  assert.deepEqual(concepts.map((c) => [c.title, c.shots]), [["三件事", 6], ["踩坑", 7]], "写不完整的方案丢掉");
  assert.ok(!("price" in concepts[0]!), "模型报的价不要");
  assert.throws(() => readConcepts({ concepts: [{ title: "只有一个", hook: "h", outline: ["a", "b"], shots: 3 }] }, makeId), /方案不够/);

  assert.match(scriptMessage("讲保暖", 30, research, concepts[0]!), /还没核实，稿子里不要写成确定的事实：R 值的具体数字[\s\S]*一共 6 段左右（一段就是一个镜头），旁白加起来 120 个字上下/);
  assert.deepEqual(readScriptText({ title: "冬天露营", text: "雪地里的一顶帐篷，暖黄的灯。\n旁白：零下十度，你带对东西了吗？\n\n一只手把睡袋抖开。\n旁白：先看温标。" }).title, "冬天露营");
  assert.throws(() => readScriptText({ text: "这是一篇没有按格式写、但是足够长足够长足够长足够长足够长足够长足够长的稿子。" }), /没有按“旁白：”的格式写/);
  assert.equal(narrationOf(" 旁白： 先看温标。"), "先看温标。");
  assert.equal(narrationOf("小满：走吧"), "小满：走吧");
});

test("拆参考片：切点和响度是量出来的；模型只解读", () => {
  const show = [1.5, 1.7, 4, 9.9, 0.1].map((t) => `[Parsed_showinfo_1 @ 0x1] n:0 pts:1 pts_time:${t} duration:1`).join("\n");
  assert.deepEqual(readCuts(show, 10), [1.5, 4], "挨得太近的算一刀，贴着头尾的不算");
  const ebur = Array.from({ length: 40 }, (_, i) => `[Parsed_ebur128_0 @ 0x2] t: ${(i / 10 + 0.05).toFixed(2)}    TARGET:-23 LUFS    M: ${i < 20 ? -40 : -12}.0 S:-120.7     I: -20.0 LUFS       LRA:   0.0 LU`).join("\n");
  assert.deepEqual(readEnergy(ebur, 4), [0.07, 0.07, 1, 1]);
  assert.deepEqual(readEnergy(ebur.replace(/M: -\d+/g, "M: -68"), 4), [], "全程很安静就当没声音");

  const stats = referenceStats([1.5, 4], [0.07, 0.07, 1, 1], 10);
  assert.deepEqual(stats, { shots: 3, average: 3.33, shortest: 1.5, longest: 6, opening: 1.5, ending: 6, loudestAt: 2 });
  assert.deepEqual(sampleTimes([1.5, 4], 10), [0.75, 2.75, 7]);
  assert.equal(sampleTimes(Array.from({ length: 30 }, (_, i) => i + 1), 31, 6).length, 6);

  const blind = referenceMessage({ name: "爆款", seconds: 10, stats, cuts: [1.5, 4], energy: [0.07, 0.07, 1, 1], frames: [], note: "" });
  assert.match(blind, /一共 3 个，平均 3\.33 秒[\s\S]*▁▁██[\s\S]*你没有看到画面[\s\S]*不要建议照抄/);
  assert.match(referenceMessage({ name: "爆款", seconds: 10, stats, cuts: [], energy: [], frames: [0.75], note: "想做成竖屏" }), /可能是一镜到底[\s\S]*没有声音[\s\S]*附了 1 张画面[\s\S]*用户补充：想做成竖屏/);

  const report = readReferenceReport({ summary: "前快后慢", keep: ["开头 1.5 秒就切"], change: ["结尾太长"], approaches: [{ title: "倒着讲", how: "先给结果再回放", shots: 5 }, { title: "没写怎么做" }, { title: "一问一答", how: "每个镜头回答一个问题", shots: "x" }] }, makeId);
  assert.deepEqual(report.approaches.map((a) => [a.title, a.shots]), [["倒着讲", 5], ["一问一答", 6]]);
  assert.throws(() => readReferenceReport({ summary: "只有总结", approaches: [] }, makeId), /解读不能用/);
  assert.equal(referenceBrief({ name: "爆款", seconds: 10, stats, report: { ...report, approaches: [] } }, report.approaches[0]!), "参考片“爆款”：10 秒，3 个镜头，平均 3.33 秒一个。前快后慢\n留下：开头 1.5 秒就切\n换掉：结尾太长\n选定的做法“倒着讲”：先给结果再回放");
});
