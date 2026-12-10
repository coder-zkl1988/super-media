import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { AddressInfo } from "node:net";
import type { Script, Task } from "@super-media/core";
import { createApp } from "../src/app";
import { solidPng } from "../src/png";
import { stubMp4, toneWav } from "../src/sample";

const TEXT = ["清晨，雪山顶。云海在脚下翻涌。", "小满从雪坡后探出头，抖了抖耳朵上的雪。", "山脊上，阿岳回头招手，红色围巾被风吹起。", "小满奔向他。"].join("\n\n");

/** 假的对话模型：看问题里的关键词回固定的 JSON。badDivision 打开时故意划错。 */
const asked: Array<{ text: string; images: number }> = [];
const spoken: Array<{ input: string; voice: string }> = [];
let badDivision = false;
let fake: Server;
let fakeUrl: string;

function answer(text: string, images: number): string {
  if (text.includes("划成场")) {
    return badDivision ? '{"scenes":[{"title":"全部","start":0,"end":1}]}' : '划好了：{"scenes":[{"title":"雪山顶 · 清晨","start":0,"end":1},{"title":"山脊 · 有风","start":2,"end":3}]}';
  }
  if (text.includes("保持一致的东西")) {
    return JSON.stringify({
      objects: [
        { kind: "character", name: "阿岳", excerpt: "阿岳回头招手", look: "红色围巾" },
        { kind: "character", name: "小满", excerpt: "小满从雪坡后探出头", look: "" },
        { kind: "prop", name: "红色围巾", excerpt: "红色围巾被风吹起", look: "红色" },
        { kind: "character", name: "向导老陈", excerpt: "老陈在营地等他们", look: "" },
      ],
    });
  }
  if (text.includes("拆成镜头")) {
    return JSON.stringify({
      shots: [
        { excerpt: "阿岳回头招手", description: "阿岳站在山脊上回头招手，围巾被风吹向画面左侧", size: "中景", camera: "handheld", objects: ["阿岳", "路人甲"], line: "", seconds: 5, acceptance: ["阿岳面向镜头", "围巾是红色"] },
        { excerpt: "小满飞上了天", description: "小满奔向镜头，雪花飞溅", size: "全景", camera: "follow", objects: [], line: "", seconds: 4, acceptance: ["画面里有一只狗"] },
      ],
    });
  }
  if (images > 0) {
    return text.includes("小满奔向镜头")
      ? '{"findings":[{"criterion":"画面里有一只狗","ok":false,"note":"画面里是一块纯色，没有狗。提示词里把狗的品种和位置写明"}]}'
      : '{"findings":[{"criterion":"阿岳面向镜头","ok":true,"note":"正面"},{"criterion":"围巾是红色","ok":true,"note":"红色"}]}';
  }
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
    if (req.url === "/v1/models") return send({ data: [{ id: "chat-eyes" }, { id: "image-pro" }, { id: "any-video-model" }, { id: "tts-1" }] });
    if (req.url === "/v1/audio/speech") {
      spoken.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      return void res.writeHead(200, { "Content-Type": "audio/wav" }).end(toneWav(0.6));
    }
    if (req.url === "/v1/images/generations") return send({ data: [{ b64_json: Buffer.from(solidPng(1536, 1024, [9, 9, 9])).toString("base64") }] });
    if (req.url === "/v1/videos") return send({ id: "v1" });
    if (req.url === "/v1/videos/v1") return send({ status: "completed" });
    if (req.url === "/v1/videos/v1/content") return void res.writeHead(200, { "Content-Type": "video/mp4" }).end(stubMp4(4));
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const last = body.messages.at(-1).content;
    const text = typeof last === "string" ? last : last.filter((p: any) => p.type === "text").map((p: any) => p.text).join("\n");
    const images = typeof last === "string" ? 0 : last.filter((p: any) => p.type === "image_url").length;
    asked.push({ text, images });
    send({ choices: [{ message: { content: answer(text, images) } }] });
  });
  await new Promise<void>((resolve) => fake.listen(0, "127.0.0.1", resolve));
  fakeUrl = `http://127.0.0.1:${(fake.address() as AddressInfo).port}/v1`;
});

after(() => fake.close());

