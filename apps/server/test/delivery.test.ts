import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { AddressInfo } from "node:net";
import type { Timeline } from "@super-media/core";
import { createApp } from "../src/app";
import { solidPng } from "../src/png";
import { toneWav } from "../src/sample";
import type { ExportRecord } from "../src/timeline";

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0 && spawnSync("ffprobe", ["-version"]).status === 0;

/** 假接口：一个会翻译的对话模型（翻成“法文”时故意少回一行），一个配音模型（每句 2 秒）。 */
let fake: Server;
let fakeUrl: string;
before(async () => {
  fake = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const send = (payload: unknown) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(payload));
    };
    if (req.url === "/v1/models") return send({ data: [{ id: "chat-tr" }, { id: "tts-1" }] });
    if (req.url === "/v1/audio/speech") {
      res.writeHead(200, { "Content-Type": "audio/wav" });
      return res.end(toneWav(2, 330));
    }
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (body.tools) return send({ choices: [{ message: { content: null, tool_calls: [{ id: "p", function: { name: "ping", arguments: "{}" } }] } }] });
    const last = String(body.messages.at(-1).content);
    const lines = [...last.matchAll(/^(\d+) (.+)$/gm)].map((m) => ({ n: Number(m[1]), text: `EN ${m[2]}` }));
    send({ choices: [{ message: { content: JSON.stringify({ lines: last.includes("法文") ? lines.slice(1) : lines }) } }] });
  });
  await new Promise<void>((resolve) => fake.listen(0, "127.0.0.1", resolve));
  fakeUrl = `http://127.0.0.1:${(fake.address() as AddressInfo).port}/v1`;
});
after(() => fake.close());

async function boot(bin?: { ffmpeg: string; ffprobe: string }) {
  const dataDir = mkdtempSync(join(tmpdir(), "super-media-delivery-"));
  const app = createApp({ dataDir, skillsDir: join(import.meta.dirname, "../../../skills"), bin, pollMs: 20 });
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
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error("一直没等到预期的状态");
  };
  const close = () => {
    app.localize.dispose();
    app.tasks.dispose();
    app.server.close();
    app.server.closeAllConnections();
    rmSync(dataDir, { recursive: true, force: true });
  };
  const projectId = (await state()).projects[0].id as string;
  const timeline = (await api("POST", "/api/timelines", { projectId, title: "露营", ratio: "16:9" })).data as Timeline;
  const ops = (list: unknown[]) => api("POST", `/api/timelines/${timeline.id}/ops`, { ops: list });
  const get = async () => ((await state()).timelines as Timeline[]).find((t) => t.id === timeline.id)!;
  return { api, upload, state, until, close, base, projectId, timeline, ops, get, dataDir };
}

/** 往时间线上放两行字幕。 */
async function subtitles(t: Awaited<ReturnType<typeof boot>>, rows: Array<[string, number, number]>) {
  const png = await t.upload(solidPng(64, 36, [255, 255, 255]));
  const res = await t.ops([{ type: "add_track", kind: "video", id: "sub", name: "字幕" }, ...rows.map(([content, start, duration]) => ({ type: "add_clip", kind: "text", src: png.url, trackId: "sub", start, duration, text: { content, size: 48, color: "#ffffff", position: "bottom" } }))]);
  assert.equal(res.status, 200, JSON.stringify(res.data));
}

