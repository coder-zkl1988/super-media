import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { AddressInfo } from "node:net";
import type { Asset, Task } from "@super-media/core";
import { createApp } from "../src/app";
import { solidPng } from "../src/png";
import { stubMp4, toneWav } from "../src/sample";

/** 假接口：/videos 协议、火山方舟协议、配音、一个要自己写格式的音乐接口、放大、克隆声音。 */
const calls: Array<{ method: string; path: string; type: string; raw: string; json: any }> = [];
const polls = new Map<string, number>();
let fake: Server;
let fakeUrl: string;
let failNext = 0;

before(async () => {
  fake = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const type = String(req.headers["content-type"] ?? "");
    const raw = Buffer.concat(chunks).toString("latin1");
    const json = type.includes("json") && chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : null;
    const path = req.url!;
    calls.push({ method: req.method!, path, type, raw, json });
    const send = (payload: unknown, status = 200) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(payload));
    };
    const bytes = (data: Uint8Array, mime: string) => {
      res.writeHead(200, { "Content-Type": mime });
      res.end(data);
    };
    /** 第一次查说还在跑，第二次说好了。 */
    const second = (id: string) => {
      polls.set(id, (polls.get(id) ?? 0) + 1);
      return polls.get(id)! >= 2;
    };
    if (path === "/v1/models") return send({ data: ["chat-plain", "image-pro", "any-video-model", "doubao-seedance-pro", "tts-1", "music-gen", "upscaler"].map((id) => ({ id })) });
    if (path === "/v1/images/generations" || path === "/v1/images/edits") return send({ data: [{ b64_json: Buffer.from(solidPng(1024, 1024, [5, 5, 5])).toString("base64") }] });
    if (path === "/v1/videos" && req.method === "POST") {
      if (failNext > 0) return (failNext -= 1), send({ error: { message: "排队的人太多" } }, 429);
      return send({ id: `vid-${calls.length}` });
    }
    if (path.endsWith("/content")) return bytes(stubMp4(5), "video/mp4");
    if (path.startsWith("/v1/videos/")) return send(second(path) ? { status: "completed" } : { status: "in_progress", progress: 50 });
    if (path === "/v1/contents/generations/tasks") return send({ id: "ark-1" });
    if (path === "/v1/contents/generations/tasks/ark-1") return send({ status: "succeeded", content: { video_url: `${fakeUrl}/files/ark.mp4` } });
    if (path === "/v1/files/ark.mp4") return bytes(stubMp4(8), "video/mp4");
    if (path === "/v1/audio/speech") return bytes(toneWav(0.2), "audio/wav");
    if (path === "/v1/music/generations") return send({ id: "mu-1" });
    if (path === "/v1/music/generations/mu-1") return send(second(path) ? { status: "succeeded", audio_url: `${fakeUrl}/files/song.wav` } : { status: "working" });
    if (path === "/v1/files/song.wav") return bytes(toneWav(0.2), "audio/wav");
    if (path === "/v1/upscale") return send({ data: [{ b64: Buffer.from(solidPng(2048, 2048, [9, 9, 9])).toString("base64") }] });
    if (path === "/v1/voices") return send({ voice_id: "voice_abc" });
    if (path === "/v1/video/edit") return send({ result: { url: `${fakeUrl}/files/ark.mp4` } });
    send({ choices: [{ message: { content: "收到" } }] });
  });
  await new Promise<void>((resolve) => fake.listen(0, "127.0.0.1", resolve));
  fakeUrl = `http://127.0.0.1:${(fake.address() as AddressInfo).port}/v1`;
});

after(() => fake.close());

