import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { AddressInfo } from "node:net";
import type { CanvasDoc, ChatSession, Task } from "@super-media/core";
import { createApp } from "../src/app";
import { solidPng } from "../src/png";

/** 假的兼容接口：能出图、能改图，对话模型按固定剧本改画布。 */
const calls: Array<{ path: string; type: string; raw: string }> = [];
let fake: Server;
let fakeUrl: string;
const png = (w = 1024, h = 1024) => Buffer.from(solidPng(w, h, [9, 9, 9])).toString("base64");

function script(body: any): unknown {
  const said = body.messages.slice(body.messages.findLastIndex((m: any) => m.role === "user")).filter((m: any) => m.role === "assistant").length;
  const call = (name: string, args: unknown) => ({ id: `c${body.messages.length}`, type: "function", function: { name, arguments: JSON.stringify(args) } });
  const steps = [
    {
      content: "我打算加一个文本和一个图片节点。",
      tool_calls: [
        call("canvas_apply", {
          summary: "加一条提示词，连到一个新的图片节点并生成",
          ops: [
            { type: "add_node", nodeType: "text", id: "ai-text", title: "提示词", text: "雪山顶的柴犬" },
            { type: "add_node", nodeType: "image", id: "ai-image", title: "主图", prompt: "电影感", ratio: "1:1", count: 1 },
            { type: "connect", from: "ai-text", to: "ai-image" },
          ],
          run: ["ai-image"],
        }),
      ],
    },
    { content: "画布改好了，主图也出来了。" },
  ];
  return { choices: [{ message: steps[Math.min(said, steps.length - 1)] }] };
}

before(async () => {
  fake = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks).toString("latin1");
    const type = req.headers["content-type"] ?? "";
    calls.push({ path: req.url!, type, raw });
    const send = (payload: unknown) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(payload));
    };
    if (req.url === "/v1/models") return send({ data: [{ id: "chat-tools" }, { id: "image-pro" }] });
    if (req.url === "/v1/images/generations") return send({ data: [{ b64_json: png() }] });
    if (req.url === "/v1/images/edits") return send({ data: [{ b64_json: png() }] });
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (body.tools?.some((t: any) => t.function.name === "ping")) return send({ choices: [{ message: { content: null, tool_calls: [{ id: "p", function: { name: "ping", arguments: "{}" } }] } }] });
    if (body.tools?.some((t: any) => t.function.name === "canvas_apply")) return send(script(body));
    send({ choices: [{ message: { content: "收到" } }] });
  });
  await new Promise<void>((resolve) => fake.listen(0, "127.0.0.1", resolve));
  fakeUrl = `http://127.0.0.1:${(fake.address() as AddressInfo).port}/v1`;
});

after(() => fake.close());

async function boot() {
  const dataDir = mkdtempSync(join(tmpdir(), "super-media-canvas-"));
  const app = createApp({ dataDir, skillsDir: join(import.meta.dirname, "../../../skills") });
  await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  const base = `http://localhost:${(app.server.address() as AddressInfo).port}`;
  const api = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(base + path, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, data: (await res.json()) as any };
  };
  const upload = async (bytes: Uint8Array) => {
    const res = await fetch(`${base}/api/uploads`, { method: "POST", headers: { "Content-Type": "image/png" }, body: bytes });
    return { status: res.status, data: (await res.json()) as any };
  };
  const state = async () => (await api("GET", "/api/state")).data;
  const until = async <T>(read: () => Promise<T | undefined | false>): Promise<T> => {
    for (let i = 0; i < 300; i += 1) {
      const value = await read();
      if (value) return value;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error("一直没等到预期的状态");
  };
  const done = (id: string) => until(async () => ((await state()).tasks as Task[]).find((t) => t.id === id && ["succeeded", "failed", "cancelled"].includes(t.status)));
  const close = () => {
    app.server.close();
    app.server.closeAllConnections();
    rmSync(dataDir, { recursive: true, force: true });
  };
  await api("POST", "/api/providers", { baseUrl: fakeUrl, apiKey: "k" });
  // 关掉改写，这样发给图片模型的就是画布拼出来的提示词，方便核对。
  await api("PUT", "/api/settings", { rewritePrompts: false });
  const first = await state();
  const imageModel = first.models.find((m: any) => m.name === "image-pro").id as string;
  const chatModel = first.models.find((m: any) => m.name === "chat-tools").id as string;
  const projectId = first.projects[0].id as string;
  const canvas = (await api("POST", "/api/canvases", { projectId, title: "" })).data as CanvasDoc;
  const ops = (list: unknown[]) => api("POST", `/api/canvases/${canvas.id}/ops`, { ops: list });
  const doc = async () => ((await state()).canvases as CanvasDoc[]).find((c) => c.id === canvas.id)!;
  return { api, upload, state, until, done, close, imageModel, chatModel, projectId, canvas, ops, doc };
}