test("审片意见、复制时间线、品牌套件、翻译字幕、生成内容清单", async () => {
  const t = await boot({ ffmpeg: "没有", ffprobe: "没有" });
  try {
    const path = `/api/timelines/${t.timeline.id}`;
    const image = await t.upload(solidPng(640, 360, [200, 60, 40]));
    await t.api("POST", `${path}/media`, { src: image.url, name: "开头" });
    assert.match((await t.api("POST", `${path}/deliver`, { presets: ["portrait"] })).data.error, /没有找到 ffmpeg/);
    assert.match((await (await fetch(`${t.base}/api/motion/render?fps=24`, { method: "POST", body: solidPng(8, 8, [0, 0, 0]) })).json() as any).error, /没有找到 ffmpeg，动效存不成视频/);

    // 意见按时间排，可以勾掉、删掉；改时间线、撤销都不影响意见。
    await t.api("POST", `${path}/comments`, { t: 2.5, text: "这里切得太急" });
    await t.api("POST", `${path}/comments`, { t: 0.5, text: "  开头加个标题  " });
    assert.match((await t.api("POST", `${path}/comments`, { t: 1, text: " " })).data.error, /意见是空的/);
    let comments = (await t.get()).comments!;
    assert.deepEqual(comments.map((c) => [c.t, c.text, c.done]), [[0.5, "开头加个标题", false], [2.5, "这里切得太急", false]]);
    await t.api("PATCH", `${path}/comments/${comments[0]!.id}`, { done: true });
    await t.ops([{ type: "trim_clip", id: (await t.get()).clips[0]!.id, edge: "end", to: 2 }]);
    await t.api("POST", `${path}/undo`);
    comments = (await t.get()).comments!;
    assert.deepEqual(comments.map((c) => c.done), [true, false], "撤销不动意见");
    await t.api("DELETE", `${path}/comments/${comments[1]!.id}`);
    assert.equal((await t.get()).comments!.length, 1);

    const copy = (await t.api("POST", `${path}/duplicate`)).data as Timeline;
    assert.deepEqual([copy.title, copy.clips.length, copy.comments, copy.versions, copy.id !== t.timeline.id], ["露营 副本", 1, [], [], true]);

    const brand = await t.api("PUT", `/api/projects/${t.projectId}/brand`, { primary: "#123456", accent: "not-a-color", font: "round" });
    assert.deepEqual(brand.data.brand, { primary: "#123456", accent: "#ffc53d", onPrimary: "#ffffff", text: "#ffffff", font: "round" });

    // 翻译
    assert.match((await t.api("POST", `${path}/translate`, { trackId: "v1", language: "英文" })).data.error, /这条轨上没有文字/);
    await subtitles(t, [["今天聊聊露营", 0, 1.5], ["先说保暖", 1.5, 1.5]]);
    assert.match((await t.api("POST", `${path}/translate`, { trackId: "sub", language: "英文" })).data.error, /翻译需要一个对话模型/);
    await t.api("POST", "/api/providers", { baseUrl: fakeUrl, apiKey: "k" });
    await t.api("POST", `/api/models/${encodeURIComponent((await t.state()).models.find((m: any) => m.name === "chat-tr").id)}/verify`);
    const translated = await t.api("POST", `${path}/translate`, { trackId: "sub", language: "英文" });
    assert.equal(translated.status, 200, JSON.stringify(translated.data));
    assert.deepEqual(translated.data.map((l: any) => [l.start, l.duration, l.text]), [[0, 1.5, "EN 今天聊聊露营"], [1.5, 1.5, "EN 先说保暖"]]);
    const short = await t.api("POST", `${path}/translate`, { trackId: "sub", language: "法文" });
    assert.match(short.data.error, /原文有 2 行，模型只给了 1 行/);
    assert.equal((await t.get()).clips.filter((c) => c.kind === "text").length, 2, "翻译不改时间线，译文交给界面去加");

    const credits = (await t.api("GET", `${path}/credits`)).data.text as string;
    assert.match(credits, /没有用到本工具生成的内容/);
    assert.match(credits, /另有 1 个片段是导入的文件/);
  } finally {
    t.close();
  }
});

