import assert from "node:assert/strict";
import { test } from "node:test";
import { citedSources, htmlToText, readDetectors, readSearchResults, readUrls, slideshowRisk, narrationOf, parseExpr, proposalMessage, readConcepts, readCuts, readEnergy, readMotionParams, readReferenceReport, readResearch, readScriptText, referenceBrief, referenceMessage, referenceStats, researchMessage, sampleTimes, scriptMessage, tokenize } from "../src/index";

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

test("读网页和搜索结果：只留字，不留脚本；搜索结果认几种常见格式", () => {
  const page = htmlToText(`<html><head><title> 标题 &amp; 副题 </title><style>p{}</style></head><body><!-- 注释 --><script>alert(1)</script><nav>导航</nav><h1>大标题</h1><p>第一段&nbsp;&lt;完&gt; &#8212; &#x4e2d;</p><div>第二段<br>换行</div><footer>页脚</footer></body></html>`);
  assert.deepEqual(page, { title: "标题 & 副题", text: "大标题\n第一段 <完> — 中\n第二段\n换行" });
  assert.equal(htmlToText(`<p>${"字".repeat(100)}</p>`, 10).text.length, 10);
  assert.deepEqual(readSearchResults({ results: [{ url: "https://a.com/1", title: "甲", content: "摘要" }, { url: "javascript:alert(1)", title: "坏" }, { url: "https://a.com/1", title: "重复" }, { link: "http://b.com", name: "乙" }] }), [
    { url: "https://a.com/1", title: "甲", snippet: "摘要" },
    { url: "http://b.com", title: "乙", snippet: "" },
  ]);
  assert.equal(readSearchResults({ items: [{ link: "https://c.com", title: "丙", snippet: "s" }] })[0]!.url, "https://c.com");
  assert.equal(readSearchResults({ web: { results: [{ url: "https://d.com", title: "丁", description: "d" }] } })[0]!.snippet, "d");
  assert.equal(readSearchResults({ organic: Array.from({ length: 9 }, (_, i) => ({ link: `https://e.com/${i}` })) }, 3).length, 3);
  assert.deepEqual(readSearchResults("乱的"), []);
  assert.deepEqual(readUrls("看这个 https://a.com/x?y=1，还有\nhttp://b.com/c）。 https://a.com/x?y=1 ftp://no"), ["https://a.com/x?y=1", "http://b.com/c"]);
  assert.equal(readUrls(Array.from({ length: 9 }, (_, i) => `https://a.com/${i}`).join("\n")).length, 5);
  assert.deepEqual([...citedSources(["甲 [1]", "乙【2、3】", "丙 [x]", "丁[4, 5]"])], [1, 2, 3, 4, 5]);
  const asked = researchMessage("讲露营", 30, undefined, [{ n: 1, title: "手册", url: "https://a.com", text: "正文" }]);
  assert.match(asked, /【资料 1】手册（https:\/\/a\.com）\n正文/);
  assert.doesNotMatch(asked, /你现在不能上网查资料/);
  assert.match(researchMessage("讲露营", 30), /你现在不能上网查资料/);
  assert.match(scriptMessage("讲露营", 30, { audience: "a", questions: [], points: ["p"], angles: [], unsure: [] }, { title: "t", hook: "h", outline: ["o"], look: "l", shots: 3 }, undefined, false), /没有旁白，只有画面和配乐[\s\S]*不要写旁白、对白、字幕/);
});

