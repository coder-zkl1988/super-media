import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { AddressInfo } from "node:net";
import type { Task } from "@super-media/core";
import { createApp } from "../src/app";
import { solidPng } from "../src/png";

/**
 * 一个假的兼容接口，用来走完整流程：列模型、对话改写、出图。
 * 它记录收到的请求，测试据此确认我们真的把改写后的提示词发给了出图模型。
 */
interface Fake {
  server: Server;
  url: string;
  requests: Array<{ path: string; body: any }>;
  /** 让出图接口失败，用来测失败路径。 */
  failImages: boolean;
  /** 对话接口回什么。 */
  chatReply: string;
}

function startFake(): Promise<Fake> {
  const fake: Fake = { server: null as unknown as Server, url: "", requests: [], failImages: false, chatReply: '{"prompt": "a shiba on a snowy peak, backlit", "note": "补了逆光"}' };
  fake.server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null;
    fake.requests.push({ path: req.url!, body });
    const send = (status: number, payload: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(payload));
    };
    if (req.headers.authorization !== "Bearer test-key") return send(401, { error: { message: "Incorrect API key" } });
    if (req.url === "/v1/models") return send(200, { data: [{ id: "chat-mini" }, { id: "image-pro" }, { id: "text-embedding-x" }] });
    if (req.url === "/v1/chat/completions") {
      if (body.tools) return send(200, { choices: [{ message: { content: null, tool_calls: [{ function: { name: "ping", arguments: '{"word":"hello"}' } }] } }] });
      return send(200, { choices: [{ message: { content: fake.chatReply } }] });
    }
    if (req.url === "/v1/images/generations") {
      if (fake.failImages) return send(400, { error: { message: "content policy" } });
      // 故意只给一张，验证“不够数就补请求”。
      const [w, h] = String(body.size).split("x").map(Number);
      return send(200, { data: [{ b64_json: Buffer.from(solidPng(w!, h!, [10, 20, 30])).toString("base64") }] });
    }
    send(404, {});
  });
  return new Promise((resolve) => fake.server.listen(0, "127.0.0.1", () => {
    fake.url = `http://127.0.0.1:${(fake.server.address() as AddressInfo).port}/v1`;
    resolve(fake);
  }));
}

let fake: Fake;
let app: ReturnType<typeof createApp>;
let base: string;
let dataDir: string;

