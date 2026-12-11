import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { AddressInfo } from "node:net";
import type { Asset, CanvasDoc, ChatSession, Task } from "@super-media/core";
import { createApp } from "../src/app";
import { solidPng } from "../src/png";

/**
 * 第 33 阶段：画布的参考强度、对节点说话、历史里的重试；资产的批量操作和用在几个项目；
 * 角色的分项设定、单独重出视角、复刻妆造、音色音高。模型都是假的。
 */
const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0 && spawnSync("ffprobe", ["-version"]).status === 0;
const calls: Array<{ path: string; raw: string }> = [];
let fake: Server;
let fakeUrl: string;
const png = () => Buffer.from(solidPng(64, 64, [9, 9, 9])).toString("base64");

/** 对话模型：用户的话里带“OUTSIDE”就去改范围外的节点，否则改它自己。 */
function planner(body: any): unknown {
  const lastUser = body.messages.findLastIndex((m: any) => m.role === "user");
  const said = body.messages.slice(lastUser).filter((m: any) => m.role === "assistant").length;
  if (said > 0) return { choices: [{ message: { content: "好了。" } }] };
  const text = String(body.messages[lastUser].content);
  const target = text.includes("OUTSIDE") ? "other" : "hero";
  return { choices: [{ message: { content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "canvas_apply", arguments: JSON.stringify({ summary: "改提示词", ops: [{ type: "update_node", id: target, prompt: "黄昏" }] }) } }] } }] };
}

before(async () => {
  fake = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks).toString("latin1");
    calls.push({ path: req.url!, raw });
    const send = (payload: unknown) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(payload));
    };
    if (req.url === "/v1/models") return send({ data: [{ id: "chat-tools" }, { id: "image-pro" }, { id: "tts-1" }] });
    if (req.url === "/v1/images/generations" || req.url === "/v1/images/edits") return send({ data: [{ b64_json: png() }] });
    if (req.url === "/v1/audio/speech") {
      // 用 ffmpeg 现做一段 1 秒的正弦波 wav，调音高要真的声音。
      const out = spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=24000", "-t", "1", "-f", "wav", "-"], { maxBuffer: 1 << 22 });
      return void res.writeHead(200, { "Content-Type": "audio/wav" }).end(out.stdout);
    }
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (body.tools?.some((t: any) => t.function.name === "ping")) return send({ choices: [{ message: { content: null, tool_calls: [{ id: "p", function: { name: "ping", arguments: "{}" } }] } }] });
    if (body.tools?.some((t: any) => t.function.name === "canvas_apply")) return send(planner(body));
    send({ choices: [{ message: { content: "收到" } }] });
  });
  await new Promise<void>((resolve) => fake.listen(0, "127.0.0.1", resolve));
  fakeUrl = `http://127.0.0.1:${(fake.address() as AddressInfo).port}/v1`;
});

after(() => fake.close());

async function boot() {
  const dataDir = mkdtempSync(join(tmpdir(), "super-media-p33-"));
  const app = createApp({ dataDir, skillsDir: join(import.meta.dirname, "../../../skills"), pollMs: 10 });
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
  const close = () => {
    app.tasks.dispose();
    app.server.close();
    app.server.closeAllConnections();
    rmSync(dataDir, { recursive: true, force: true });
  };
  await api("POST", "/api/providers", { baseUrl: fakeUrl, apiKey: "k" });
  await api("PUT", "/api/settings", { rewritePrompts: false, singleLimit: null });
  const s = await state();
  const id = (name: string) => encodeURIComponent(s.models.find((m: any) => m.name === name).id);
  // 图片模型能改图（参考强度、复刻妆造、单独出视角都要）。
  await api("PATCH", `/api/models/${id("image-pro")}`, { modes: ["text-to-image", "image-edit"] });
  return { api, upload, state, until, done, close, id, dataDir, projectId: s.projects[0].id as string };
}

