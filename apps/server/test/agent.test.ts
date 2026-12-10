import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { AddressInfo } from "node:net";
import type { Asset, ChatItem, ChatSession, Task } from "@super-media/core";
import { createApp } from "../src/app";
import { solidPng } from "../src/png";
import { stubMp4 } from "../src/sample";

/**
 * 假的兼容接口，这次扮演一个会用工具的对话模型。
 * 它按“已经说过几次话”走一个固定剧本：列计划并读技能 → 出图 → 看图 → 存资产 → 收尾。
 */
const requests: Array<{ path: string; body: any }> = [];
let fake: Server;
let fakeUrl: string;

function script(body: any): unknown {
  const said = body.messages.filter((m: any) => m.role === "assistant").length;
  const call = (name: string, args: unknown, i = 0) => ({ id: `c${said}_${i}`, type: "function", function: { name, arguments: JSON.stringify(args) } });
  const toolTexts: string[] = body.messages.filter((m: any) => m.role === "tool").map((m: any) => m.content);
  const taskId = /任务 ([0-9a-f-]{36})/.exec(toolTexts.join("\n"))?.[1];
  const steps = [
    { content: "我先列个计划。", tool_calls: [call("update_plan", { steps: [{ title: "读做法", status: "in_progress" }, { title: "出图", status: "pending" }] }), call("read_skill", { id: "product-hero" }, 1)] },
    { content: null, tool_calls: [call("generate_image", { prompt: "a camping stove on snow, warm rim light", ratio: "1:1", count: 1 })] },
    { content: null, tool_calls: [call("look_at_result", { task_id: taskId })] },
    { content: null, tool_calls: [call("save_asset", { task_id: taskId, index: 1, kind: "image", name: "露营炉主视觉", description: "雪地上的露营炉，暖色边缘光" })] },
    { content: "做好了，已存进资产库。" },
  ];
  return { choices: [{ message: steps[Math.min(said, steps.length - 1)] }] };
}

before(async () => {
  fake = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    // 视频接口带图时发的是表单，不是 JSON。
    const body = chunks.length && /json/.test(req.headers["content-type"] ?? "") ? JSON.parse(Buffer.concat(chunks).toString()) : null;
    requests.push({ path: req.url!, body });
    const send = (payload: unknown) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(payload));
    };
    if (req.url === "/v1/models") return send({ data: [{ id: "chat-tools" }, { id: "image-pro" }, { id: "any-video-model" }] });
    if (req.url === "/v1/videos") return send({ id: "v1" });
    if (req.url === "/v1/videos/v1") return send({ status: "completed" });
    if (req.url === "/v1/videos/v1/content") return void res.writeHead(200, { "Content-Type": "video/mp4" }).end(stubMp4(5));
    if (req.url === "/v1/images/generations") return send({ data: [{ b64_json: Buffer.from(solidPng(1024, 1024, [1, 2, 3])).toString("base64") }] });
    if (body.tools?.some((t: any) => t.function.name === "ping")) return send({ choices: [{ message: { content: null, tool_calls: [{ id: "p", function: { name: "ping", arguments: "{}" } }] } }] });
    if (body.tools?.some((t: any) => t.function.name === "generate_image")) return send(script(body));
    send({ choices: [{ message: { content: "收到" } }] });
  });
  await new Promise<void>((resolve) => fake.listen(0, "127.0.0.1", resolve));
  fakeUrl = `http://127.0.0.1:${(fake.address() as AddressInfo).port}/v1`;
});

after(() => fake.close());