async function api(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; data: any }> {
  const res = await fetch(base + path, { method, headers: { "Content-Type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, data: await res.json() };
}

async function waitFor(id: string, done: (t: Task) => boolean): Promise<Task> {
  for (let i = 0; i < 200; i += 1) {
    const { data } = await api("GET", "/api/state");
    const task = (data.tasks as Task[]).find((t) => t.id === id);
    if (task && done(task)) return task;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("任务一直没到预期状态");
}

before(async () => {
  fake = await startFake();
  dataDir = mkdtempSync(join(tmpdir(), "super-media-test-"));
  app = createApp({ dataDir, skillsDir: join(import.meta.dirname, "../../../skills") });
  await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  base = `http://localhost:${(app.server.address() as AddressInfo).port}`;
});

after(() => {
  app.server.close();
  app.server.closeAllConnections();
  fake.server.close();
  rmSync(dataDir, { recursive: true, force: true });
});

test("密钥填错：当场报错，不留下用不了的接口", async () => {
  const { status, data } = await api("POST", "/api/providers", { baseUrl: fake.url, apiKey: "wrong" });
  assert.equal(status, 502);
  assert.match(data.raw, /Incorrect API key/);
  assert.equal((await api("GET", "/api/state")).data.providers.length, 0);
});

test("接入接口：发现模型并按名字归类；密钥不会回到浏览器", async () => {
  const { status, data } = await api("POST", "/api/providers", { name: "测试", baseUrl: fake.url + "/", apiKey: "test-key" });
  assert.equal(status, 200);
  assert.equal(data.found, 3);
  const state = (await api("GET", "/api/state")).data;
  assert.equal(state.providers[0].baseUrl, fake.url, "末尾的斜杠去掉了");
  assert.equal(JSON.stringify(state).includes("test-key"), false);
  assert.deepEqual(
    state.models.map((m: any) => [m.name, m.category, m.enabled]),
    [
      ["chat-mini", "chat", true],
      ["image-pro", "image", true],
      ["text-embedding-x", "other", false],
    ],
  );
  assert.equal(readFileSync(join(dataDir, "db.json"), "utf8").includes("test-key"), false, "密钥不进 db.json");
});

test("验证对话模型：测出能看图、能调工具，并写回能力记录", async () => {
  const id = encodeURIComponent((await api("GET", "/api/state")).data.models[0].id);
  const { data } = await api("POST", `/api/models/${id}/verify`);
  assert.equal(data.verify.state, "verified");
  assert.deepEqual(data.verify.checks, { text: "ok", vision: "ok", tools: "ok" });
  assert.deepEqual(data.modes.sort(), ["text", "tools", "vision"]);
});

test("生成类模型不做空测", async () => {
  const id = encodeURIComponent((await api("GET", "/api/state")).data.models[1].id);
  const { status, data } = await api("POST", `/api/models/${id}/verify`);
  assert.equal(status, 400);
  assert.match(data.error, /要花钱/);
});

test("出图全流程：改写提示词、补够张数、存文件、检查、标记已验证", async () => {
  fake.requests.length = 0;
  const { data: created } = await api("POST", "/api/generate/image", { prompt: "雪山顶的柴犬", ratio: "16:9", count: 2, style: "胶片写实", skillId: "scene-still" });
  assert.ok(["queued", "running"].includes(created.status), "没被闸门拦住，直接开始");
  assert.match(created.decision.reasons.join(), /还没验证过/);
  const task = await waitFor(created.id, (t) => t.status === "succeeded" || t.status === "failed");
  assert.equal(task.status, "succeeded", task.error?.message);
  assert.equal(task.finalPrompt, "a shiba on a snowy peak, backlit");
  assert.equal(task.rewriteNote, "补了逆光");
  assert.equal(task.outputs.length, 2);
  assert.deepEqual([task.outputs[0]!.width, task.outputs[0]!.height], [1536, 1024]);
  assert.match(task.outputs[0]!.issues.join(), /比例不一致/, "接口没有 16:9 的尺寸，如实报告");
  assert.ok(existsSync(join(dataDir, "media", task.outputs[1]!.url.split("/").pop()!)));

  const rewrite = fake.requests.find((r) => r.path === "/v1/chat/completions")!;
  assert.match(rewrite.body.messages[0].content, /现在能用的模型/);
  assert.match(rewrite.body.messages[0].content, /技能目录[\s\S]*product-hero/);
  assert.match(rewrite.body.messages[1].content, /风格：胶片写实/);
  assert.match(rewrite.body.messages[1].content, /分前景、中景、远景三层来写/, "选了技能，就把那一份的全文带上");
  assert.doesNotMatch(rewrite.body.messages[1].content, /手指数量/, "没选的技能不带");
  const imageCalls = fake.requests.filter((r) => r.path === "/v1/images/generations");
  assert.equal(imageCalls.length, 2, "第一次只拿到一张，所以补了一次");
  assert.equal(imageCalls[0]!.body.prompt, "a shiba on a snowy peak, backlit");
  assert.equal(imageCalls[0]!.body.size, "1536x1024");
  assert.equal("response_format" in imageCalls[0]!.body, false);

  const image = (await api("GET", "/api/state")).data.models.find((m: any) => m.name === "image-pro");
  assert.equal(image.verify.state, "verified");
  const served = await fetch(base + task.outputs[0]!.url);
  assert.equal(served.headers.get("content-type"), "image/png");
});

test("改写失败不毁掉任务：退回原话继续出图，并说明原因", async () => {
  fake.chatReply = "抱歉我没法回 JSON";
  const { data: created } = await api("POST", "/api/generate/image", { prompt: "一只猫", ratio: "1:1", count: 1 });
  const task = await waitFor(created.id, (t) => t.status === "succeeded" || t.status === "failed");
  assert.equal(task.status, "succeeded");
  assert.equal(task.finalPrompt, "一只猫");
  assert.match(task.rewriteNote!, /格式不对/);
  assert.deepEqual(task.outputs[0]!.issues, []);
});

test("超过单次上限：停在等确认，不发请求；批准后才跑，并按实际张数计费", async () => {
  const state = (await api("GET", "/api/state")).data;
  const id = encodeURIComponent(state.models.find((m: any) => m.name === "image-pro").id);
  await api("PATCH", `/api/models/${id}`, { price: 2 });
  fake.requests.length = 0;
  const { data: created } = await api("POST", "/api/generate/image", { prompt: "很贵的图", ratio: "1:1", count: 4, rewrite: false });
  assert.equal(created.status, "awaiting_approval");
  assert.match(created.gateReason, /预计 ¥8，超过单次上限 ¥5/);
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(fake.requests.length, 0, "没批准之前一个请求都不发");

  await api("POST", `/api/tasks/${created.id}/approve`);
  const task = await waitFor(created.id, (t) => t.status === "succeeded" || t.status === "failed");
  assert.equal(task.cost, 8);
  assert.equal(task.rewriteNote, "按原话生成，没有改写");
  assert.equal((await api("GET", "/api/state")).data.spent, 8);
});

test("出图失败：如实报告原始报错，不计花费，可以重试", async () => {
  fake.failImages = true;
  const { data: created } = await api("POST", "/api/generate/image", { prompt: "会失败", ratio: "1:1", count: 1, rewrite: false });
  const task = await waitFor(created.id, (t) => t.status === "succeeded" || t.status === "failed");
  assert.equal(task.status, "failed");
  assert.match(task.error!.raw!, /content policy/);
  assert.equal(task.cost, null);
  assert.equal((await api("GET", "/api/state")).data.spent, 8, "失败的不算钱");
  fake.failImages = false;
  const { data: again } = await api("POST", `/api/tasks/${task.id}/retry`);
  assert.equal((await waitFor(again.id, (t) => t.status === "succeeded" || t.status === "failed")).status, "succeeded");
});

test("请求不合理时说人话", async () => {
  assert.match((await api("POST", "/api/generate/image", { prompt: " ", ratio: "1:1", count: 1 })).data.error, /先写一句/);
  assert.match((await api("POST", "/api/generate/image", { prompt: "x", ratio: "宽", count: 1 })).data.error, /比例/);
  assert.match((await api("POST", "/api/generate/image", { prompt: "x", ratio: "1:1", count: 99 })).data.error, /1 到 8 张/);
});

test("只接受本机访问：别的 Host 和别的来源一律拒绝", async () => {
  const port = (app.server.address() as AddressInfo).port;
  // fetch 不让改 Host，用原始请求。
  const { request } = await import("node:http");
  const status = await new Promise<number>((resolve) => {
    const req = request({ host: "127.0.0.1", port, path: "/api/state", headers: { Host: "evil.example" } }, (res) => resolve(res.statusCode!));
    req.end();
  });
  assert.equal(status, 400);
  assert.equal((await api("PUT", "/api/settings", { singleLimit: 1 }, { Origin: "https://evil.example" })).status, 403);
  assert.equal((await api("PUT", "/api/settings", { singleLimit: 5 }, { Origin: base })).status, 200);
});

test("系统提示可以原样查看", async () => {
  const { data } = await api("GET", "/api/context");
  assert.match(data.system, /# 你是谁/);
  assert.match(data.system, /image-pro：文生图.*已验证/);
});
