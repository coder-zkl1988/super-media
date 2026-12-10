import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { AddressInfo } from "node:net";
import type { Script } from "@super-media/core";
import { createApp } from "../src/app";
import { solidPng } from "../src/png";

/**
 * 第 31 阶段：分集、版本、撤销、让智能体写剧本和改句子、连贯性检查、过渡镜头、动效块镜头、合并资产。
 * 对话模型是假的：看问题里的关键词回固定的东西。
 */
const TEXT = ["清晨，雪山顶。云海在脚下翻涌。", "小满从雪坡后探出头，抖了抖耳朵上的雪。", "山脊上，阿岳回头招手，红色围巾被风吹起。", "小满奔向他。"].join("\n");
const asked: string[] = [];
let fake: Server;
let fakeUrl: string;

function answer(text: string): string {
  if (text.includes("写一份短片剧本") || text.includes("改编成一份短片剧本") || text.includes("照下面这条参考片")) return "```\n## 雪山之约\n清晨，**雪山顶**。小满等了一夜。\n阿岳：你等了一夜？\n```";
  if (text.includes("按这个要求改下面的剧本")) {
    return JSON.stringify({
      changes: [
        { from: "小满奔向他。", to: "小满奔向他，雪花飞溅，慢下来。", reason: "加点画面" },
        { from: "这句原文里没有。", to: "x", reason: "编的" },
      ],
    });
  }
  if (text.includes("像场记一样查连贯性")) return '{"findings":[{"from":1,"to":2,"problem":"光线从清晨突然变成了正午"},{"from":3,"to":3,"problem":"镜号不对"}]}';
  if (text.includes("保持一致的东西")) {
    return JSON.stringify({
      objects: [
        { kind: "character", name: "小满", excerpt: "小满从雪坡后探出头", look: "" },
        { kind: "scene", name: "雪山顶", excerpt: "清晨，雪山顶。", look: "" },
        { kind: "scene", name: "山脊", excerpt: "山脊上，阿岳回头招手", look: "" },
        { kind: "prop", name: "围巾", excerpt: "红色围巾被风吹起", look: "红色" },
      ],
    });
  }
  if (text.includes("划成场")) return '{"scenes":[{"title":"雪山顶 · 清晨","start":0,"end":1},{"title":"山脊 · 有风","start":2,"end":3}]}';
  return "收到";
}

before(async () => {
  fake = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const send = (payload: unknown) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(payload));
    };
    if (req.url === "/v1/models") return send({ data: [{ id: "chat-plain" }, { id: "image-pro" }] });
    if (req.url === "/v1/images/generations") return send({ data: [{ b64_json: Buffer.from(solidPng(64, 36, [9, 9, 9])).toString("base64") }] });
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const text = String(body.messages.at(-1).content);
    asked.push(text);
    send({ choices: [{ message: { content: answer(text) } }] });
  });
  await new Promise<void>((resolve) => fake.listen(0, "127.0.0.1", resolve));
  fakeUrl = `http://127.0.0.1:${(fake.address() as AddressInfo).port}/v1`;
});

after(() => fake.close());

async function boot(withChat = true) {
  const dataDir = mkdtempSync(join(tmpdir(), "super-media-scripting-"));
  const app = createApp({ dataDir, skillsDir: join(import.meta.dirname, "../../../skills"), pollMs: 10 });
  await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  const base = `http://localhost:${(app.server.address() as AddressInfo).port}`;
  const api = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(base + path, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, data: (await res.json()) as any };
  };
  const state = async () => (await api("GET", "/api/state")).data;
  const close = () => {
    app.tasks.dispose();
    app.server.close();
    app.server.closeAllConnections();
    rmSync(dataDir, { recursive: true, force: true });
  };
  if (withChat) {
    await api("POST", "/api/providers", { baseUrl: fakeUrl, apiKey: "k" });
    await api("PUT", "/api/settings", { rewritePrompts: false });
  }
  const projectId = (await state()).projects[0].id as string;
  const script = (await api("POST", "/api/scripts", { projectId, title: "日出", text: TEXT })).data as Script;
  const get = async (id = script.id) => ((await state()).scripts as Script[]).find((s) => s.id === id)!;
  const idle = async (id = script.id) => {
    for (let i = 0; i < 400; i += 1) {
      const now = await get(id);
      if (!now.working) return now;
      await new Promise((r) => setTimeout(r, 15));
    }
    throw new Error("模型一直没干完");
  };
  return { api, state, close, projectId, script, get, idle, dataDir };
}