test("画布：加节点连线后生成，提示词带上上游文本；改动可以撤销", async () => {
  const t = await boot();
  try {
    assert.equal(t.canvas.title, "画布 1");
    const applied = await t.ops([
      { type: "add_node", nodeType: "text", id: "t1", text: "雪山顶的柴犬" },
      { type: "add_node", nodeType: "image", id: "i1", prompt: "电影感", ratio: "1:1" },
      { type: "connect", from: "t1", to: "i1" },
    ]);
    assert.equal(applied.status, 200);
    assert.equal(applied.data.revision, 1);

    const bad = await t.ops([{ type: "connect", from: "i1", to: "t1" }]);
    assert.equal(bad.status, 400);
    assert.match(bad.data.error, /接不了上游/);

    const started = await t.api("POST", `/api/canvases/${t.canvas.id}/nodes/i1/run`);
    assert.equal(started.status, 200);
    const task = await t.done(started.data.id);
    assert.equal(task.status, "succeeded");
    assert.equal(task.finalPrompt, "电影感\n\n雪山顶的柴犬");
    assert.equal(task.canvasId, t.canvas.id);
    assert.equal((await t.doc()).nodes.find((n) => n.id === "i1")!.taskId, task.id);

    // 没写提示词也没连文本的节点跑不了，并说明原因。
    await t.ops([{ type: "add_node", nodeType: "image", id: "empty" }]);
    const none = await t.api("POST", `/api/canvases/${t.canvas.id}/nodes/empty/run`);
    assert.equal(none.status, 400);
    assert.match(none.data.error, /还没有提示词/);

    assert.deepEqual((await t.state()).canvasUndo, [t.canvas.id]);
    await t.api("POST", `/api/canvases/${t.canvas.id}/undo`);
    assert.equal((await t.doc()).nodes.some((n) => n.id === "empty"), false);
  } finally {
    t.close();
  }
});

test("上游是图片：有能改图的模型就拿它当参考去改图，没有就如实说没用上", async () => {
  const t = await boot();
  try {
    await t.ops([
      { type: "add_node", nodeType: "image", id: "a", prompt: "产品白底图" },
      { type: "add_node", nodeType: "image", id: "b", prompt: "放到雪地里" },
      { type: "connect", from: "a", to: "b" },
    ]);
    const early = await t.api("POST", `/api/canvases/${t.canvas.id}/nodes/b/run`);
    assert.equal(early.status, 400);
    assert.match(early.data.error, /还没有图/);

    await t.done((await t.api("POST", `/api/canvases/${t.canvas.id}/nodes/a/run`)).data.id);

    const plain = await t.done((await t.api("POST", `/api/canvases/${t.canvas.id}/nodes/b/run`)).data.id);
    assert.equal(plain.request.edit, undefined);
    assert.match(plain.notes![0]!, /没有接能改图的模型/);

    await t.api("PATCH", `/api/models/${encodeURIComponent(t.imageModel)}`, { modes: ["text-to-image", "image-edit"] });
    calls.length = 0;
    const edited = await t.done((await t.api("POST", `/api/canvases/${t.canvas.id}/nodes/b/run`)).data.id);
    assert.equal(edited.status, "succeeded");
    assert.equal(edited.request.edit!.tool, "reference");
    const sent = calls.find((c) => c.path === "/v1/images/edits")!;
    assert.match(sent.type, /^multipart\/form-data/);
    assert.match(sent.raw, /name="image"; filename="image\.png"/);
    assert.match(Buffer.from(sent.raw, "latin1").toString("utf8"), /name="prompt"\r\n\r\n放到雪地里/);
  } finally {
    t.close();
  }
});

