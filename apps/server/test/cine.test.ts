import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { AddressInfo } from "node:net";
import type { Task } from "@super-media/core";
import { createApp } from "../src/app";
import { solidPng } from "../src/png";
import { stubMp4, toneWav } from "../src/sample";

/**
 * 第 32 阶段：影视指导和定调素材、运镜特效和种子、台词里的停顿和语气、歌词、按画面配乐、
 * 人声粗分和降噪、找现成的音乐和音效。模型和素材站都是假的。
 */
const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0 && spawnSync("ffprobe", ["-version"]).status === 0;
const calls: Array<{ path: string; json: any }> = [];
let fake: Server;
let root: string;

before(async () => {
  fake = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks).toString("utf8");
    const json = String(req.headers["content-type"] ?? "").includes("json") && raw ? JSON.parse(raw) : null;
    const path = req.url!;
    calls.push({ path, json });
    const send = (payload: unknown, status = 200) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(payload));
    };
    const bytes = (data: Uint8Array, type: string) => (res.writeHead(200, { "Content-Type": type }), res.end(data));
    if (path === "/v1/models") return send({ data: ["chat-eyes", "video-x", "tts-1", "music-x", "image-pro"].map((id) => ({ id })) });
    if (path === "/v1/make-video") return send({ url: `${root}/files/v.mp4` });
    if (path === "/files/v.mp4") return bytes(stubMp4(5), "video/mp4");
    if (path === "/v1/audio/speech") return bytes(toneWav(0.3), "audio/wav");
    if (path === "/v1/make-music") return send({ url: `${root}/files/m.wav` });
    if (path === "/files/m.wav") return bytes(toneWav(0.5), "audio/wav");
    if (path === "/v1/images/generations") return send({ data: [{ b64_json: Buffer.from(solidPng(64, 64, [9, 9, 9])).toString("base64") }] });
    if (path.startsWith("/apiv2/search/")) {
      if (req.headers.authorization !== "Token fs-key") return send({ detail: "Invalid token" }, 401);
      return send({ count: 1, results: [{ id: 77, name: "Wind on ridge", duration: 8.2, license: "http://creativecommons.org/licenses/by/4.0/", username: "snowman", url: "http://freesound.test/s/77/", previews: { "preview-hq-mp3": `${root}/files/fs.mp3` } }] });
    }
    if (path.startsWith("/v3.0/tracks/")) {
      return send({ headers: { status: "success" }, results: [{ id: "887209", name: "Morning", duration: "216", artist_name: "We Are FM", license_ccurl: "http://creativecommons.org/licenses/by-nc-sa/3.0/", audio: `${root}/files/jm.mp3`, audiodownload: `${root}/files/jm.mp3`, audiodownload_allowed: true, shareurl: "http://jamendo.test/track/887209" }] });
    }
    if (path === "/files/fs.mp3" || path === "/files/jm.mp3") return bytes(Buffer.concat([Buffer.from("ID3"), Buffer.alloc(2000)]), "audio/mpeg");
    if (path === "/v1/chat/completions") {
      const last = json.messages.at(-1).content;
      const text = typeof last === "string" ? last : last.filter((p: any) => p.type === "text").map((p: any) => p.text).join("\n");
      const images = typeof last === "string" ? 0 : last.filter((p: any) => p.type === "image_url").length;
      if (text.includes("配一段背景音乐")) return send({ choices: [{ message: { content: JSON.stringify({ prompt: `calm piano, ${images} frames seen`, bpm: 70, mood: "安静" }) } }] });
      return send({ choices: [{ message: { content: "收到" } }] });
    }
    send({}, 404);
  });
  await new Promise<void>((resolve) => fake.listen(0, "127.0.0.1", resolve));
  root = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
});

after(() => fake.close());

async function boot() {
  const dataDir = mkdtempSync(join(tmpdir(), "super-media-cine-"));
  const app = createApp({ dataDir, skillsDir: join(import.meta.dirname, "../../../skills"), pollMs: 10, stock: { freesound: root, jamendo: root } });
  await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  const base = `http://localhost:${(app.server.address() as AddressInfo).port}`;
  const api = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(base + path, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, data: (await res.json()) as any };
  };
  const upload = async (bytes: Uint8Array) => (await (await fetch(`${base}/api/uploads`, { method: "POST", body: bytes })).json()) as any;
  const state = async () => (await api("GET", "/api/state")).data;
  const done = async (id: string): Promise<Task> => {
    for (let i = 0; i < 400; i += 1) {
      const task = ((await state()).tasks as Task[]).find((t) => t.id === id && ["succeeded", "failed", "cancelled"].includes(t.status));
      if (task) return task;
      await new Promise((r) => setTimeout(r, 15));
    }
    throw new Error("任务一直没做完");
  };
  const close = () => {
    app.tasks.dispose();
    app.server.close();
    app.server.closeAllConnections();
    rmSync(dataDir, { recursive: true, force: true });
  };
  await api("POST", "/api/providers", { baseUrl: `${root}/v1`, apiKey: "k" });
  await api("PUT", "/api/settings", { rewritePrompts: false, singleLimit: null });
  const s = await state();
  const id = (name: string) => encodeURIComponent(s.models.find((m: any) => m.name === name).id);
  return { api, upload, state, done, close, dataDir, id, projectId: s.projects[0].id as string };
}