test("参考强度写进改图的提示词；历史里“重试”照原样再来一次，结果回到原来的节点", async () => {
  const t = await boot();
  try {
    const canvas = (await t.api("POST", "/api/canvases", { projectId: t.projectId, title: "" })).data as CanvasDoc;
    const ref = await t.upload(solidPng(32, 32, [200, 50, 50]));
    const ops = (list: unknown[]) => t.api("POST", `/api/canvases/${canvas.id}/ops`, { ops: list });
    await ops([
      { type: "add_node", nodeType: "image", id: "ref", src: ref.url },
      { type: "add_node", nodeType: "image", id: "hero", prompt: "雪山顶的柴犬", strength: 0.9 },
      { type: "connect", from: "ref", to: "hero" },
    ]);
    calls.length = 0;
    const first = await t.api("POST", `/api/canvases/${canvas.id}/nodes/hero/run`);
    assert.equal(first.status, 200, first.data.error);
    const task = await t.done(first.data.id);
    assert.equal(task.status, "succeeded", task.error?.message);
    assert.equal(task.request.prompt, "雪山顶的柴犬\n\nFollow the reference image closely: keep its subject, composition, palette, lighting and style.");
    assert.ok(calls.some((c) => c.path === "/v1/images/edits"));
    // 没设强度的不加这句。
    await ops([{ type: "add_node", nodeType: "image", id: "plain", prompt: "雪山" }, { type: "connect", from: "ref", to: "plain" }]);
    const plain = await t.done((await t.api("POST", `/api/canvases/${canvas.id}/nodes/plain/run`)).data.id);
    assert.equal(plain.request.prompt, "雪山");

    const again = await t.api("POST", `/api/tasks/${task.id}/again`);
    assert.equal(again.status, 200, again.data.error);
    assert.notEqual(again.data.id, task.id);
    assert.equal(again.data.nodeId, "hero");
    await t.done(again.data.id);
    const doc = ((await t.state()).canvases as CanvasDoc[]).find((c) => c.id === canvas.id)!;
    assert.equal(doc.nodes.find((n) => n.id === "hero")!.taskId, again.data.id);
    // 节点删了，重试的结果不再挂回去。
    await ops([{ type: "delete_nodes", ids: ["plain"] }]);
    const orphan = await t.api("POST", `/api/tasks/${plain.id}/again`);
    assert.equal(orphan.data.nodeId, undefined);
  } finally {
    t.close();
  }
});

test("对这个节点说：只许改它和它的上游，计划动到别的节点就不提交", async () => {
  const t = await boot();
  try {
    await t.api("POST", `/api/models/${t.id("chat-tools")}/verify`);
    const canvas = (await t.api("POST", "/api/canvases", { projectId: t.projectId, title: "" })).data as CanvasDoc;
    await t.api("POST", `/api/canvases/${canvas.id}/ops`, {
      ops: [
        { type: "add_node", nodeType: "text", id: "words", text: "柴犬" },
        { type: "add_node", nodeType: "image", id: "hero", title: "主图", prompt: "清晨" },
        { type: "add_node", nodeType: "image", id: "other", title: "别的图", prompt: "海边" },
        { type: "connect", from: "words", to: "hero" },
      ],
    });
    const chat = (await t.api("POST", "/api/chats", { projectId: t.projectId, canvasId: canvas.id })).data as ChatSession;
    const settled = () => t.until(async () => ((await t.state()).chats as ChatSession[]).find((c) => c.id === chat.id && !c.running && c.items.some((i) => i.role === "assistant")));
    let sent = await t.api("POST", `/api/chats/${chat.id}/messages`, { text: "OUTSIDE 背景换成黄昏", nodeId: "hero" });
    assert.equal(sent.status, 200, sent.data.error);
    assert.deepEqual(sent.data.scope.sort(), ["hero", "words"]);
    assert.match(sent.data.items.at(-1).text, /这句话是对“主图”说的：只改它和它的上游节点（1 个）/);
    let s = await settled();
    const blocked = s.items.find((i) => i.role === "tool" && i.name === "canvas_apply") as any;
    assert.match(blocked.result, /动到了 别的图，没有提交/);
    assert.equal(blocked.proposal, undefined);

    sent = await t.api("POST", `/api/chats/${chat.id}/messages`, { text: "背景换成黄昏", nodeId: "hero" });
    s = await t.until(async () => ((await t.state()).chats as ChatSession[]).find((c) => c.id === chat.id && !c.running && c.items.some((i) => i.role === "tool" && (i as any).proposal)));
    const proposed = s.items.findLast((i) => i.role === "tool" && (i as any).proposal) as any;
    assert.equal(proposed.proposal.status, "pending");
    // 普通的一句话不带范围。
    await t.api("POST", `/api/chats/${chat.id}/messages`, { text: "随便看看" });
    assert.equal(((await t.state()).chats as ChatSession[]).find((c) => c.id === chat.id)!.scope, undefined);
    assert.match((await t.api("POST", `/api/chats/${chat.id}/messages`, { text: "x", nodeId: "nope" })).data.error, /找不到这个节点/);
  } finally {
    t.close();
  }
});