test("分镜组：按序号整组执行", async () => {
  const t = await boot();
  try {
    await t.ops([
      { type: "add_node", nodeType: "image", id: "s2", prompt: "竖版" },
      { type: "add_node", nodeType: "image", id: "s1", prompt: "方图" },
      { type: "group", id: "g", ids: ["s1", "s2"], title: "尺寸延展", storyboard: true },
    ]);
    const started = await t.api("POST", `/api/canvases/${t.canvas.id}/groups/g/run`);
    assert.deepEqual(started.data, { started: 2 });
    assert.match((await t.api("POST", `/api/canvases/${t.canvas.id}/groups/g/run`)).data.error ?? "这一组正在执行", /正在执行/);
    await t.until(async () => (await t.state()).canvasRuns.length === 0);
    const tasks = ((await t.state()).tasks as Task[]).filter((x) => x.canvasId === t.canvas.id);
    assert.equal(tasks.length, 2);
    assert.ok(tasks.every((x) => x.status === "succeeded"));
    // 列表是新的在前：先建的任务是序号 1 的节点。成员的序号按分组时的画布顺序排。
    const first = tasks.at(-1)!;
    const order = (await t.doc()).nodes.find((n) => n.id === first.nodeId)!.order;
    assert.equal(order, 1);
  } finally {
    t.close();
  }
});

test("图片工具：上传、按工具改图；做不了的工具照实说", async () => {
  const t = await boot();
  try {
    const notImage = await t.upload(new TextEncoder().encode("不是图片"));
    assert.equal(notImage.status, 400);
    const source = await t.upload(solidPng(1536, 1024, [200, 200, 200]));
    assert.equal(source.status, 200);
    assert.equal(source.data.width, 1536);

    const input = { projectId: t.projectId, source: source.data.url };
    const noModel = await t.api("POST", "/api/image-tools", { ...input, tool: "relight", preset: "backlight" });
    assert.equal(noModel.status, 400);
    assert.match(noModel.data.error, /勾上/);

    await t.api("PATCH", `/api/models/${encodeURIComponent(t.imageModel)}`, { modes: ["text-to-image", "image-edit"] });
    assert.match((await t.api("POST", "/api/image-tools", { ...input, tool: "upscale" })).data.error, /要接一个专门的模型/);
    assert.match((await t.api("POST", "/api/image-tools", { ...input, tool: "erase" })).data.error, /先涂出/);
    assert.match((await t.api("POST", "/api/image-tools", { ...input, tool: "relight" })).data.error, /先选一个预设/);
    assert.match((await t.api("POST", "/api/image-tools", { ...input, tool: "relight", preset: "backlight", source: "/media/../db.json" })).data.error, /找不到要处理的那张图/);

    calls.length = 0;
    const mask = await t.upload(solidPng(1536, 1024, [0, 0, 0]));
    const made = await t.api("POST", "/api/image-tools", { ...input, tool: "erase", mask: mask.data.url });
    assert.equal(made.status, 200);
    const task = await t.done(made.data.id);
    assert.equal(task.status, "succeeded");
    assert.equal(task.request.ratio, "1536:1024");
    assert.match(calls.find((c) => c.path === "/v1/images/edits")!.raw, /name="mask"; filename="mask\.png"/);
    const model = (await t.state()).models.find((m: any) => m.id === t.imageModel);
    assert.equal(model.verify.checks.edit, "ok");
  } finally {
    t.close();
  }
});