/** 用 ffmpeg 现做一段 2 秒的视频，左右声道是两个不同的音（stereo=false 时是单声道）。 */
function makeClip(stereo = true): Buffer {
  const dir = mkdtempSync(join(tmpdir(), "super-media-clip-"));
  const out = join(dir, "clip.mp4");
  const args = ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=160x90:rate=10", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=22050", "-f", "lavfi", "-i", "sine=frequency=660:sample_rate=22050"];
  const audio = stereo ? ["-filter_complex", "[1:a][2:a]amerge=inputs=2[a]", "-map", "0:v", "-map", "[a]", "-ac", "2"] : ["-map", "0:v", "-map", "1:a", "-ac", "1"];
  spawnSync("ffmpeg", [...args, ...audio, "-t", "2", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-y", out]);
  const bytes = readFileSync(out);
  rmSync(dir, { recursive: true, force: true });
  return bytes;
}

test("影视指导和定调素材存在项目上；不对的说清楚", async () => {
  const t = await boot();
  try {
    let r = await t.api("PATCH", `/api/projects/${t.projectId}`, { direction: { style: "纪实手持", palette: " 冰川冷蓝加暖金 ", camera: "" } });
    assert.deepEqual(r.data.direction, { style: "纪实手持", palette: "冰川冷蓝加暖金" });
    r = await t.api("PATCH", `/api/projects/${t.projectId}`, { direction: {} });
    assert.equal(r.data.direction, undefined, "全空就是去掉");
    assert.match((await t.api("PATCH", `/api/projects/${t.projectId}`, { direction: "纪实" })).data.error, /格式不对/);
    const image = await t.upload(solidPng(32, 32, [200, 100, 50]));
    r = await t.api("PATCH", `/api/projects/${t.projectId}`, { moodboard: [image.url, image.url] });
    assert.deepEqual(r.data.moodboard, [image.url], "重复的只留一张");
    const sound = await t.upload(toneWav(0.2));
    assert.match((await t.api("PATCH", `/api/projects/${t.projectId}`, { moodboard: [sound.url] })).data.error, /只能是图片/);
    assert.match((await t.api("PATCH", `/api/projects/${t.projectId}`, { moodboard: Array.from({ length: 9 }, (_, i) => `/media/x${i}.png`) })).data.error, /最多 8 张/);
    r = await t.api("PATCH", `/api/projects/${t.projectId}`, { moodboard: [] });
    assert.equal(r.data.moodboard, undefined);
  } finally {
    t.close();
  }
});

test("视频：特效和运镜写进提示词；影视指导没改写时接在后面，没单独给就用项目的；种子跟随、随机、固定", async () => {
  const t = await boot();
  try {
    const custom = { create: { path: "/make-video", body: { model: "{model}", prompt: "{prompt}", seed: "{seed}" } }, result: "url" };
    assert.equal((await t.api("PATCH", `/api/models/${t.id("video-x")}`, { category: "video", modes: ["text-to-video"], protocol: "custom", custom, price: 0.1 })).status, 200);
    await t.api("PATCH", `/api/projects/${t.projectId}`, { direction: { style: "纪实手持", camera: "35mm" }, defaults: { seed: 42 } });
    const go = async (extra: Record<string, unknown>) => {
      calls.length = 0;
      const made = await t.api("POST", "/api/generate/video", { projectId: t.projectId, prompt: "阿岳在山脊回头招手", mode: "text", seconds: 5, ratio: "16:9", ...extra });
      assert.equal(made.status, 200, made.data.error);
      const task = await t.done(made.data.id);
      assert.equal(task.status, "succeeded", task.error?.message);
      return { task, sent: calls.find((c) => c.path === "/v1/make-video")!.json };
    };
    // 不给指导、不给种子：用项目的。
    let { task, sent } = await go({ camera: "push", effect: "bullet-time" });
    assert.equal(sent.prompt, "阿岳在山脊回头招手\n\n影视指导：风格：纪实手持；相机：35mm\n\nCamera: slow push-in toward the subject.\nEffect: bullet-time effect: time freezes mid-action while the camera orbits around the frozen subject.");
    assert.equal(sent.seed, 42);
    assert.deepEqual(task.request.direction, { style: "纪实手持", camera: "35mm" });
    assert.equal(task.request.video?.effect, "bullet-time");
    // 这一镜单独给的指导盖过项目的；这次随机：不带种子。
    ({ sent } = await go({ direction: { palette: "霓虹夜色" }, seed: "random", effect: "not-a-thing" }));
    assert.equal(sent.prompt, "阿岳在山脊回头招手\n\n影视指导：配色：霓虹夜色");
    assert.equal(sent.seed, undefined);
    // 固定一个数。
    ({ sent } = await go({ seed: 7 }));
    assert.equal(sent.seed, 7);
    assert.match((await t.api("POST", "/api/generate/video", { projectId: t.projectId, prompt: "x", mode: "text", seed: -1 })).data.error, /0 到 2147483647/);
  } finally {
    t.close();
  }
});

test("台词里的停顿和语气：模型不认就换成省略号、去掉语气并记下；勾上“认语气标记”就照标记发", async () => {
  const t = await boot();
  try {
    const say = async () => {
      calls.length = 0;
      const made = await t.api("POST", "/api/generate/speech", { projectId: t.projectId, prompt: "零下十二度，[停 0.5 秒]也要喝口热的。[笑声]", voice: "alloy", speed: 1 });
      assert.equal(made.status, 200, made.data.error);
      const task = await t.done(made.data.id);
      assert.equal(task.status, "succeeded", task.error?.message);
      return { task, sent: calls.find((c) => c.path === "/v1/audio/speech")!.json };
    };
    let { task, sent } = await say();
    assert.equal(sent.input, "零下十二度，……也要喝口热的。");
    assert.ok(task.notes?.some((n) => /笑声念不出来/.test(n)), JSON.stringify(task.notes));
    const tts = (await t.state()).models.find((m: any) => m.name === "tts-1");
    await t.api("PATCH", `/api/models/${t.id("tts-1")}`, { modes: [...tts.modes, "voice-tags"] });
    ({ task, sent } = await say());
    assert.equal(sent.input, '零下十二度，<break time="0.5s" />也要喝口热的。[laughs]');
    assert.equal(task.notes?.some((n) => /念不出来/.test(n)) ?? false, false);
    assert.equal(task.request.prompt, "零下十二度，[停 0.5 秒]也要喝口热的。[笑声]", "任务上记的还是原稿");
  } finally {
    t.close();
  }
});

test("按歌词生成：调用格式里没有 {lyrics} 就不发、说清楚；有就带上", async () => {
  const t = await boot();
  try {
    const without = { create: { path: "/make-music", body: { prompt: "{prompt}", duration: "{seconds}" } }, result: "url" };
    await t.api("PATCH", `/api/models/${t.id("music-x")}`, { category: "music", modes: ["music"], protocol: "custom", custom: without, price: 0.01 });
    let made = await t.api("POST", "/api/generate/music", { projectId: t.projectId, prompt: "温暖的民谣", seconds: 30, lyrics: "雪落在山脊上\n你说你等了一夜" });
    let task = await t.done(made.data.id);
    assert.equal(task.status, "failed");
    assert.match(task.error!.message, /没有 \{lyrics\}/);
    const withLyrics = { create: { path: "/make-music", body: { prompt: "{prompt}", lyrics: "{lyrics}" } }, result: "url" };
    await t.api("PATCH", `/api/models/${t.id("music-x")}`, { custom: withLyrics });
    calls.length = 0;
    made = await t.api("POST", "/api/generate/music", { projectId: t.projectId, prompt: "温暖的民谣", seconds: 30, lyrics: "  雪落在山脊上\n你说你等了一夜  " });
    task = await t.done(made.data.id);
    assert.equal(task.status, "succeeded", task.error?.message);
    assert.equal(calls.find((c) => c.path === "/v1/make-music")!.json.lyrics, "雪落在山脊上\n你说你等了一夜");
    // 不给歌词的照常。
    made = await t.api("POST", "/api/generate/music", { projectId: t.projectId, prompt: "钢琴", seconds: 15 });
    assert.equal((await t.done(made.data.id)).status, "succeeded");
  } finally {
    t.close();
  }
});

test("找现成的音乐和音效：Freesound 和 Jamendo 搜到、导入，记下每一条的许可", async () => {
  const t = await boot();
  try {
    assert.match((await t.api("POST", "/api/stock/search", { provider: "freesound", query: "wind" })).data.error, /还没填 Freesound 的密钥/);
    await t.api("PUT", "/api/stock/freesound/key", { key: "wrong" });
    assert.match((await t.api("POST", "/api/stock/search", { provider: "freesound", query: "wind" })).data.error, /Freesound 不认这个密钥（401）/);
    await t.api("PUT", "/api/stock/freesound/key", { key: "fs-key" });
    let found = await t.api("POST", "/api/stock/search", { provider: "freesound", query: "wind" });
    assert.equal(found.status, 200, found.data.error);
    assert.deepEqual([found.data[0].title, found.data[0].license, found.data[0].credit, found.data[0].file], ["Wind on ridge", "CC BY 4.0", true, undefined]);
    assert.match((await t.api("POST", "/api/stock/search", { provider: "freesound", query: " " })).data.error, /要找什么声音/);
    let imported = await t.api("POST", "/api/stock/import", { projectId: t.projectId, provider: "freesound", id: "77" });
    assert.equal(imported.status, 200, imported.data.error);
    assert.deepEqual([imported.data.kind, imported.data.title, imported.data.license, imported.data.credit, imported.data.width], ["audio", "Wind on ridge", "CC BY 4.0", true, null]);
    assert.ok(existsSync(join(t.dataDir, "media", imported.data.url.slice("/media/".length))));

    await t.api("PUT", "/api/stock/jamendo/key", { key: "client-id" });
    found = await t.api("POST", "/api/stock/search", { provider: "jamendo", query: "piano" });
    assert.equal(found.data[0].license, "CC BY-NC-SA 3.0");
    assert.equal(found.data[0].commercial, false);
    assert.match(calls.find((c) => c.path.startsWith("/v3.0/tracks/"))!.path, /client_id=client-id&format=json&limit=24&search=piano/);
    imported = await t.api("POST", "/api/stock/import", { projectId: t.projectId, provider: "jamendo", id: "887209" });
    assert.equal(imported.data.kind, "audio");
    const s = await t.state();
    assert.equal(s.footage.length, 2);
    assert.deepEqual(Object.keys(s.stock).sort(), ["freesound", "jamendo", "pexels", "pixabay"]);
  } finally {
    t.close();
  }
});

test("按画面配乐：取 4 帧给能看图的模型，回一段描述和时长，不直接生成", { skip: !hasFfmpeg && "没有 ffmpeg" }, async () => {
  const t = await boot();
  try {
    const clip = await t.upload(makeClip());
    assert.match((await t.api("POST", "/api/music/from-picture", { src: clip.url })).data.error, /能看图的对话模型/);
    const chat = (await t.state()).models.find((m: any) => m.name === "chat-eyes");
    await t.api("PATCH", `/api/models/${t.id("chat-eyes")}`, { modes: [...chat.modes, "vision"] });
    const r = await t.api("POST", "/api/music/from-picture", { src: clip.url, note: "不要鼓" });
    assert.equal(r.status, 200, r.data.error);
    assert.deepEqual([r.data.prompt, r.data.bpm, r.data.mood, r.data.seconds, r.data.frames], ["calm piano, 4 frames seen, 70 BPM", 70, "安静", 5, 4]);
    assert.equal(((await t.state()).tasks as Task[]).length, 0, "只写描述，不生成");
    const sound = await t.upload(toneWav(0.5));
    assert.match((await t.api("POST", "/api/music/from-picture", { src: sound.url })).data.error, /不是一段视频/);
  } finally {
    t.close();
  }
});

test("人声粗分和降噪：立体声分成两轨；单声道说清楚分不了", { skip: !hasFfmpeg && "没有 ffmpeg" }, async () => {
  const t = await boot();
  try {
    const stereo = await t.upload(makeClip(true));
    const r = await t.api("POST", "/api/audio-tools/separate", { src: stereo.url });
    assert.equal(r.status, 200, r.data.error);
    for (const url of [r.data.vocals, r.data.backing]) {
      assert.match(url, /^\/media\/sep-(vocals|backing)-[0-9a-f-]+\.wav$/);
      const bytes = readFileSync(join(t.dataDir, "media", url.slice("/media/".length)));
      assert.equal(bytes.subarray(0, 4).toString(), "RIFF");
      assert.equal(bytes.readUInt16LE(22), 1, "单声道");
    }
    const mono = await t.upload(makeClip(false));
    assert.match((await t.api("POST", "/api/audio-tools/separate", { src: mono.url })).data.error, /单声道/);
    const den = await t.api("POST", "/api/audio-tools/denoise", { src: mono.url });
    assert.equal(den.status, 200, den.data.error);
    assert.match(den.data.url, /^\/media\/den-.+\.wav$/);
    assert.ok(den.data.seconds > 1.5);
  } finally {
    t.close();
  }
});