async function boot() {
  const dataDir = mkdtempSync(join(tmpdir(), "super-media-agent-"));
  const app = createApp({ dataDir, skillsDir: join(import.meta.dirname, "../../../skills"), pollMs: 10 });
  await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  const base = `http://localhost:${(app.server.address() as AddressInfo).port}`;
  const api = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(base + path, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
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
  const close = () => {
    app.server.close();
    app.server.closeAllConnections();
    rmSync(dataDir, { recursive: true, force: true });
  };
  return { api, state, until, close };
}

test("没有能调工具的对话模型时，对话发不出去，并说明要做什么", async () => {
  const { api, state, close } = await boot();
  try {
    await api("POST", "/api/providers", { baseUrl: fakeUrl, apiKey: "k" });
    const s = await state();
    assert.equal(s.assistantModelId, null, "模型还没验证过，不知道它能不能调工具");
    const chat = (await api("POST", "/api/chats", { projectId: s.projects[0].id })).data;
    const sent = await api("POST", `/api/chats/${chat.id}/messages`, { text: "出一张图" });
    assert.equal(sent.status, 400);
    assert.match(sent.data.error, /能调用工具的对话模型/);
  } finally {
    close();
  }
});

test("助手走完一整轮：列计划、读技能、出图、看图、存资产", async () => {
  const { api, state, until, close } = await boot();
  try {
    await api("POST", "/api/providers", { baseUrl: fakeUrl, apiKey: "k" });
    let s = await state();
    await api("POST", `/api/models/${encodeURIComponent(s.models.find((m: any) => m.name === "chat-tools").id)}/verify`);
    s = await state();
    assert.ok(s.assistantModelId?.endsWith("chat-tools"));
    const projectId = s.projects[0].id;
    const chat = (await api("POST", "/api/chats", { projectId })).data;
    requests.length = 0;
    assert.equal((await api("POST", `/api/chats/${chat.id}/messages`, { text: "给露营炉做一张主视觉" })).status, 200);

    const done: ChatSession = await until(async () => {
      const session = (await state()).chats.find((c: ChatSession) => c.id === chat.id);
      return !session.running && session;
    });
    assert.equal(done.title, "给露营炉做一张主视觉");
    const tools = done.items.filter((i): i is Extract<ChatItem, { role: "tool" }> => i.role === "tool");
    assert.deepEqual(tools.map((t) => t.name), ["update_plan", "read_skill", "generate_image", "look_at_result", "save_asset"]);
    assert.equal(tools[0]!.plan?.length, 2);
    assert.match(tools[1]!.result, /产品是唯一的主角/, "读到的是技能全文");
    assert.match(tools[2]!.result, /已完成。第 1 张 1024×1024/);
    assert.ok(done.items.some((i) => i.role === "look"));
    assert.equal(done.items.at(-1)!.role, "assistant");
    assert.equal((done.items.at(-1) as any).text, "做好了，已存进资产库。");

    s = await state();
    const task: Task = s.tasks[0];
    assert.equal(task.status, "succeeded");
    assert.equal(task.projectId, projectId);
    assert.equal(task.chatId, chat.id);
    assert.equal(task.finalPrompt, "a camping stove on snow, warm rim light", "助手已经按图片模型的写法写了，不再改写");
    const asset: Asset = s.assets[0];
    assert.deepEqual([asset.code, asset.kind, asset.name, asset.projectId], ["A-0001", "image", "露营炉主视觉", projectId]);
    assert.deepEqual(asset.images, [task.outputs[0]!.url]);

    const agentCalls = requests.filter((r) => r.path === "/v1/chat/completions");
    assert.equal(agentCalls.length, 5);
    const system: string = agentCalls[0]!.body.messages[0].content;
    assert.match(system, /你在项目「我的第一个项目」的创作对话里/);
    assert.match(system, /你能看图/);
    assert.match(system, /技能目录[\s\S]*product-hero/);
    assert.doesNotMatch(system, /产品是唯一的主角/, "系统提示里只有技能目录，没有全文");
    const looked = agentCalls[3]!.body.messages.at(-1);
    assert.equal(looked.role, "user");
    assert.match(looked.content[1].image_url.url, /^data:image\/png;base64,/, "看图时真的把图片发给了模型");
    const toolMessage = agentCalls[1]!.body.messages.filter((m: any) => m.role === "tool");
    assert.deepEqual(toolMessage.map((m: any) => m.tool_call_id), ["c0_0", "c0_1"], "工具结果和调用一一对上");

    // 这一轮的参考：选了首帧和主体，写在这句话后面，助手那边收到的也是这句。
    assert.match((await api("POST", `/api/chats/${chat.id}/messages`, { text: "做个视频", refs: { first: "no-such-task" } })).data.error, /首帧选的那张图找不到了/);
    assert.match((await api("POST", `/api/chats/${chat.id}/messages`, { text: "做个视频", refs: { assetIds: ["gone"] } })).data.error, /选的主体有一个找不到了/);
    requests.length = 0;
    const second = await api("POST", `/api/chats/${chat.id}/messages`, { text: " 用这张做个视频 ", refs: { first: task.id, assetIds: [asset.id, 3] } });
    assert.equal(second.status, 200, JSON.stringify(second.data));
    const line = `用这张做个视频\n（这一轮的参考：首帧用任务 ${task.id} 的图（${task.request.prompt.slice(0, 30)}）；主体是 ${asset.id}「露营炉主视觉」。生成时照这个用。）`;
    assert.equal(second.data.items.findLast((i: ChatItem) => i.role === "user").text, line);
    await until(async () => !(await state()).chats.find((c: ChatSession) => c.id === chat.id).running);
    const heard = requests.find((r) => r.path === "/v1/chat/completions")!.body.messages.filter((m: any) => m.role === "user").at(-1);
    assert.equal(heard.content, line);
  } finally {
    close();
  }
});

test("放手程度设为每步都问：生成先停下来，批准后助手才继续", async () => {
  const { api, state, until, close } = await boot();
  try {
    await api("POST", "/api/providers", { baseUrl: fakeUrl, apiKey: "k" });
    let s = await state();
    await api("POST", `/api/models/${encodeURIComponent(s.models.find((m: any) => m.name === "chat-tools").id)}/verify`);
    await api("PUT", "/api/settings", { autonomy: "ask" });
    const chat = (await api("POST", "/api/chats", { projectId: s.projects[0].id })).data;
    await api("POST", `/api/chats/${chat.id}/messages`, { text: "出图" });

    const waiting: Task = await until(async () => (await state()).tasks.find((t: Task) => t.status === "awaiting_approval"));
    assert.equal(waiting.gateReason, "你设了每一步都先问");
    await new Promise((r) => setTimeout(r, 60));
    s = await state();
    assert.equal(s.chats[0].running, true, "助手在等，没有自己往下走");
    assert.equal(s.tasks[0].status, "awaiting_approval");

    await api("POST", `/api/tasks/${waiting.id}/approve`);
    const done: ChatSession = await until(async () => {
      const session = (await state()).chats[0];
      return !session.running && session;
    });
    assert.equal(done.items.at(-1)!.role, "assistant");
    assert.equal((await state()).tasks[0].status, "succeeded");
  } finally {
    close();
  }
});

test("取消等确认的生成：助手收到“用户取消了”，不会卡住", async () => {
  const { api, state, until, close } = await boot();
  try {
    await api("POST", "/api/providers", { baseUrl: fakeUrl, apiKey: "k" });
    const s = await state();
    await api("POST", `/api/models/${encodeURIComponent(s.models.find((m: any) => m.name === "chat-tools").id)}/verify`);
    await api("PUT", "/api/settings", { autonomy: "ask" });
    const chat = (await api("POST", "/api/chats", { projectId: s.projects[0].id })).data;
    await api("POST", `/api/chats/${chat.id}/messages`, { text: "出图" });
    const waiting: Task = await until(async () => (await state()).tasks.find((t: Task) => t.status === "awaiting_approval"));
    await api("POST", `/api/tasks/${waiting.id}/cancel`);
    const done: ChatSession = await until(async () => {
      const session = (await state()).chats[0];
      return !session.running && session;
    });
    const generate = done.items.find((i) => i.role === "tool" && i.name === "generate_image") as Extract<ChatItem, { role: "tool" }>;
    assert.match(generate.result, /被用户取消了/);
  } finally {
    close();
  }
});

test("资产：新建、改、进回收站、恢复、彻底删除；引用的资产设定会附在提示词后面", async () => {
  const { api, state, until, close } = await boot();
  try {
    await api("POST", "/api/providers", { baseUrl: fakeUrl, apiKey: "k" });
    const projectId = (await state()).projects[0].id;
    const created = (await api("POST", "/api/assets", { projectId, kind: "character", name: "阿岳", description: "三十出头的登山者，红色围巾" })).data;
    assert.equal(created.code, "A-0001");
    assert.equal((await api("POST", "/api/assets", { projectId, kind: "nonsense", name: "x" })).status, 400);

    const patched = (await api("PATCH", `/api/assets/${created.id}`, { rating: 9, tags: [" 雪山 ", "雪山", ""], shared: true })).data;
    assert.deepEqual([patched.rating, patched.tags, patched.projectId], [5, ["雪山"], null]);

    requests.length = 0;
    const task = (await api("POST", "/api/generate/image", { prompt: "阿岳回头", ratio: "1:1", count: 1, rewrite: false, projectId, assetIds: [created.id, "不存在"] })).data;
    const done: Task = await until(async () => (await state()).tasks.find((t: Task) => t.id === task.id && t.status === "succeeded"));
    assert.equal(done.finalPrompt, "阿岳回头\n\nKeep these consistent:\n角色「阿岳」(A-0001): 三十出头的登山者，红色围巾");
    assert.deepEqual(done.request.assetIds, [created.id], "不存在的资产被丢掉");
    assert.equal(requests.find((r) => r.path === "/v1/images/generations")!.body.prompt, done.finalPrompt);

    assert.equal((await api("DELETE", `/api/assets/${created.id}`)).status, 400, "没进回收站不能直接删");
    await api("PATCH", `/api/assets/${created.id}`, { deleted: true });
    assert.ok((await state()).assets[0].deletedAt);
    await api("PATCH", `/api/assets/${created.id}`, { deleted: false });
    assert.equal((await state()).assets[0].deletedAt, undefined);
    await api("PATCH", `/api/assets/${created.id}`, { deleted: true });
    assert.equal((await api("DELETE", `/api/assets/${created.id}`)).status, 200);
    assert.equal((await state()).assets.length, 0);
    assert.equal((await api("POST", "/api/assets", { projectId, kind: "text", name: "下一个" })).data.code, "A-0002", "删掉的编号不复用");
  } finally {
    close();
  }
});

test("项目：新建、改名、归档；最后一个不能归档", async () => {
  const { api, state, close } = await boot();
  try {
    const first = (await state()).projects[0];
    assert.equal((await api("PATCH", `/api/projects/${first.id}`, { archived: true })).status, 400);
    const second = (await api("POST", "/api/projects", { name: "春季新品", note: "周五交" })).data;
    assert.equal((await api("POST", "/api/projects", { name: " " })).status, 400);
    assert.equal((await api("PATCH", `/api/projects/${first.id}`, { archived: true, name: "旧项目" })).status, 200);
    const projects = (await state()).projects;
    assert.deepEqual(projects.map((p: any) => [p.name, p.archived]), [["春季新品", false], ["旧项目", true]]);
    assert.equal(second.note, "周五交");
  } finally {
    close();
  }
});

test("对话里出的图直接接视频：那张图当首帧，视频回到同一段对话里，助手下一轮能知道", async () => {
  const { api, state, until, close } = await boot();
  try {
    await api("POST", "/api/providers", { baseUrl: fakeUrl, apiKey: "k" });
    let s = await state();
    await api("POST", `/api/models/${encodeURIComponent(s.models.find((m: any) => m.name === "chat-tools").id)}/verify`);
    const chat = (await api("POST", "/api/chats", { projectId: s.projects[0].id })).data;
    await api("POST", `/api/chats/${chat.id}/messages`, { text: "给露营炉做一张主视觉" });
    const session = async () => (await state()).chats.find((c: ChatSession) => c.id === chat.id) as ChatSession;
    const done = await until(async () => {
      const now = await session();
      return !now.running && now.items.length > 1 ? now : undefined;
    });
    const imageTaskId = (done.items.find((i) => i.role === "tool" && i.name === "generate_image") as any).taskId as string;

    // 还没有能图生视频的模型：说清楚，不往对话里放东西。
    s = await state();
    const videoModel = encodeURIComponent(s.models.find((m: any) => m.name === "any-video-model").id);
    await api("PATCH", `/api/models/${videoModel}`, { modes: ["text-to-video"] });
    const refused = await api("POST", `/api/tasks/${imageTaskId}/video`, { prompt: "火苗跳动", seconds: 4 });
    assert.equal(refused.status, 400);
    assert.equal((await session()).items.some((i) => i.role === "made"), false);
    await api("PATCH", `/api/models/${videoModel}`, { modes: ["text-to-video", "first-frame"] });
    const video = (await api("POST", `/api/tasks/${imageTaskId}/video`, { prompt: "火苗跳动", seconds: 4 })).data as Task;
    const image = (await state()).tasks.find((t: Task) => t.id === imageTaskId) as Task;
    assert.deepEqual([video.kind, video.chatId, video.request.video!.mode, video.request.video!.first, video.request.video!.seconds, video.request.ratio], ["video", chat.id, "image", image.outputs[0]!.url, 4, image.request.ratio]);
    const made = (await session()).items.at(-1) as any;
    assert.deepEqual([made.role, made.taskId], ["made", video.id]);
    assert.match(made.text, /当首帧[\s\S]*火苗跳动/);

    // 不写怎么动：用出图时的那句话。
    const plain = (await api("POST", `/api/tasks/${imageTaskId}/video`, {})).data as Task;
    assert.equal(plain.request.prompt, image.request.prompt);

    // 助手下一轮收到的对话里有这件事，而且没有打乱工具调用的一问一答。
    requests.length = 0;
    await api("POST", `/api/chats/${chat.id}/messages`, { text: "再来" });
    await until(async () => !(await session()).running);
    const sent = requests.find((r) => r.path === "/v1/chat/completions" && r.body.tools)!.body.messages as any[];
    const note = sent.find((m) => m.role === "user" && typeof m.content === "string" && m.content.includes(video.id));
    assert.match(note.content, /我自己点的：拿上面那张图当首帧/);
    assert.equal((await api("POST", "/api/tasks/nope/video", {})).status, 400);
    await until(async () => (await state()).tasks.every((t: Task) => t.status === "succeeded" || t.status === "failed"));
  } finally {
    close();
  }
});
