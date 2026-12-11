import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { AddressInfo } from "node:net";
import { createApp } from "../src/app";

/** 3D 导演台的“说一句话让镜头自己走”：模型只回几步动作，路径在本机算。模型是假的。 */
const asked: string[] = [];
let fake: Server;
let fakeUrl: string;
let reply = "";

before(async () => {
  fake = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const send = (payload: unknown) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(payload));
    };
    if (req.url === "/v1/models") return send({ data: [{ id: "chat-plain" }] });
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    asked.push(String(body.messages.at(-1).content));
    send({ choices: [{ message: { content: reply } }] });
  });
  await new Promise<void>((resolve) => fake.listen(0, "127.0.0.1", resolve));
  fakeUrl = `http://127.0.0.1:${(fake.address() as AddressInfo).port}/v1`;
});

after(() => fake.close());

test("说一句话让镜头自己走：没有对话模型就说；有的话按模型拆的几步从现在的机位算出路径", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "super-media-p34-"));
  const app = createApp({ dataDir, skillsDir: join(import.meta.dirname, "../../../skills"), pollMs: 10 });
  await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  const base = `http://localhost:${(app.server.address() as AddressInfo).port}`;
  const api = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(base + path, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, data: (await res.json()) as any };
  };
  try {
    const camera = { p: [0, 1.5, 4], target: [0, 1, 0], fov: 38 };
    assert.match((await api("POST", "/api/stage/move", { text: "推近", camera })).data.error, /要一个对话模型/);
    await api("POST", "/api/providers", { baseUrl: fakeUrl, apiKey: "k" });
    assert.match((await api("POST", "/api/stage/move", { text: "", camera })).data.error, /说一句镜头怎么走/);
    assert.match((await api("POST", "/api/stage/move", { text: "推近", camera: { p: [0, 1] } })).data.error, /坐标不对/);

    reply = '{"steps":[{"move":"push","seconds":2},{"move":"spin","seconds":2},{"move":"orbit-right","seconds":3}]}';
    const r = await api("POST", "/api/stage/move", { text: "先推近，再往右绕半圈", camera, seconds: 5 });
    assert.equal(r.status, 200, r.data.error);
    assert.equal(r.data.model, "chat-plain");
    assert.deepEqual(r.data.steps, [{ move: "push", seconds: 2 }, { move: "orbit-right", seconds: 3 }]);
    assert.equal(r.data.path[0].t, 0);
    assert.deepEqual(r.data.path[0].p, [0, 1.5, 4]);
    assert.equal(r.data.path.at(-1).t, 5);
    assert.match(asked.at(-1)!, /这句话：先推近，再往右绕半圈/);
    assert.match(asked.at(-1)!, /一共大约 5 秒/);

    reply = "好的，我会慢慢推近。";
    const bad = await api("POST", "/api/stage/move", { text: "推近", camera });
    assert.equal(bad.status, 400);
    assert.match(bad.data.error, /不是 JSON/);
  } finally {
    app.tasks.dispose();
    app.server.close();
    app.server.closeAllConnections();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
