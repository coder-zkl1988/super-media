import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CHARACTER_VIEWS,
  SIZE_SPREAD,
  applyOps,
  assetBrief,
  assetUsage,
  emptyCanvas,
  imageTool,
  imageToolPrompt,
  imageVersions,
  lightPhrase,
  normalizeOps,
  opsOutsideScope,
  pitchFilter,
  readParts,
  referenceHint,
  sizeSpreadOps,
  storyboardMembers,
  upstreamIds,
  type Asset,
  type CanvasDoc,
} from "../src/index";

let n = 0;
const id = () => `x${(n += 1)}`;
function build(raw: unknown[]): CanvasDoc {
  const doc = emptyCanvas("c1", "p1", "画布", "2026-12-10T00:00:00Z");
  return applyOps(doc, normalizeOps(doc, raw, id), "2026-12-10T00:00:01Z");
}

test("参考强度：存成 0.1 到 1 的一位小数；写成一句话的四档", () => {
  const doc = build([{ type: "add_node", nodeType: "image", id: "i1" }]);
  const set = (v: number) => applyOps(doc, normalizeOps(doc, [{ type: "update_node", id: "i1", strength: v }], id), "t").nodes[0]!.strength;
  assert.equal(set(1.7), 1);
  assert.equal(set(0.04), 0.1);
  assert.equal(set(0.55), 0.6);
  assert.match(referenceHint(0.9), /Follow the reference image closely/);
  assert.match(referenceHint(0.6), /guide for style/);
  assert.match(referenceHint(0.3), /loose inspiration/);
  assert.match(referenceHint(0.1), /Barely use/);
  assert.equal(referenceHint(undefined), "");
});

test("对节点说话：找全上游；计划里动到范围外的节点要挑出来，新加的不算", () => {
  const doc = build([
    { type: "add_node", nodeType: "text", id: "t1" },
    { type: "add_node", nodeType: "text", id: "t0" },
    { type: "add_node", nodeType: "image", id: "i0" },
    { type: "add_node", nodeType: "image", id: "i1" },
    { type: "add_node", nodeType: "image", id: "i2" },
    { type: "add_node", nodeType: "image", id: "other" },
    { type: "connect", from: "t0", to: "i0" },
    { type: "connect", from: "i0", to: "i1" },
    { type: "connect", from: "t1", to: "i1" },
    { type: "connect", from: "i1", to: "i2" },
  ]);
  assert.deepEqual(upstreamIds(doc, "i2").sort(), ["i0", "i1", "t0", "t1"]);
  assert.deepEqual(upstreamIds(doc, "t0"), []);
  const scope = ["i1", ...upstreamIds(doc, "i1")];
  const ops = (raw: unknown[]) => normalizeOps(doc, raw, id);
  assert.deepEqual(opsOutsideScope(ops([{ type: "update_node", id: "i1", prompt: "黄昏" }, { type: "update_node", id: "t1", text: "x" }]), scope), []);
  assert.deepEqual(opsOutsideScope(ops([{ type: "update_node", id: "other", prompt: "x" }, { type: "delete_nodes", ids: ["i2"] }]), scope).sort(), ["i2", "other"]);
  // 加新节点、连到范围里的节点可以；连到范围外的已有节点不行。
  assert.deepEqual(opsOutsideScope(ops([{ type: "add_node", nodeType: "image", id: "new" }, { type: "connect", from: "i1", to: "new" }]), scope), []);
  assert.deepEqual(opsOutsideScope(ops([{ type: "connect", from: "i1", to: "other" }]), scope), ["other"]);
  assert.deepEqual(opsOutsideScope(ops([{ type: "move_nodes", items: [{ id: "i2", dx: 10 }] }]), scope), ["i2"]);
});

test("尺寸延展：从一张图片节点出一个分镜组，每种尺寸一个，都连着原图，按序号排", () => {
  const doc = build([{ type: "add_node", nodeType: "image", id: "hero", x: 100, y: 100 }, { type: "add_node", nodeType: "text", id: "t" }]);
  const next = applyOps(doc, normalizeOps(doc, sizeSpreadOps(doc, "hero", id), id), "t");
  const group = next.nodes.find((x) => x.type === "group")!;
  assert.equal(group.title, "尺寸延展");
  assert.equal(group.storyboard, true);
  const members = storyboardMembers(next, group.id);
  assert.deepEqual(
    members.map((m) => [m.ratio, m.order, m.strength]),
    SIZE_SPREAD.map((s, i) => [s.ratio, i + 1, 0.9]),
  );
  for (const m of members) assert.ok(next.edges.some((e) => e.from === "hero" && e.to === m.id));
  const bottom = Math.max(...doc.nodes.map((x) => x.y + x.h));
  assert.ok(members.every((m) => m.y > bottom), "放在已有节点下面，不压着它们");
  assert.match(members[1]!.prompt!, /9:16/);
  assert.throws(() => sizeSpreadOps(doc, "t", id), /图片节点/);
});