async function boot(dataDir = mkdtempSync(join(tmpdir(), "super-media-media-")), setup = true) {
  const app = createApp({ dataDir, skillsDir: join(import.meta.dirname, "../../../skills"), pollMs: 15 });
  await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  const base = `http://localhost:${(app.server.address() as AddressInfo).port}`;
  const api = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(base + path, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, data: (await res.json()) as any };
  };
  const upload = async (bytes: Uint8Array) => (await (await fetch(`${base}/api/uploads`, { method: "POST", body: bytes })).json()) as any;
  const state = async () => (await api("GET", "/api/state")).data;
  const until = async <T>(read: () => Promise<T | undefined | false>): Promise<T> => {
    for (let i = 0; i < 400; i += 1) {
      const value = await read();
      if (value) return value;
      await new Promise((r) => setTimeout(r, 15));
    }
    throw new Error("一直没等到预期的状态");
  };
  const done = (id: string) => until(async () => ((await state()).tasks as Task[]).find((t) => t.id === id && ["succeeded", "failed", "cancelled"].includes(t.status)));
  const stop = () => {
    app.tasks.dispose();
    app.server.close();
    app.server.closeAllConnections();
  };
  const close = () => {
    stop();
    rmSync(dataDir, { recursive: true, force: true });
  };
  if (setup) {
    await api("POST", "/api/providers", { baseUrl: fakeUrl, apiKey: "k" });
    await api("PUT", "/api/settings", { rewritePrompts: false, singleLimit: null });
  }
  const s = await state();
  const id = (name: string) => encodeURIComponent(s.models.find((m: any) => m.name === name).id);
  return { api, upload, state, until, done, stop, close, base, dataDir, id, projectId: s.projects[0].id as string };
}

test("发现模型时按名字猜协议和用法", async () => {
  const t = await boot();
  try {
    const models = (await t.state()).models as any[];
    const of = (name: string) => models.find((m) => m.name === name);
    assert.equal(of("any-video-model").protocol, "videos");
    assert.deepEqual(of("any-video-model").modes, ["text-to-video", "first-frame"]);
    assert.equal(of("doubao-seedance-pro").protocol, "ark");
    assert.equal(of("tts-1").protocol, "speech");
    assert.equal(of("music-gen").protocol, "custom");
    assert.deepEqual(of("music-gen").modes, [], "音乐没有通用格式，先不声明能做什么");
  } finally {
    t.close();
  }
});

test("视频：/videos 协议出两个候选，查到做完再下载；可以选定一个", async () => {
  const t = await boot();
  try {
    await t.api("PATCH", `/api/models/${t.id("doubao-seedance-pro")}`, { enabled: false });
    await t.api("PATCH", `/api/models/${t.id("any-video-model")}`, { price: 0.1 });
    const frame = await t.upload(solidPng(1280, 720, [1, 2, 3]));
    const bad = await t.api("POST", "/api/generate/video", { projectId: t.projectId, prompt: "阿岳回头", mode: "first-last", first: frame.url, seconds: 5 });
    assert.match(bad.data.error, /需要一张结尾的图/);
    const noMode = await t.api("POST", "/api/generate/video", { projectId: t.projectId, prompt: "阿岳回头", mode: "first-last", first: frame.url, last: frame.url, seconds: 5 });
    assert.match(noMode.data.error, /不支持首尾帧/);

    calls.length = 0;
    const made = await t.api("POST", "/api/generate/video", { projectId: t.projectId, prompt: "阿岳回头招手", mode: "image", first: frame.url, seconds: 5, ratio: "16:9", count: 2, camera: "push" });
    assert.equal(made.status, 200);
    assert.equal(made.data.kind, "video");
    assert.equal(made.data.estimate.amount, 1, "0.1 元一秒 × 5 秒 × 2 个候选");
    const task = await t.done(made.data.id);
    assert.equal(task.status, "succeeded");
    assert.equal(task.outputs.length, 2);
    assert.deepEqual(task.outputs.map((o) => [o.kind, o.seconds, o.issues]), [["video", 5, []], ["video", 5, []]]);
    assert.equal(task.cost, 1);
    assert.equal(task.jobs, undefined, "做完后不再留着模型服务那边的任务编号");
    assert.match(task.finalPrompt!, /Camera: slow push-in/);
    const create = calls.filter((c) => c.method === "POST" && c.path === "/v1/videos");
    assert.equal(create.length, 2);
    assert.match(create[0]!.raw, /name="input_reference"; filename="reference\.png"/);
    assert.match(create[0]!.raw, /name="size"\r\n\r\n1280x720/);

    const file = await fetch(t.base + task.outputs[0]!.url, { headers: { Range: "bytes=4-7" } });
    assert.equal(file.status, 206);
    assert.equal(await file.text(), "ftyp");
    assert.equal(file.headers.get("content-type"), "video/mp4");

    assert.equal((await t.api("POST", `/api/tasks/${task.id}/pick`, { index: 2 })).data.pick, 2);
    assert.equal((await t.api("POST", `/api/tasks/${task.id}/pick`, { index: 5 })).status, 400);
  } finally {
    t.close();
  }
});

