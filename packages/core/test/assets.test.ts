import assert from "node:assert/strict";
import { test } from "node:test";
import { assetBrief, folderTree, inFolder, lookOf, readFolder, readGlb, readLooks, readSteps, speakerOf, type Asset } from "../src/index";

const hero: Asset = {
  id: "a1",
  code: "A-0001",
  projectId: null,
  kind: "character",
  name: "阿岳",
  description: "short black hair, red scarf",
  tags: [],
  images: ["/media/hero.png"],
  rating: 0,
  looks: [
    { id: "lk1", name: "冬装", image: "/media/winter.png", note: "thick grey down jacket" },
    { id: "lk2", name: "校服", image: "/media/school.png", note: "" },
  ],
  createdAt: "2026-01-01T00:00:00.000Z",
};
const cup: Asset = { ...hero, id: "a2", code: "A-0002", kind: "prop", name: "杯子", description: "white mug", looks: undefined };

test("造型：选了哪套就在设定后面说明这次穿什么，没选的照旧；不存在的造型丢掉", () => {
  assert.equal(lookOf(hero, { a1: "lk1" })?.name, "冬装");
  assert.equal(lookOf(hero, { a1: "nope" }), undefined);
  assert.equal(lookOf(hero, undefined), undefined);
  const brief = assetBrief([hero, cup], { a1: "lk1" });
  assert.match(brief, /「阿岳」\(A-0001\): short black hair, red scarf; this time wearing the "冬装" outfit: thick grey down jacket/);
  assert.match(brief, /「杯子」\(A-0002\): white mug$/m);
  assert.doesNotMatch(assetBrief([hero]), /wearing/);
  assert.match(assetBrief([hero], { a1: "lk2" }), /wearing the "校服" outfit$/);
  // 读请求里的 looks：只认引用的资产里真有的造型。
  assert.deepEqual(readLooks({ a1: "lk2", a2: "lk1", a9: "lk1", x: 3 }, [hero, cup]), { a1: "lk2" });
  assert.equal(readLooks({ a1: "nope" }, [hero]), undefined);
  assert.equal(readLooks("lk1", [hero]), undefined);
});

test("文件夹：用 / 分层，整理空白和空层，最多 4 层；树按层排，子文件夹跟在上一层后面", () => {
  assert.equal(readFolder(" 角色 / 主角/ "), "角色/主角");
  assert.equal(readFolder("场景\\室内"), "场景/室内");
  assert.equal(readFolder("  /  "), undefined);
  assert.equal(readFolder("一/二/三/四"), "一/二/三/四");
  assert.throws(() => readFolder("一/二/三/四/五"), /最多分 4 层/);
  assert.equal(readFolder("这是一个超过二十个字的文件夹名字会被截掉一部分的"), "这是一个超过二十个字的文件夹名字会被截掉");
  const tree = folderTree(["角色/主角", "道具", "角色 2", "角色/配角/群演"]);
  const paths = tree.map((t) => t.path);
  // “角色”这一层自己也列出来，它的子文件夹紧跟在后面，“角色 2”排在整个“角色”下面之后（按拼音：道 < 角，配 < 主）。
  assert.deepEqual(paths, ["道具", "角色", "角色/配角", "角色/配角/群演", "角色/主角", "角色 2"]);
  assert.deepEqual(tree.find((t) => t.path === "角色/配角/群演"), { path: "角色/配角/群演", name: "群演", depth: 2 });
  assert.equal(new Set(paths).size, paths.length);
  assert.ok(inFolder({ folder: "角色/主角" }, "角色"));
  assert.ok(inFolder({ folder: "角色" }, "角色"));
  assert.ok(!inFolder({ folder: "角色 2" }, "角色"));
  assert.ok(!inFolder({ folder: "角色2/甲" }, "角色"));
  assert.ok(!inFolder({}, "角色"));
});

test("流程后面接的步骤：最多 4 步，视频只能放最后，动作要存在，工具只认三种", () => {
  const steps = readSteps(
    [
      { kind: "action", actionId: "act1" },
      { kind: "tool", tool: "upscale", prompt: "  " },
      { kind: "video", seconds: 99, prompt: " 慢慢推近 " },
    ],
    ["act1"],
  );
  assert.deepEqual(steps, [{ kind: "action", actionId: "act1" }, { kind: "tool", tool: "upscale" }, { kind: "video", seconds: 20, prompt: "慢慢推近" }]);
  assert.deepEqual(readSteps([], []), []);
  assert.throws(() => readSteps([{ kind: "action", actionId: "gone" }], ["act1"]), /动作不在了/);
  assert.throws(() => readSteps([{ kind: "tool", tool: "inpaint" }], []), /只能是/);
  assert.throws(() => readSteps([{ kind: "video" }, { kind: "tool", tool: "cutout" }], []), /只能放在最后/);
  assert.throws(() => readSteps(Array.from({ length: 5 }, () => ({ kind: "tool", tool: "vary" })), []), /最多接 4 步/);
  assert.throws(() => readSteps([{ kind: "shell" }], []), /不认识/);
  assert.throws(() => readSteps("upscale", []), /列表/);
  assert.deepEqual(readSteps([{ kind: "video", seconds: 1 }], []), [{ kind: "video", seconds: 2 }]);
  assert.deepEqual(readSteps([{ kind: "video" }], []), [{ kind: "video", seconds: 5 }]);
});

test("台词是谁说的：“名字：”开头，长名字优先，认不出来的是旁白", () => {
  const names = ["阿岳", "小满", "阿岳妈妈"];
  assert.deepEqual(speakerOf("阿岳：走吧", names), { name: "阿岳", words: "走吧" });
  assert.deepEqual(speakerOf("  小满: 等等我！ ", names), { name: "小满", words: "等等我！" });
  assert.deepEqual(speakerOf("阿岳妈妈：回来吃饭", names), { name: "阿岳妈妈", words: "回来吃饭" });
  assert.equal(speakerOf("旁白：那年冬天很冷", names), null);
  assert.equal(speakerOf("阿岳走了过去", names), null);
  assert.equal(speakerOf("阿岳：", names), null);
  assert.deepEqual(speakerOf("A.B：hi", ["A.B"]), { name: "A.B", words: "hi" });
  assert.equal(speakerOf("AxB：hi", ["A.B"]), null);
});

/** 拼一个最小的 .glb：12 字节文件头 + 一块 JSON。 */
function glb(json: object, { version = 2, magic = 0x46546c67, lie = 0 } = {}): Uint8Array {
  let text = JSON.stringify(json);
  while (text.length % 4) text += " ";
  const body = new TextEncoder().encode(text);
  const out = new Uint8Array(20 + body.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, magic, true);
  view.setUint32(4, version, true);
  view.setUint32(8, out.length + lie, true);
  view.setUint32(12, body.length, true);
  view.setUint32(16, 0x4e4f534a, true);
  out.set(body, 20);
  return out;
}

test(".glb：认文件头、版本、总长和第一块 JSON；别的都不认", () => {
  const good = glb({ asset: { version: "2.0" } });
  assert.deepEqual(readGlb(good), { length: good.length });
  assert.equal(readGlb(glb({ asset: { version: "1.0" } }, { version: 1 })), null);
  assert.equal(readGlb(glb({}, { magic: 0x12345678 })), null);
  assert.equal(readGlb(glb({}, { lie: 8 })), null);
  assert.equal(readGlb(good.slice(0, good.length - 4)), null);
  assert.equal(readGlb(new TextEncoder().encode('{"asset":{"version":"2.0"}}')), null);
  assert.equal(readGlb(new Uint8Array(4)), null);
});