async function boot(vision = true) {
  const dataDir = mkdtempSync(join(tmpdir(), "super-media-story-"));
  const app = createApp({ dataDir, skillsDir: join(import.meta.dirname, "../../../skills"), pollMs: 10 });
  await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  const base = `http://localhost:${(app.server.address() as AddressInfo).port}`;
  const api = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(base + path, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, data: (await res.json()) as any };
  };
  const state = async () => (await api("GET", "/api/state")).data;
  const until = async <T>(read: () => Promise<T | undefined | false>): Promise<T> => {
    for (let i = 0; i < 400; i += 1) {
      const value = await read();
      if (value) return value;
      await new Promise((r) => setTimeout(r, 15));
    }
    throw new Error("一直没等到预期的状态");
  };
  const close = () => {
    app.tasks.dispose();
    app.server.close();
    app.server.closeAllConnections();
    rmSync(dataDir, { recursive: true, force: true });
  };
  await api("POST", "/api/providers", { baseUrl: fakeUrl, apiKey: "k" });
  await api("PUT", "/api/settings", { rewritePrompts: false });
  const first = await state();
  const projectId = first.projects[0].id as string;
  const chatId = encodeURIComponent(first.models.find((m: any) => m.name === "chat-eyes").id);
  if (vision) await api("PATCH", `/api/models/${chatId}`, { modes: ["text", "vision"] });
  const script = (await api("POST", "/api/scripts", { projectId, title: "", text: TEXT })).data as Script;
  const get = async () => ((await state()).scripts as Script[]).find((s) => s.id === script.id)!;
  /** 等模型干完活。 */
  const idle = () => until(async () => {
    const now = await get();
    return !now.working && now;
  });
  return { api, state, until, close, projectId, script, get, idle, base };
}

test("划场：模型划得对就用；划得不连续整份不要，并把它的原话留给用户看", async () => {
  const t = await boot();
  try {
    assert.equal(t.script.title, "剧本 1");
    badDivision = true;
    await t.api("POST", `/api/scripts/${t.script.id}/divide`);
    let s = await t.idle();
    assert.equal(s.scenes.length, 0);
    assert.match(s.error!.message, /只盖到第 2 段，原文一共 4 段/);
    assert.match(s.error!.raw!, /"全部"/);

    badDivision = false;
    const started = await t.api("POST", `/api/scripts/${t.script.id}/divide`);
    assert.equal(started.data.working, "正在划场");
    s = await t.idle();
    assert.equal(s.error, undefined);
    assert.deepEqual(s.scenes.map((x) => [x.title, x.start, x.end]), [["雪山顶 · 清晨", 0, 1], ["山脊 · 有风", 2, 3]]);

    // 手动拆开和并回去。
    const split = await t.api("POST", `/api/scripts/${t.script.id}/scenes`, { op: "split", sceneId: s.scenes[1]!.id, at: 3 });
    assert.equal(split.data.scenes.length, 3);
    assert.match((await t.api("POST", `/api/scripts/${t.script.id}/scenes`, { op: "split", sceneId: s.scenes[0]!.id, at: 0 })).data.error, /中间/);
    const merged = await t.api("POST", `/api/scripts/${t.script.id}/scenes`, { op: "merge", sceneId: split.data.scenes[2].id });
    assert.equal(merged.data.scenes.length, 2);

    // 原文改短以后，场次不越界，并提醒重新确认。
    const edited = await t.api("PATCH", `/api/scripts/${t.script.id}`, { text: TEXT.split("\n\n").slice(0, 3).join("\n\n") });
    assert.equal(edited.data.stale, true);
    assert.deepEqual(edited.data.scenes.map((x: any) => [x.start, x.end]), [[0, 1], [2, 2]]);
    assert.equal((await t.api("POST", `/api/scripts/${t.script.id}/scenes`, { op: "confirm" })).data.stale, false);
  } finally {
    t.close();
  }
});