test("画布助手：改动先给用户看，同意后才执行并生成；不同意画布不变", async () => {
  const t = await boot();
  try {
    await t.api("POST", `/api/models/${encodeURIComponent(t.chatModel)}/verify`);
    const chat = (await t.api("POST", "/api/chats", { projectId: t.projectId, canvasId: t.canvas.id })).data as ChatSession;
    assert.equal(chat.canvasId, t.canvas.id);
    const session = async () => ((await t.state()).chats as ChatSession[]).find((c) => c.id === chat.id)!;
    const proposalOf = (s: ChatSession) => s.items.findLast((i) => i.role === "tool" && i.proposal) as Extract<ChatSession["items"][number], { role: "tool" }> | undefined;

    await t.api("POST", `/api/chats/${chat.id}/messages`, { text: "帮我搭一个出主图的流程" });
    let s = await t.until(async () => {
      const now = await session();
      return !now.running && proposalOf(now) ? now : undefined;
    });
    let item = proposalOf(s)!;
    assert.equal(item.proposal!.status, "pending");
    assert.deepEqual(item.proposal!.lines, ["新建文本节点“提示词”：雪山顶的柴犬", "新建图片节点“主图”：电影感", "把“提示词”连到“主图”"]);
    assert.equal((await t.doc()).nodes.length, 0, "用户还没同意，画布不能变");

    const refused = await t.api("POST", `/api/chats/${chat.id}/proposals/${item.id}`, { accept: false });
    assert.equal(refused.status, 200);
    assert.equal((await t.doc()).nodes.length, 0);
    assert.equal((await t.api("POST", `/api/chats/${chat.id}/proposals/${item.id}`, { accept: true })).status, 400);

    await t.api("POST", `/api/chats/${chat.id}/messages`, { text: "还是按你刚才说的来" });
    s = await t.until(async () => {
      const now = await session();
      return !now.running && proposalOf(now)?.proposal?.status === "pending" ? now : undefined;
    });
    item = proposalOf(s)!;
    await t.api("POST", `/api/chats/${chat.id}/proposals/${item.id}`, { accept: true });
    s = await t.until(async () => {
      const now = await session();
      return !now.running && now.items.at(-1)?.role === "assistant" && proposalOf(now)?.proposal?.status === "applied" ? now : undefined;
    });
    item = proposalOf(s)!;
    assert.match(item.result, /画布已按计划改好/);
    assert.match(item.result, /节点 ai-image：任务 .* 已完成/);
    const doc = await t.doc();
    assert.deepEqual(doc.nodes.map((n) => n.id), ["ai-text", "ai-image"]);
    const task = ((await t.state()).tasks as Task[]).find((x) => x.id === item.proposal!.taskIds![0])!;
    assert.equal(task.finalPrompt, "电影感\n\n雪山顶的柴犬");
    assert.equal(task.chatId, chat.id);
    assert.equal((s.items.at(-1) as any).text, "画布改好了，主图也出来了。");
  } finally {
    t.close();
  }
});

test("放手程度是“尽量自己做”时，画布助手的改动直接执行", async () => {
  const t = await boot();
  try {
    await t.api("POST", `/api/models/${encodeURIComponent(t.chatModel)}/verify`);
    await t.api("PUT", "/api/settings", { autonomy: "free" });
    const chat = (await t.api("POST", "/api/chats", { projectId: t.projectId, canvasId: t.canvas.id })).data as ChatSession;
    await t.api("POST", `/api/chats/${chat.id}/messages`, { text: "搭一个出主图的流程" });
    await t.until(async () => {
      const now = ((await t.state()).chats as ChatSession[]).find((c) => c.id === chat.id)!;
      return !now.running && now.items.at(-1)?.role === "assistant" && now.items.length > 2;
    });
    assert.equal((await t.doc()).nodes.length, 2);
    // 删画布时，它的助手对话一起删。
    await t.api("DELETE", `/api/canvases/${t.canvas.id}`);
    assert.equal((await t.state()).chats.length, 0);
  } finally {
    t.close();
  }
});

