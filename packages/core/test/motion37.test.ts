import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_BRAND, MOTION_BLOCKS, MOTION_GROUPS, TEXT_STYLES, diffRows, drawMotion, layerKey, motionMarkup, readMotionMarkup, readMotionParams, type Pen } from "../src/index";

/** 一支只记账的笔。 */
function recorder(): Pen & { log: string[] } {
  const log: string[] = [];
  const pen = { log, fillStyle: "", strokeStyle: "", lineWidth: 1, font: "", textAlign: "", textBaseline: "", globalAlpha: 1 } as Pen & { log: string[] };
  for (const name of ["save", "restore", "beginPath", "rect", "arc", "clip", "fill", "stroke", "fillRect", "fillText", "moveTo", "lineTo", "closePath", "translate", "rotate", "scale"] as const) {
    (pen as unknown as Record<string, unknown>)[name] = (...args: unknown[]) => void log.push(`${name}(${args.map((a) => (typeof a === "number" ? Math.round(a * 100) / 100 : a)).join(",")}) a=${Math.round(pen.globalAlpha * 100) / 100} ${name.startsWith("fill") ? String(pen.fillStyle) : ""}`);
  }
  pen.measureText = (text: string) => ({ width: [...text].length * 20 });
  return pen;
}
const draw = (block: string, input: Record<string, unknown>, t: number, seconds?: number) => {
  const pen = recorder();
  const b = MOTION_BLOCKS.find((x) => x.id === block)!;
  drawMotion(pen, block, readMotionParams(block, input), DEFAULT_BRAND, 1920, 1080, t, seconds ?? b.seconds);
  return pen.log;
};
const texts = (log: string[]) => log.filter((l) => l.startsWith("fillText(")).map((l) => /^fillText\((.*?),-?[\d.]+,-?[\d.]+\)/.exec(l)?.[1] ?? "");

test("动效分类按设计稿来：每一类都有块，设计稿点名的五类都在", () => {
  for (const block of MOTION_BLOCKS) assert.ok((MOTION_GROUPS as readonly string[]).includes(block.group), `${block.label} 的分类不对`);
  for (const group of MOTION_GROUPS) assert.ok(MOTION_BLOCKS.some((b) => b.group === group), `“${group}”里一个块都没有`);
  for (const group of ["地图路线", "3D 与运镜", "叠层与贴纸", "界面演示", "动态字幕"]) assert.ok(MOTION_BLOCKS.some((b) => b.group === group));
  assert.equal(new Set(MOTION_BLOCKS.map((b) => b.id)).size, MOTION_BLOCKS.length);
});

test("字的入场风格：每种都画得出来、彼此不一样；剪纸会转、墨迹会多画几层影子", () => {
  const frames = new Map<string, string[]>();
  for (const [look] of TEXT_STYLES) {
    const a = draw("title", { style: look }, 0.6);
    assert.deepEqual(a, draw("title", { style: look }, 0.6), `${look} 两次画得不一样`);
    assert.ok(a.some((l) => l.startsWith("fillText")), `${look} 什么字都没画`);
    frames.set(look, a);
  }
  assert.equal(new Set([...frames.values()].map((f) => f.join("\n"))).size, TEXT_STYLES.length, "有两种风格画出来一模一样");
  assert.ok(frames.get("paper")!.some((l) => l.startsWith("rotate")));
  assert.ok(texts(frames.get("ink")!).length > texts(frames.get("rise")!).length + 6);
  // 逐字打出：中途只出来前几个字。
  const typing = texts(draw("title", { title: "和你一起看日出", style: "type" }, 0.5));
  assert.ok(typing.some((s) => s.length > 0 && s.length < 7 && "和你一起看日出".startsWith(s)), typing.join("|"));
  // 不认识的风格按默认的。
  assert.equal(readMotionParams("title", { style: "explode" }).style, "rise");
});