test("资产批量操作：放文件夹、加标签、收藏、进回收站和恢复、设成共用", async () => {
  const t = await boot();
  try {
    const make = async (name: string) => (await t.api("POST", "/api/assets", { projectId: t.projectId, kind: "prop", name, description: "" })).data as Asset;
    const [a, b, c] = [await make("围巾"), await make("帐篷"), await make("头灯")];
    assert.match((await t.api("POST", "/api/assets/batch", { ids: [] })).data.error, /先勾上/);
    assert.match((await t.api("POST", "/api/assets/batch", { ids: [a.id, "nope"], starred: true })).data.error, /找不到/);
    let r = await t.api("POST", "/api/assets/batch", { ids: [a.id, b.id], folder: "道具/户外", addTag: "雪山", starred: true });
    assert.equal(r.data.changed, 2);
    let assets = (await t.state()).assets as Asset[];
    for (const x of assets.filter((x) => [a.id, b.id].includes(x.id))) assert.deepEqual([x.folder, x.tags, x.starred], ["道具/户外", ["雪山"], true]);
    assert.equal(assets.find((x) => x.id === c.id)!.starred, undefined);
    r = await t.api("POST", "/api/assets/batch", { ids: [a.id, c.id], deleted: true });
    assets = (await t.state()).assets as Asset[];
    assert.ok(assets.find((x) => x.id === a.id)!.deletedAt && assets.find((x) => x.id === c.id)!.deletedAt);
    await t.api("POST", "/api/assets/batch", { ids: [a.id], deleted: false, shared: true });
    assets = (await t.state()).assets as Asset[];
    assert.deepEqual([assets.find((x) => x.id === a.id)!.deletedAt, assets.find((x) => x.id === a.id)!.projectId], [undefined, null]);
    assert.match((await t.api("POST", "/api/assets/batch", { ids: [b.id], folder: "a/b/c/d/e" })).data.error, /4 层/);
  } finally {
    t.close();
  }
});

test("角色：分项设定、单独重出一个视角（出好了挑了才换）、复刻妆造带两张图", async () => {
  const t = await boot();
  try {
    const main = await t.upload(solidPng(48, 64, [100, 100, 100]));
    const hero = (await t.api("POST", "/api/assets", { projectId: t.projectId, kind: "character", name: "阿岳", description: "三十出头的登山者" })).data as Asset;
    let r = await t.api("PATCH", `/api/assets/${hero.id}`, { parts: { face: "左眉有浅疤", hair: "  寸头 " } });
    assert.deepEqual(r.data.parts, { face: "左眉有浅疤", hair: "寸头" });
    r = await t.api("PATCH", `/api/assets/${hero.id}`, { parts: { hair: "" } });
    assert.deepEqual(r.data.parts, { face: "左眉有浅疤" });
    const prop = (await t.api("POST", "/api/assets", { projectId: t.projectId, kind: "prop", name: "围巾", description: "" })).data as Asset;
    assert.match((await t.api("PATCH", `/api/assets/${prop.id}`, { parts: { face: "x" } })).data.error, /只有角色/);

    assert.match((await t.api("POST", `/api/assets/${hero.id}/views/side`, { projectId: t.projectId })).data.error, /先有一张主图/);
    await t.api("PATCH", `/api/assets/${hero.id}`, { image: main.url });
    assert.match((await t.api("POST", `/api/assets/${hero.id}/views/top`, {})).data.error, /没有这个视角/);
    calls.length = 0;
    const view = await t.api("POST", `/api/assets/${hero.id}/views/side`, { projectId: t.projectId });
    assert.equal(view.status, 200, view.data.error);
    assert.equal(view.data.request.edit.tool, "angle");
    assert.equal(view.data.request.count, 2);
    assert.match(view.data.request.prompt, /90-degree side profile/);
    const viewTask = await t.done(view.data.id);
    assert.equal(viewTask.status, "succeeded", viewTask.error?.message);
    let a = ((await t.state()).assets as Asset[]).find((x) => x.id === hero.id)!;
    assert.equal(a.viewTasks?.side, view.data.id);
    assert.equal(a.views, undefined, "出好了不自动换");
    r = await t.api("PATCH", `/api/assets/${hero.id}`, { view: { id: "side", image: viewTask.outputs[0]!.url } });
    assert.deepEqual([r.data.views.side, r.data.viewTasks], [viewTask.outputs[0]!.url, undefined]);
    r = await t.api("PATCH", `/api/assets/${hero.id}`, { view: { id: "side", image: "" } });
    assert.equal(r.data.views, undefined);

    const photo = await t.upload(solidPng(40, 40, [10, 200, 10]));
    calls.length = 0;
    const copy = await t.api("POST", `/api/assets/${hero.id}/copy-look`, { photo: photo.url, projectId: t.projectId });
    assert.equal(copy.status, 200, copy.data.error);
    const copied = await t.done(copy.data.id);
    assert.equal(copied.status, "succeeded", copied.error?.message);
    const edit = calls.find((c) => c.path === "/v1/images/edits")!;
    assert.equal(edit.raw.split('name="image[]"').length - 1, 2, "主图和照片两张一起发");
    assert.match(edit.raw, /same outfit, hairstyle and makeup/);
    assert.match((await t.api("POST", `/api/assets/${hero.id}/copy-look`, { photo: "" })).data.error, /要一张照片/);
  } finally {
    t.close();
  }
});

