import assert from "node:assert/strict";
import { test } from "node:test";
import { CanvasError, IMAGE_TOOLS, applyOps, composeNode, describeCanvas, describeOps, emptyCanvas, freeSpot, imageTool, imageToolBlocked, imageToolPrompt, normalizeOps, storyboardMembers, type CanvasDoc } from "../src/index";

const NOW = "2026-01-01T00:00:00.000Z";
let seq = 0;
const makeId = () => `n${(seq += 1)}`;
const run = (doc: CanvasDoc, ops: unknown[]) => applyOps(doc, normalizeOps(doc, ops, makeId), NOW);
const blank = () => emptyCanvas("c1", "p1", "测试", NOW);

test("加节点、连线：修订号加一，新节点不压在旧节点上", () => {
  let doc = run(blank(), [{ type: "add_node", nodeType: "text", id: "t1", text: "雪山顶的柴犬" }]);
  assert.equal(doc.revision, 1);
  doc = run(doc, [
    { type: "add_node", nodeType: "image", id: "i1", prompt: "电影感", ratio: "16:9", count: 2 },
    { type: "connect", from: "t1", to: "i1" },
  ]);
  assert.equal(doc.revision, 2);
  const [t1, i1] = doc.nodes;
  assert.ok(i1!.x >= t1!.x + t1!.w, "第二个节点排在第一个右边");
  assert.equal(doc.edges.length, 1);
  assert.equal(composeNode(doc, i1!).prompt, "电影感\n\n雪山顶的柴犬");
});

test("一批操作里有一个不合法，整批都不生效", () => {
  const doc = run(blank(), [{ type: "add_node", nodeType: "text", id: "t1", text: "a" }]);
  assert.throws(() => run(doc, [{ type: "add_node", nodeType: "image", id: "i1" }, { type: "connect", from: "t1", to: "不存在" }]), CanvasError);
  assert.equal(doc.nodes.length, 1);
  assert.equal(doc.revision, 1);
});

test("连线的规则：不能绕圈，备忘不能当上游，文本不能接上游", () => {
  const doc = run(blank(), [
    { type: "add_node", nodeType: "image", id: "a", prompt: "a" },
    { type: "add_node", nodeType: "image", id: "b", prompt: "b" },
    { type: "add_node", nodeType: "note", id: "n", text: "备忘" },
    { type: "add_node", nodeType: "text", id: "t", text: "t" },
    { type: "connect", from: "a", to: "b" },
  ]);
  assert.throws(() => run(doc, [{ type: "connect", from: "b", to: "a" }]), /绕成一个圈/);
  assert.throws(() => run(doc, [{ type: "connect", from: "n", to: "a" }]), /不能当上游/);
  assert.throws(() => run(doc, [{ type: "connect", from: "a", to: "t" }]), /接不了上游/);
  assert.throws(() => run(doc, [{ type: "connect", from: "a", to: "a" }]), /连到自己/);
  // 重复连同一对节点不报错，也不多出一条线。
  assert.equal(run(doc, [{ type: "connect", from: "a", to: "b" }]).edges.length, 1);
});

test("分组跟着成员走：拖分组成员一起动，删分组成员留下，删节点连线跟着没", () => {
  let doc = run(blank(), [
    { type: "add_node", nodeType: "image", id: "a", x: 100, y: 100, prompt: "a" },
    { type: "add_node", nodeType: "image", id: "b", x: 500, y: 100, prompt: "b" },
    { type: "add_node", nodeType: "text", id: "t", x: 0, y: 600, text: "t" },
    { type: "connect", from: "t", to: "a" },
    { type: "group", id: "g", ids: ["a", "b"], title: "尺寸延展", storyboard: true },
  ]);
  const g = doc.nodes.find((n) => n.id === "g")!;
  assert.ok(g.x < 100 && g.y < 100 && g.x + g.w > 500 + 280, "分组包住了两个成员");
  assert.deepEqual(storyboardMembers(doc, "g").map((n) => [n.id, n.order]), [["a", 1], ["b", 2]]);

  doc = run(doc, [{ type: "move_nodes", items: [{ id: "g", dx: 50, dy: 10 }] }]);
  assert.equal(doc.nodes.find((n) => n.id === "a")!.x, 150);
  assert.equal(doc.nodes.find((n) => n.id === "b")!.y, 110);

  assert.throws(() => run(doc, [{ type: "group", ids: ["g", "t"], title: "套娃" }]), /不能再放分组/);

  doc = run(doc, [{ type: "delete_nodes", ids: ["g", "t"] }]);
  assert.deepEqual(doc.nodes.map((n) => [n.id, n.groupId]), [["a", undefined], ["b", undefined]]);
  assert.equal(doc.edges.length, 0);
});

test("看不懂的操作直接报错并指出是第几个", () => {
  assert.throws(() => normalizeOps(blank(), [{ type: "add_node", nodeType: "text" }, { type: "paint" }], makeId), /第 2 个操作不对/);
  assert.throws(() => normalizeOps(blank(), [{ type: "add_node", nodeType: "3d" }], makeId), /节点类型/);
  assert.throws(() => normalizeOps(blank(), "不是列表", makeId), /列表/);
});

test("给助手的概览和给用户的计划都是人话", () => {
  const doc = run(blank(), [{ type: "add_node", nodeType: "text", id: "t1", title: "提示词", text: "雪山顶的柴犬" }]);
  const overview = describeCanvas(doc, () => "还没生成", ["t1"]);
  assert.match(overview, /t1 \| 文本 \| 「提示词」/);
  assert.match(overview, /用户正选中它/);
  const ops = normalizeOps(doc, [{ type: "add_node", nodeType: "image", id: "i1", title: "主图", prompt: "电影感" }, { type: "connect", from: "t1", to: "i1" }], makeId);
  assert.deepEqual(describeOps(doc, ops), ["新建图片节点“主图”：电影感", "把“提示词”连到“主图”"]);
  // 整理过的操作再整理一遍，结果不变（计划存下来、用户同意后原样执行靠这个）。
  assert.deepEqual(normalizeOps(doc, ops, makeId), ops);
});

test("图片工具：每个工具都写明靠什么实现，提示词缺必填项时说清楚", () => {
  for (const tool of IMAGE_TOOLS) {
    if (tool.how === "model") assert.match(imageToolBlocked(tool, [])!, /专门的模型/, `${tool.label} 要说明缺什么`);
    if (tool.how === "local") continue;
    const params = { prompt: tool.needsPrompt ? "把背景换成黄昏" : "", preset: tool.presets?.[0]?.id };
    assert.ok(imageToolPrompt(tool, params).length > 20, `${tool.label} 能写出提示词`);
  }
  assert.throws(() => imageToolPrompt(imageTool("inpaint")!, {}), /需要写一句/);
  assert.throws(() => imageToolPrompt(imageTool("relight")!, {}), /先选一个预设/);
  assert.match(imageToolPrompt(imageTool("relight")!, { preset: "backlight", strength: 80, tone: "warm" }), /backlight.*strong.*Warm/s);
  assert.throws(() => imageToolPrompt(imageTool("crop")!, {}), /不是靠模型做的/);
});

test("找空位：被占了就往下挪，不压着别的节点", () => {
  const doc = run(blank(), [{ type: "add_node", nodeType: "image", id: "a", x: 400, y: 100 }]);
  assert.deepEqual(freeSpot(doc, 0, 100, 280, 340), { x: 0, y: 100 });
  const spot = freeSpot(doc, 400, 100, 280, 340);
  assert.equal(spot.x, 400);
  assert.ok(spot.y >= 100 + 340, "挪到了原来那个节点的下面");
});
