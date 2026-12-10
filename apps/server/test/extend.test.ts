import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { AddressInfo } from "node:net";
import type { ChatSession, Timeline } from "@super-media/core";
import { createApp } from "../src/app";
import { solidPng } from "../src/png";
import { stubMp4 } from "../src/sample";

let fake: Server;
let fakeUrl: string;
before(async () => {
  fake = createServer(async (req, res) => {
    for await (const _ of req) void _;
    res.writeHead(200, { "Content-Type": "application/json" });
    if (req.url === "/v1/models") return res.end(JSON.stringify({ data: [{ id: "image-pro" }] }));
    res.end(JSON.stringify({ data: [{ b64_json: Buffer.from(solidPng(640, 360, [9, 9, 9])).toString("base64") }] }));
  });
  await new Promise<void>((resolve) => fake.listen(0, "127.0.0.1", resolve));
  fakeUrl = `http://127.0.0.1:${(fake.address() as AddressInfo).port}/v1`;
});
after(() => fake.close());

async function boot() {
  const dataDir = mkdtempSync(join(tmpdir(), "super-media-extend-"));
  const app = createApp({ dataDir, skillsDir: join(import.meta.dirname, "../../../skills"), bin: { ffmpeg: "没有", ffprobe: "没有" }, pollMs: 20 });
  await app.ready;
  await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  const base = `http://localhost:${(app.server.address() as AddressInfo).port}`;
  const api = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(base + path, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, data: (await res.json()) as any };
  };
  const upload = async (bytes: Uint8Array) => (await (await fetch(`${base}/api/uploads`, { method: "POST", body: bytes })).json()) as any;
  const state = async () => (await api("GET", "/api/state")).data;
  const close = () => {
    app.director.dispose();
    app.localize.dispose();
    app.tasks.dispose();
    app.server.close();
    app.server.closeAllConnections();
    rmSync(dataDir, { recursive: true, force: true });
  };
  const projectId = (await state()).projects[0].id as string;
  const timeline = (await api("POST", "/api/timelines", { projectId, title: "露营 第1集" })).data as Timeline;
  const get = async () => ((await state()).timelines as Timeline[]).find((t) => t.id === timeline.id)!;
  return { api, upload, state, close, base, projectId, timeline, get, dataDir };
}