test("视频：候选里有一个没成功，其余照常交付并如实说明；全没成功才算失败", async () => {
  const t = await boot();
  try {
    await t.api("PATCH", `/api/models/${t.id("doubao-seedance-pro")}`, { enabled: false });
    failNext = 1;
    const partial = await t.done((await t.api("POST", "/api/generate/video", { projectId: t.projectId, prompt: "雪粒横着飞", mode: "text", seconds: 5, count: 2 })).data.id);
    assert.equal(partial.status, "succeeded");
    assert.equal(partial.outputs.length, 1);
    assert.match(partial.notes![0]!, /2 个候选里有 1 个没成功/);

    failNext = 1;
    const failed = await t.done((await t.api("POST", "/api/generate/video", { projectId: t.projectId, prompt: "雪粒横着飞", mode: "text", seconds: 5 })).data.id);
    assert.equal(failed.status, "failed");
    assert.match(failed.error!.raw!, /排队的人太多/);
    assert.equal(failed.cost, null);
  } finally {
    t.close();
  }
});

test("视频：火山方舟协议的首尾帧；时长和要的不一样会标出来", async () => {
  const t = await boot();
  try {
    const a = await t.upload(solidPng(1280, 720, [1, 2, 3]));
    const b = await t.upload(solidPng(1280, 720, [3, 2, 1]));
    calls.length = 0;
    const task = await t.done((await t.api("POST", "/api/generate/video", { projectId: t.projectId, prompt: "从清晨到黄昏", mode: "first-last", first: a.url, last: b.url, seconds: 5, withAudio: true })).data.id);
    assert.equal(task.status, "succeeded");
    assert.equal(task.decision.modelId.endsWith("doubao-seedance-pro"), true, "只有它标了首尾帧");
    const sent = calls.find((c) => c.path === "/v1/contents/generations/tasks")!.json;
    assert.deepEqual(sent.content.map((c: any) => c.role ?? c.type), ["text", "first_frame", "last_frame"]);
    assert.equal(sent.generate_audio, true);
    assert.deepEqual(task.outputs[0]!.issues, ["要的是 5 秒，实际是 8 秒"]);
  } finally {
    t.close();
  }
});

test("程序中途重启：已经提交给模型服务的视频任务接着查，不重新提交", async () => {
  const first = await boot();
  await first.api("PATCH", `/api/models/${first.id("doubao-seedance-pro")}`, { enabled: false });
  calls.length = 0;
  polls.clear();
  const made = await first.api("POST", "/api/generate/video", { projectId: first.projectId, prompt: "风吹围巾", mode: "text", seconds: 5 });
  await first.until(async () => ((await first.state()).tasks as Task[]).find((x) => x.id === made.data.id)?.jobs?.length === 1);
  first.stop();

  const again = await boot(first.dataDir, false);
  try {
    const task = await again.done(made.data.id);
    assert.equal(task.status, "succeeded");
    assert.equal(calls.filter((c) => c.method === "POST" && c.path === "/v1/videos").length, 1, "只提交过一次");
  } finally {
    again.close();
  }
});