test("认对象：编出来的去掉；已在资产库的自动关联；采用才进资产库", async () => {
  const t = await boot();
  try {
    const existing = (await t.api("POST", "/api/assets", { projectId: t.projectId, kind: "character", name: "阿岳", description: "三十出头，左眉有浅疤" })).data;
    await t.api("POST", `/api/scripts/${t.script.id}/extract`);
    const s = await t.idle();
    assert.deepEqual(s.objects.map((o) => [o.name, o.status]), [["阿岳", "adopted"], ["小满", "found"], ["红色围巾", "found"]]);
    assert.equal(s.objects[0]!.assetId, existing.id);
    assert.match(s.error!.message, /有 1 个在原文里找不到出处/);
    assert.match(asked.at(-1)!.text, /阿岳（character）/, "告诉了模型资产库里已经有谁");

    const before = (await t.state()).assets.length;
    const scarf = s.objects.find((o) => o.name === "红色围巾")!;
    const adopted = await t.api("POST", `/api/scripts/${t.script.id}/objects/${scarf.id}`, { action: "adopt" });
    const made = (await t.state()).assets[0];
    assert.equal((await t.state()).assets.length, before + 1);
    assert.deepEqual([made.kind, made.name, made.description], ["prop", "红色围巾", "红色"]);
    assert.equal(adopted.data.objects.find((o: any) => o.id === scarf.id).assetId, made.id);
    const dog = s.objects.find((o) => o.name === "小满")!;
    assert.equal((await t.api("POST", `/api/scripts/${t.script.id}/objects/${dog.id}`, { action: "ignore" })).data.objects.find((o: any) => o.id === dog.id).status, "ignored");

    // 再认一遍：表过态的保留，不重复列。
    await t.api("POST", `/api/scripts/${t.script.id}/extract`);
    assert.deepEqual((await t.idle()).objects.map((o) => [o.name, o.status]), [["阿岳", "adopted"], ["小满", "ignored"], ["红色围巾", "adopted"]]);
  } finally {
    t.close();
  }
});

test("拆镜头、出关键帧、自动审看：不过关的镜头被标出来；过关的可以出视频", async () => {
  const t = await boot();
  try {
    await t.api("POST", `/api/scripts/${t.script.id}/divide`);
    await t.idle();
    await t.api("POST", `/api/scripts/${t.script.id}/extract`);
    let s = await t.idle();
    await t.api("POST", `/api/scripts/${t.script.id}/objects/${s.objects[0]!.id}`, { action: "adopt" });
    const scene = s.scenes[1]!;
    await t.api("POST", `/api/scripts/${t.script.id}/scenes`, { op: "edit", sceneId: scene.id, note: "风要看得见" });
    await t.api("POST", `/api/scripts/${t.script.id}/scenes/${scene.id}/shots`, {});
    s = await t.idle();
    const question = asked.findLast((a) => a.text.includes("拆成镜头"))!.text;
    assert.match(question, /导演对这一场的要求：风要看得见/);
    assert.match(question, /- 阿岳（角色）：红色围巾/);
    assert.doesNotMatch(question, /清晨，雪山顶/, "只给了这一场的原文");
    assert.equal(s.shots.length, 2);
    const [hero, dog] = s.shots as [any, any];
    assert.deepEqual([hero.excerpt, hero.size, hero.camera, hero.objectIds.length], ["阿岳回头招手", "中景", "handheld", 1], "不存在的“路人甲”没有进出场对象");
    assert.equal(dog.excerpt, "", "原文里没有的出处被清空");
    assert.match(s.error!.message, /有 1 个镜头，模型给的出处在原文里找不到/);

    const batch = await t.api("POST", `/api/scripts/${t.script.id}/keyframes`, { shotIds: [hero.id, dog.id] });
    assert.deepEqual(batch.data, { started: 2, skipped: [] });
    s = await t.until(async () => {
      const now = await t.get();
      return now.shots.every((x) => x.review) && now;
    });
    const tasks = (await t.state()).tasks as Task[];
    const heroTask = tasks.find((x) => x.id === s.shots[0]!.keyframeTaskId)!;
    assert.equal(heroTask.request.assetIds!.length, 1, "出场角色关联的资产被引用了");
    assert.match(heroTask.finalPrompt!, /medium shot/);
    assert.match(heroTask.finalPrompt!, /Keep these consistent:\n角色「阿岳」/);
    assert.deepEqual(s.shots.map((x) => x.review!.verdict), ["pass", "fail"]);
    assert.match(s.shots[1]!.review!.findings[0]!.note, /没有狗/);
    assert.equal(asked.filter((a) => a.images === 1).length, 2, "每张关键帧审一次，不重复审");

    // 重新出图后旧的审看结果作废，新图再审一遍。
    await t.api("POST", `/api/scripts/${t.script.id}/shots/${dog.id}/keyframe`, {});
    assert.equal((await t.get()).shots[1]!.review, undefined);
    await t.until(async () => (await t.get()).shots[1]!.review);

    const video = await t.api("POST", `/api/scripts/${t.script.id}/shots/${hero.id}/video`);
    assert.equal(video.status, 200);
    assert.deepEqual([video.data.kind, video.data.request.video.mode, video.data.request.video.camera, video.data.request.video.first], ["video", "image", "handheld", heroTask.outputs[0]!.url]);

    // 手动改镜头、加镜头、删镜头。
    const patched = await t.api("PATCH", `/api/scripts/${t.script.id}/shots/${hero.id}`, { size: "特写", camera: "不存在", seconds: 3, acceptance: ["  围巾是红色 ", ""] });
    const now = patched.data.shots.find((x: any) => x.id === hero.id);
    assert.deepEqual([now.size, now.camera, now.seconds, now.acceptance], ["特写", "handheld", 3, ["围巾是红色"]]);
    const added = await t.api("POST", `/api/scripts/${t.script.id}/scenes/${s.scenes[0]!.id}/shots`, { blank: true });
    assert.equal(added.data.shots[0].sceneId, s.scenes[0]!.id, "第一场的镜头排在第二场的前面");
    assert.match((await t.api("POST", `/api/scripts/${t.script.id}/shots/${added.data.shots[0].id}/keyframe`, {})).data.error, /还没写画面/);
    assert.equal((await t.api("DELETE", `/api/scripts/${t.script.id}/shots/${added.data.shots[0].id}`)).data.shots.length, 2);
  } finally {
    t.close();
  }
});

