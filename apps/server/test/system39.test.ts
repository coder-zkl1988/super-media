import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { AddressInfo } from "node:net";
import { diffItems, type ChatSession, type Timeline } from "@super-media/core";
import { createApp } from "../src/app";
import { solidPng } from "../src/png";
import { readZip } from "../src/zip";

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0 && spawnSync("ffprobe", ["-version"]).status === 0;

/** 假接口：一个能调工具的对话模型、一个图片模型。对话模型按最后一句话决定调什么工具。 */
let fake: Server;
let fakeUrl: string;
const seen: Array<{ tools: string[]; system: string; last: string }> = [];
before(async () => {
  fake = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const send = (payload: unknown) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(payload));
    };
    if (req.url === "/v1/models") return send({ data: [{ id: "chat-tools" }, { id: "image-pro" }] });
    if (req.url === "/v1/images/generations") return send({ data: [{ b64_json: Buffer.from(solidPng(64, 64, [1, 2, 3])).toString("base64") }] });
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const messages = body.messages as Array<{ role: string; content: unknown; tool_calls?: unknown }>;
    const lastUser = String(messages.findLast((m) => m.role === "user")?.content ?? "");
    if (body.tools?.some((t: any) => t.function.name === "ping")) return send({ choices: [{ message: { content: null, tool_calls: [{ id: "p", function: { name: "ping", arguments: "{}" } }] } }] });
    if (body.tools) {
      seen.push({ tools: body.tools.map((t: any) => t.function.name), system: String(messages[0]!.content), last: lastUser });
      const call = (name: string, args: unknown) => send({ choices: [{ message: { content: null, tool_calls: [{ id: `c${messages.length}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] } }] });
      if (messages.at(-1)!.role === "tool") return send({ choices: [{ message: { content: "好了。" } }] });
      if (lastUser.includes("出一张图")) return call("generate_image", { prompt: "雪地上的露营炉", ratio: "1:1", count: 1 });
      if (lastUser.includes("存成技能")) return call("save_skill", { name: "雪地产品图", description: "雪地里拍产品，暖色边缘光", category: "商业广告", body: "1. 先问清楚是什么产品、要几张。\n2. 背景用雪地，产品放正中，暖色边缘光。\n做完检查：产品有没有变形。" });
      return send({ choices: [{ message: { content: "收到。" } }] });
    }
    seen.push({ tools: [], system: "", last: lastUser });
    if (lastUser.includes("3 版标题")) return send({ choices: [{ message: { content: '好的：{"titles":["雪山上的日出","你见过凌晨四点的雪山吗","和你一起看日出"],"descriptions":["凌晨出发，赶在日出前登顶。#雪山 #日出","一条片子带你看完整个日出。#旅行"]}' } }] });
    if (lastUser.includes("划成场")) return send({ choices: [{ message: { content: '{"scenes":[{"title":"雪山顶 · 清晨","start":0,"end":1}]}' } }] });
    send({ choices: [{ message: { content: "收到。" } }] });
  });
  await new Promise<void>((resolve) => fake.listen(0, "127.0.0.1", resolve));
  fakeUrl = `http://127.0.0.1:${(fake.address() as AddressInfo).port}/v1`;
});
after(() => fake.close());

async function boot(bin?: { ffmpeg: string; ffprobe: string }) {
  const dataDir = mkdtempSync(join(tmpdir(), "super-media-system-"));
  const app = createApp({ dataDir, skillsDir: join(import.meta.dirname, "../../../skills"), bin, pollMs: 10 });
  await app.ready;
  await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  const base = `http://localhost:${(app.server.address() as AddressInfo).port}`;
  const api = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(base + path, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, data: (await res.json()) as any };
  };
  const upload = async (bytes: Uint8Array) => (await (await fetch(`${base}/api/uploads`, { method: "POST", body: bytes })).json()) as any;
  const state = async () => (await api("GET", "/api/state")).data;
  const until = async <T>(read: () => Promise<T | undefined | false | null>, tries = 4000): Promise<T> => {
    for (let i = 0; i < tries; i += 1) {
      const value = await read();
      if (value) return value;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error("一直没等到预期的状态");
  };
  const connect = async () => {
    await api("POST", "/api/providers", { baseUrl: fakeUrl, apiKey: "k" });
    const chat = (await state()).models.find((m: any) => m.name === "chat-tools");
    await api("POST", `/api/models/${encodeURIComponent(chat.id)}/verify`);
    return chat.id as string;
  };
  const close = () => {
    app.localize.dispose();
    app.tasks.dispose();
    app.server.close();
    app.server.closeAllConnections();
    rmSync(dataDir, { recursive: true, force: true });
  };
  const projectId = (await state()).projects[0].id as string;
  return { app, api, upload, state, until, connect, close, base, projectId, dataDir };
}

test("版本里一处一处撤回、按审片意见交给助手、智能体权限、每种活儿默认用谁", async () => {
  const t = await boot({ ffmpeg: "没有", ffprobe: "没有" });
  try {
    const timeline = (await t.api("POST", "/api/timelines", { projectId: t.projectId, title: "雪山", ratio: "16:9" })).data as Timeline;
    const path = `/api/timelines/${timeline.id}`;
    const get = async () => ((await t.state()).timelines as Timeline[]).find((x) => x.id === timeline.id)!;
    const red = await t.upload(solidPng(64, 36, [200, 40, 40]));
    const blue = await t.upload(solidPng(64, 36, [40, 40, 200]));
    const ops = (list: unknown[]) => t.api("POST", `${path}/ops`, { ops: list });
    assert.equal((await ops([{ type: "add_clip", kind: "image", id: "a", src: red.url, start: 0, duration: 2 }, { type: "add_clip", kind: "image", id: "b", src: blue.url, start: 2, duration: 2 }])).status, 200);
    const version = (await t.api("POST", `${path}/versions`, { name: "初版" })).data.versions[0];

    // 改四处：挪 b、删 a、加一条轨放 c、改配音轨音量。
    const changed = await ops([
      { type: "move_clip", id: "b", start: 3 },
      { type: "delete_clips", ids: ["a"] },
      { type: "add_track", kind: "video", id: "v2", name: "叠加" },
      { type: "add_clip", kind: "image", id: "c", src: red.url, trackId: "v2", start: 0, duration: 1 },
      { type: "update_track", id: "a1", patch: { volume: 0.5 } },
    ]);
    assert.equal(changed.status, 200, JSON.stringify(changed.data));
    let items = diffItems(version, await get());
    assert.deepEqual(items.map((i) => i.key).sort(), ["clip+:c", "clip-:a", "clip~:b", "track+:v2", "track~:a1"]);

    const revert = (key: string) => t.api("POST", `${path}/versions/${version.id}/revert`, { key });
    // 只撤回 b 的挪动：b 回到第 2 秒，别的改动都还在。
    assert.equal((await revert("clip~:b")).status, 200);
    let now = await get();
    assert.equal(now.clips.find((c) => c.id === "b")!.start, 2);
    assert.ok(!now.clips.some((c) => c.id === "a") && now.clips.some((c) => c.id === "c"));
    assert.deepEqual(diffItems(version, now).map((i) => i.key).sort(), ["clip+:c", "clip-:a", "track+:v2", "track~:a1"]);
    // 删掉的 a 放回来；加的那条轨连同上面的 c 一起去掉；音量回到 1。
    await revert("clip-:a");
    await revert("track+:v2");
    await revert("track~:a1");
    now = await get();
    assert.deepEqual(diffItems(version, now), [], "四处都撤回以后和初版一样");
    assert.equal(now.tracks.find((tr) => tr.id === "a1")!.volume ?? 1, 1);
    assert.match((await revert("clip~:b")).data.error, /已经和那一版一样了/);
    assert.match((await t.api("POST", `${path}/versions/nope/revert`, { key: "clip~:b" })).data.error, /找不到这个版本/);
    // 撤回也是一次普通的改动，能撤销。
    await t.api("POST", `${path}/undo`);
    assert.equal((await get()).tracks.find((tr) => tr.id === "a1")!.volume, 0.5);

    // 按审片意见改：没有待处理的意见、关掉了改时间线的权限、没接模型，都先说清楚。
    assert.match((await t.api("POST", `${path}/review-fix`)).data.error, /没有待处理的审片意见/);
    await t.api("POST", `${path}/comments`, { t: 3.2, text: "这里切得太急" });
    await t.api("POST", `${path}/comments`, { t: 0.5, text: "开头加个标题" });
    const done = (await get()).comments!.find((c) => c.text === "开头加个标题")!;
    await t.api("PATCH", `${path}/comments/${done.id}`, { done: true });
    const off = await t.api("PUT", "/api/settings", { agent: { timeline: false } });
    assert.deepEqual(off.data.agent, { canvas: true, timeline: false, askBeforeSpend: false, notify: false });
    assert.match((await t.api("POST", `${path}/review-fix`)).data.error, /关掉了“可以改时间线”/);
    await t.api("PUT", "/api/settings", { agent: { timeline: true } });
    assert.match((await t.api("POST", `${path}/review-fix`)).data.error, /能调用工具的对话模型/);
    const chatModel = await t.connect();
    seen.length = 0;
    const fixed = await t.api("POST", `${path}/review-fix`);
    assert.equal(fixed.status, 200, JSON.stringify(fixed.data));
    const session: ChatSession = await t.until(async () => {
      const s = ((await t.state()).chats as ChatSession[]).find((c) => c.timelineId === timeline.id);
      return s && !s.running && s;
    });
    const asked = session.items.find((i) => i.role === "user") as { text: string };
    assert.match(asked.text, /按下面这 1 条审片意见改/);
    assert.match(asked.text, /0:03\.2 这里切得太急/);
    assert.doesNotMatch(asked.text, /开头加个标题/, "勾掉的意见不交给助手");
    assert.ok(seen.at(-1)!.tools.includes("timeline_apply"));

    // 关掉权限后：助手拿不到改时间线的工具，系统提示里写明；外面的智能体提的改动直接拒绝。
    await t.api("PUT", "/api/settings", { agent: { timeline: false, canvas: false } });
    seen.length = 0;
    await t.api("POST", `/api/chats/${session.id}/messages`, { text: "看看节奏" });
    await t.until(async () => !((await t.state()).chats as ChatSession[]).find((c) => c.id === session.id)!.running);
    assert.ok(!seen.at(-1)!.tools.includes("timeline_apply") && seen.at(-1)!.tools.includes("timeline_get_state"));
    assert.match(seen.at(-1)!.system, /关掉了“可以改时间线”/);
    assert.throws(() => t.app.chats.proposeExternal("timeline", timeline.id, "加个标题", [], "Claude Code"), /关掉了“可以改时间线”，现在不接受改动/);
    const canvas = (await t.api("POST", "/api/canvases", { projectId: t.projectId, title: "画布" })).data;
    assert.throws(() => t.app.chats.proposeExternal("canvas", canvas.id, "加个节点", [], "Claude Code"), /关掉了“可以改画布和分镜”/);
    await t.api("PUT", "/api/settings", { agent: { timeline: true, canvas: true } });

    // 花钱之前先问：助手发起的出图停在“等你确认”。
    await t.api("PUT", "/api/settings", { agent: { askBeforeSpend: true } });
    const chat = (await t.api("POST", "/api/chats", { projectId: t.projectId })).data as ChatSession;
    await t.api("POST", `/api/chats/${chat.id}/messages`, { text: "出一张图" });
    const held = await t.until(async () => ((await t.state()).tasks as any[]).find((task) => task.chatId === chat.id && task.status === "awaiting_approval"));
    assert.equal(held.gateReason, "你设了花钱之前先问");
    assert.match(seen.at(-1)!.system, /花钱之前先问我/);
    await t.api("POST", `/api/tasks/${held.id}/cancel`);
    await t.until(async () => !((await t.state()).chats as ChatSession[]).find((c) => c.id === chat.id)!.running);

    // 让智能体把做法存成技能：存进数据目录里自己的技能，分类跟着走。
    await t.api("POST", `/api/chats/${chat.id}/messages`, { text: "把刚才的做法存成技能" });
    await t.until(async () => !((await t.state()).chats as ChatSession[]).find((c) => c.id === chat.id)!.running);
    const mine = ((await t.state()).skills as any[]).find((k) => k.mine);
    assert.deepEqual([mine.name, mine.category], ["雪地产品图", "商业广告"]);
    assert.ok(existsSync(join(t.dataDir, "skills", `${mine.id}.md`)));

    // 每种活儿默认用谁：只能选这一类的模型；用空值清掉。
    assert.match((await t.api("PUT", "/api/settings", { defaultModels: { chat: "没有这个" } })).data.error, /默认模型找不到/);
    const image = ((await t.state()).models as any[]).find((m) => m.name === "image-pro").id;
    assert.match((await t.api("PUT", "/api/settings", { defaultModels: { image: chatModel } })).data.error, /不是图片模型/);
    assert.deepEqual((await t.api("PUT", "/api/settings", { defaultModels: { chat: chatModel, image } })).data.defaultModels, { chat: chatModel, image });
    assert.deepEqual((await t.api("PUT", "/api/settings", { defaultModels: { image: null } })).data.defaultModels, { chat: chatModel });
    await t.api("PUT", "/api/settings", { agent: { askBeforeSpend: false } });
    const quick = (await t.api("POST", "/api/generate/image", { projectId: t.projectId, prompt: "一张图", modelId: "auto" })).data;
    assert.equal(quick.decision.preference, "quality", "任务里记下当时按哪种偏好挑的");
  } finally {
    t.close();
  }
});

test("界面里写技能、流程每步的提示词、导出全部作品", async () => {
  const t = await boot({ ffmpeg: "没有", ffprobe: "没有" });
  try {
    const skills = async () => (await t.state()).skills as Array<{ id: string; name: string; category: string; mine: boolean }>;
    assert.ok((await skills()).every((k) => !k.mine && k.category), "自带的技能都有分类");
    assert.match((await t.api("POST", "/api/skills", { name: "", description: "x", body: "x".repeat(30) })).data.error, /要有个名字/);
    assert.match((await t.api("POST", "/api/skills", { name: "口播", description: "x", body: "太短" })).data.error, /至少 20 个字/);
    assert.match((await t.api("POST", "/api/skills", { name: "口播", description: "x", body: `${"写清楚步骤。".repeat(5)}\n---\n后面` })).data.error, /单独一行的 ---/);
    const made = (await t.api("POST", "/api/skills", { name: "口播剪辑", description: "去口误、加字幕", category: "不存在的分类", body: "1. 先转文字。\n2. 删掉口误和停顿。\n3. 加字幕。" })).data;
    assert.deepEqual([made.name, made.category, made.mine], ["口播剪辑", "通用", true]);
    assert.match((await t.api("POST", "/api/skills", { name: "口播剪辑", description: "又一个", body: "1. 先转文字。\n2. 删掉口误和停顿。\n3. 加字幕。" })).data.error, /同名的技能/);
    // 改名：旧文件删掉，新的存上。
    const renamed = (await t.api("POST", "/api/skills", { id: made.id, name: "口播精剪", description: "去口误、加字幕", category: "专业影视", body: "1. 先转文字。\n2. 删掉口误和停顿。\n3. 加字幕。" })).data;
    assert.equal(renamed.category, "专业影视");
    assert.deepEqual(readdirSync(join(t.dataDir, "skills")), [`${renamed.id}.md`]);
    assert.ok(!(await skills()).some((k) => k.id === made.id));
    assert.match((await t.api("POST", "/api/skills", { id: "portrait", name: "人像", description: "x", body: "x".repeat(30) })).data.error, /自带的技能不能改/);
    assert.match((await t.api("DELETE", "/api/skills/portrait")).data.error, /自带的技能不能删/);
    assert.equal((await t.api("DELETE", `/api/skills/${renamed.id}`)).status, 200);
    assert.ok(!(await skills()).some((k) => k.mine));

    // 流程每步的提示词：存一版就用它；可以换回默认；试一下要对话模型。
    assert.match((await t.api("POST", "/api/prompt-steps/divide/versions", { text: "太短" })).data.error, /至少 10 个字/);
    assert.match((await t.api("POST", "/api/prompt-steps/nope/versions", { text: "随便写写写写写写写写" })).data.error, /没有这一步/);
    const mark = "把下面的剧本划成场。【自定划场说明】地点一变就是新的一场，标题只写地点。";
    let settings = (await t.api("POST", "/api/prompt-steps/divide/versions", { text: mark })).data;
    assert.deepEqual([settings.prompts.divide.use, settings.prompts.divide.versions.length], [0, 1]);
    assert.match((await t.api("POST", "/api/prompt-steps/divide/use", { use: 3 })).data.error, /没有这一版/);
    settings = (await t.api("POST", "/api/prompt-steps/divide/use", { use: -1 })).data;
    assert.equal(settings.prompts.divide.use, -1);
    assert.match((await t.api("POST", "/api/prompt-steps/divide/try", { sample: "雪山顶上。\n\n小满奔向他。" })).data.error, /要用对话模型/);
    await t.connect();
    seen.length = 0;
    const tried = (await t.api("POST", "/api/prompt-steps/divide/try", { text: mark, sample: "雪山顶上，天刚亮。\n\n小满奔向他。" })).data;
    assert.deepEqual([tried.ok, tried.result], [true, "第 1 场：雪山顶 · 清晨（第 0 到 1 段）"]);
    assert.match(seen.at(-1)!.last, /【自定划场说明】/);
    assert.match(seen.at(-1)!.last, /场必须按顺序、连续、不重叠/, "检查要用的那几句一直在");
    // 真划场时用选中的那一版。
    await t.api("POST", "/api/prompt-steps/divide/use", { use: 0 });
    const script = (await t.api("POST", "/api/scripts", { projectId: t.projectId, title: "雪山", text: "雪山顶上，天刚亮。\n\n小满奔向他。" })).data;
    seen.length = 0;
    await t.api("POST", `/api/scripts/${script.id}/divide`);
    await t.until(async () => ((await t.state()).scripts as any[]).find((s) => s.id === script.id)?.scenes?.length);
    assert.match(seen.find((s) => s.last.includes("划成场"))!.last, /【自定划场说明】/);

    // 导出全部作品：每个项目一个 .smproj，加一份说明。
    await t.api("POST", "/api/projects", { name: "第二个项目" });
    const res = await fetch(`${t.base}/api/export-all`);
    assert.equal(res.status, 200);
    assert.match(decodeURIComponent(res.headers.get("content-disposition") ?? ""), /全部作品_\d{4}-\d{2}-\d{2}\.zip/);
    const entries = readZip(Buffer.from(await res.arrayBuffer()));
    assert.equal(entries.filter((e) => e.name.endsWith(".smproj")).length, ((await t.state()).projects as unknown[]).length);
    assert.match(new TextDecoder().decode(entries.find((e) => e.name === "说明.txt")!.data), /打进来 2 个项目.*密钥没有打进来/s);
  } finally {
    t.close();
  }
});

test("自定编码预设导出（H.265、定码率、改帧率）和发布包", { skip: !hasFfmpeg && "这台机器没有 ffmpeg" }, async () => {
  const t = await boot();
  try {
    await t.until(async () => (await t.state()).ffmpeg.h265 !== undefined);
    const h265 = (await t.state()).ffmpeg.h265 as boolean;
    const timeline = (await t.api("POST", "/api/timelines", { projectId: t.projectId, title: "雪山之约", ratio: "16:9" })).data as Timeline;
    const path = `/api/timelines/${timeline.id}`;
    const png = await t.upload(solidPng(640, 360, [30, 120, 200]));
    await t.api("POST", `${path}/ops`, { ops: [{ type: "add_clip", kind: "image", src: png.url, start: 0, duration: 1.5 }] });

    assert.match((await t.api("POST", "/api/settings/delivery-presets", { label: "" })).data.error, /起个名字/);
    assert.match((await t.api("POST", "/api/settings/delivery-presets", { label: "母版" })).data.error, /已经有叫/);
    assert.match((await t.api("POST", "/api/settings/delivery-presets", { label: "怪帧率", fps: 33 })).data.error, /帧率只能选/);
    const settings = (await t.api("POST", "/api/settings/delivery-presets", { label: "客户审片", width: 481, height: 270, codec: h265 ? "h265" : "h264", videoKbps: 900, fps: 25, audioKbps: 128, loudness: -16 })).data;
    const preset = settings.deliveryPresets[0];
    assert.deepEqual([preset.width, preset.height, preset.fps, preset.videoKbps], [482, 270, 25, 900], "尺寸取成双数");

    // 打包前得先有一批导成功的。
    assert.match((await t.api("POST", `${path}/pack`)).data.error, /先在上面按平台导出一批/);
    const records = (await t.api("POST", `${path}/deliver`, { presets: [preset.id, "portrait"], reframe: "fit" })).data;
    const finished = await t.until(async () => {
      const mine = ((await t.state()).exports as any[]).filter((e) => records.some((r: any) => r.id === e.id));
      return mine.every((e) => e.status === "succeeded" || e.status === "failed") && mine;
    });
    assert.deepEqual(finished.map((e: any) => e.status), ["succeeded", "succeeded"], JSON.stringify(finished.map((e: any) => e.error)));
    const custom = finished.find((e: any) => e.preset === "客户审片");
    assert.ok(custom.notes.some((n: string) => n.startsWith("自定预设：482×270")));
    assert.deepEqual(custom.check.checks.filter((c: any) => !c.ok), [], "读回核对按预设的帧率和编码比，不按时间线");
    assert.ok(custom.check.checks.some((c: any) => c.text === "25 帧") && custom.check.checks.some((c: any) => c.text === `画面编码 ${h265 ? "hevc" : "h264"}`));
    const file = join(t.dataDir, "media", custom.url.slice(7));
    const probe = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=codec_name,codec_tag_string,width,height,r_frame_rate", "-of", "json", file]).toString()).streams[0];
    assert.deepEqual([probe.codec_name, probe.width, probe.height, probe.r_frame_rate], [h265 ? "hevc" : "h264", 482, 270, "25/1"]);
    if (h265) assert.equal(probe.codec_tag_string, "hvc1", "苹果的播放器要 hvc1 标签");

    // 没接对话模型：照样打包，只是标题简介换成一句说明。
    let pack = (await t.api("POST", `${path}/pack`)).data;
    assert.match(pack.note, /没接对话模型/);
    let entries = readZip(readFileSync(join(t.dataDir, "media", pack.url.slice(7))));
    assert.deepEqual(entries.map((e) => e.name).sort(), ["封面/雪山之约_客户审片_482x270_482x270.jpg", "封面/雪山之约_竖屏-9-16_1080x1920_1080x1920.jpg", "成片/雪山之约_客户审片_482x270.mp4", "成片/雪山之约_竖屏-9-16_1080x1920.mp4", "标题简介和署名.txt"].sort());
    const cover = entries.find((e) => e.name.includes("客户审片") && e.name.endsWith(".jpg"))!;
    assert.deepEqual([...cover.data.subarray(0, 2)], [0xff, 0xd8], "封面是 JPEG");
    writeFileSync(join(t.dataDir, "cover.jpg"), cover.data);
    const size = execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=width,height", "-of", "csv=p=0", join(t.dataDir, "cover.jpg")]).toString().trim();
    assert.equal(size, "482,270", "封面按这个成片自己的尺寸截");

    await t.connect();
    pack = (await t.api("POST", `${path}/pack`)).data;
    assert.deepEqual([pack.titles.length, pack.descriptions.length, pack.note, pack.model], [3, 2, "", "chat-tools"]);
    const asked = seen.findLast((s) => s.last.includes("3 版标题"))!.last;
    assert.match(asked, /片名：雪山之约/);
    assert.match(asked, /客户审片、竖屏 9:16/);
    entries = readZip(readFileSync(join(t.dataDir, "media", pack.url.slice(7))));
    const words = new TextDecoder().decode(entries.find((e) => e.name === "标题简介和署名.txt")!.data);
    assert.match(words, /标题（挑一版）\n1\. 雪山上的日出/);
    assert.match(words, /署名清单（贴到简介里）/);

    // 这台机器的 ffmpeg 要是没带 H.265，存预设时就说。
    t.app.timelines.ffmpeg.h265 = false;
    assert.match((await t.api("POST", "/api/settings/delivery-presets", { label: "小文件", codec: "h265" })).data.error, /没带 H\.265 编码器/);
    assert.equal((await t.api("DELETE", `/api/settings/delivery-presets/${preset.id}`)).data.deliveryPresets.length, 0);
  } finally {
    t.close();
  }
});