test("分集：加一集按顺序编号，大纲和第几集能改", async () => {
  const t = await boot(false);
  try {
    const one = (await t.api("POST", "/api/scripts", { projectId: t.projectId, title: "", text: "", episode: true })).data;
    const two = (await t.api("POST", "/api/scripts", { projectId: t.projectId, title: "下山", text: "", episode: true })).data;
    assert.deepEqual([one.episode, one.title, two.episode, two.title], [1, "第 1 集", 2, "下山"]);
    assert.equal(t.script.episode, undefined, "不分集的照旧");
    let r = await t.api("PATCH", `/api/scripts/${one.id}`, { outline: "  小满在雪山顶等了一夜。 ", episode: 5 });
    assert.deepEqual([r.data.outline, r.data.episode], ["小满在雪山顶等了一夜。", 5]);
    r = await t.api("PATCH", `/api/scripts/${one.id}`, { episode: null, outline: "" });
    assert.deepEqual([r.data.episode, r.data.outline], [undefined, undefined]);
    r = await t.api("PATCH", `/api/scripts/${one.id}`, { episode: 0 });
    assert.equal(r.status, 400);
    assert.match(r.data.error, /1 到 999/);
    // 项目设了默认比例的，新剧本照它。
    await t.api("PATCH", `/api/projects/${t.projectId}`, { defaults: { ratio: "9:16" } });
    assert.equal((await t.api("POST", "/api/scripts", { projectId: t.projectId, title: "", text: "", episode: true })).data.ratio, "9:16");
  } finally {
    t.close();
  }
});

test("版本和撤销：存版本、恢复前自动存一版、拆场能撤销", async () => {
  const t = await boot(false);
  try {
    const id = t.script.id;
    await t.api("POST", `/api/scripts/${id}/scenes`, { op: "whole" });
    let r = await t.api("POST", `/api/scripts/${id}/versions`, { name: "整篇一场" });
    assert.equal(r.data.versions.length, 1);
    assert.equal(r.data.versions[0].name, "整篇一场");
    // 拆开以后能撤销，界面上看得到撤销的是哪一步。
    const sceneId = r.data.scenes[0].id;
    await t.api("POST", `/api/scripts/${id}/scenes`, { op: "split", sceneId, at: 2 });
    assert.equal((await t.get()).scenes.length, 2);
    assert.deepEqual((await t.state()).scriptUndo, [{ id, label: "拆开这一场" }]);
    r = await t.api("POST", `/api/scripts/${id}/undo`);
    assert.equal(r.data.scenes.length, 1);
    // 再往前一步是“整篇当一场”。
    assert.deepEqual((await t.state()).scriptUndo, [{ id, label: "整篇当一场" }]);
    r = await t.api("POST", `/api/scripts/${id}/undo`);
    assert.equal(r.data.scenes.length, 0);
    assert.deepEqual((await t.state()).scriptUndo, []);
    assert.match((await t.api("POST", `/api/scripts/${id}/undo`)).data.error, /没有能撤销的/);
    // 改了以后恢复到那一版：现在的先自动存一版。
    await t.api("POST", `/api/scripts/${id}/scenes`, { op: "whole" });
    await t.api("POST", `/api/scripts/${id}/scenes`, { op: "split", sceneId: (await t.get()).scenes[0]!.id, at: 2 });
    const version = (await t.get()).versions![0]!.id;
    r = await t.api("POST", `/api/scripts/${id}/versions/${version}/restore`);
    assert.equal(r.data.scenes.length, 1);
    assert.deepEqual(r.data.versions.map((v: any) => v.name), ["整篇一场", "恢复“整篇一场”之前自动存的"]);
    assert.equal(r.data.versions[1].scenes.length, 2);
    // 现在的样子已经存在某一版里了，恢复时不再多存。
    r = await t.api("POST", `/api/scripts/${id}/versions/${r.data.versions[1].id}/restore`);
    assert.equal(r.data.versions.length, 2);
    assert.equal(r.data.scenes.length, 2);
    r = await t.api("DELETE", `/api/scripts/${id}/versions/${version}`);
    assert.equal(r.data.versions.length, 1);
    assert.match((await t.api("POST", `/api/scripts/${id}/versions/nope/restore`)).data.error, /找不到这个版本/);
  } finally {
    t.close();
  }
});