test("块里的图层：能藏、能晚出来、能单独换入场；只收这个块有的层", () => {
  const all = texts(draw("title", {}, 2));
  assert.ok(all.includes("零下十度也睡得暖"));
  const hidden = texts(draw("title", { [layerKey("subtitle", "hide")]: 1 }, 2));
  assert.ok(!hidden.includes("零下十度也睡得暖") && hidden.includes("冬天露营指南"));
  // 副标题晚 1.5 秒：第 2 秒时还没完全出来（透明度低），第 3.5 秒就出来了。
  const alphaOf = (log: string[], text: string) => Math.max(0, ...log.filter((l) => l.startsWith(`fillText(${text},`)).map((l) => Number(/a=([\d.]+)/.exec(l)![1])));
  assert.ok(alphaOf(draw("title", { [layerKey("subtitle", "delay")]: 1.5 }, 1.2), "零下十度也睡得暖") < 0.1);
  assert.ok(alphaOf(draw("title", { [layerKey("subtitle", "delay")]: 1.5 }, 3.5), "零下十度也睡得暖") > 0.1);
  const p = readMotionParams("title", { [layerKey("rule", "style")]: "ink", [layerKey("title", "style")]: "paper", [layerKey("nope", "hide")]: 1, [layerKey("title", "delay")]: 9, [layerKey("subtitle", "hide")]: "yes" });
  assert.deepEqual(Object.keys(p).filter((k) => k.startsWith("L.")).sort(), [layerKey("title", "delay"), layerKey("title", "style")].sort(), "下划线不是字，不能换入场；没有的层、不是 1 的藏都不收");
  assert.equal(p[layerKey("title", "delay")], 3);
  assert.ok(draw("title", { [layerKey("title", "style")]: "paper" }, 0.8).some((l) => l.startsWith("rotate")), "单独给主标题换成剪纸");
});

test("代码页签：写成一小段网页再读回来不走样；只认 data-field、data-layer，别的不管", () => {
  const params = readMotionParams("title", { title: "A < B & C", [layerKey("subtitle", "hide")]: 1, [layerKey("rule", "delay")]: 0.6 });
  const markup = motionMarkup("title", params, 4);
  assert.match(markup, /<p data-field="title">A &lt; B &amp; C<\/p>/);
  assert.match(markup, /<i data-layer="subtitle" hidden><\/i>/);
  assert.match(markup, /<i data-layer="rule" data-delay="0.6"><\/i>/);
  assert.deepEqual(readMotionMarkup("title", markup, {}, 1), { params, seconds: 4 });

  const edited = markup
    .replace("A &lt; B &amp; C", "和你一起看日出")
    .replace('data-duration="4"', 'data-duration="5.5"')
    .replace('<i data-layer="subtitle" hidden></i>', '<i data-layer="subtitle" data-style="metal"></i><script>alert(1)</script><img src=x onerror=alert(1)>');
  const back = readMotionMarkup("title", edited, params, 4);
  assert.equal(back.params.title, "和你一起看日出");
  assert.equal(back.seconds, 5.5);
  assert.equal(back.params[layerKey("subtitle", "hide")], undefined);
  assert.equal(back.params[layerKey("subtitle", "style")], "metal");
  assert.ok(!JSON.stringify(back).includes("alert"));
  // 多行字段用 pre，代码里的缩进和尖括号都留着。
  const code = readMotionParams("code", { code: "if a < b:\n    print('<x>')" });
  assert.equal(readMotionMarkup("code", motionMarkup("code", code, 6), {}, 6).params.code, "if a < b:\n    print('<x>')");
  assert.throws(() => readMotionMarkup("title", "<p>没有开头</p>", params, 4), /section/);
  assert.throws(() => readMotionMarkup("title", '<section data-block="code">', params, 4), /另一个块/);
});

