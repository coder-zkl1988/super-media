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

/**
 * 剧本和分镜的固定回答。这不是在“理解”剧本：划场是每两段一场，认对象是按几个写死的词去原文里找，
 * 拆镜头是一句一个镜头，审看是每隔一个镜头判一次不过。只为了把流程和界面跑通。
 */
let reviewed = 0;
function storyAnswer(text: string, hasImage: boolean): string | null {
  if (text.includes("划成场")) {
    const count = [...text.matchAll(/^\[(\d+)\] /gm)].length;
    const scenes = [];
    for (let start = 0; start < count; start += 2) scenes.push({ title: `第 ${scenes.length + 1} 场（假接口划的）`, start, end: Math.min(start + 1, count - 1) });
    return JSON.stringify({ scenes });
  }
  if (text.includes("保持一致的东西")) {
    const body = text.slice(text.lastIndexOf("{") + 1);
    const sentence = (word: string) => body.split(/[。！？\n]/).find((s) => s.includes(word))?.trim();
    const guesses: Array<[string, string, string]> = [["character", "阿岳", "男性，红色围巾"], ["character", "小满", "柴犬"], ["prop", "红色围巾", "红色"], ["scene", "雪山顶", "清晨，云海"]];
    const objects = guesses.flatMap(([kind, name, look]) => (sentence(name) ? [{ kind, name, excerpt: sentence(name), look }] : []));
    // 故意带一个原文里没有的，演示它会被去掉。
    objects.push({ kind: "character", name: "向导老陈", excerpt: "老陈在营地等他们", look: "" });
    return JSON.stringify({ objects });
  }
  if (text.includes("拆成镜头")) {
    const source = text.slice(text.lastIndexOf("原文：") + 3);
    const names = [...text.matchAll(/^- (\S+?)（/gm)].map((m) => m[1]!);
    const narration = new Map<string, string>();
    const sentences: string[] = [];
    for (const line of source.split("\n").map((s) => s.trim()).filter(Boolean)) {
      if (/^旁白[:：]/.test(line) && sentences.length) narration.set(sentences.at(-1)!, line);
      else sentences.push(...line.split(/[。！？]/).map((s) => s.trim()).filter(Boolean));
    }
    sentences.splice(8);
    const sizes = ["远景", "中景", "近景", "全景"];
    const cameras = ["static", "push", "handheld", "follow"];
    return JSON.stringify({
      shots: sentences.map((s, i) => ({ excerpt: s, description: s, size: sizes[i % 4], camera: cameras[i % 4], objects: names.filter((n) => s.includes(n)), line: narration.get(s) ?? "", seconds: 4, acceptance: [`画面符合“${s.slice(0, 12)}”`, "没有多余的文字"] })),
    });
  }
  if (hasImage && text.includes("验收要求")) {
    reviewed += 1;
    const criteria = [...text.matchAll(/^\d+\. (.+)$/gm)].map((m) => m[1]!);
    const fail = reviewed % 2 === 0;
    return JSON.stringify({ findings: criteria.map((criterion, i) => ({ criterion, ok: !(fail && i === 0), note: fail && i === 0 ? "（假接口）画面是一块纯色，看不到要求的内容。把主体和位置写得更具体" : "（假接口）没有真的看图" })) });
  }
  return null;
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
  if (req.url === "/v1/models") return send({ data: ["fake-chat", "fake-image", "fake-image-fast", "fake-video", "fake-tts", "fake-music", "fake-whisper"].map((id) => ({ id })) });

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
  // 语音识别：不管发来什么声音，都回同一段带词级时间的口播（里面有口头禅和一段长停顿，好试文字剪辑）。
  if (req.url === "/v1/audio/transcriptions") {
    const raw = Buffer.concat(chunks).toString("latin1");
    if (!raw.includes('name="timestamp_granularities[]"')) return send({ text: "今天聊聊冬天露营。" });
    const script: Array<[string, number]> = [["嗯", 0.5], ["今天", 0.4], ["聊聊", 0.4], ["冬天", 0.4], ["露营。", 0.5], ["那个", 0.5], ["最", 0.2], ["重要的", 0.5], ["是", 0.2], ["保暖，", 0.6], ["", 1.6], ["睡袋", 0.5], ["要", 0.2], ["选", 0.3], ["零下", 0.4], ["十度的。", 0.7], ["呃", 0.4], ["再带", 0.4], ["一壶", 0.4], ["热水。", 0.6]];
    let at = 0.3;
    const words = script.flatMap(([word, len]) => {
      const start = at;
      at += len;
      return word ? [{ word, start: Math.round(start * 100) / 100, end: Math.round((at - 0.05) * 100) / 100 }] : [];
    });
    return send({ task: "transcribe", language: "chinese", duration: at, text: words.map((w) => w.word).join(""), words });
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
    const tail = body.messages?.at(-1)?.content;
    const last = typeof tail === "string" ? tail : Array.isArray(tail) ? tail.filter((p: { type: string }) => p.type === "text").map((p: { text: string }) => p.text).join("\n") : "";
    const story = storyAnswer(last, Array.isArray(tail) && tail.some((p: { type: string }) => p.type === "image_url"));
    if (story) return send({ choices: [{ message: { content: story } }] });
    if (last.includes("适合单独剪成短视频")) return send({ choices: [{ message: { content: JSON.stringify({ picks: [{ from: 2, to: 3, title: "冬天露营先保暖", why: "一句结论加一个具体做法，单独看也完整" }] }) } }] });
    // 翻译字幕：假装翻了，每行前面加个语言标记，行数和原文一样。
    if (last.includes("视频字幕翻译成")) return send({ choices: [{ message: { content: JSON.stringify({ lines: [...last.matchAll(/^(\d+) (.+)$/gm)].map((m) => ({ n: Number(m[1]), text: `(fake translation) line ${m[1]}` })) }) } }] });
    // 导演模式的几步。
    if (last.includes("先做前期研究")) return send({ choices: [{ message: { content: JSON.stringify({ audience: "第一次冬天露营的人（假接口）", questions: ["会不会半夜冻醒", "要带多少东西"], points: ["睡袋看舒适温标，不是极限温标", "防潮垫隔的是地面的冷", "睡前吃点热的", "湿衣服不要穿进睡袋"], angles: ["三件事清单", "踩过的坑", "一问一答"], unsure: ["防潮垫 R 值多少算够（假接口编不出数字）"] }) } }] });
    if (last.includes("给出 3 个真的不一样的方案")) return send({ choices: [{ message: { content: JSON.stringify({ concepts: [{ title: "保暖三件事", hook: "零下十度，你带对了吗", outline: ["睡袋看温标", "垫子隔地冷", "睡前喝热的"], look: "暖色扁平插画", shots: 4, why: "好记，适合收藏" }, { title: "我冻醒过三次", hook: "凌晨三点，我在睡袋里发抖", outline: ["第一次：睡袋不够", "第二次：没有垫子", "第三次：穿了湿袜子", "现在怎么睡"], look: "手持纪实感，冷色", shots: 6, why: "有故事，代入感强" }, { title: "睡袋越厚越好吗", hook: "先问你一个问题", outline: ["问题", "常见的错", "对的做法"], look: "极简，大字", shots: 3, why: "短，直接" }] }) } }] });
    if (last.includes("写成一篇可以直接拍的稿子")) return send({ choices: [{ message: { content: JSON.stringify({ title: "冬天露营保暖三件事（假接口写的）", text: "雪地里一顶亮着暖灯的帐篷，夜色很深。\n旁白：零下十度，你带对了吗。\n\n一只手把睡袋抖开，标签朝上。\n旁白：先看舒适温标，不是极限温标。\n\n一张防潮垫铺进帐篷。\n旁白：垫子隔的是地面的冷。\n\n保温杯冒着热气，放在睡袋旁边。\n旁白：睡前喝口热的，再钻进去。" }) } }] });
    if (last.includes("参考这条片子")) return send({ choices: [{ message: { content: JSON.stringify({ summary: "（假接口）前面切得快，后面放慢，声音在后半段起来。", keep: ["开头一两秒就切到第二个画面", "声音最响的地方对着画面变化"], change: ["结尾的长镜头照搬会显得拖"], approaches: [{ title: "倒着讲", how: "先给结果，再用三个短镜头回放是怎么做到的，最后回到结果", shots: 5 }, { title: "一问一答", how: "每个镜头回答一个问题，问题用大字打在画面上", shots: 6 }, { title: "一镜到底", how: "只用一个慢慢推近的画面，靠旁白推进", shots: 2 }] }) } }] });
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