test("让智能体写剧本：写好放进原文；原来有稿子的先存成一版，能撤销", async () => {
  const t = await boot();
  try {
    const id = t.script.id;
    assert.match((await t.api("POST", `/api/scripts/${id}/write`, { how: "adapt", brief: "太短" })).data.error, /至少 20 个字/);
    assert.match((await t.api("POST", `/api/scripts/${id}/write`, { how: "reference", brief: "" })).data.error, /拆好了的参考片/);
    assert.match((await t.api("POST", `/api/scripts/${id}/write`, { how: "poem", brief: "x" })).data.error, /写法只能是/);
    const empty = (await t.api("POST", "/api/scripts", { projectId: t.projectId, title: "", text: "", episode: true })).data;
    assert.match((await t.api("POST", `/api/scripts/${empty.id}/write`, { how: "original", brief: "" })).data.error, /大纲/);
    await t.api("PATCH", `/api/scripts/${empty.id}`, { outline: "小满在雪山顶等阿岳" });
    let r = await t.api("POST", `/api/scripts/${empty.id}/write`, { how: "original", brief: "" });
    assert.equal(r.status, 200, r.data.error);
    let s = await t.idle(empty.id);
    assert.equal(s.error, undefined, s.error?.message);
    assert.equal(s.text, "雪山之约\n清晨，雪山顶。小满等了一夜。\n阿岳：你等了一夜？");
    assert.equal(s.versions, undefined, "原来是空的，不用存");
    assert.match(asked.at(-1)!, /大纲：小满在雪山顶等阿岳/);

    // 有稿子、划过场的：先存一版，划场清掉，能撤销回去。
    await t.api("POST", `/api/scripts/${id}/scenes`, { op: "whole" });
    r = await t.api("POST", `/api/scripts/${id}/write`, { how: "adapt", brief: "从前有一只柴犬叫小满，它在雪山顶等一个人，等到了日出。" });
    s = await t.idle();
    assert.equal(s.scenes.length, 0);
    assert.ok(s.text.startsWith("雪山之约"));
    assert.equal(s.versions![0]!.name, "代写之前的稿子");
    assert.equal(s.versions![0]!.text, TEXT);
    assert.match(asked.at(-1)!, /故事原文：\n从前有一只柴犬/);
    r = await t.api("POST", `/api/scripts/${id}/undo`);
    assert.equal(r.data.text, TEXT);
    assert.equal(r.data.scenes.length, 1);
  } finally {
    t.close();
  }
});

