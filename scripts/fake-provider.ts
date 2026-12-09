// 一个假的兼容接口，用来在没有真密钥时把整个流程跑一遍。
// 它出的“图”是纯色块，对话只会回固定内容。只用于开发和演示，不要当真模型用。
//
//   npx tsx scripts/fake-provider.ts
//   然后在“设置 · 模型与接口”里填：地址 http://127.0.0.1:7799/v1，密钥随便填。
import { createServer } from "node:http";
import { solidPng } from "../apps/server/src/png";

const port = Number(process.env.FAKE_PORT ?? 7799);
let n = 0;

type Wire = { role: string; content: unknown; tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }> };

/** 创作对话的固定剧本：列计划 → 读做法 → 出图 → 看图 → 存资产 → 汇报。看这一轮已经走了几步来决定下一步。 */
function scripted(messages: Wire[]) {
  const start = messages.findLastIndex((m) => m.role === "user" && typeof m.content === "string");
  const turn = messages.slice(start);
  const said = String(turn[0]?.content ?? "");
  const results = turn.filter((m) => m.role === "tool");
  const callOf = (name: string, args: unknown, id: string) => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });
  const plan = (done: number) =>
    callOf("update_plan", { steps: ["读产品主视觉的做法", "出两张图", "检查并存成资产"].map((title, i) => ({ title, status: i < done ? "completed" : i === done ? "in_progress" : "pending" })) }, `c${results.length}p`);
  const taskId = results.map((m) => /任务 (\S+)/.exec(String(m.content))?.[1] ?? /"taskId":\s*"([^"]+)"/.exec(String(m.content))?.[1]).find(Boolean);
  const step = turn.filter((m) => m.role === "assistant").length;
  const calls = [
    () => [plan(0), callOf("read_skill", { id: "product-hero" }, "c1")],
    () => [plan(1), callOf("generate_image", { prompt: `${said}. Hero product shot, single subject centred, warm rim light, shallow depth of field, clean background.`, ratio: "1:1", count: 2, skill_id: "product-hero" }, "c2")],
    () => [plan(2), callOf("look_at_result", { task_id: taskId }, "c3")],
    () => [callOf("save_asset", { task_id: taskId, index: 1, kind: "image", name: "主视觉第一版", description: "single product centred, warm rim light, clean background" }, "c4")],
    () => [plan(3)],
  ][step];
  if (calls) return { content: null, tool_calls: calls() };
  return { content: "（假接口的固定回复）出了两张，第一张存成了资产。假接口出的是纯色块，接上真模型后这里会是对画面的检查结论。" };
}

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
    const names: string[] = (body.tools ?? []).map((t: { function?: { name?: string } }) => t.function?.name ?? "");
    if (names.includes("generate_image")) return send({ choices: [{ message: scripted(body.messages ?? []) }] });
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