test("配音：选音色、按字数估价；音色资产来自克隆", async () => {
  const t = await boot();
  try {
    await t.api("PATCH", `/api/models/${t.id("tts-1")}`, { price: 2 });
    assert.match((await t.api("POST", "/api/generate/speech", { projectId: t.projectId, prompt: "零下十二度" })).data.error, /先选一个音色/);
    calls.length = 0;
    const made = await t.api("POST", "/api/generate/speech", { projectId: t.projectId, prompt: "零下十二度，也要喝口热的。", voice: "nova", speed: 1.2, instructions: "平静" });
    const task = await t.done(made.data.id);
    assert.equal(task.status, "succeeded");
    assert.equal(task.kind, "speech");
    assert.deepEqual(task.outputs.map((o) => [o.kind, o.url.split(".").pop()]), [["audio", "wav"]]);
    assert.deepEqual(calls.find((c) => c.path === "/v1/audio/speech")!.json, { model: "tts-1", input: "零下十二度，也要喝口热的。", voice: "nova", response_format: "mp3", speed: 1.2, instructions: "平静" });
    assert.equal(task.cost, 0.03, "13 个字，2 元一千字，四舍五入到分");

    // 克隆声音：模型要先标了这个用法，并且写好接口格式。
    const sample = await t.upload(toneWav(0.3));
    assert.equal(sample.kind, "audio");
    const noConsent = await t.api("POST", "/api/generate/voice", { projectId: t.projectId, sample: sample.url, name: "我的声音" });
    assert.match(noConsent.data.error, /授权/);
    assert.match((await t.api("POST", "/api/generate/voice", { projectId: t.projectId, sample: sample.url, name: "我的声音", consent: true })).data.error, /克隆声音/);
    const custom = { create: { path: "/voices", body: { name: "{prompt}", audio: "{audio}" } }, result: "voice_id", resultType: "text" };
    await t.api("PATCH", `/api/models/${t.id("tts-1")}`, { modes: ["tts", "voice-clone"] });
    const cloneModel = await t.api("PATCH", `/api/models/${t.id("upscaler")}`, { category: "speech", modes: ["voice-clone"], protocol: "custom", custom });
    assert.equal(cloneModel.status, 200);
    await t.api("PATCH", `/api/models/${t.id("tts-1")}`, { modes: ["tts"] });
    const clone = await t.done((await t.api("POST", "/api/generate/voice", { projectId: t.projectId, sample: sample.url, name: "我的声音", consent: true })).data.id);
    assert.equal(clone.status, "succeeded");
    assert.equal(clone.text, "voice_abc");
    assert.match(calls.find((c) => c.path === "/v1/voices")!.json.audio, /^data:audio\/wav;base64,/);

    assert.match((await t.api("POST", "/api/assets", { projectId: t.projectId, kind: "voice", name: "编的" })).data.error, /成功的克隆/);
    const voice = (await t.api("POST", "/api/assets", { projectId: t.projectId, kind: "voice", name: "我的声音", taskId: clone.id })).data as Asset;
    assert.deepEqual(voice.voice, { modelId: clone.decision.modelId, voiceId: "voice_abc" });
  } finally {
    t.close();
  }
});

test("音乐和放大：没有内置协议的接口，用自己写的格式接进来", async () => {
  const t = await boot();
  try {
    assert.match((await t.api("POST", "/api/generate/music", { projectId: t.projectId, prompt: "钢琴，晨光", seconds: 30 })).data.error, /生成音乐/);
    const wrong = await t.api("PATCH", `/api/models/${t.id("music-gen")}`, { custom: { create: {} } });
    assert.equal(wrong.status, 400);
    assert.match(wrong.data.error, /create\.path/);
    const custom = { create: { path: "/music/generations", body: { model: "{model}", prompt: "{prompt}", duration: "{seconds}" } }, jobId: "id", poll: { path: "/music/generations/{jobId}" }, status: "status", done: ["succeeded"], result: "audio_url" };
    await t.api("PATCH", `/api/models/${t.id("music-gen")}`, { modes: ["music"], custom, price: 0.01 });
    polls.clear();
    calls.length = 0;
    const song = await t.done((await t.api("POST", "/api/generate/music", { projectId: t.projectId, prompt: "钢琴，晨光", seconds: 30 })).data.id);
    assert.equal(song.status, "succeeded");
    assert.deepEqual(calls.find((c) => c.path === "/v1/music/generations")!.json, { model: "music-gen", prompt: "钢琴，晨光", duration: 30 });
    assert.equal(song.outputs[0]!.kind, "audio");
    assert.equal(song.cost, 0.3);

    // 放大：通用的改图接口做不了，接一个标了“放大”的模型后图片工具里就能用。
    const source = await t.upload(solidPng(1024, 1024, [7, 7, 7]));
    assert.match((await t.api("POST", "/api/image-tools", { projectId: t.projectId, tool: "upscale", source: source.url })).data.error, /要接一个专门的模型/);
    await t.api("PATCH", `/api/models/${t.id("upscaler")}`, { category: "image", modes: ["upscale"], protocol: "custom", custom: { create: { path: "/upscale", body: { image: "{image_base64}" } }, result: "data.0.b64", resultType: "base64" } });
    const big = await t.done((await t.api("POST", "/api/image-tools", { projectId: t.projectId, tool: "upscale", source: source.url })).data.id);
    assert.equal(big.status, "succeeded");
    assert.deepEqual([big.outputs[0]!.width, big.outputs[0]!.height], [2048, 2048]);
  } finally {
    t.close();
  }
});