test("改句子：找不到出处的不列；接受了才改原文，场次和镜头都还在；撤回就去掉", async () => {
  const t = await boot();
  try {
    const id = t.script.id;
    await t.api("POST", `/api/scripts/${id}/divide`);
    await t.idle();
    const scene = (await t.get()).scenes[1]!.id;
    await t.api("POST", `/api/scripts/${id}/scenes/${scene}/shots`, { blank: true });
    const shotId = (await t.get()).shots[0]!.id;
    assert.match((await t.api("POST", `/api/scripts/${id}/suggest`, { ask: "" })).data.error, /说说想怎么改/);
    await t.api("POST", `/api/scripts/${id}/suggest`, { ask: "动作更有画面感" });
    let s = await t.idle();
    assert.equal(s.suggestions!.length, 1);
    assert.match(s.error!.message, /还想改 1 处/);
    assert.equal(s.text, TEXT, "没接受之前原文不动");
    const suggestion = s.suggestions![0]!;
    let r = await t.api("POST", `/api/scripts/${id}/suggestions/${suggestion.id}`, { action: "accept" });
    assert.equal(r.status, 200, r.data.error);
    assert.ok(r.data.text.endsWith("小满奔向他，雪花飞溅，慢下来。"));
    assert.equal(r.data.suggestions.length, 0);
    assert.deepEqual(r.data.scenes.map((x: any) => [x.start, x.end]), [[0, 1], [2, 3]], "场次范围不变");
    assert.equal(r.data.shots[0].id, shotId);
    // 能撤销。
    assert.equal((await t.state()).scriptUndo[0].label, "接受一处改动");
    r = await t.api("POST", `/api/scripts/${id}/undo`);
    assert.equal(r.data.text, TEXT);
    // 再要一次，这回撤回。
    await t.api("POST", `/api/scripts/${id}/suggest`, { ask: "动作更有画面感" });
    s = await t.idle();
    r = await t.api("POST", `/api/scripts/${id}/suggestions/${s.suggestions![0]!.id}`, { action: "reject" });
    assert.equal(r.data.suggestions.length, 0);
    assert.equal(r.data.text, TEXT);
    // 原文手动改掉了那一句，再接受就说清楚。
    await t.api("POST", `/api/scripts/${id}/suggest`, { ask: "动作更有画面感" });
    s = await t.idle();
    await t.api("PATCH", `/api/scripts/${id}`, { text: TEXT.replace("小满奔向他。", "小满跑过去。") });
    r = await t.api("POST", `/api/scripts/${id}/suggestions/${s.suggestions![0]!.id}`, { action: "accept" });
    assert.equal(r.status, 400);
    assert.match(r.data.error, /找不到这一句/);
  } finally {
    t.close();
  }
});