test("代码动画：改动前后对比、高亮几行、滚动跟随", () => {
  const diff = "diff --git a/plan.py b/plan.py\n--- a/plan.py\n+++ b/plan.py\n@@ -1,3 +1,3 @@\n def turn_back(now):\n-    return now.hour >= 15\n+    return now.hour >= 14\n     # 下午两点掉头";
  assert.deepEqual(diffRows(diff).map((r) => r.kind), ["ctx", "del", "add", "ctx"]);
  const early = texts(draw("code", { mode: "diff", code: diff }, 1));
  assert.ok(early.some((s) => s.includes("15")) && !early.some((s) => s.includes(">= 14")), "一开始只看到改之前的");
  const late = texts(draw("code", { mode: "diff", code: diff }, 5.5));
  assert.ok(late.some((s) => s.includes("14")) && !late.some((s) => s.includes("15")) && late.includes("+"), "最后看到改之后的，删掉的收起来了");

  const lit = draw("code", { mode: "highlight", focus: "2" }, 3);
  assert.ok(lit.some((l) => l.startsWith("fillRect") && l.includes("rgba(255,197,61")), "高亮条");
  assert.ok(lit.some((l) => l.startsWith("fillText(def,") && l.includes("a=0.45")), "别的行变暗");

  const long = Array.from({ length: 30 }, (_, i) => `line_${i + 1} = ${i}`).join("\n");
  assert.equal(String(readMotionParams("code", { code: long }).code).split("\n").length, 14);
  assert.equal(String(readMotionParams("code", { code: long, mode: "scroll" }).code).split("\n").length, 30);
  const end = texts(draw("code", { code: long, mode: "scroll" }, 5.8));
  assert.ok(end.some((s) => s.startsWith("line_30")) && !end.some((s) => s.startsWith("line_1 ")), "滚到最后，第一行已经滚出去了");
  // 汉字比字母宽：窗口要按量出来的宽度开，后面的字接着前面量出来的宽度往后排，不能叠在一起。
  const wide = (code: string) => {
    const pen = recorder();
    pen.measureText = (text: string) => ({ width: [...text].reduce((n, ch) => n + ((ch.codePointAt(0) ?? 0) >= 0x2e80 ? 40 : 20), 0) });
    drawMotion(pen, "code", readMotionParams("code", { code, mode: "lines" }), DEFAULT_BRAND, 1920, 1080, 5.9, 6);
    return pen.log;
  };
  const box = (log: string[]) => Number(/^fillRect\([\d.]+,[\d.]+,([\d.]+)/.exec(log.find((l) => l.startsWith("fillRect") && l.includes("#15191b"))!)![1]);
  assert.ok(box(wide("x = 1  # 下午两点之前一定要掉头不管走到哪里")) > box(wide("x = 1  # xxxxxxxxxxxxxxxxxx")) + 200);
  const xs = wide('a = "中文中文"; b = 1').filter((l) => l.startsWith("fillText(")).map((l) => [/^fillText\((.*?),([\d.]+)/.exec(l)![1], Number(/^fillText\((.*?),([\d.]+)/.exec(l)![2])] as const);
  const str = xs.find(([t]) => t === '"中文中文"')!;
  const after = xs.find(([t]) => t === "; b = ")!;
  assert.equal(Math.round(after[1] - str[1]), 200, "引号两个加四个汉字，一共 200 宽");

  const light = draw("code", { theme: "light", chrome: "off" }, 3);
  assert.ok(light.some((l) => l.startsWith("fillRect") && l.includes("#fbfaf7")) && !texts(light).includes("pack.py"));
});

test("地图路线：写了经纬度就按方位摆、算直线距离；只写名字就自动排开", () => {
  const end = texts(draw("route", {}, 5.5));
  const km = Number(/约 (\d+) 公里/.exec(end.find((s) => s.includes("公里")) ?? "")?.[1]);
  assert.ok(km > 240 && km < 300, `成都到新都桥直线连起来应该两百多公里，算出来 ${km}`);
  assert.ok(["成都", "雅安", "康定", "新都桥"].every((n) => end.includes(n)));
  const names = texts(draw("route", { places: "家\n山脚\n山顶" }, 5.5));
  assert.ok(!names.some((s) => s.includes("公里")) && names.includes("山顶"));
  // 走到一半时，后面的地方名字还没出来。
  assert.ok(!texts(draw("route", {}, 1.2)).includes("新都桥"));
});

test("3D 运镜、圈注、贴纸、点击演示、跟读字幕、色块转场都能动起来", () => {
  for (const move of ["push", "truck", "orbit"]) assert.notDeepEqual(draw("depth", { move }, 1), draw("depth", { move }, 3), move);
  // 推进：最后停在最后一个词跟前，它最大。
  const last = draw("depth", {}, 4.5).filter((l) => l.startsWith("fillText(和你"));
  assert.ok(last.length > 0);
  assert.ok(draw("callout", {}, 2).some((l) => l.startsWith("arc(")) && texts(draw("callout", {}, 2)).includes("日出从这里出来"));
  assert.ok(draw("callout", { shape: "box" }, 2).filter((l) => l.startsWith("lineTo")).length >= 4);
  assert.ok(draw("sticker", {}, 1).some((l) => l.startsWith("rotate")) && texts(draw("sticker", { shape: "tag" }, 1)).includes("必去"));
  // 点击演示：第 2 秒正在往搜索框里打字，最后一步点中“确认下单”。
  const clicks = (t: number) => draw("ui-clicks", {}, t);
  assert.ok(texts(clicks(1.6)).some((s) => s === "雪" || s === "雪山"));
  assert.ok(clicks(6.4).some((l) => l.startsWith("fillRect") && l.includes(DEFAULT_BRAND.primary)));
  assert.ok(texts(clicks(6.4)).includes("4. 点 确认下单"));
  // 跟读字幕：第二句时屏幕上是第二句。
  assert.ok(texts(draw("captions", {}, 2.6)).some((s) => s.startsWith("山脊")));
  // 色块转场：正中间盖满。
  assert.ok(draw("wipe", {}, 0.6).some((l) => l === `fillRect(0,0,1920,1080) a=1 ${DEFAULT_BRAND.primary}`));
});

test("勾股定理：标出三边、拼出方块、最后写出 9 + 16 = 25", () => {
  const end = texts(draw("geometry", {}, 7.5));
  assert.ok(["a = 3", "b = 4", "c = 5", "9", "16", "25", "9 + 16 = 25"].every((s) => end.includes(s)), end.join("|"));
  assert.ok(!texts(draw("geometry", {}, 1)).includes("c = 5"), "一开始还没标边");
  assert.ok(texts(draw("geometry", { a: 5, b: 12 }, 7.5)).includes("c = 13"));
});

test("手绘小剧场：道具按顺序轮着用；线条每秒抖 8 次，同一刻画出来一样", () => {
  assert.equal(readMotionParams("theater", { props: "lever,nope,lever,crank" }).props, "lever,crank");
  assert.equal(readMotionParams("theater", { props: 3 }).props, "slot,gauge,lever");
  // 第一步做完、停着的那一会儿（2.65 到 3.0 秒），画面只差线条的抖动。
  const a = draw("theater", {}, 2.7);
  assert.deepEqual(a, draw("theater", {}, 2.7));
  assert.deepEqual(a, draw("theater", {}, 2.74), "同一个八分之一秒里不抖");
  assert.notDeepEqual(a.filter((l) => l.startsWith("lineTo")), draw("theater", {}, 2.8).filter((l) => l.startsWith("lineTo")), "过了八分之一秒线条要抖一下");
  assert.ok(texts(draw("theater", {}, 2.6)).some((s) => "先投进去一点时间".startsWith(s) && s.length > 0));
  assert.ok(a.some((l) => l.startsWith("fillRect(0,0,1920,1080)") && l.includes("#f6f1e7")));
  assert.ok(!draw("theater", { paper: "clear" }, 1).some((l) => l.includes("#f6f1e7")));
  // 走到第三步时拉杆已经拉过去了：拉杆顶上那个点在右边。
  const knob = (log: string[]) => log.filter((l) => l.startsWith("arc(") && l.includes(",20.3,")).map((l) => Number(/^arc\(([\d.]+)/.exec(l)![1]));
  const [before] = knob(draw("theater", {}, 1));
  const [after] = knob(draw("theater", {}, 8.4));
  assert.ok(after! > before!, `${before} → ${after}`);
});