test("工程文件：写出 XML、剪映草稿、字幕和说明；素材用原来的位置；带不过去的如实写", async () => {
  const t = await boot();
  try {
    const path = `/api/timelines/${t.timeline.id}`;
    assert.match((await t.api("POST", `${path}/handoff`)).data.error, /时间线是空的/);
    const video = await t.upload(stubMp4(6));
    const image = await t.upload(solidPng(640, 360, [1, 2, 3]));
    await t.api("POST", `${path}/media`, { src: video.url, name: "口播 <A&B>" });
    await t.api("POST", `${path}/media`, { src: image.url, name: "片尾", duration: 2 });
    const [a] = (await t.get()).clips;
    const edited = await t.api("POST", `${path}/ops`, { ops: [{ type: "slip_clip", id: a!.id, offset: 0 }, { type: "trim_clip", id: a!.id, edge: "end", to: 4 }, { type: "move_clip", id: (await t.get()).clips[1]!.id, start: 4 }, { type: "set_speed", id: a!.id, speed: 2 }, { type: "move_clip", id: (await t.get()).clips[1]!.id, start: 2 }, { type: "update_clip", id: a!.id, color: { saturation: -1 }, volume: 0.5 }, { type: "add_track", kind: "video", id: "sub", name: "字幕" }, { type: "add_clip", kind: "text", src: image.url, trackId: "sub", start: 0.5, duration: 1, text: { content: "你好", size: 48, color: "#ffffff", position: "bottom" } }] });
    assert.equal(edited.status, 200, JSON.stringify(edited.data));

    const made = await t.api("POST", `${path}/handoff`);
    assert.equal(made.status, 200, JSON.stringify(made.data));
    assert.ok(made.data.folder.startsWith(join(t.dataDir, "handoff", "露营-第1集-")));
    assert.deepEqual(made.data.files.map((f: any) => f.name), ["露营-第1集.xml", join("剪映草稿", "露营-第1集", "draft_content.json"), join("剪映草稿", "露营-第1集", "draft_meta_info.json"), "露营-第1集.srt", "说明.txt"]);
    assert.deepEqual(made.data.notes, ["调色带不过去。", "字幕和文字是作为透明底的图片带过去的，在那边不能改字。要能改的字幕，用一起导出的 SRT 文件。"]);

    const xml = readFileSync(join(made.data.folder, "露营-第1集.xml"), "utf8");
    // 标签一开一合对得上。
    const stack: string[] = [];
    for (const m of xml.matchAll(/<(\/?)([a-z]+)[^>]*?(\/?)>/g)) {
      if (m[3]) continue;
      if (m[1]) assert.equal(stack.pop(), m[2], `</${m[2]}> 没有对上`);
      else stack.push(m[2]!);
    }
    assert.deepEqual(stack, []);
    assert.ok(xml.includes("<name>口播 &lt;A&amp;B&gt;</name>"), "名字里的特殊字符转义了");
    const mediaPath = join(t.dataDir, "media", video.url.slice(7));
    assert.ok(xml.includes(`<pathurl>file://localhost${mediaPath.split("/").map(encodeURIComponent).join("/")}</pathurl>`), "素材记的是磁盘上的绝对位置");
    // 2 倍速的片段：时间线上 0–2 秒（24 帧一秒 → 0 到 48），用素材的 0–4 秒（0 到 96）。
    assert.match(xml, /<start>0<\/start>\s*<end>48<\/end>\s*<in>0<\/in>\s*<out>96<\/out>/);
    assert.match(xml, /<parameterid>speed<\/parameterid>\s*<name>speed<\/name>\s*<value>200<\/value>/);
    assert.match(xml, /<stillframe>TRUE<\/stillframe>/);
    assert.match(xml, /<parameterid>level<\/parameterid>[\s\S]*?<value>0\.5<\/value>/, "视频自带的声音放到声音轨上，音量带过去了");
    assert.equal(xml.match(/<file id="file-1">/g)!.length, 1, "同一个文件只完整写一次");
    assert.ok(xml.includes('<file id="file-1"/>'));

    const draft = JSON.parse(readFileSync(join(made.data.folder, "剪映草稿", "露营-第1集", "draft_content.json"), "utf8"));
    assert.deepEqual([draft.duration, draft.canvas_config.width, draft.materials.videos.length, draft.tracks.map((x: any) => [x.type, x.segments.length])], [4_000_000, 1920, 2, [["video", 2], ["video", 1]]]);
    assert.deepEqual([draft.tracks[0].segments[0].target_timerange, draft.tracks[0].segments[0].source_timerange, draft.tracks[0].segments[0].speed, draft.tracks[0].segments[0].volume], [{ start: 0, duration: 2_000_000 }, { start: 0, duration: 4_000_000 }, 2, 0.5]);
    assert.equal(readFileSync(join(made.data.folder, "露营-第1集.srt"), "utf8").split("\n")[1], "00:00:00,500 --> 00:00:01,500");
    const readme = readFileSync(join(made.data.folder, "说明.txt"), "utf8");
    assert.match(readme, /没有在剪映里实际打开验证过[\s\S]*素材没有复制进来[\s\S]*- 调色带不过去。/);
  } finally {
    t.close();
  }
});

