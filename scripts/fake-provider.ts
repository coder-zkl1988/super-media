// 一个假的兼容接口，用来在没有真密钥时把整个流程跑一遍。
// 它出的“图”是纯色块，“视频”是彩条测试画面，“配音”和“音乐”是一个单音，对话只会回固定内容。
// 只用于开发和演示，不要当真模型用。
//
//   npx tsx scripts/fake-provider.ts
//   然后在“设置 · 模型与接口”里填：地址 http://127.0.0.1:7799/v1，密钥随便填。
import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { solidPng } from "../apps/server/src/png";
import { stubMp4, toneWav } from "../apps/server/src/sample";

/** 有 ffmpeg 就出一段真的能播的测试画面；没有就只给一个文件头（能认出是视频，但放不了）。 */
function fakeVideo(seconds: number, size: string): Uint8Array {
  try {
    const out = join(mkdtempSync(join(tmpdir(), "fake-video-")), "v.mp4");
    execFileSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", `testsrc2=size=${size}:rate=12:duration=${seconds}`, "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-y", out], { timeout: 30_000 });
    return readFileSync(out);
  } catch {
    return stubMp4(seconds);
  }
}
const videoJobs = new Map<string, { polls: number; seconds: number; size: string }>();
const musicJobs = new Map<string, number>();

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

/** 画布助手的固定剧本：交一份改动（加提示词和图片节点、连起来、生成），用户同意并执行完后收尾。 */
function canvasScripted(messages: Wire[]) {
  const start = messages.findLastIndex((m) => m.role === "user" && typeof m.content === "string");
  const turn = messages.slice(start);
  const said = String(turn[0]?.content ?? "");
  const results = turn.filter((m) => m.role === "tool").map((m) => String(m.content));
  if (results.length === 0) {
    const tag = Date.now().toString(36).slice(-4);
    return {
      content: null,
      tool_calls: [
        {
          id: `cv-${tag}`,
          type: "function",
          function: {
            name: "canvas_apply",
            arguments: JSON.stringify({
              summary: "加一条提示词，连到一个新的图片节点，然后生成",
              ops: [
                { type: "add_node", nodeType: "text", id: `text-${tag}`, title: "提示词", text: said },
                { type: "add_node", nodeType: "image", id: `image-${tag}`, title: "主图", prompt: "产品居中，暖色边缘光，干净背景", ratio: "1:1", count: 2 },
                { type: "connect", from: `text-${tag}`, to: `image-${tag}` },
              ],
              run: [`image-${tag}`],
            }),
          },
        },
      ],
    };
  }
  if (results.at(-1)!.includes("等他决定")) return { content: "我打算加一条提示词和一个图片节点，连起来后生成两张。你看一下计划。" };
  return { content: "（假接口的固定回复）画布已经改好，主图节点也生成了。假接口出的是纯色块。" };
}

createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  // 改图是带文件的表单，不是 JSON；这里不需要读它的内容。
  const isJson = String(req.headers["content-type"] ?? "").includes("json");
  const body = chunks.length && isJson ? JSON.parse(Buffer.concat(chunks).toString()) : {};
  const send = (payload: unknown) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(payload));
  };
  const file = (bytes: Uint8Array, type: string) => {
    res.writeHead(200, { "Content-Type": type });
    res.end(bytes);
  };
  if (req.url === "/v1/models") return send({ data: ["fake-chat", "fake-image", "fake-image-fast", "fake-video", "fake-tts", "fake-music"].map((id) => ({ id })) });

  // 视频：/videos 协议。前两次查询说还在做，第三次说好了。
  if (req.url === "/v1/videos" && req.method === "POST") {
    const raw = Buffer.concat(chunks).toString("latin1");
    const field = (name: string) => new RegExp(`name="${name}"\\r\\n\\r\\n([^\\r]*)`).exec(raw)?.[1];
    const id = `video-${Date.now().toString(36)}-${videoJobs.size}`;
    videoJobs.set(id, { polls: 0, seconds: Math.min(Number(field("seconds")) || 5, 10), size: field("size") || "1280x720" });
    return send({ id, status: "queued" });
  }
  const content = /^\/v1\/videos\/([^/]+)\/content$/.exec(req.url ?? "");
  if (content) {
    const job = videoJobs.get(content[1]!);
    return job ? file(fakeVideo(job.seconds, job.size), "video/mp4") : (res.writeHead(404).end(), undefined);
  }
  const video = /^\/v1\/videos\/([^/]+)$/.exec(req.url ?? "");
  if (video) {
    const job = videoJobs.get(video[1]!);
    if (!job) return send({ status: "failed", error: { message: "没有这个任务" } });
    job.polls += 1;
    return send(job.polls >= 3 ? { status: "completed", progress: 100 } : { status: "in_progress", progress: job.polls * 35 });
  }
  // 配音：直接回一段单音。
  if (req.url === "/v1/audio/speech") return file(toneWav(Math.min(6, 1 + String(body.input ?? "").length / 8), 330), "audio/wav");
  // 音乐：一个要自己写格式才能接的接口（见 README 里的示例）。
  if (req.url === "/v1/music/generations") {
    const id = `music-${musicJobs.size}`;
    musicJobs.set(id, Math.min(Number(body.duration) || 5, 8));
    return send({ id, status: "working" });
  }
  const music = /^\/v1\/music\/generations\/([^/]+)$/.exec(req.url ?? "");
  if (music) return send({ status: "succeeded", audio_url: `http://127.0.0.1:${port}/v1/music/files/${music[1]}.wav` });
  const song = /^\/v1\/music\/files\/([^/.]+)\.wav$/.exec(req.url ?? "");
  if (song) return file(toneWav(musicJobs.get(song[1]!) ?? 5, 262), "audio/wav");
  if (req.url === "/v1/chat/completions") {
    const names: string[] = (body.tools ?? []).map((t: { function?: { name?: string } }) => t.function?.name ?? "");
    if (names.includes("canvas_apply")) return send({ choices: [{ message: canvasScripted(body.messages ?? []) }] });
    if (names.includes("generate_image")) return send({ choices: [{ message: scripted(body.messages ?? []) }] });
    if (body.tools) return send({ choices: [{ message: { content: null, tool_calls: [{ function: { name: "ping", arguments: '{"word":"hello"}' } }] } }] });
    const last = String(body.messages?.at(-1)?.content ?? "");
    if (last.includes("改写成")) return send({ choices: [{ message: { content: JSON.stringify({ prompt: "(fake rewrite) a detailed English prompt would be here", note: "假接口：没有真的改写" }) } }] });
    return send({ choices: [{ message: { content: "收到" } }] });
  }
  if (req.url === "/v1/images/edits") {
    // 假的改图：回一张偏暖的纯色块，好和“生成”的灰色块区分开。
    await new Promise((r) => setTimeout(r, 1500));
    return send({ data: [{ b64_json: Buffer.from(solidPng(1024, 1024, [214, 196, 170])).toString("base64") }] });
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