test("没有能看图的模型：关键帧照出，审看如实记成没审", async () => {
  const t = await boot(false);
  try {
    await t.api("POST", `/api/scripts/${t.script.id}/scenes`, { op: "whole" });
    const s = (await t.api("POST", `/api/scripts/${t.script.id}/scenes/${(await t.get()).scenes[0]!.id}/shots`, { blank: true })).data as Script;
    await t.api("PATCH", `/api/scripts/${t.script.id}/shots/${s.shots[0]!.id}`, { description: "雪山日出", acceptance: ["画面里有太阳"] });
    await t.api("POST", `/api/scripts/${t.script.id}/shots/${s.shots[0]!.id}/keyframe`, {});
    const review = await t.until(async () => (await t.get()).shots[0]!.review);
    assert.equal(review.verdict, "unknown");
    assert.match(review.reason!, /没有能看图的对话模型，画面内容没有检查/);
  } finally {
    t.close();
  }
});

test("画布上的剧本节点：拆成一个分镜组", async () => {
  const t = await boot();
  try {
    const canvas = (await t.api("POST", "/api/canvases", { projectId: t.projectId, title: "" })).data;
    await t.api("POST", `/api/canvases/${canvas.id}/ops`, { ops: [{ type: "add_node", nodeType: "script", id: "sc", title: "山脊", text: "山脊上，阿岳回头招手，红色围巾被风吹起。\n小满奔向他。" }] });
    const done = await t.api("POST", `/api/canvases/${canvas.id}/nodes/sc/breakdown`);
    assert.equal(done.status, 200);
    const group = done.data.nodes.find((n: any) => n.type === "group");
    assert.deepEqual([group.title, group.storyboard], ["分镜 · 山脊", true]);
    const shots = done.data.nodes.filter((n: any) => n.groupId === group.id);
    assert.deepEqual(shots.map((n: any) => [n.title, n.order]), [["镜头 01", 1], ["镜头 02", 2]]);
    assert.match(shots[0].prompt, /阿岳站在山脊上回头招手[\s\S]*medium shot/);
    assert.match((await t.api("POST", `/api/canvases/${canvas.id}/ops`, { ops: [{ type: "connect", from: "sc", to: shots[0].id }] })).data.error, /不能当上游/);
  } finally {
    t.close();
  }
});