test("引用带图的角色资产：模型能收图就把图发过去，不能就如实说只附了文字", async () => {
  const t = await boot();
  try {
    const face = await t.upload(solidPng(1024, 1024, [200, 150, 120]));
    const sheet = await t.upload(solidPng(1536, 1024, [200, 150, 120]));
    const hero = (await t.api("POST", "/api/assets", { projectId: t.projectId, kind: "character", name: "阿岳", description: "红围巾，左眉有浅疤" })).data as Asset;
    const patched = await t.api("PATCH", `/api/assets/${hero.id}`, { image: face.url, sheet: sheet.url });
    assert.deepEqual([patched.data.images[0], patched.data.sheet], [face.url, sheet.url]);
    assert.equal((await t.api("PATCH", `/api/assets/${hero.id}`, { image: "/media/../db.json" })).status, 400);

    const plain = await t.done((await t.api("POST", "/api/generate/image", { projectId: t.projectId, prompt: "阿岳在山脊上", assetIds: [hero.id], rewrite: false })).data.id);
    assert.match(plain.notes![0]!, /这个模型不能收图/);

    await t.api("PATCH", `/api/models/${t.id("image-pro")}`, { modes: ["text-to-image", "image-edit"] });
    calls.length = 0;
    const guided = await t.done((await t.api("POST", "/api/generate/image", { projectId: t.projectId, prompt: "阿岳在山脊上", assetIds: [hero.id], rewrite: false })).data.id);
    assert.equal(guided.status, "succeeded");
    assert.match(guided.notes![0]!, /带了 2 张参考图/);
    const sent = calls.find((c) => c.path === "/v1/images/edits")!;
    assert.equal(sent.raw.match(/name="image\[\]"/g)!.length, 2);
    assert.match(guided.finalPrompt!, /红围巾/);
  } finally {
    t.close();
  }
});

test("画布：图片连到视频节点是首帧，文本连到声音节点是配音稿", async () => {
  const t = await boot();
  try {
    await t.api("PATCH", `/api/models/${t.id("doubao-seedance-pro")}`, { enabled: false });
    const canvas = (await t.api("POST", "/api/canvases", { projectId: t.projectId, title: "" })).data;
    const frame = await t.upload(solidPng(1280, 720, [1, 2, 3]));
    const applied = await t.api("POST", `/api/canvases/${canvas.id}/ops`, {
      ops: [
        { type: "add_node", nodeType: "image", id: "img", src: frame.url },
        { type: "add_node", nodeType: "text", id: "line", text: "零下十二度" },
        { type: "add_node", nodeType: "video", id: "vid", prompt: "他回头招手", seconds: 5 },
        { type: "add_node", nodeType: "audio", id: "say", audioKind: "speech", voice: "nova" },
        { type: "connect", from: "img", to: "vid" },
        { type: "connect", from: "line", to: "say" },
      ],
    });
    assert.equal(applied.status, 200);
    assert.match((await t.api("POST", `/api/canvases/${canvas.id}/ops`, { ops: [{ type: "connect", from: "img", to: "say" }] })).data.error, /只能接文本/);

    const video = await t.done((await t.api("POST", `/api/canvases/${canvas.id}/nodes/vid/run`)).data.id);
    assert.equal(video.status, "succeeded");
    assert.deepEqual([video.kind, video.request.video!.mode, video.request.video!.first], ["video", "image", frame.url]);
    const speech = await t.done((await t.api("POST", `/api/canvases/${canvas.id}/nodes/say/run`)).data.id);
    assert.deepEqual([speech.kind, speech.request.prompt, speech.request.speech!.voice], ["speech", "零下十二度", "nova"]);
    const doc = (await t.state()).canvases[0];
    assert.equal(doc.nodes.find((n: any) => n.id === "vid").taskId, video.id);
  } finally {
    t.close();
  }
});