test("存储：按类别看占用；只有没人用的、放了一阵的文件才会被清掉", async () => {
  const t = await boot();
  try {
    const used = await t.upload(solidPng(64, 64, [1, 1, 1]));
    const loose = await t.upload(solidPng(64, 64, [2, 2, 2]));
    const fresh = await t.upload(solidPng(64, 64, [3, 3, 3]));
    await t.api("POST", `/api/timelines/${t.timeline.id}/media`, { src: used.url });
    // 把“没人用”的那个文件的时间改成一小时前。
    const old = new Date(Date.now() - 3600_000);
    utimesSync(join(t.dataDir, "media", loose.url.slice(7)), old, old);
    utimesSync(join(t.dataDir, "media", used.url.slice(7)), old, old);
    writeFileSync(join(t.dataDir, "media", "export-old.mp4"), Buffer.alloc(1000));
    utimesSync(join(t.dataDir, "media", "export-old.mp4"), old, old);

    const report = (await t.api("GET", "/api/storage")).data;
    assert.equal(report.dir, t.dataDir);
    assert.deepEqual(report.groups.map((g: any) => [g.id, g.count]), [["export", 1], ["motion", 0], ["proxy", 0], ["nest", 0], ["stock", 0], ["upload", 3], ["made", 0]]);
    assert.equal(report.orphans.count, 2, "没人用的导入文件和没有记录的旧成片");
    assert.match((await t.api("POST", "/api/storage/clean", { what: "all" })).data.error, /只能清/);
    const cleaned = (await t.api("POST", "/api/storage/clean", { what: "orphans" })).data;
    assert.equal(cleaned.removed, 2);
    const left = (name: string) => existsSync(join(t.dataDir, "media", name.replace("/media/", "")));
    assert.deepEqual([left(used.url), left(loose.url), left(fresh.url), left("export-old.mp4")], [true, false, true, false], "用着的留着；刚导入的也留着");
  } finally {
    t.close();
  }
});