test("交付实测：动效叠在画面上；三个规格排队导出，每个文件读回来都对得上；按字幕配音", { skip: !hasFfmpeg && "这台机器没有 ffmpeg" }, async () => {
  const t = await boot();
  try {
    const path = `/api/timelines/${t.timeline.id}`;
    const pixel = (file: string, at: number, x: string, y: string) => [...execFileSync("ffmpeg", ["-loglevel", "error", "-ss", String(at), "-i", file, "-frames:v", "1", "-vf", `crop=4:4:${x}:${y},scale=1:1:flags=area`, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"])];
    const blue = await t.upload(solidPng(1280, 720, [20, 40, 220]));
    const tone = await t.upload(execFileSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=330:duration=3", "-af", "volume=2", "-f", "wav", "-"], { maxBuffer: 1 << 26 }));
    await t.api("POST", `${path}/media`, { src: blue.url, name: "底图", duration: 3 });
    await t.api("POST", `${path}/media`, { src: tone.url, name: "人声", trackId: "a1" });

    // 界面逐帧画好的动效：这里用 ffmpeg 造一串透明底、中间一个绿块的 PNG 代替。
    const frames = execFileSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", "color=c=black@0.0:s=1920x1080:r=24:d=2,format=rgba,drawbox=x=860:y=440:w=200:h=200:color=lime@1:t=fill:replace=1", "-c:v", "png", "-f", "image2pipe", "-"], { maxBuffer: 1 << 28 });
    assert.match((await (await fetch(`${t.base}/api/motion/render?fps=24`, { method: "POST", body: Buffer.from("这不是图片") })).json() as any).error, /不是 PNG 帧/);
    const motion = (await (await fetch(`${t.base}/api/motion/render?fps=24`, { method: "POST", body: frames })).json()) as any;
    assert.deepEqual([motion.seconds, motion.frames, /^\/media\/motion-.+\.webm$/.test(motion.url)], [2, 48, true], JSON.stringify(motion));
    const added = await t.ops([{ type: "add_track", kind: "video", id: "fx", name: "动效" }, { type: "add_clip", kind: "video", src: motion.url, trackId: "fx", start: 0.5, sourceDuration: 2, hasAudio: false, name: "标题", motion: { block: "title", params: { title: "冬天露营" } } }]);
    assert.equal(added.status, 200, JSON.stringify(added.data));

    assert.match((await t.api("POST", `${path}/deliver`, { presets: ["portrait", "nope"] })).data.error, /只能选列出来的那些/);
    const started = await t.api("POST", `${path}/deliver`, { presets: ["master", "portrait", "square"], reframe: "fill", platformLoudness: true });
    assert.equal(started.status, 200, JSON.stringify(started.data));
    assert.deepEqual(started.data.map((r: ExportRecord) => [r.preset, r.width, r.height, r.filename]), [["母版", 1920, 1080, "露营_母版_1920x1080.mp4"], ["竖屏 9:16", 1080, 1920, "露营_竖屏-9-16_1080x1920.mp4"], ["方形 1:1", 1080, 1080, "露营_方形-1-1_1080x1080.mp4"]]);
    assert.deepEqual(started.data.slice(1).map((r: ExportRecord) => r.status), ["queued", "queued"], "后面的先排着");
    // 排队期间改时间线，不影响已经排上的这一批。
    await t.ops([{ type: "update_track", id: "fx", off: true }]);
    const ids = started.data.map((r: ExportRecord) => r.id) as string[];
    const done = await t.until(async () => {
      const mine = ((await t.state()).exports as ExportRecord[]).filter((e) => ids.includes(e.id));
      assert.ok(mine.filter((e) => e.status === "running").length <= 1, "一次只跑一个");
      return mine.every((e) => e.status !== "queued" && e.status !== "running") && ids.map((id) => mine.find((e) => e.id === id)!);
    });
    for (const [i, record] of done.entries()) {
      assert.equal(record.status, "succeeded", JSON.stringify(record.error));
      assert.deepEqual(record.check!.checks!.filter((c) => !c.ok), [], `${record.preset} 有对不上的地方`);
      assert.equal(record.check!.checks!.length, 7);
      assert.ok(Math.abs(record.check!.loudness! - [-16, -14, -14][i]!) <= 1, `${record.preset} 响度 ${record.check!.loudness}`);
      const file = join(t.dataDir, "media", record.url!.slice(7));
      // 不信自己的核对：再用 ffprobe 独立看一遍。
      const probe = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_name,width,height", "-of", "json", file]).toString()).streams;
      assert.deepEqual([probe[0].codec_name, probe[0].width, probe[0].height, probe[1].codec_name], ["h264", record.width, record.height, "aac"]);
      // 第 1.5 秒：画面正中是动效的绿块，角上是底图的蓝。竖屏和方形是取中间裁的，中间还在。
      const [r, g, b] = pixel(file, 1.5, "iw/2", "ih/2");
      assert.ok(g! > 180 && r! < 90 && b! < 90, `${record.preset} 中间应该是绿的，实际 ${[r, g, b]}`);
      const corner = pixel(file, 1.5, "8", "8");
      assert.ok(corner[2]! > 150 && corner[1]! < 90, `${record.preset} 角上应该是蓝的，实际 ${corner}`);
      assert.ok(pixel(file, 0.2, "iw/2", "ih/2")[2]! > 150, "动效开始之前中间是底图");
    }
    assert.match(done[1]!.notes[0]!, /左右一共裁掉 68%/);
    assert.ok(done[0]!.finishedAt! <= done[1]!.finishedAt! && done[1]!.finishedAt! <= done[2]!.finishedAt!, "按顺序一个一个导");
    assert.equal(new Set(done.map((r) => r.batch)).size, 1);

    // 按字幕配音：第一行只有 1 秒的位置，2 秒的配音加快到 1.5 倍还是念不完。
    await subtitles(t, [["今天聊聊露营", 0, 1], ["先说保暖", 1, 2]]);
    assert.match((await t.api("POST", `${path}/dub`, { trackId: "sub", voice: "alloy" })).data.error, /还没有|没有能/);
    await t.api("POST", "/api/providers", { baseUrl: fakeUrl, apiKey: "k" });
    const dub = await t.api("POST", `${path}/dub`, { trackId: "sub", voice: "alloy" });
    assert.equal(dub.status, 200, JSON.stringify(dub.data));
    assert.match((await t.api("POST", `${path}/dub`, { trackId: "sub", voice: "alloy" })).data.error, /正在配音/);
    const status = await t.until(async () => ((await t.state()).dubbing as any[]).find((d) => d.timelineId === t.timeline.id && !d.running));
    assert.deepEqual([status.done, status.total, status.error], [2, 2, undefined]);
    assert.equal(status.notes.length, 1);
    assert.match(status.notes[0], /第 1 行“今天聊聊露营”加快到 1.5 倍还是念不完/);
    const now = await t.get();
    const track = now.tracks.find((x) => x.name === "配音（字幕）")!;
    assert.deepEqual(now.clips.filter((c) => c.trackId === track.id).map((c) => [c.start, c.duration, c.speed ?? 1, c.sourceDuration]), [[0, 1, 1.5, 2], [1, 2, 1, 2]]);
    const credits = (await t.api("GET", `${path}/credits`)).data.text as string;
    assert.match(credits, /- 配音，模型 tts-1：今天聊聊露营、先说保暖/);
  } finally {
    t.close();
  }
});