test("改已有的视频：没有支持的模型时说清楚怎么接；接上以后视频、图、范围、指令都带过去；重新生成不会把指令包两层", async () => {
  const t = await boot();
  try {
    const clip = await t.upload(stubMp4(6));
    const frame = await t.upload(solidPng(64, 64, [200, 40, 40]));
    const edit = (body: Record<string, unknown>) => t.api("POST", "/api/generate/video", { projectId: t.projectId, seconds: 6, source: clip.url, ...body });
    assert.match((await edit({ tool: "reshoot", prompt: "让他回头更慢" })).data.error, /没有通用的接口格式.*自己写格式/);
    assert.match((await edit({ tool: "nope", prompt: "x" })).data.error, /没有这个视频工具/);

    const custom = { create: { path: "/video/edit", body: { model: "{model}", task: "{tool}", instruction: "{prompt}", video: "{video}", image: "{image}", start: "{from}", end: "{to}" } }, result: "result.url" };
    await t.api("PATCH", `/api/models/${t.id("any-video-model")}`, { modes: ["text-to-video", "video-edit", "motion-transfer"], protocol: "custom", custom, price: 0.5 });
    assert.match((await edit({ tool: "reshoot" })).data.error, /需要写一句话/);
    assert.match((await edit({ tool: "restyle" })).data.error, /还需要一张图/);
    assert.match((await t.api("POST", "/api/generate/video", { projectId: t.projectId, tool: "desub", seconds: 6 })).data.error, /要先选一段视频/);
    assert.match((await edit({ tool: "matte" })).data.error, /勾上“视频抠像”/, "标了改视频，没标抠像，抠像还是用不了");

    calls.length = 0;
    const done = await t.done((await edit({ tool: "reshoot", prompt: "让他回头更慢", range: { from: 2, to: 4.5 } })).data.id);
    assert.equal(done.status, "succeeded", JSON.stringify(done.error));
    const sent = calls.find((c) => c.path === "/v1/video/edit")!.json as Record<string, any>;
    assert.deepEqual([sent.model, sent.task, sent.start, sent.end, "image" in sent], ["any-video-model", "reshoot", 2, 4.5, false]);
    assert.match(sent.video, /^data:video\/mp4;base64,/);
    assert.match(sent.instruction, /^Redo part of this video: 让他回头更慢\. Only change the part from 2s to 4\.5s/);
    assert.deepEqual([done.outputs[0]!.kind, done.cost, done.request.video!.said], ["video", 4, "让他回头更慢"]);

    // 动作迁移：视频和那张角色图都带上。
    calls.length = 0;
    const moved = await t.done((await edit({ tool: "motion", first: frame.url })).data.id);
    const motion = calls.find((c) => c.path === "/v1/video/edit")!.json as Record<string, any>;
    assert.equal(moved.status, "succeeded");
    assert.deepEqual([motion.task, /^data:image\/png/.test(motion.image), /^data:video\/mp4/.test(motion.video)], ["motion", true, true]);

    // 内置协议收到一段视频时直接说做不了，不会悄悄当成文生视频发出去。
    await t.api("PATCH", `/api/models/${t.id("any-video-model")}`, { protocol: "videos" });
    const refused = await t.done((await edit({ tool: "erase", prompt: "路边的垃圾桶" })).data.id);
    assert.equal(refused.status, "failed");
    assert.match(refused.error!.message, /不支持改已有的视频/);

    // 换回能做的格式后再试一次：指令还是从用户那句原话拼，不会变成“Remove…: Remove…”。
    await t.api("PATCH", `/api/models/${t.id("any-video-model")}`, { protocol: "custom", custom });
    calls.length = 0;
    const again = await t.done((await t.api("POST", `/api/tasks/${refused.id}/retry`)).data.id);
    assert.equal(again.status, "succeeded");
    const retried = (calls.find((c) => c.path === "/v1/video/edit")!.json as Record<string, any>).instruction as string;
    assert.equal((retried.match(/Remove this from the video/g) ?? []).length, 1);
    assert.match(retried, /: 路边的垃圾桶\./);
  } finally {
    t.close();
  }
});

