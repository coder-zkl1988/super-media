import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { AddressInfo } from "node:net";
import type { Timeline, Transcript } from "@super-media/core";
import { createApp } from "../src/app";
import { solidPng } from "../src/png";
import { stubMp4 } from "../src/sample";
import type { ExportRecord } from "../src/timeline";

/** 第 35 阶段：从网址导入、换素材、重新链接、源素材入点、说话人、高光混剪；导出时的混合模式和缓动用真的 ffmpeg 看像素。 */
const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0 && spawnSync("ffprobe", ["-version"]).status === 0;
let fake: Server;
let fakeUrl: string;
let site: string;

before(async () => {
  fake = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const send = (payload: unknown, status = 200) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(payload));
    };
    // 当一个放文件的网站用。
    if (req.url === "/files/%E9%9B%AA%E5%B1%B1.png") return void res.writeHead(200, { "Content-Type": "image/png" }).end(Buffer.from(solidPng(16, 9, [1, 2, 3])));
    if (req.url === "/files/page") return void res.writeHead(200, { "Content-Type": "text/html" }).end("<html><video src=x></video></html>");
    if (req.url === "/files/gone") return void res.writeHead(404).end();
    if (req.url === "/v1/models") return send({ data: [{ id: "whisper-talk" }] });
    if (req.url === "/v1/audio/transcriptions") {
      return send({
        words: [
          { word: "今天", start: 0.2, end: 0.6 },
          { word: "聊聊", start: 0.6, end: 1 },
          { word: "露营", start: 1, end: 1.5 },
          { word: "好啊", start: 2, end: 2.5 },
        ],
        segments: [
          { start: 0, end: 1.6, speaker: "spk_1" },
          { start: 1.8, end: 2.6, speaker: "spk_2" },
        ],
      });
    }
    send({}, 404);
  });
  await new Promise<void>((resolve) => fake.listen(0, "127.0.0.1", resolve));
  const port = (fake.address() as AddressInfo).port;
  fakeUrl = `http://127.0.0.1:${port}/v1`;
  site = `http://127.0.0.1:${port}/files`;
});
after(() => fake.close());

