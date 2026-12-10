import assert from "node:assert/strict";
import { test } from "node:test";
import { insertMention, mentionAt, mentionChoices, CanvasError, copyNodes, exportCanvas, importOps, pasteOps, IMAGE_TOOLS, applyOps, composeNode, describeCanvas, describeOps, emptyCanvas, freeSpot, imageTool, imageToolBlocked, imageToolPrompt, normalizeOps, storyboardMembers, type CanvasDoc } from "../src/index";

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

test("提示词里 @ 上游：文本在原地展开，图片换成图几，没被点名的文本照旧接在后面", () => {
  const doc = run(blank(), [
    { type: "add_node", nodeType: "text", id: "who", title: "角色", text: "穿红围巾的阿岳" },
    { type: "add_node", nodeType: "text", id: "who2", title: "角色设定", text: "三十岁，登山向导" },
    { type: "add_node", nodeType: "text", id: "mood", title: "氛围", text: "清晨逆光" },
    { type: "add_node", nodeType: "image", id: "face", title: "人脸", src: "/media/face.png" },
    { type: "add_node", nodeType: "image", id: "place", title: "场景", src: "/media/place.png" },
    { type: "add_node", nodeType: "image", id: "out", prompt: "把@人脸 的人放进@场景，他是@角色设定。@没连的 不动" },
    ...["who", "who2", "mood", "face", "place"].map((from) => ({ type: "connect", from, to: "out" })),
  ]);
  const composed = composeNode(doc, doc.nodes.find((n) => n.id === "out")!);
  assert.equal(composed.prompt, "把图 1 的人放进图 2，他是三十岁，登山向导。@没连的 不动\n\n穿红围巾的阿岳\n\n清晨逆光");
  assert.deepEqual(composed.images.map((n) => n.id), ["face", "place"]);
});

test("复制粘贴：换新编号，连线跟着走，不带分组；导出再导入能重建分组", () => {
  let doc = run(blank(), [
    { type: "add_node", nodeType: "text", id: "t", text: "雪山", x: 100, y: 100 },
    { type: "add_node", nodeType: "image", id: "i", prompt: "电影感", x: 500, y: 140 },
    { type: "add_node", nodeType: "video", id: "n", prompt: "镜头推近", x: 900, y: 100 },
    { type: "connect", from: "t", to: "i" },
    { type: "connect", from: "i", to: "n" },
    { type: "group", id: "g", ids: ["t", "i"], title: "第一场", storyboard: true },
  ]);
  const clip = copyNodes(doc, ["t", "i", "g"]);
  assert.deepEqual([clip.nodes.map((n) => [n.id, n.groupId]), clip.edges.length], [[["t", undefined], ["i", undefined]], 1], "只带选中的节点和它们之间那一条线");
  doc = run(doc, pasteOps(clip, { x: 2000, y: 50 }, makeId));
  const pasted = doc.nodes.filter((n) => n.x >= 2000);
  assert.deepEqual(pasted.map((n) => [n.type, n.x, n.y, n.text ?? n.prompt]), [["text", 2000, 50, "雪山"], ["image", 2400, 90, "电影感"]]);
  assert.ok(pasted.every((n) => !["t", "i"].includes(n.id)));
  assert.ok(doc.edges.some((e) => e.from === pasted[0]!.id && e.to === pasted[1]!.id));
  assert.throws(() => pasteOps({ nodes: [] }, { x: 0, y: 0 }, makeId), /没有可以粘贴的节点/);

  const file = JSON.parse(JSON.stringify(exportCanvas({ ...doc, background: "grid" }, (n) => (n.id === "i" ? "/media/result.png" : undefined))));
  assert.equal(file.nodes.find((n: any) => n.id === "i").src, "/media/result.png");
  const back = importOps(file, makeId);
  assert.deepEqual([back.title, back.background], ["测试", "grid"]);
  const rebuilt = run(blank(), back.ops);
  assert.equal(rebuilt.nodes.filter((n) => n.type !== "group").length, doc.nodes.filter((n) => n.type !== "group").length);
  assert.equal(rebuilt.edges.length, doc.edges.length);
  const group = rebuilt.nodes.find((n) => n.type === "group")!;
  assert.deepEqual([group.title, group.storyboard, rebuilt.nodes.filter((n) => n.groupId === group.id).length], ["第一场", true, 2]);
  assert.throws(() => importOps({ hello: 1 }, makeId), /不是本程序导出的画布文件/);
});