test("像不像幻灯片：景别单一、全是静态图、一样长、写得空、话太满，各自扣分；有变化的镜头表分低", () => {
  const flat = Array.from({ length: 8 }, (_, i) => ({ description: i % 2 ? "一张图" : "一张图表", size: "中景" as const, camera: "static", seconds: 5, line: "旁白：" + "字".repeat(28) }));
  const bad = slideshowRisk(flat, "narrated");
  assert.deepEqual(bad.dimensions.map((d) => [d.label, d.score]), [["重复", 5], ["不动", 4], ["节奏平", 3], ["镜头空", 5], ["话太满", 4.5]]);
  assert.deepEqual([bad.average, bad.verdict], [4.3, "很像"]);
  const sizes = ["远景", "中景", "特写", "近景", "全景", "中景"] as const;
  const moves = ["push-in", "static", "pan-left", "follow", "static", "orbit"];
  const good = slideshowRisk(sizes.map((size, i) => ({ description: `第 ${i} 个镜头：${"阿岳在山脊上做不同的事".slice(0, 6 + i)}，光线从左边来`, size, camera: moves[i]!, seconds: [3, 6, 2, 5, 4, 7][i]!, line: i % 2 ? "" : "旁白：短短一句" })), "motion");
  assert.deepEqual(good.dimensions.map((d) => d.score), [0, 1.3, 0, 0, 0]);
  assert.deepEqual([good.average, good.verdict], [0.26, "不像"]);
  // 一样的镜头表，换成静态图的流程，“不动”这一项就高了；没有旁白的流程不扣“话太满”。
  assert.equal(slideshowRisk(flat, "motion").dimensions[1]!.score, 4);
  assert.equal(slideshowRisk(flat, "music").dimensions[4]!.reason, "没有旁白");
  assert.deepEqual(slideshowRisk([], "narrated"), { average: 5, verdict: "很像", dimensions: [] });
});

test("成片自检：读检测器说的话；一直到片尾的那一段也算；没有声音的片子不查声音", () => {
  const log = [
    "[blackdetect @ 0x1] black_start:0 black_end:1.5 black_duration:1.5",
    "[freezedetect @ 0x2] lavfi.freezedetect.freeze_start: 4.2",
    "[freezedetect @ 0x2] lavfi.freezedetect.freeze_duration: 3.1",
    "[freezedetect @ 0x2] lavfi.freezedetect.freeze_end: 7.3",
    "[freezedetect @ 0x2] lavfi.freezedetect.freeze_start: 20",
    "[silencedetect @ 0x3] silence_start: -0.01",
    "[silencedetect @ 0x3] silence_end: 5 | silence_duration: 5.01",
  ].join("\n");
  assert.deepEqual(readDetectors(log, 24, true), [
    { label: "黑屏", ok: false, note: "第 0.0–1.5 秒是黑的" },
    { label: "画面卡住", ok: false, note: "第 4.2–7.3 秒、第 20.0–24.0 秒画面一动不动" },
    { label: "声音", ok: false, note: "第 0.0–5.0 秒没有声音" },
  ]);
  assert.deepEqual(readDetectors("", 10, false, false).map((c) => [c.ok, c.note]), [[true, "没有超过半秒的黑屏"], [true, "这条片子全是静态图加缓慢的推拉，没查"], [true, "这条片子本来就没有声音，没查"]]);
  assert.equal(readDetectors("silence_start: 0\n", 10, true)[2]!.note, "从头到尾没有声音");
});

test("看抽帧：按 n 对上第几张，说不清的算看不出来，越界的不要；没给列表就是没按要求答", async () => {
  const { frameLookMessage, readFrameLooks } = await import("../src/index");
  const text = frameLookMessage([{ at: 0.6, expect: "雪地里的帐篷" }, { at: 3, expect: " " }]);
  assert.match(text, /附了 2 张图/);
  assert.match(text, /1\. 第 0\.6 秒。按镜头表，这里应该是：雪地里的帐篷/);
  assert.match(text, /2\. 第 3 秒。按镜头表，这里应该是：（没有对应的镜头说明，只看有没有毛病）/);
  // 写了 n 的按 n；没写 n 的按排第几，但不盖掉写了 n 的；n 不是整数的当没写；越界的不要。
  assert.deepEqual(readFrameLooks({ frames: [{ n: 2, ok: false, note: "  手变形了  " }, { ok: true }, { n: 0, ok: false }, { n: 1.5, ok: "是" }] }, 4), [
    { ok: null, note: "模型没说这一张。" },
    { ok: false, note: "手变形了" },
    { ok: null, note: "模型没说这一张。" },
    { ok: null, note: "模型没说原因。" },
  ]);
  assert.deepEqual(readFrameLooks({ frames: [{ ok: true }, { ok: false, note: "黑的" }] }, 2), [
    { ok: true, note: "没看出问题。" },
    { ok: false, note: "黑的" },
  ]);
  assert.deepEqual(readFrameLooks({ frames: [] }, 1), [{ ok: null, note: "模型没说这一张。" }]);
  assert.throws(() => readFrameLooks({ verdict: "ok" }, 2), /没有按要求回答/);
});