test("连贯性：只按规则查、加上模型一起查；能在两个镜头之间加过渡镜头", async () => {
  const t = await boot();
  try {
    const id = t.script.id;
    await t.api("POST", `/api/scripts/${id}/divide`);
    const [a, b] = (await t.idle()).scenes;
    assert.match((await t.api("POST", `/api/scripts/${id}/continuity`, { useModel: false })).data.error, /至少要有两个镜头/);
    // 认出小满、雪山顶、山脊，都采用。
    await t.api("POST", `/api/scripts/${id}/extract`);
    let s = await t.idle();
    for (const o of s.objects.filter((o) => o.kind !== "prop")) await t.api("POST", `/api/scripts/${id}/objects/${o.id}`, { action: "adopt" });
    s = await t.get();
    const obj = (name: string) => s.objects.find((o) => o.name === name)!.id;
    await t.api("POST", `/api/scripts/${id}/scenes/${a!.id}/shots`, { blank: true });
    await t.api("POST", `/api/scripts/${id}/scenes/${b!.id}/shots`, { blank: true });
    s = await t.get();
    assert.equal(s.shots.length, 2);
    let r = await t.api("POST", `/api/scripts/${id}/continuity`, { useModel: false });
    assert.equal(r.status, 200, r.data.error);
    assert.deepEqual(r.data.continuity.findings, [], "两个中景、没有出场对象，规则查不出问题");
    assert.match(r.data.continuity.note, /只按规则查了/);
    // 小满先在雪山顶，下一个镜头就到了山脊：规则会报“位置没交代”。
    await t.api("PATCH", `/api/scripts/${id}/shots/${s.shots[0]!.id}`, { objectIds: [obj("小满"), obj("雪山顶")] });
    await t.api("PATCH", `/api/scripts/${id}/shots/${s.shots[1]!.id}`, { objectIds: [obj("小满"), obj("山脊")], size: "全景" });
    r = await t.api("POST", `/api/scripts/${id}/continuity`, { useModel: true });
    s = await t.idle();
    assert.deepEqual(
      s.continuity!.findings.map((f) => [f.from, f.to, f.source, f.problem]),
      [
        [1, 2, "rule", "小满从雪山顶到了山脊，位置没交代"],
        [1, 2, "model", "光线从清晨突然变成了正午"],
      ],
    );
    assert.equal(s.continuity!.model, "chat-plain");
    assert.match(s.continuity!.note!, /镜号对不上/);
    assert.match(asked.at(-1)!, /1\. \[雪山顶 · 清晨\] 中景/);
    // 加一个过渡镜头。
    r = await t.api("POST", `/api/scripts/${id}/shots/${s.shots[0]!.id}/transition`, { note: "光线从清晨突然变成了正午" });
    assert.equal(r.data.shots.length, 3);
    assert.deepEqual([r.data.shots[1].kind, r.data.shots[1].description, r.data.shots[1].sceneId, r.data.shots[1].seconds], ["transition", "交代：光线从清晨突然变成了正午", a!.id, 2]);
    // 过渡镜头带着前后的出场；再查一遍，“位置没交代”就不报了。
    assert.deepEqual(new Set(r.data.shots[1].objectIds), new Set([obj("小满"), obj("雪山顶"), obj("山脊")]));
    r = await t.api("POST", `/api/scripts/${id}/continuity`, { useModel: false });
    assert.equal(r.data.continuity.findings.some((f: any) => f.problem.includes("位置没交代")), false);
  } finally {
    t.close();
  }
});

test("动效块镜头：不出关键帧；改字清掉旧渲染；渲染好的文件要真在；送去剪辑带着动效的参数", async () => {
  const t = await boot(false);
  try {
    const id = t.script.id;
    await t.api("POST", `/api/scripts/${id}/scenes`, { op: "whole" });
    const scene = (await t.get()).scenes[0]!.id;
    assert.match((await t.api("POST", `/api/scripts/${id}/scenes/${scene}/shots`, { motion: "nope" })).data.error, /没有这个动效块/);
    let r = await t.api("POST", `/api/scripts/${id}/scenes/${scene}/shots`, { motion: "end-card" });
    const shot = r.data.shots[0];
    assert.deepEqual([shot.kind, shot.size, shot.seconds, shot.motion.block, shot.motion.params.headline], ["motion", "空镜", 4, "end-card", "下期见"]);
    const base = `/api/scripts/${id}/shots/${shot.id}`;
    assert.match((await t.api("POST", `${base}/keyframe`)).data.error, /动效块镜头不出关键帧/);
    // 渲染的文件得是本机媒体目录里真有的动效文件。
    assert.match((await t.api("PATCH", base, { motion: { url: "/media/motion-nope.webm", seconds: 4 } })).data.error, /找不到/);
    assert.match((await t.api("PATCH", base, { motion: { url: "/etc/passwd", seconds: 4 } })).data.error, /找不到/);
    writeFileSync(join(t.dataDir, "media", "motion-abc.webm"), Buffer.from("fake"));
    r = await t.api("PATCH", base, { motion: { url: "/media/motion-abc.webm", seconds: 3.6 } });
    assert.equal(r.status, 200, r.data.error);
    assert.deepEqual([r.data.shots[0].motion.url, r.data.shots[0].motion.seconds, r.data.shots[0].seconds], ["/media/motion-abc.webm", 3.6, 4]);
    // 改了字，之前渲染的不算数了。
    r = await t.api("PATCH", base, { motion: { params: { headline: "明天见", action: "关注", handle: "@小满" } } });
    assert.equal(r.data.shots[0].motion.url, undefined);
    assert.equal(r.data.shots[0].motion.params.headline, "明天见");
    // 普通镜头不能塞动效。
    await t.api("POST", `/api/scripts/${id}/scenes/${scene}/shots`, { blank: true });
    const plain = (await t.get()).shots[1]!;
    assert.match((await t.api("PATCH", `/api/scripts/${id}/shots/${plain.id}`, { motion: { params: {} } })).data.error, /不是动效块镜头/);
    // 渲染好再送去剪辑：变成一段带动效参数的视频片段。
    await t.api("PATCH", base, { motion: { url: "/media/motion-abc.webm", seconds: 3.6 } });
    r = await t.api("POST", `/api/scripts/${id}/timeline`);
    assert.equal(r.status, 200, r.data.error);
    const timeline = ((await t.state()).timelines as any[]).find((x) => x.id === r.data.timeline.id);
    const clip = timeline.clips.find((c: any) => c.motion);
    assert.equal(clip.src, "/media/motion-abc.webm");
    assert.equal(clip.motion.block, "end-card");
    assert.equal(clip.motion.params.headline, "明天见");
    assert.equal(r.data.skipped, 1, "普通镜头没出图，跳过");
  } finally {
    t.close();
  }
});