test("拖动光源：位置写成一句话，打光的提示词带上它", () => {
  assert.equal(lightPhrase({ x: -0.9, y: -0.8 }), "the main light coming from the far left, high above");
  assert.equal(lightPhrase({ x: 0, y: 0 }), "the main light coming from straight in front, at eye level");
  assert.equal(lightPhrase({ x: 0.4, y: 0.3 }), "the main light coming from the front right, slightly below eye level");
  assert.equal(lightPhrase({ x: 5, y: 5 }), "the main light coming from the far right, low, from below", "超出范围的按边上算");
  const relight = imageTool("relight")!;
  const preset = relight.presets![0]!.id;
  assert.match(imageToolPrompt(relight, { preset, light: { x: -1, y: -1 } }), /Place the main light coming from the far left, high above; shadows fall on the opposite side\./);
  assert.doesNotMatch(imageToolPrompt(relight, { preset }), /Place the main light/);
});

test("图片版本：往上找到原图，往下列出拿它改出来的；只认改图任务记下的来源", () => {
  const t = (id: string, at: string, out: string, edit?: { tool: string; source: string }) => ({ id, status: "succeeded", createdAt: at, outputs: [{ url: out }], request: edit ? { edit } : {} });
  const tasks = [
    t("a", "2026-12-10T01:00:00Z", "/media/a.png"),
    t("b", "2026-12-10T02:00:00Z", "/media/b.png", { tool: "cutout", source: "/media/a.png" }),
    t("c", "2026-12-10T03:00:00Z", "/media/c.png", { tool: "relight", source: "/media/b.png" }),
    t("d", "2026-12-10T04:00:00Z", "/media/d.png", { tool: "upscale", source: "/media/c.png" }),
    t("e", "2026-12-10T05:00:00Z", "/media/e.png", { tool: "vary", source: "/media/x.png" }),
  ];
  const versions = imageVersions(tasks, "/media/c.png");
  assert.deepEqual(
    versions.map((v) => [v.url, v.current]),
    [
      ["/media/a.png", false],
      ["/media/b.png", false],
      ["/media/c.png", true],
      ["/media/d.png", false],
    ],
  );
  assert.equal(versions[0]!.label, "原图");
  assert.equal(versions[2]!.label, imageTool("relight")!.label);
  assert.match(versions[3]!.label, /之后改的/);
  assert.deepEqual(imageVersions(tasks, "/media/upload.png").map((v) => v.url), ["/media/upload.png"], "上传的图没有改过的版本");
});

test("角色分项设定：读法、接在设定后面发给模型；穿了指定造型时不写服装那一项", () => {
  assert.deepEqual(readParts({ face: "  方脸，左眉有浅疤 ", hair: "", outfit: "红色围巾" }), { face: "方脸，左眉有浅疤", outfit: "红色围巾" });
  assert.deepEqual(readParts({ hair: "寸头" }, { face: "方脸" }), { face: "方脸", hair: "寸头" });
  assert.equal(readParts({ face: "" }, { face: "方脸" }), undefined);
  assert.throws(() => readParts("方脸"), /格式不对/);
  const hero: Asset = { id: "a1", code: "A-0001", projectId: null, kind: "character", name: "阿岳", description: "三十出头的登山者", tags: [], images: [], rating: 0, createdAt: "", parts: { face: "左眉有浅疤", outfit: "深灰冲锋衣" }, looks: [{ id: "l1", name: "羽绒服", image: "/media/l.png", note: "营地羽绒服" }] };
  assert.equal(assetBrief([hero]), "角色「阿岳」(A-0001): 三十出头的登山者; face: 左眉有浅疤; outfit: 深灰冲锋衣");
  assert.equal(assetBrief([hero], { a1: "l1" }), '角色「阿岳」(A-0001): 三十出头的登山者; face: 左眉有浅疤; this time wearing the "羽绒服" outfit: 营地羽绒服');
  assert.equal(assetBrief([{ ...hero, description: "" , looks: undefined, parts: { hair: "寸头" } }]), "角色「阿岳」(A-0001): hair: 寸头");
  assert.deepEqual(
    CHARACTER_VIEWS.map((v) => v.id),
    ["front", "three-quarter", "side", "back", "full"],
  );
});

test("资产用在几个项目：它自己的项目、引用它的生成、剧本里关联它的", () => {
  const data = {
    tasks: [
      { projectId: "p2", request: { assetIds: ["a1"] } },
      { projectId: "p3", request: { assetIds: ["a9"] } },
      { request: { assetIds: ["a1"] } },
    ],
    scripts: [{ projectId: "p4", objects: [{ assetId: "a1" }] }, { projectId: "p5", objects: [{}] }],
  };
  assert.deepEqual(assetUsage("a1", data, "p1").sort(), ["p1", "p2", "p4"]);
  assert.deepEqual(assetUsage("a1", data, null).sort(), ["p2", "p4"]);
  assert.deepEqual(assetUsage("zz", data, null), []);
});

test("调音高的滤镜：先改采样率，再把快慢拉回来；超出一级的拆成几级", () => {
  assert.equal(pitchFilter(12, 44100), "asetrate=88200,aresample=44100,atempo=0.500000");
  assert.equal(pitchFilter(-12, 44100), "asetrate=22050,aresample=44100,atempo=2.000000");
  assert.equal(pitchFilter(2, 44100), "asetrate=49501,aresample=44100,atempo=0.890899");
  assert.equal(pitchFilter(40, 44100), pitchFilter(12, 44100), "最多 12 个半音");
});