async function boot() {
  const dataDir = mkdtempSync(join(tmpdir(), "super-media-p35-"));
  const app = createApp({ dataDir, skillsDir: join(import.meta.dirname, "../../../skills") });
  await app.ready;
  await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  const base = `http://localhost:${(app.server.address() as AddressInfo).port}`;
  const api = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(base + path, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, data: (await res.json()) as any };
  };
  const upload = async (bytes: Uint8Array) => (await (await fetch(`${base}/api/uploads`, { method: "POST", body: bytes })).json()) as any;
  const state = async () => (await api("GET", "/api/state")).data;
  const projectId = (await state()).projects[0].id as string;
  const timeline = (await api("POST", "/api/timelines", { projectId, title: "" })).data as Timeline;
  const ops = (list: unknown[]) => api("POST", `/api/timelines/${timeline.id}/ops`, { ops: list });
  const get = async (id = timeline.id) => ((await state()).timelines as Timeline[]).find((t) => t.id === id)!;
  const close = () => {
    app.tasks.dispose();
    app.server.close();
    app.server.closeAllConnections();
    rmSync(dataDir, { recursive: true, force: true });
  };
  const exportIt = async (): Promise<string> => {
    const started = await api("POST", `/api/timelines/${timeline.id}/export`, { short: 480 });
    assert.equal(started.status, 200, JSON.stringify(started.data));
    for (let i = 0; i < 2400; i += 1) {
      const record = ((await state()).exports as ExportRecord[]).find((e) => e.id === started.data.id);
      if (record && record.status !== "running") {
        assert.equal(record.status, "succeeded", JSON.stringify(record.error));
        return join(dataDir, "media", record.url!.slice(7));
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error("导出一直没结束");
  };
  return { api, upload, state, ops, get, close, exportIt, projectId, timeline, dataDir };
}

test("从网址导入：直接指向文件的能进来，网页、坏地址、别的协议说清楚", async () => {
  const t = await boot();
  try {
    const ok = await t.api("POST", "/api/media/from-url", { url: `${site}/%E9%9B%AA%E5%B1%B1.png` });
    assert.equal(ok.status, 200, ok.data.error);
    assert.deepEqual([ok.data.kind, ok.data.width, ok.data.name], ["image", 16, "雪山"]);
    assert.match((await t.api("POST", "/api/media/from-url", { url: `${site}/page` })).data.error, /可能是一个网页/);
    assert.match((await t.api("POST", "/api/media/from-url", { url: `${site}/gone` })).data.error, /返回了 404/);
    assert.match((await t.api("POST", "/api/media/from-url", { url: "ftp://example.com/a.mp4" })).data.error, /只认 http/);
    assert.match((await t.api("POST", "/api/media/from-url", { url: "雪山" })).data.error, /不是一个网址/);
  } finally {
    t.close();
  }
});

test("换素材、重新链接、从源素材的入点放上去", async () => {
  const t = await boot();
  try {
    const long = await t.upload(stubMp4(8));
    const short = await t.upload(stubMp4(3));
    const pic = await t.upload(solidPng(16, 9, [9, 9, 9]));
    let r = await t.api("POST", `/api/timelines/${t.timeline.id}/media`, { src: long.url, name: "长", offset: 2, duration: 4 });
    assert.equal(r.status, 200, r.data.error);
    const clip = r.data.clips[0];
    assert.deepEqual([clip.offset, clip.duration, clip.sourceDuration], [2, 4, 8]);
    await t.ops([{ type: "set_key", id: clip.id, prop: "scale", t: 1, v: 1.5, ease: "out" }, { type: "update_clip", id: clip.id, patch: { blend: "screen" } }]);
    // 换成 3 秒的：放不下 2 秒开始的 4 秒，从头用，剪成 3 秒；关键帧和混合模式还在。
    r = await t.api("POST", `/api/timelines/${t.timeline.id}/clips/${clip.id}/replace`, { src: short.url });
    assert.equal(r.status, 200, r.data.error);
    const swapped = r.data.clips[0];
    assert.deepEqual([swapped.src, swapped.offset, swapped.duration, swapped.start, swapped.blend, swapped.keys.scale[0].ease], [short.url, 0, 3, 0, "screen", "out"]);
    assert.match((await t.api("POST", `/api/timelines/${t.timeline.id}/clips/${clip.id}/replace`, { src: pic.url })).data.error, /只能换成视频/);

    // 文件被删了：状态里列出来，重新链接以后就没了。
    rmSync(join(t.dataDir, "media", short.url.slice(7)));
    assert.deepEqual((await t.state()).missingMedia, [short.url]);
    r = await t.api("POST", `/api/timelines/${t.timeline.id}/relink`, { from: short.url, to: long.url });
    assert.equal(r.status, 200, r.data.error);
    assert.equal(r.data.clips[0].src, long.url);
    assert.deepEqual((await t.state()).missingMedia, []);
    assert.match((await t.api("POST", `/api/timelines/${t.timeline.id}/relink`, { from: "/media/nope.mp4", to: long.url })).data.error, /没有用到这个文件/);
  } finally {
    t.close();
  }
});

test("说话人：识别结果分了人的带上，能改名字、能把一段标成某个人", async () => {
  const t = await boot();
  try {
    await t.api("POST", "/api/providers", { baseUrl: fakeUrl, apiKey: "k" });
    const video = await t.upload(stubMp4(4));
    const made = await t.api("POST", "/api/transcripts", { src: video.url });
    assert.equal(made.status, 200, made.data.error);
    const transcript = made.data as Transcript;
    assert.deepEqual(transcript.words.map((w) => w.speaker), ["A", "A", "A", "B"]);
    assert.deepEqual(transcript.speakers, { A: "说话人 A", B: "说话人 B" });
    let r = await t.api("PATCH", `/api/transcripts/${transcript.id}`, { names: { A: "主持人", B: " 嘉宾 ", c: "无效" } });
    assert.deepEqual(r.data.speakers, { A: "主持人", B: "嘉宾" });
    r = await t.api("PATCH", `/api/transcripts/${transcript.id}`, { assign: { from: 0.6, to: 1.5, speaker: "C" } });
    assert.deepEqual(r.data.words.map((w: { speaker?: string }) => w.speaker), ["A", "C", "C", "B"]);
    assert.equal(r.data.speakers.C, "说话人 C");
    assert.match((await t.api("PATCH", `/api/transcripts/${transcript.id}`, { assign: { from: 9, to: 10, speaker: "A" } })).data.error, /没有识别出的词/);
    assert.match((await t.api("PATCH", `/api/transcripts/${transcript.id}`, { assign: { from: 0, to: 1, speaker: "主持人" } })).data.error, /大写字母/);
  } finally {
    t.close();
  }
});

test("只要高光的混剪：几段按先后接成一条新时间线，挨得近的并成一段，可以换成竖屏", async () => {
  const t = await boot();
  try {
    const video = await t.upload(stubMp4(20));
    const clip = (await t.api("POST", `/api/timelines/${t.timeline.id}/media`, { src: video.url, name: "播客" })).data.clips[0];
    const r = await t.api("POST", `/api/timelines/${t.timeline.id}/montage`, { clipId: clip.id, ratio: "9:16", picks: [{ from: 12, to: 15 }, { from: 2, to: 4 }, { from: 4.2, to: 6 }] });
    assert.equal(r.status, 200, r.data.error);
    const montage = r.data as Timeline;
    assert.equal(montage.width < montage.height, true);
    assert.match(montage.title, /高光混剪/);
    const pieces = montage.clips.sort((a, b) => a.start - b.start);
    assert.deepEqual(pieces.map((c) => [c.start, c.offset, c.duration]), [[0, 1.85, 4.45], [4.45, 11.85, 3.45]]);
    assert.ok(pieces[0]!.keys.scale![0]!.v > 1, "横的素材放大铺满竖屏");
    assert.equal((await t.get()).clips.length, 1, "原来的时间线不动");
    assert.match((await t.api("POST", `/api/timelines/${t.timeline.id}/montage`, { clipId: clip.id, picks: [{ from: 1, to: 3 }] })).data.error, /至少要两段/);
  } finally {
    t.close();
  }
});

/** 导出的视频第 at 秒中间那个像素。 */
function pixel(file: string, at: number): number[] {
  const raw = execFileSync("ffmpeg", ["-v", "error", "-ss", String(at), "-i", file, "-frames:v", "1", "-vf", "scale=64:36", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
  const i = (18 * 64 + 32) * 3;
  return [raw[i]!, raw[i + 1]!, raw[i + 2]!];
}

test("导出：正片叠底按颜色相乘；不透明度的关键帧按缓入走", { skip: !hasFfmpeg && "没有 ffmpeg" }, async () => {
  const t = await boot();
  try {
    await new Promise<void>((resolve) => {
      const wait = async () => ((await t.state()).ffmpeg.available ? resolve() : setTimeout(wait, 20));
      void wait();
    });
    const red = await t.upload(solidPng(64, 36, [200, 40, 40]));
    const gray = await t.upload(solidPng(64, 36, [128, 128, 128]));
    const white = await t.upload(solidPng(64, 36, [255, 255, 255]));
    let r = await t.ops([
      { type: "add_track", kind: "video", id: "v2", name: "上" },
      { type: "add_clip", kind: "image", src: red.url, trackId: "v1", start: 0, duration: 2 },
      { type: "add_clip", kind: "image", src: gray.url, trackId: "v2", start: 0, duration: 2, blend: "multiply" },
      { type: "add_clip", id: "w", kind: "image", src: white.url, trackId: "v1", start: 2, duration: 2, keys: { opacity: [{ t: 0, v: 0, ease: "in" }, { t: 2, v: 1 }] } },
    ]);
    assert.equal(r.status, 200, r.data.error);
    const file = await t.exportIt();
    const mixed = pixel(file, 1);
    assert.ok(Math.abs(mixed[0]! - 100) < 10 && mixed[1]! < 30 && mixed[2]! < 30, `正片叠底 ${mixed}`);
    // 缓入：走到一半时只到 1/4，白色在黑底上大约是 64，匀速的话是 128。
    const half = pixel(file, 3);
    assert.ok(half[0]! > 40 && half[0]! < 95, `缓入到一半 ${half}`);
  } finally {
    t.close();
  }
});