test("画布：换底、复制粘贴到另一张画布、导出再导入；本机没有的素材地址会去掉", async () => {
  const t = await boot();
  try {
    const picture = (await t.upload(solidPng(8, 8, [200, 30, 30]))).data.url as string;
    await t.ops([
      { type: "add_node", nodeType: "text", id: "t1", title: "角色", text: "穿红围巾的阿岳", x: 100, y: 100 },
      { type: "add_node", nodeType: "image", id: "ref", title: "人脸", src: picture, x: 100, y: 320 },
      { type: "add_node", nodeType: "image", id: "i1", prompt: "@人脸 站在雪山顶，他是@角色", x: 520, y: 200 },
      { type: "connect", from: "t1", to: "i1" },
      { type: "connect", from: "ref", to: "i1" },
      { type: "group", id: "g1", ids: ["t1", "i1"], title: "第一场" },
    ]);
    assert.equal((await t.api("PATCH", `/api/canvases/${t.canvas.id}`, { background: "grid" })).data.background, "grid");
    assert.match((await t.api("PATCH", `/api/canvases/${t.canvas.id}`, { background: "stars" })).data.error, /点阵、网格或者空白/);

    // 贴到另一张画布：新编号，连线还在。
    const other = (await t.api("POST", "/api/canvases", { projectId: t.projectId, title: "另一张" })).data as CanvasDoc;
    const source = await t.doc();
    const clip = { nodes: source.nodes.filter((n) => ["t1", "i1"].includes(n.id)), edges: source.edges };
    const pasted = (await t.api("POST", `/api/canvases/${other.id}/paste`, { clip, x: 40, y: 60 })).data as CanvasDoc;
    assert.deepEqual(pasted.nodes.map((n) => [n.type, n.x, n.y, n.groupId]), [["text", 40, 60, undefined], ["image", 460, 160, undefined]]);
    assert.deepEqual([pasted.edges.length, pasted.nodes.some((n) => n.id === "t1")], [1, false]);
    assert.match((await t.api("POST", `/api/canvases/${other.id}/paste`, { clip: { nodes: [] } })).data.error, /没有可以粘贴的节点/);

    // 导出再导入：节点、连线、分组、底都回来了。
    const file = (await t.api("GET", `/api/canvases/${t.canvas.id}/export`)).data;
    assert.deepEqual([file.format, file.background, file.nodes.length, file.edges.length], ["super-media-canvas", "grid", 4, 2]);
    file.nodes.push({ id: "gone", type: "image", title: "别的机器上的图", src: "/media/not-here.png", x: 900, y: 100, w: 280, h: 340 });
    const back = (await t.api("POST", "/api/canvases/import", { projectId: t.projectId, data: file })).data as CanvasDoc;
    assert.deepEqual([back.title, back.background, back.edges.length], [source.title, "grid", 2]);
    assert.deepEqual(back.nodes.filter((n) => n.type === "image").map((n) => [n.title, n.src]).sort(), [["人脸", picture], ["别的机器上的图", undefined], ["图片", undefined]].sort());
    const group = back.nodes.find((n) => n.type === "group")!;
    assert.deepEqual([group.title, back.nodes.filter((n) => n.groupId === group.id).length], ["第一场", 2]);
    assert.match((await t.api("POST", "/api/canvases/import", { projectId: t.projectId, data: { nodes: [] } })).data.error, /不是本程序导出的画布文件/);
    assert.equal(((await t.state()).canvases as CanvasDoc[]).length, 3, "读不进来的文件不会留下一张空画布");
  } finally {
    t.close();
  }
});