test("镜头卡和模型卡：镜头卡把自己的内容和连到它上面的参考图、文本、模型卡一起交给下游", () => {
  const doc = run(blank(), [
    { type: "add_node", nodeType: "image", id: "ref", title: "阿岳", src: "/media/a.png" },
    { type: "add_node", nodeType: "text", id: "style", title: "画风", text: "胶片颗粒" },
    { type: "add_node", nodeType: "model", id: "m", modelId: "p:img" },
    { type: "add_node", nodeType: "shot", id: "card", title: "镜头 01", text: "阿岳回头招手", shotSize: "中景", camera: "handheld", line: "走吧", seconds: 6 },
    { type: "add_node", nodeType: "image", id: "frame", prompt: "逆光" },
    { type: "add_node", nodeType: "video", id: "clip" },
    { type: "add_node", nodeType: "audio", id: "voice", audioKind: "speech" },
    { type: "connect", from: "ref", to: "card" },
    { type: "connect", from: "style", to: "card" },
    { type: "connect", from: "m", to: "card" },
    { type: "connect", from: "card", to: "frame" },
    { type: "connect", from: "card", to: "clip" },
    { type: "connect", from: "frame", to: "clip" },
    { type: "connect", from: "card", to: "voice" },
  ]);
  const node = (id: string) => doc.nodes.find((n) => n.id === id)!;
  const frame = composeNode(doc, node("frame"));
  assert.match(frame.prompt, /^逆光\n\n[\s\S]*阿岳回头招手[\s\S]*medium shot[\s\S]*\n\n胶片颗粒$/);
  assert.deepEqual([frame.images.map((n) => n.id), frame.frames, frame.modelId, frame.shot?.id], [["ref"], [], "p:img", "card"]);
  const clip = composeNode(doc, node("clip"));
  assert.deepEqual([clip.images.map((n) => n.id), clip.frames.map((n) => n.id), clip.shot?.seconds, clip.shot?.camera], [["frame", "ref"], ["frame"], 6, "handheld"]);
  assert.doesNotMatch(clip.prompt, /medium shot/, "视频拿到的是画面本身，景别不拼进去");
  // 配音节点念的是台词；没有台词的镜头卡什么都不给。
  assert.equal(composeNode(doc, node("voice")).prompt, "走吧\n\n胶片颗粒");
  // 节点自己直接连的模型卡和镜头卡转过来的一样算；没选模型的卡不算。
  const direct = run(doc, [{ type: "add_node", nodeType: "model", id: "m2" }, { type: "connect", from: "m2", to: "voice" }]);
  assert.deepEqual(composeNode(direct, direct.nodes.find((n) => n.id === "voice")!).models, [{ modelId: "p:img", direct: false }]);
  const both = run(direct, [{ type: "update_node", id: "m2", modelId: "p:tts" }]);
  assert.deepEqual(composeNode(both, both.nodes.find((n) => n.id === "voice")!).models.map((m) => [m.modelId, m.direct]), [["p:tts", true], ["p:img", false]], "直接连的排前面");
  // 提示词里 @镜头卡 的标题：换到那个位置。
  const at = run(doc, [{ type: "update_node", id: "frame", prompt: "先是 @镜头 01 然后逆光" }]);
  assert.match(composeNode(at, at.nodes.find((n) => n.id === "frame")!).prompt, /^先是 [\s\S]*阿岳回头招手[\s\S]* 然后逆光\n\n胶片颗粒$/);

  assert.throws(() => run(doc, [{ type: "connect", from: "frame", to: "m" }]), /接不了上游/);
  assert.throws(() => run(doc, [{ type: "connect", from: "ref", to: "voice" }]), /接不了图片/);
  assert.throws(() => run(doc, [{ type: "add_node", nodeType: "shot", id: "card2" }, { type: "connect", from: "card", to: "card2" }]), /另一张镜头卡/);
  assert.match(describeCanvas(doc, () => ""), /card \| 镜头 \| 「镜头 01」[\s\S]*画面：阿岳回头招手[\s\S]*中景，6 秒，台词：走吧/);
});

test("提示词里打 @：认出正在写的那个 @，列出能点名的上游，选了以后换成完整的标题", () => {
  assert.deepEqual(mentionAt("把 @阿", 4), { start: 2, query: "阿" });
  assert.deepEqual(mentionAt("@", 1), { start: 0, query: "" });
  assert.equal(mentionAt("写信给 a@b.com", 12), null, "邮箱里的 @ 不算");
  assert.equal(mentionAt("@阿岳 走了", 6), null, "@ 后面已经有空格了");
  assert.equal(mentionAt("没有", 2), null);
  assert.deepEqual(insertMention("把 @阿 放进去", 2, 4, "阿岳"), { text: "把 @阿岳 放进去", caret: 6 });
  assert.deepEqual(insertMention("@", 0, 1, "雪山"), { text: "@雪山 ", caret: 4 });

  const doc = run(blank(), [
    { type: "add_node", nodeType: "image", id: "ref", title: "阿岳", src: "/media/a.png" },
    { type: "add_node", nodeType: "image", id: "snow", title: "雪山", src: "/media/s.png" },
    { type: "add_node", nodeType: "text", id: "empty", title: "空文本", text: " " },
    { type: "add_node", nodeType: "text", id: "style", title: "画风", text: "胶片" },
    { type: "add_node", nodeType: "note", id: "note", title: "备忘", text: "别忘了" },
    { type: "add_node", nodeType: "shot", id: "card", title: "镜头 01", text: "阿岳回头" },
    { type: "add_node", nodeType: "image", id: "frame" },
    { type: "connect", from: "ref", to: "card" },
    { type: "connect", from: "card", to: "frame" },
    { type: "connect", from: "snow", to: "frame" },
    { type: "connect", from: "empty", to: "frame" },
    { type: "connect", from: "style", to: "frame" },
  ]);
  assert.deepEqual(mentionChoices(doc, "frame").map((n) => n.id), ["card", "snow", "style", "ref"], "镜头卡转过来的参考图也能点名；空文本和备忘不行");
  assert.deepEqual(mentionChoices(doc, "frame", "雪").map((n) => n.id), ["snow"]);
  assert.deepEqual(mentionChoices(doc, "frame", "镜").map((n) => n.id), ["card"]);
});
