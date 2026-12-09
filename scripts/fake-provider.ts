// 一个假的兼容接口，用来在没有真密钥时把整个流程跑一遍。
// 它出的“图”是纯色块，对话只会回固定内容。只用于开发和演示，不要当真模型用。
//
//   npx tsx scripts/fake-provider.ts
//   然后在“设置 · 模型与接口”里填：地址 http://127.0.0.1:7799/v1，密钥随便填。
import { createServer } from "node:http";
import { solidPng } from "../apps/server/src/png";

const port = Number(process.env.FAKE_PORT ?? 7799);
let n = 0;

createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
  const send = (payload: unknown) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(payload));
  };
  if (req.url === "/v1/models") return send({ data: [{ id: "fake-chat" }, { id: "fake-image" }, { id: "fake-image-fast" }] });
  if (req.url === "/v1/chat/completions") {
    if (body.tools) return send({ choices: [{ message: { content: null, tool_calls: [{ function: { name: "ping", arguments: '{"word":"hello"}' } }] } }] });
    const last = String(body.messages?.at(-1)?.content ?? "");
    if (last.includes("改写成")) return send({ choices: [{ message: { content: JSON.stringify({ prompt: "(fake rewrite) a detailed English prompt would be here", note: "假接口：没有真的改写" }) } }] });
    return send({ choices: [{ message: { content: "收到" } }] });
  }
  if (req.url === "/v1/images/generations") {
    await new Promise((r) => setTimeout(r, 1500));
    const [w, h] = String(body.size ?? "1024x1024").split("x").map(Number);
    const shades: Array<[number, number, number]> = [[230, 230, 225], [200, 204, 200], [154, 160, 155], [110, 115, 111]];
    const count = Math.min(Number(body.n ?? 1), 4);
    return send({ data: Array.from({ length: count }, () => ({ b64_json: Buffer.from(solidPng(w!, h!, shades[n++ % shades.length]!)).toString("base64") })) });
  }
  res.writeHead(404).end();
}).listen(port, "127.0.0.1", () => console.log(`假接口已启动：http://127.0.0.1:${port}/v1`));