test("镜头表带到画布：镜头卡连着参考图、关键帧和视频；模型卡管用哪个模型；结果能写回镜头表", async () => {
  const t = await boot();
  try {
    await t.api("POST", `/api/scripts/${t.script.id}/divide`);
    await t.idle();
    await t.api("POST", `/api/scripts/${t.script.id}/extract`);
    let s = await t.idle();
    s = (await t.api("POST", `/api/scripts/${t.script.id}/objects/${s.objects[0]!.id}`, { action: "adopt" })).data;
    const hero = s.objects[0]!.assetId!;
    const up: any = await (await fetch(`${t.base}/api/uploads`, { method: "POST", headers: { "Content-Type": "image/png" }, body: Buffer.from(solidPng(64, 64, [200, 30, 30])) })).json();
    await t.api("PATCH", `/api/assets/${hero}`, { image: up.url });
    await t.api("POST", `/api/scripts/${t.script.id}/scenes/${s.scenes[1]!.id}/shots`, {});
    s = await t.idle();

    const canvas = (await t.api("POST", "/api/canvases", { projectId: t.projectId, title: "" })).data;
    assert.match((await t.api("POST", `/api/canvases/${canvas.id}/shots`, { scriptId: "nope" })).data.error, /找不到/);
    const laid = (await t.api("POST", `/api/canvases/${canvas.id}/shots`, { scriptId: t.script.id })).data;
    const of = (type: string) => laid.nodes.filter((n: any) => n.type === type);
    const [card1, card2] = of("shot");
    assert.deepEqual([card1.title, card1.text, card1.shotSize, card1.camera, card1.seconds, card1.shotId], ["镜头 01", s.shots[0]!.description, "中景", "handheld", s.shots[0]!.seconds, s.shots[0]!.id]);
    const ref = of("image").find((n: any) => n.src);
    assert.deepEqual([ref.title, ref.src, ref.groupId], ["阿岳", up.url, undefined], "参考图不进分镜组");
    const frames = of("image").filter((n: any) => !n.src);
    const videos = of("video");
    const group = of("group")[0];
    assert.deepEqual([group.storyboard, frames.map((n: any) => n.order), videos.map((n: any) => n.order)], [true, [1, 3], [2, 4]]);
    const linked = (a: string, b: string) => laid.edges.some((e: any) => e.from === a && e.to === b);
    assert.ok(linked(ref.id, card1.id) && !linked(ref.id, card2.id), "只有出场的镜头连了参考图");
    assert.ok(linked(card1.id, frames[0].id) && linked(card1.id, videos[0].id) && linked(frames[0].id, videos[0].id));

    // 连线的规矩
    const ops = (list: unknown[]) => t.api("POST", `/api/canvases/${canvas.id}/ops`, { ops: list });
    assert.match((await ops([{ type: "connect", from: card1.id, to: card2.id }])).data.error, /不能连到另一张镜头卡/);
    assert.match((await ops([{ type: "add_node", nodeType: "model", id: "m0" }, { type: "connect", from: frames[0].id, to: "m0" }])).data.error, /接不了上游/);

    // 模型卡连到镜头卡上：镜头卡下游的关键帧用它。
    const st = await t.state();
    const imageModel = st.models.find((m: any) => m.name === "image-pro");
    await ops([{ type: "add_node", nodeType: "model", id: "m1", modelId: imageModel.id }, { type: "connect", from: "m1", to: card1.id }, { type: "connect", from: "m1", to: videos[0].id }]);
    const run = (nodeId: string) => t.api("POST", `/api/canvases/${canvas.id}/nodes/${nodeId}/run`);
    assert.match((await run(videos[0].id)).data.error, /不是视频模型/, "直接连到视频节点上的图片模型卡：报错");
    await ops([{ type: "disconnect", from: "m1", to: videos[0].id }]);
    const frameTask = (await run(frames[0].id)).data;
    assert.equal(frameTask.decision.modelId, imageModel.id);
    assert.match(frameTask.request.prompt, /阿岳站在山脊上回头招手[\s\S]*medium shot/);
    await t.until(async () => (await t.state()).tasks.find((x: any) => x.id === frameTask.id)?.status === "succeeded");

    // 视频：首帧只认直接连上来的关键帧，镜头卡转过来的参考图不当尾帧；运镜和时长跟镜头卡；
    // 镜头卡上那张图片模型卡不是给视频用的，跳过。
    await ops([{ type: "update_node", id: card1.id, text: "阿岳在山脊上回头，笑了", seconds: 6 }]);
    const videoTask = (await run(videos[0].id)).data;
    assert.deepEqual([videoTask.request.video.mode, videoTask.request.video.camera, videoTask.request.video.seconds], ["image", "handheld", 6]);
    assert.notEqual(videoTask.decision.modelId, imageModel.id);
    assert.match(videoTask.request.prompt, /阿岳在山脊上回头，笑了/);

    // 写回镜头表
    assert.deepEqual((await t.api("POST", `/api/canvases/${canvas.id}/shots/sync`)).data, { updated: 1, missing: 0 });
    const after = (await t.get()).shots[0]!;
    assert.deepEqual([after.description, after.seconds, after.keyframeTaskId, after.videoTaskId], ["阿岳在山脊上回头，笑了", 6, frameTask.id, videoTask.id]);
    assert.deepEqual((await t.api("POST", `/api/canvases/${canvas.id}/shots/sync`)).data, { updated: 0, missing: 0 }, "没有新变化就不动");

    // 反过来：在镜头表里改，画布上从它带过去的卡跟着变；别的卡不动。
    const before = (await t.state()).canvases.find((c: any) => c.id === canvas.id);
    await t.api("PATCH", `/api/scripts/${t.script.id}/shots/${s.shots[0]!.id}`, { description: "阿岳在雪里停下来，回头看", size: "近景", line: "等等我" });
    const now = (await t.state()).canvases.find((c: any) => c.id === canvas.id);
    const card = now.nodes.find((n: any) => n.id === card1.id);
    assert.deepEqual([card.text, card.shotSize, card.line], ["阿岳在雪里停下来，回头看", "近景", "等等我"]);
    assert.deepEqual(now.nodes.find((n: any) => n.id === card2.id), before.nodes.find((n: any) => n.id === card2.id));
    assert.equal(now.revision, before.revision + 1);
    // 只挪顺序，不改内容：卡不动。
    await t.api("PATCH", `/api/scripts/${t.script.id}/shots/${s.shots[1]!.id}`, { move: "up" });
    assert.equal((await t.state()).canvases.find((c: any) => c.id === canvas.id).revision, now.revision);
  } finally {
    t.close();
  }
});