test("角色绑的音色调音高：配出来以后用 ffmpeg 调，文件还在原来的地方", { skip: !hasFfmpeg && "没有 ffmpeg" }, async () => {
  const t = await boot();
  try {
    // 等 ffmpeg 检测好。
    await t.until(async () => (await t.state()).ffmpeg.available);
    assert.match((await t.api("POST", "/api/generate/speech", { projectId: t.projectId, prompt: "你等了一夜？", voice: "alloy", pitch: 20 })).data.error, /−12 到 12/);
    const made = await t.api("POST", "/api/generate/speech", { projectId: t.projectId, prompt: "你等了一夜？", voice: "alloy", pitch: -2 });
    assert.equal(made.status, 200, made.data.error);
    const task = await t.done(made.data.id);
    assert.equal(task.status, "succeeded", task.error?.message);
    assert.equal(task.request.speech?.pitch, -2);
    assert.equal(task.notes?.some((n) => /没调成/.test(n)) ?? false, false, JSON.stringify(task.notes));
    const file = join(t.dataDir, "media", task.outputs[0]!.url.slice("/media/".length));
    const bytes = readFileSync(file);
    assert.equal(bytes.subarray(0, 4).toString(), "RIFF");
    // 调过以后用 ffprobe 看采样率：先重采样到 44100 再变调，写回的是 44100。
    const probe = spawnSync("ffprobe", ["-v", "error", "-show_entries", "stream=sample_rate", "-of", "csv=p=0", file]).stdout.toString().trim();
    assert.equal(probe, "44100");
    // 角色上设音高：范围外的报错。
    const hero = (await t.api("POST", "/api/assets", { projectId: t.projectId, kind: "character", name: "阿岳", description: "" })).data as Asset;
    assert.equal((await t.api("PATCH", `/api/assets/${hero.id}`, { voicePitch: 3 })).data.voicePitch, 3);
    assert.equal((await t.api("PATCH", `/api/assets/${hero.id}`, { voicePitch: 0 })).data.voicePitch, undefined);
    assert.match((await t.api("PATCH", `/api/assets/${hero.id}`, { voicePitch: 1.5 })).data.error, /整数/);
  } finally {
    t.close();
  }
});

test("快速生成带参考图：走“参考生成”，发给改图接口；图找不到就先说", async () => {
  const t = await boot();
  try {
    const missing = await t.api("POST", "/api/generate/image", { projectId: t.projectId, prompt: "照这张出", reference: "/media/没有这个.png" });
    assert.equal(missing.status, 400);
    assert.match(missing.data.error, /找不到要处理的那张图/);
    const ref = await t.upload(solidPng(32, 32, [10, 200, 10]));
    calls.length = 0;
    const made = (await t.api("POST", "/api/generate/image", { projectId: t.projectId, prompt: "照这张出一张雪地版", ratio: "1:1", count: 1, reference: ref.url })).data as Task;
    assert.deepEqual(made.request.edit, { tool: "reference", source: ref.url });
    const finished = await t.done(made.id);
    assert.equal(finished.status, "succeeded", finished.error?.message);
    assert.ok(calls.some((c) => c.path === "/v1/images/edits"), "带参考图时发给改图接口");
    // 不带参考图还是普通的文生图。
    const plain = (await t.api("POST", "/api/generate/image", { projectId: t.projectId, prompt: "一张雪地", ratio: "1:1", count: 1 })).data as Task;
    assert.equal(plain.request.edit, undefined);
  } finally {
    t.close();
  }
});