test("角色的属性和造型；设计音色：没有支持的模型时说清楚，接上后存成音色资产并能绑到角色上", async () => {
  const t = await boot();
  try {
    const made = (await t.api("POST", "/api/assets", { projectId: t.projectId, kind: "character", name: "阿岳", description: "登山向导", traits: { gender: "男", age: "青年", style: "赛博" } })).data as Asset;
    assert.deepEqual(made.traits, { gender: "男", age: "青年" }, "不认识的值不留");
    const patch = (body: Record<string, unknown>) => t.api("PATCH", `/api/assets/${made.id}`, body);
    assert.deepEqual((await patch({ traits: { style: "写实" } })).data.traits, { style: "写实" });

    const winter = await t.upload(solidPng(64, 64, [30, 60, 200]));
    assert.match((await patch({ look: { image: winter.url } })).data.error, /起个名字/);
    assert.match((await patch({ look: { name: "冬装" } })).data.error, /要带一张图/);
    const withLook = (await patch({ look: { name: "冬装", image: winter.url, note: "深灰冲锋衣，红围巾" } })).data as Asset;
    assert.deepEqual(withLook.looks!.map((l) => [l.name, l.image, l.note]), [["冬装", winter.url, "深灰冲锋衣，红围巾"]]);
    const lookId = withLook.looks![0]!.id;
    assert.equal((await patch({ look: { id: lookId, name: "雪地装" } })).data.looks[0].name, "雪地装");
    assert.deepEqual((await patch({ look: { remove: lookId } })).data.looks, []);

    // 设计音色
    const design = (body: Record<string, unknown>) => t.api("POST", "/api/generate/voice-design", { projectId: t.projectId, ...body });
    assert.match((await design({ name: "向导的声音", description: "四十岁男性，低沉，语速慢" })).data.error, /没有通用的接口格式.*勾上“设计音色”/);
    await t.api("PATCH", `/api/models/${t.id("upscaler")}`, { category: "speech", modes: ["voice-design"], protocol: "custom", custom: { create: { path: "/voices", body: { name: "{voice}", description: "{prompt}" } }, result: "voice_id", resultType: "text" } });
    assert.match((await design({ name: "向导的声音", description: " " })).data.error, /写一句话描述/);
    calls.length = 0;
    const done = await t.done((await design({ name: "向导的声音", description: "四十岁男性，低沉，语速慢" })).data.id);
    assert.equal(done.status, "succeeded", JSON.stringify(done.error));
    assert.deepEqual(calls.find((c) => c.path === "/v1/voices")!.json, { name: "向导的声音", description: "四十岁男性，低沉，语速慢" });
    const voice = (await t.api("POST", "/api/assets", { projectId: t.projectId, kind: "voice", taskId: done.id })).data as Asset;
    assert.deepEqual([voice.name, voice.description, voice.voice!.voiceId], ["向导的声音", "四十岁男性，低沉，语速慢", "voice_abc"]);
    assert.equal((await patch({ voiceRef: voice.id })).data.voiceRef, voice.id);
  } finally {
    t.close();
  }
});