test("外部智能体（MCP）：默认关着；要令牌；能看、能提改动、能请用户生成，但不能自己改、不能自己花钱", async () => {
  const t = await boot();
  try {
    let token = "";
    let n = 0;
    const rpc = async (method: string, params?: unknown, opts: { token?: string; notify?: boolean; version?: string } = {}) => {
      const res = await fetch(`${t.base}/mcp`, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${opts.token ?? token}`, ...(opts.version ? { "MCP-Protocol-Version": opts.version } : {}) }, body: JSON.stringify({ jsonrpc: "2.0", ...(opts.notify ? {} : { id: (n += 1) }), method, params }) });
      const text = await res.text();
      return { status: res.status, body: text ? JSON.parse(text) : null };
    };
    const call = async (name: string, args: unknown = {}) => (await rpc("tools/call", { name, arguments: args })).body.result as { content: Array<{ text: string }>; isError: boolean };

    assert.equal((await rpc("initialize", {})).status, 403, "没打开时谁都进不来");
    assert.deepEqual((await t.api("GET", "/api/mcp")).data, { enabled: false, token: null });
    token = (await t.api("PUT", "/api/mcp", { enabled: true })).data.token;
    assert.ok(token.length >= 30);
    assert.ok(!JSON.stringify(await t.state()).includes(token), "令牌不在公共状态里");
    assert.equal((await rpc("initialize", {}, { token: "wrong" })).status, 401);
    assert.equal((await fetch(`${t.base}/mcp`, { headers: { Authorization: `Bearer ${token}` } })).status, 405);
    assert.equal((await fetch(`${t.base}/mcp`, { method: "POST", headers: { Authorization: `Bearer ${token}`, Origin: "https://evil.example", "Content-Type": "application/json" }, body: "{}" })).status, 403, "网页上的脚本进不来");

    const init = await rpc("initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "测试用的智能体", version: "1" }, capabilities: {} });
    assert.deepEqual([init.status, init.body.result.protocolVersion, init.body.result.capabilities, init.body.result.serverInfo.name], [200, "2025-06-18", { tools: {} }, "super-media"]);
    assert.equal((await rpc("initialize", { protocolVersion: "1999-01-01" })).body.result.protocolVersion, "2025-11-25", "不认识的版本就报我们支持的最新版");
    assert.deepEqual([(await rpc("notifications/initialized", undefined, { notify: true })).status, (await rpc("ping")).body.result], [202, {}]);
    assert.equal((await rpc("ping", undefined, { version: "0000-00-00" })).status, 400);
    assert.equal((await rpc("resources/list")).body.error.code, -32601);
    const tools = (await rpc("tools/list")).body.result.tools as Array<{ name: string; inputSchema: { type: string } }>;
    assert.deepEqual(tools.map((x) => x.name), ["list_projects", "list_models", "describe_timeline", "describe_canvas", "propose_timeline_edit", "propose_canvas_edit", "request_image", "get_task"]);
    assert.ok(tools.every((x) => x.inputSchema.type === "object"));

    // 看
    const image = await t.upload(solidPng(640, 360, [1, 2, 3]));
    await t.api("POST", `/api/timelines/${t.timeline.id}/media`, { src: image.url, name: "片头" });
    const clip = (await t.get()).clips[0]!;
    assert.match((await call("list_projects")).content[0]!.text, new RegExp(`时间线 ${t.timeline.id}：露营 第1集（4 秒，1 个片段）`));
    assert.match((await call("describe_timeline", { timelineId: t.timeline.id })).content[0]!.text, /片头/);
    assert.deepEqual([(await call("describe_timeline", {})).isError, (await call("describe_timeline", { timelineId: "nope" })).isError], [true, true]);
    assert.equal((await rpc("tools/call", { name: "delete_everything", arguments: {} })).body.error.code, -32602);

    // 提改动：不生效，落在这条时间线的助手对话里等用户点。即使用户把放手程度设成“尽量自己做”也一样。
    await t.api("PUT", "/api/settings", { autonomy: "free" });
    const bad = await call("propose_timeline_edit", { timelineId: t.timeline.id, summary: "乱改", ops: [{ type: "trim_clip", id: "没有这个片段", edge: "end", to: 1 }] });
    assert.equal(bad.isError, true, "操作不对，当场告诉它，不交给用户");
    const proposed = await call("propose_timeline_edit", { timelineId: t.timeline.id, summary: "开头太长，剪到 1 秒", ops: [{ type: "trim_clip", id: clip.id, edge: "end", to: 1 }] });
    assert.equal(proposed.isError, false, proposed.content[0]!.text);
    assert.match(proposed.content[0]!.text, /还没有生效[\s\S]*- 把“片头”的结尾剪到第 1 秒/);
    assert.equal((await t.get()).clips[0]!.duration, 4, "用户没点，时间线不变");
    assert.match((await call("propose_timeline_edit", { timelineId: t.timeline.id, summary: "再来", ops: [{ type: "trim_clip", id: clip.id, edge: "end", to: 2 }] })).content[0]!.text, /已经有一份改动在等用户决定/);
    const session = ((await t.state()).chats as ChatSession[]).find((c) => c.timelineId === t.timeline.id)!;
    const item = session.items.find((i) => i.role === "tool" && i.proposal) as any;
    assert.deepEqual([item.proposal.status, item.proposal.external, item.proposal.summary], ["pending", "测试用的智能体", "开头太长，剪到 1 秒"]);
    // 用户同意：没有接对话模型也能执行（不需要内置助手接着说话）。
    assert.equal((await t.api("POST", `/api/chats/${session.id}/proposals/${item.id}`, { accept: true })).status, 200);
    for (let i = 0; i < 100 && (await t.get()).clips[0]!.duration !== 1; i += 1) await new Promise((r) => setTimeout(r, 20));
    const after = await t.get();
    assert.deepEqual([after.clips[0]!.duration, after.versions.map((v) => v.kind)], [1, ["auto"]], "改之前自动留了一版");

    // 请用户生成：任务停在“等你确认”，不会自己开始。
    assert.match((await call("request_image", { projectId: t.projectId, prompt: "雪地里的帐篷" })).content[0]!.text, /还没有|没有能/);
    await t.api("POST", "/api/providers", { baseUrl: fakeUrl, apiKey: "k" });
    const asked = await call("request_image", { projectId: t.projectId, prompt: "雪地里的帐篷", ratio: "16:9" });
    assert.equal(asked.isError, false, asked.content[0]!.text);
    const taskId = /任务 (\S+) 已经建好/.exec(asked.content[0]!.text)![1]!;
    await new Promise((r) => setTimeout(r, 200));
    const task = ((await t.state()).tasks as any[]).find((x) => x.id === taskId);
    assert.deepEqual([task.status, task.outputs.length], ["awaiting_approval", 0]);
    assert.match(task.gateReason, /“测试用的智能体”从外面请你生成的/);
    assert.match((await call("get_task", { taskId })).content[0]!.text, /等用户确认/);

    // 换令牌之后旧的就不能用了；关掉之后谁都进不来。
    const renewed = (await t.api("POST", "/api/mcp/token")).data.token;
    assert.notEqual(renewed, token);
    assert.equal((await rpc("ping")).status, 401);
    await t.api("PUT", "/api/mcp", { enabled: false });
    assert.equal((await rpc("ping", undefined, { token: renewed })).status, 403);
  } finally {
    t.close();
  }
});