test("合并两个资产：用到的地方都改成留下的那个，并进来的进回收站", async () => {
  const t = await boot();
  try {
    const make = async (kind: string, name: string, description = "") => (await t.api("POST", "/api/assets", { projectId: t.projectId, kind, name, description })).data;
    const keep = await make("prop", "红色围巾", "");
    const drop = await make("prop", "围巾", "红色，被风吹起");
    const other = await make("character", "阿岳");
    assert.match((await t.api("POST", "/api/assets/merge", { keep: keep.id, drop: other.id })).data.error, /同一类/);
    assert.match((await t.api("POST", "/api/assets/merge", { keep: keep.id, drop: keep.id })).data.error, /同一个/);
    // 剧本里认出来的“围巾”关联到要并掉的那个；一个生成任务也引用了它。
    await t.api("POST", `/api/scripts/${t.script.id}/extract`);
    const scarf = (await t.idle()).objects.find((o) => o.name === "围巾")!;
    await t.api("POST", `/api/scripts/${t.script.id}/objects/${scarf.id}`, { action: "link", assetId: drop.id });
    const task = (await t.api("POST", "/api/generate/image", { prompt: "一条红色围巾", ratio: "1:1", count: 1, projectId: t.projectId, assetIds: [drop.id, keep.id] })).data;
    assert.ok(task.id, JSON.stringify(task));
    const r = await t.api("POST", "/api/assets/merge", { keep: keep.id, drop: drop.id });
    assert.equal(r.status, 200, r.data.error);
    assert.equal(r.data.keep.description, "红色，被风吹起", "留下的没写设定，用并进来的");
    const assets = (await t.state()).assets as any[];
    const gone = assets.find((a) => a.id === drop.id);
    assert.ok(gone.deletedAt);
    assert.ok(gone.tags.includes(`并进了 ${keep.code}`));
    assert.match((await t.api("POST", "/api/assets/merge", { keep: keep.id, drop: drop.id })).data.error, /回收站/);
    const after = await t.state();
    assert.equal((after.scripts as Script[]).find((x) => x.id === t.script.id)!.objects.find((o) => o.id === scarf.id)!.assetId, keep.id);
    assert.deepEqual((after.tasks as any[]).find((x) => x.id === task.id).request.assetIds, [keep.id], "引用了两个的，合并后只剩一个");
    assert.equal(r.data.moved, 2);
  } finally {
    t.close();
  }
});