test("镜头选造型；台词按说话的角色选音色、认不出的用默认音色；排时间线时台词放在配音轨对齐镜头开头", async () => {
  const t = await boot();
  try {
    await t.api("POST", `/api/scripts/${t.script.id}/divide`);
    await t.idle();
    await t.api("POST", `/api/scripts/${t.script.id}/extract`);
    let s = await t.idle();
    for (const o of s.objects.filter((x) => x.kind === "character")) await t.api("POST", `/api/scripts/${t.script.id}/objects/${o.id}`, { action: "adopt" });
    await t.api("POST", `/api/scripts/${t.script.id}/scenes/${s.scenes[1]!.id}/shots`, {});
    s = await t.idle();
    const hero = s.objects.find((o) => o.name === "阿岳")!;
    const pup = s.objects.find((o) => o.name === "小满")!;
    const [one, two] = s.shots as [any, any];
    const shot = (id: string, body: unknown) => t.api("PATCH", `/api/scripts/${t.script.id}/shots/${id}`, body);

    // 造型：阿岳加一套冬装，第一个镜头选它；不存在的造型、没出场的角色都不留。
    const coat = (await (await fetch(`${t.base}/api/uploads`, { method: "POST", body: solidPng(64, 64, [30, 60, 200]) })).json()) as { url: string };
    const look = (await t.api("PATCH", `/api/assets/${hero.assetId}`, { look: { name: "冬装", image: coat.url, note: "thick grey down jacket" } })).data.looks[0];
    let now = (await shot(one.id, { looks: { [hero.assetId!]: look.id, [pup.assetId!]: look.id } })).data.shots.find((x: any) => x.id === one.id);
    assert.deepEqual(now.looks, { [hero.assetId!]: look.id });
    now = (await shot(one.id, { looks: { [hero.assetId!]: "nope" } })).data.shots.find((x: any) => x.id === one.id);
    assert.equal(now.looks, undefined);
    await shot(one.id, { looks: { [hero.assetId!]: look.id } });
    const key = (await t.api("POST", `/api/scripts/${t.script.id}/shots/${one.id}/keyframe`, {})).data as Task;
    assert.deepEqual(key.request.looks, { [hero.assetId!]: look.id });
    const keyDone = await t.until(async () => ((await t.state()).tasks as Task[]).find((x) => x.id === key.id && x.status === "succeeded"));
    assert.match(keyDone.finalPrompt!, /this time wearing the "冬装" outfit: thick grey down jacket/);

    // 台词：阿岳绑了模型自带的音色，小满没绑；第三个镜头是旁白。
    await shot(one.id, { line: "阿岳：走吧" });
    await shot(two.id, { line: "小满：等等我！" });
    const third = (await t.api("POST", `/api/scripts/${t.script.id}/scenes/${s.scenes[1]!.id}/shots`, { blank: true })).data.shots.at(-1);
    await shot(third.id, { line: "旁白：那年冬天很冷", description: "雪地远景" });
    await t.api("PATCH", `/api/assets/${hero.assetId}`, { voiceRef: "onyx" });
    const first = await t.api("POST", `/api/scripts/${t.script.id}/lines`, { shotIds: [] });
    assert.equal(first.data.started, 1);
    assert.deepEqual(first.data.skipped.map((x: any) => x.shotId), [two.id, third.id]);
    assert.match(first.data.skipped[0].reason, /“小满”还没有绑音色/);
    assert.match(first.data.skipped[1].reason, /看不出是谁说的/);
    const heroLineId = (await t.get()).shots.find((y) => y.id === one.id)!.lineTaskId;
    const heroLine = ((await t.state()).tasks as Task[]).find((x) => x.id === heroLineId)!;
    assert.deepEqual([heroLine.kind, heroLine.request.prompt, heroLine.request.speech!.voice], ["speech", "走吧", "onyx"], "念的是冒号后面的话，用阿岳的音色");

    // 给了默认音色：认不出的和没绑的都用它；旁白去掉“旁白：”。
    spoken.length = 0;
    const second = await t.api("POST", `/api/scripts/${t.script.id}/lines`, { shotIds: [two.id, third.id], voice: "nova" });
    assert.deepEqual([second.data.started, second.data.skipped], [2, []]);
    s = await t.until(async () => {
      const latest = await t.get();
      const all = (await t.state()).tasks as Task[];
      return latest.shots.every((x) => all.find((y) => y.id === x.lineTaskId)?.status === "succeeded") && latest;
    });
    assert.deepEqual(spoken.map((x) => [x.input, x.voice]).sort(), [["等等我！", "nova"], ["那年冬天很冷", "nova"]]);

    // 排时间线：只有关键帧做成了的镜头进时间线，它的台词跟着放到配音轨上，从镜头开头后 0.2 秒开始。
    await t.api("POST", `/api/scripts/${t.script.id}/keyframes`, { shotIds: [third.id] });
    const thirdKey = (await t.get()).shots.find((x) => x.id === third.id)!.keyframeTaskId;
    await t.until(async () => ((await t.state()).tasks as Task[]).find((y) => y.id === thirdKey)?.status === "succeeded");
    const made = (await t.api("POST", `/api/scripts/${t.script.id}/timeline`)).data;
    const timeline = ((await t.state()).timelines as any[]).find((x) => x.id === made.timeline.id);
    const clips = (kind: string) => timeline.clips.filter((c: any) => c.trackId === (kind === "v" ? "v1" : "a1"));
    s = await t.get();
    assert.equal(clips("v").length, 2, "第二个镜头没出关键帧，跳过");
    const lines = clips("a");
    assert.equal(lines.length, 2, "第二个镜头的台词配好了，但镜头没进时间线，台词也不放");
    const startOf = (id: string) => {
      let at = 0;
      for (const x of s.shots) {
        if (x.id === id) return at;
        if (x.id !== two.id) at += x.seconds;
      }
      throw new Error("找不到镜头");
    };
    assert.deepEqual(lines.map((c: any) => c.start).sort((a: number, b: number) => a - b), [startOf(one.id) + 0.2, startOf(third.id) + 0.2].sort((a, b) => a - b));
  } finally {
    t.close();
  }
});
