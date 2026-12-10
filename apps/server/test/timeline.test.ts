import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { AddressInfo } from "node:net";
import type { ChatSession, Script, Timeline } from "@super-media/core";
import { createApp } from "../src/app";
import { solidPng } from "../src/png";
import { stubMp4, toneWav } from "../src/sample";
import type { ExportRecord } from "../src/timeline";

const hasFfmpeg = (() => {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    execFileSync("ffprobe", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

/** 假接口：出图，和一个会改时间线的对话模型。 */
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
    if (req.url === "/v1/models") return send({ data: [{ id: "chat-tools" }, { id: "image-pro" }] });
    if (req.url === "/v1/images/generations") return send({ data: [{ b64_json: Buffer.from(solidPng(640, 360, [90, 120, 160])).toString("base64") }] });
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (body.tools?.some((t: any) => t.function.name === "ping")) return send({ choices: [{ message: { content: null, tool_calls: [{ id: "p", function: { name: "ping", arguments: "{}" } }] } }] });
    if (body.tools?.some((t: any) => t.function.name === "timeline_apply")) {
      const system = String(body.messages[0].content);
      const clip = /- (clip-\w+) \| image/.exec(system)?.[1];
      const done = body.messages.slice(body.messages.findLastIndex((m: any) => m.role === "user")).some((m: any) => m.role === "tool" && !String(m.content).includes("没有成功"));
      if (body.messages.at(-1).role === "tool" && String(body.messages.at(-1).content).includes("没有成功")) return send({ choices: [{ message: { content: "那条轨锁住了，我改不了。" } }] });
      if (done) return send({ choices: [{ message: { content: "剪好了。" } }] });
      return send({ choices: [{ message: { content: "我把第一个片段剪短到 1 秒，后面的往前合拢不动。", tool_calls: [{ id: "c1", type: "function", function: { name: "timeline_apply", arguments: JSON.stringify({ summary: "把开头剪短", ops: [{ type: "trim_clip", id: clip, edge: "end", to: 1 }] }) } }] } }] });
    }
    send({ choices: [{ message: { content: "收到" } }] });
  });
  await new Promise<void>((resolve) => fake.listen(0, "127.0.0.1", resolve));
  fakeUrl = `http://127.0.0.1:${(fake.address() as AddressInfo).port}/v1`;
});
after(() => fake.close());

async function boot(bin?: { ffmpeg: string; ffprobe: string }) {
  const dataDir = mkdtempSync(join(tmpdir(), "super-media-timeline-"));
  const app = createApp({ dataDir, skillsDir: join(import.meta.dirname, "../../../skills"), bin });
  await app.ready;
  await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  const base = `http://localhost:${(app.server.address() as AddressInfo).port}`;
  const api = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(base + path, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, data: (await res.json()) as any };
  };
  const upload = async (bytes: Uint8Array) => (await (await fetch(`${base}/api/uploads`, { method: "POST", body: bytes })).json()) as any;
  const state = async () => (await api("GET", "/api/state")).data;
  const until = async <T>(read: () => Promise<T | undefined | false>, tries = 600): Promise<T> => {
    for (let i = 0; i < tries; i += 1) {
      const value = await read();
      if (value) return value;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error("一直没等到预期的状态");
  };
  const close = () => {
    app.tasks.dispose();
    app.server.close();
    app.server.closeAllConnections();
    rmSync(dataDir, { recursive: true, force: true });
  };
  const projectId = (await state()).projects[0].id as string;
  const timeline = (await api("POST", "/api/timelines", { projectId, title: "" })).data as Timeline;
  const ops = (list: unknown[]) => api("POST", `/api/timelines/${timeline.id}/ops`, { ops: list });
  const get = async () => ((await state()).timelines as Timeline[]).find((t) => t.id === timeline.id)!;
  return { api, upload, state, until, close, projectId, timeline, ops, get, dataDir };
}

test("没装 ffmpeg：照常能剪，导出时说清楚缺什么", async () => {
  const t = await boot({ ffmpeg: "ffmpeg-这个命令不存在", ffprobe: "ffprobe-这个命令不存在" });
  try {
    assert.deepEqual((await t.state()).ffmpeg, { available: false });
    assert.equal(t.timeline.title, "时间线 1");
    assert.deepEqual(t.timeline.tracks.map((x) => [x.id, x.kind]), [["v1", "video"], ["a1", "audio"], ["a2", "audio"]]);

    const video = await t.upload(stubMp4(6));
    const added = await t.api("POST", `/api/timelines/${t.timeline.id}/media`, { src: video.url });
    assert.equal(added.status, 200);
    assert.deepEqual([added.data.clips[0].kind, added.data.clips[0].duration, added.data.clips[0].trackId], ["video", 6, "v1"], "MP4 的时长从文件头里读");
    const wav = await t.upload(toneWav(1));
    assert.match((await t.api("POST", `/api/timelines/${t.timeline.id}/media`, { src: wav.url })).data.error, /读不出这个文件有多长。装上 ffmpeg/);
    const image = await t.upload(solidPng(640, 360, [1, 2, 3]));
    assert.equal((await t.api("POST", `/api/timelines/${t.timeline.id}/media`, { src: image.url })).data.clips[1].start, 6, "图片接在后面，默认 4 秒");

    const exported = await t.api("POST", `/api/timelines/${t.timeline.id}/export`, { short: 480 });
    assert.equal(exported.status, 400);
    assert.match(exported.data.error, /没有找到 ffmpeg，导不出视频/);
  } finally {
    t.close();
  }
});

test("改动、撤销、版本", async () => {
  const t = await boot({ ffmpeg: "没有", ffprobe: "没有" });
  try {
    const video = await t.upload(stubMp4(10));
    await t.api("POST", `/api/timelines/${t.timeline.id}/media`, { src: video.url, name: "阿岳回头" });
    const clip = (await t.get()).clips[0]!.id;
    assert.match((await t.ops([{ type: "add_clip", kind: "video", src: "/media/不存在.mp4", sourceDuration: 3 }])).data.error, /找不到/);
    await t.ops([{ type: "trim_clip", id: clip, edge: "end", to: 6 }]);
    const saved = await t.api("POST", `/api/timelines/${t.timeline.id}/versions`, { name: "粗剪" });
    assert.deepEqual(saved.data.versions.map((v: any) => [v.name, v.kind]), [["粗剪", "manual"]]);

    await t.ops([{ type: "split_clip", id: clip, at: 2 }, { type: "update_track", id: "v1", locked: true }]);
    assert.match((await t.ops([{ type: "delete_clips", ids: [clip] }])).data.error, /锁住了/);
    assert.equal((await t.get()).clips.length, 2);
    assert.deepEqual((await t.state()).timelineUndo, [t.timeline.id]);
    assert.equal((await t.api("POST", `/api/timelines/${t.timeline.id}/undo`)).data.clips.length, 1);

    await t.ops([{ type: "delete_clips", ids: [clip] }]);
    const restored = await t.api("POST", `/api/timelines/${t.timeline.id}/versions/${saved.data.versions[0].id}/restore`);
    assert.deepEqual(restored.data.clips.map((c: any) => [c.id, c.duration]), [[clip, 6]]);
    assert.deepEqual(restored.data.versions.map((v: any) => [v.name, v.kind]), [["恢复到“粗剪”之前", "auto"], ["粗剪", "manual"]], "恢复前先把当时的样子存了一版");
  } finally {
    t.close();
  }
});

test("修剪工具、入出点和标记：走接口、存得住、撤得回", async () => {
  const t = await boot({ ffmpeg: "没有", ffprobe: "没有" });
  try {
    const video = await t.upload(stubMp4(10));
    const path = `/api/timelines/${t.timeline.id}`;
    await t.ops([1, 2, 3].map((n) => ({ type: "add_clip", kind: "video", id: `c${n}`, src: video.url, sourceDuration: 10, offset: 3, duration: 4, name: `镜头 ${n}` })));
    const row = async () => (await t.get()).clips.sort((a, b) => a.start - b.start).map((c) => [c.id, c.start, c.duration]);

    await t.ops([{ type: "trim_clip", id: "c1", edge: "end", to: 3, ripple: true }, { type: "roll_edit", id: "c2", to: 8 }]);
    assert.deepEqual(await row(), [["c1", 0, 3], ["c2", 3, 5], ["c3", 8, 3]]);
    await t.ops([{ type: "slide_clip", id: "c2", start: 2 }]);
    assert.deepEqual(await row(), [["c1", 0, 2], ["c2", 2, 5], ["c3", 7, 4]]);
    assert.match((await t.ops([{ type: "slide_clip", id: "c1", start: 1 }])).data.error, /前后都紧挨着/);

    await t.ops([{ type: "set_range", in: 1, out: 3 }, { type: "add_marker", t: 9, label: "高潮" }]);
    let now = await t.get();
    assert.deepEqual([now.range, now.markers!.map((m) => [m.label, m.t])], [{ in: 1, out: 3 }, [["高潮", 9]]]);
    await t.ops([{ type: "remove_range", ripple: true }]);
    now = await t.get();
    assert.deepEqual([now.range, now.markers!.map((m) => m.t)], [null, [7]], "抽掉以后入出点清掉，后面的标记跟着往前");
    assert.deepEqual(await row(), [["c1", 0, 1], ["c2", 1, 4], ["c3", 5, 4]]);

    const undone = (await t.api("POST", `${path}/undo`)).data as Timeline;
    assert.deepEqual([undone.range, undone.markers!.map((m) => m.t), undone.clips.length], [{ in: 1, out: 3 }, [9], 3]);
  } finally {
    t.close();
  }
});

test("导出：真的用 ffmpeg 出一个文件，再用 ffprobe 核对长度、尺寸和声音", { skip: !hasFfmpeg && "这台机器没有 ffmpeg" }, async () => {
  const t = await boot();
  try {
    assert.equal((await t.state()).ffmpeg.available, true);
    const work = mkdtempSync(join(tmpdir(), "sm-src-"));
    const make = (name: string, args: string[]) => {
      execFileSync("ffmpeg", ["-loglevel", "error", "-y", ...args, join(work, name)]);
      return readFileSync(join(work, name));
    };
    const withSound = await t.upload(make("a.mp4", ["-f", "lavfi", "-i", "testsrc2=size=320x180:rate=24:duration=3", "-f", "lavfi", "-i", "sine=frequency=440:duration=3", "-pix_fmt", "yuv420p", "-shortest"]));
    const silent = await t.upload(make("b.mp4", ["-f", "lavfi", "-i", "smptebars=size=320x180:rate=24:duration=3", "-pix_fmt", "yuv420p"]));
    const music = await t.upload(make("m.wav", ["-f", "lavfi", "-i", "sine=frequency=262:duration=8"]));
    const title = await t.upload(solidPng(640, 360, [255, 255, 255]));
    rmSync(work, { recursive: true, force: true });
    assert.equal(music.seconds, 8, "WAV 的时长靠 ffprobe 读出来了");

    const media = (body: Record<string, unknown>) => t.api("POST", `/api/timelines/${t.timeline.id}/media`, body);
    assert.equal((await media({ src: withSound.url, name: "有声" })).data.clips[0].hasAudio, true);
    const second = await media({ src: silent.url, name: "彩条" });
    assert.equal(second.data.clips[1].hasAudio, false, "没有声音的视频不会去取它的声音");
    await media({ src: music.url, trackId: "a2", name: "配乐" });
    const [a, b] = second.data.clips as Array<{ id: string }>;
    const edited = await t.ops([
      { type: "trim_clip", id: b!.id, edge: "start", to: 3.5 },
      { type: "move_clip", id: b!.id, start: 3 },
      { type: "update_clip", id: b!.id, transition: { type: "dissolve", duration: 0.5 } },
      { type: "set_key", id: a!.id, prop: "scale", t: 0, v: 1 },
      { type: "set_key", id: a!.id, prop: "scale", t: 3, v: 1.3 },
      { type: "set_key", id: a!.id, prop: "opacity", t: 0, v: 0 },
      { type: "set_key", id: a!.id, prop: "opacity", t: 0.5, v: 1 },
      { type: "add_track", kind: "video", id: "v2", name: "字幕" },
      { type: "add_clip", kind: "image", src: title.url, trackId: "v2", start: 1, duration: 2, name: "圆形蒙版", mask: { shape: "ellipse", size: 0.5, feather: 0.1 } },
      { type: "update_clip", id: (await t.get()).clips.find((c) => c.kind === "audio")!.id, volume: 0.4, fadeOut: 1 },
    ]);
    assert.equal(edited.status, 200, JSON.stringify(edited.data));

    const started = await t.api("POST", `/api/timelines/${t.timeline.id}/export`, { short: 480 });
    assert.equal(started.status, 200);
    assert.deepEqual([started.data.status, started.data.width, started.data.height], ["running", 854, 480]);
    const done = await t.until(async () => ((await t.state()).exports as ExportRecord[]).find((e) => e.id === started.data.id && e.status !== "running"));
    assert.equal(done.status, "succeeded", JSON.stringify(done.error));
    assert.equal(done.progress, 100);
    assert.deepEqual(done.check!.problems, []);
    assert.equal(done.check!.seconds, 8, "时间线最长的是 8 秒的配乐");
    assert.deepEqual([done.check!.width, done.check!.height, done.check!.hasAudio], [854, 480, true]);
    assert.deepEqual(done.notes, []);
    const probe = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_name,codec_type", "-of", "json", join(t.dataDir, "media", done.url!.slice(7))]).toString());
    assert.deepEqual(probe.streams.map((s: any) => [s.codec_type, s.codec_name]), [["video", "h264"], ["audio", "aac"]]);

    assert.equal((await t.api("DELETE", `/api/exports/${done.id}`)).status, 200);
    assert.equal((await t.state()).exports.length, 0);
  } finally {
    t.close();
  }
});

test("导出：变速曲线、调整层、绿幕抠像、会动的蒙版，ffmpeg 都认，长度对得上", { skip: !hasFfmpeg && "这台机器没有 ffmpeg" }, async () => {
  const t = await boot();
  try {
    const work = mkdtempSync(join(tmpdir(), "sm-src-"));
    const make = (name: string, args: string[]) => {
      execFileSync("ffmpeg", ["-loglevel", "error", "-y", ...args, join(work, name)]);
      return readFileSync(join(work, name));
    };
    const base = await t.upload(make("a.mp4", ["-f", "lavfi", "-i", "testsrc2=size=320x180:rate=24:duration=4", "-f", "lavfi", "-i", "sine=frequency=440:duration=4", "-pix_fmt", "yuv420p", "-shortest"]));
    // 一块纯绿上面放一个红方块：抠掉绿以后只剩方块。
    const green = await t.upload(make("g.mp4", ["-f", "lavfi", "-i", "color=c=0x00ff00:size=320x180:rate=24:duration=3,drawbox=x=120:y=50:w=80:h=80:color=red:t=fill", "-pix_fmt", "yuv420p"]));
    rmSync(work, { recursive: true, force: true });
    const media = (body: Record<string, unknown>) => t.api("POST", `/api/timelines/${t.timeline.id}/media`, body);
    const a = (await media({ src: base.url, name: "底" })).data.clips[0].id as string;
    const edited = await t.ops([
      { type: "set_speed", id: a, speed: 1, to: 2 },
      { type: "add_track", kind: "video", id: "v2", name: "绿幕" },
      { type: "add_clip", kind: "video", id: "g", src: green.url, sourceDuration: 3, trackId: "v2", start: 0, duration: 2.5, chroma: { color: "#00ff00", similarity: 0.25, blend: 0.05 }, mask: { shape: "ellipse", size: 1, feather: 0.05 } },
      { type: "set_key", id: "g", prop: "mask", t: 0, v: 1 },
      { type: "set_key", id: "g", prop: "mask", t: 2, v: 0.4 },
      { type: "add_track", kind: "video", id: "v3", name: "调整" },
      { type: "add_clip", kind: "adjust", trackId: "v3", start: 0.5, duration: 1.5, color: { saturation: -1 } },
    ]);
    assert.equal(edited.status, 200, JSON.stringify(edited.data));
    const length = (await t.get()).clips.find((c) => c.id === a)!.duration;
    assert.ok(Math.abs(length - 4 * Math.log(2)) < 0.01, "4 秒素材，1→2 倍速，约 2.77 秒");

    const started = await t.api("POST", `/api/timelines/${t.timeline.id}/export`, { short: 480 });
    assert.equal(started.status, 200, JSON.stringify(started.data));
    const done = await t.until(async () => ((await t.state()).exports as ExportRecord[]).find((e) => e.id === started.data.id && e.status !== "running"));
    assert.equal(done.status, "succeeded", JSON.stringify(done.error));
    assert.deepEqual(done.check!.problems, []);
    assert.ok(Math.abs(done.check!.seconds - length) < 0.15, `成片 ${done.check!.seconds} 秒，时间线 ${length} 秒`);

    // 看两帧：0.2 秒时调整层还没开始，左上角是彩色的（绿幕抠掉了，露出下面的测试图）；1 秒时调整层把颜色全去掉了。
    const pixel = (at: number) => {
      const raw = execFileSync("ffmpeg", ["-loglevel", "error", "-ss", String(at), "-i", join(t.dataDir, "media", done.url!.slice(7)), "-frames:v", "1", "-vf", "crop=8:8:20:20,scale=1:1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
      return [raw[0]!, raw[1]!, raw[2]!];
    };
    // 蒙版里面、红方块左边的绿幕：蒙版是在小图上算再乘上去的，抠像抠出来的透明不能被它冲掉。
    // 抠掉了就看得到下面测试图的颜色；透明被冲掉的话，看到的是去溢色以后发黑的绿幕。
    const inside = (() => {
      const raw = execFileSync("ffmpeg", ["-loglevel", "error", "-ss", "0.2", "-i", join(t.dataDir, "media", done.url!.slice(7)), "-frames:v", "1", "-vf", "crop=8:6:302:236,scale=1:1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
      return [raw[0]!, raw[1]!, raw[2]!];
    })();
    assert.ok(Math.max(...inside) > 120, `蒙版里的绿幕也该抠掉，露出下面的画面：${inside}`);
    const early = pixel(0.2);
    const late = pixel(1);
    assert.ok(!(early[1]! > 200 && early[0]! < 80 && early[2]! < 80), `0.2 秒左上角不该还是绿幕的绿：${early}`);
    assert.ok(Math.max(...late) - Math.min(...late) < 12, `1 秒时调整层应该把颜色去掉：${late}`);
  } finally {
    t.close();
  }
});

test("导出：分区明暗（片段和调整层）、均衡、限幅、编组、音量线，ffmpeg 都认；音量线真的把后半段压低了", { skip: !hasFfmpeg && "这台机器没有 ffmpeg" }, async () => {
  const t = await boot();
  try {
    const work = mkdtempSync(join(tmpdir(), "sm-src-"));
    const make = (name: string, args: string[]) => {
      execFileSync("ffmpeg", ["-loglevel", "error", "-y", ...args, join(work, name)]);
      return readFileSync(join(work, name));
    };
    const picture = await t.upload(make("a.mp4", ["-f", "lavfi", "-i", "testsrc2=size=320x180:rate=24:duration=4", "-pix_fmt", "yuv420p"]));
    const voice = await t.upload(make("v.wav", ["-f", "lavfi", "-i", "sine=frequency=440:duration=4"]));
    const hit = await t.upload(make("h.wav", ["-f", "lavfi", "-i", "sine=frequency=880:duration=4"]));
    rmSync(work, { recursive: true, force: true });
    const edited = await t.ops([
      { type: "add_clip", kind: "video", id: "pic", src: picture.url, sourceDuration: 4, duration: 4, color: { shadows: 0.6, mids: -0.2 } },
      { type: "add_track", kind: "video", id: "v2", name: "调整" },
      { type: "add_clip", kind: "adjust", trackId: "v2", start: 1, duration: 2, color: { highs: -0.8 } },
      { type: "add_clip", kind: "audio", id: "voice", src: voice.url, sourceDuration: 4, duration: 4, trackId: "a1" },
      { type: "add_clip", kind: "audio", id: "hit", src: hit.url, sourceDuration: 4, duration: 4, trackId: "a2" },
      { type: "add_bus", id: "all", name: "全部", fx: { compress: true, limit: true, eq: { low: -6, mid: 3, high: 2 } } },
      { type: "update_track", id: "a1", bus: "all", fx: { eq: { low: 2, mid: 0, high: -2 }, limit: true } },
      { type: "update_track", id: "a2", bus: "all" },
      { type: "set_key", id: "voice", prop: "volume", t: 1.5, v: 1 },
      { type: "set_key", id: "voice", prop: "volume", t: 2, v: 0 },
      { type: "set_key", id: "hit", prop: "volume", t: 1.5, v: 1 },
      { type: "set_key", id: "hit", prop: "volume", t: 2, v: 0 },
    ]);
    assert.equal(edited.status, 200, JSON.stringify(edited.data));
    const started = await t.api("POST", `/api/timelines/${t.timeline.id}/export`, { short: 480 });
    const done = await t.until(async () => ((await t.state()).exports as ExportRecord[]).find((e) => e.id === started.data.id && e.status !== "running"));
    assert.equal(done.status, "succeeded", JSON.stringify(done.error));
    assert.deepEqual(done.check!.problems, []);
    // 两条音量线都在 2 秒处降到 0：成片前 1 秒有声音，后 1.5 秒基本没声音。
    const level = (from: number, length: number) => {
      const out = spawnSync("ffmpeg", ["-hide_banner", "-ss", String(from), "-t", String(length), "-i", join(t.dataDir, "media", done.url!.slice(7)), "-af", "volumedetect", "-vn", "-f", "null", "-"]).stderr.toString();
      return Number(/mean_volume: (-?[\d.]+|-inf)/.exec(out)?.[1]?.replace("-inf", "-91") ?? "0");
    };
    const [early, late] = [level(0, 1), level(2.4, 1.4)];
    assert.ok(early > -40 && late < early - 30, `前 1 秒 ${early} dB，后面 ${late} dB`);
  } finally {
    t.close();
  }
});

test("节拍、轻量副本、嵌套：都真的跑一遍 ffmpeg", { skip: !hasFfmpeg && "这台机器没有 ffmpeg" }, async () => {
  const t = await boot();
  try {
    const path = `/api/timelines/${t.timeline.id}`;
    // 一段每分钟 100 拍的滴答声：每 0.6 秒一下，共 12 秒。
    const rate = 8000;
    const pcm = Buffer.alloc(rate * 12 * 2);
    for (let beat = 0.3; beat < 12; beat += 0.6) for (let i = 0; i < 300; i += 1) pcm.writeInt16LE(Math.round(Math.sin(i / 2.5) * (1 - i / 300) * 28000), (Math.round(beat * rate) + i) * 2);
    const header = Buffer.alloc(44);
    header.write("RIFF", 0, "latin1");
    header.writeUInt32LE(36 + pcm.length, 4);
    header.write("WAVEfmt ", 8, "latin1");
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(1, 22);
    header.writeUInt32LE(rate, 24);
    header.writeUInt32LE(rate * 2, 28);
    header.writeUInt16LE(2, 32);
    header.writeUInt16LE(16, 34);
    header.write("data", 36, "latin1");
    header.writeUInt32LE(pcm.length, 40);
    const clicks = await t.upload(Buffer.concat([header, pcm]));
    const work = mkdtempSync(join(tmpdir(), "sm-src-"));
    execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=24:duration=3", "-f", "lavfi", "-i", "sine=frequency=440:duration=3", "-pix_fmt", "yuv420p", "-shortest", join(work, "a.mp4")]);
    const video = await t.upload(readFileSync(join(work, "a.mp4")));
    rmSync(work, { recursive: true, force: true });

    await t.ops([{ type: "add_clip", kind: "audio", id: "music", src: clicks.url, sourceDuration: 12, duration: 12, trackId: "a2" }, { type: "add_clip", kind: "video", id: "pic", src: video.url, sourceDuration: 3, duration: 3, hasAudio: true }]);
    const found = (await t.api("POST", `${path}/beats`, { clipId: "music" })).data as Timeline;
    assert.ok(Math.abs(found.beats!.bpm - 100) < 1.5, `找到的是每分钟 ${found.beats?.bpm} 拍`);
    assert.match((await t.api("POST", `${path}/beats`, { clipId: "pic" })).data.error ?? "", /没找到明显的节拍/, "一个不变的正弦音没有节拍");

    // 轻量副本：后台做，做好以后比原片小，高度是 360。
    const queued = await t.api("POST", `${path}/proxies`);
    assert.deepEqual(queued.data.proxies.map((p: any) => [p.src, p.status]), [[video.url, "running"]]);
    const proxy = await t.until(async () => ((await t.state()).proxies as Array<{ src: string; status: string; url?: string }>).find((p) => p.status !== "running"));
    assert.equal(proxy.status, "ready");
    const facts = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=height", "-of", "json", join(t.dataDir, "media", proxy.url!.slice(7))]).toString());
    assert.equal(facts.streams[0].height, 360);
    assert.equal((await t.api("POST", `${path}/proxies`)).data.proxies.length, 1, "做过的不重复做");

    // 嵌套：另开一条时间线，把这一条整个放进去。
    const outer = (await t.api("POST", "/api/timelines", { projectId: t.projectId, title: "外面那条" })).data as Timeline;
    assert.match((await t.api("POST", `/api/timelines/${outer.id}/nest`, { timelineId: outer.id })).data.error, /嵌套进它自己/);
    const nested = (await t.api("POST", `/api/timelines/${outer.id}/nest`, { timelineId: t.timeline.id })).data as Timeline;
    const clip = nested.clips[0]!;
    assert.deepEqual([clip.kind, clip.name, clip.duration, clip.nest!.timelineId], ["video", "嵌套：" + t.timeline.title, 12, t.timeline.id]);
    assert.equal(clip.nest!.revision, (await t.get()).revision);
    // 里面那条剪短以后更新：外面的片段换了文件，跟着变短。
    await t.ops([{ type: "trim_clip", id: "music", edge: "end", to: 5 }]);
    const refreshed = (await t.api("POST", `/api/timelines/${outer.id}/nest/${clip.id}/refresh`)).data as Timeline;
    assert.notEqual(refreshed.clips[0]!.src, clip.src);
    assert.deepEqual([refreshed.clips[0]!.duration, refreshed.clips[0]!.nest!.revision], [5, (await t.get()).revision]);
  } finally {
    t.close();
  }
});

test("蒙版跟踪、多点变速曲线、导出前自动更新嵌套：都真的跑一遍 ffmpeg", { skip: !hasFfmpeg && "这台机器没有 ffmpeg" }, async () => {
  const t = await boot();
  try {
    const path = `/api/timelines/${t.timeline.id}`;
    const work = mkdtempSync(join(tmpdir(), "sm-src-"));
    // 深灰底上一块带花纹的小方块，3 秒里从左往右走：中心从 (60, 90) 走到大约 (237, 90)。
    execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=c=0x202020:s=320x180:r=24:d=3", "-f", "lavfi", "-i", "testsrc2=s=40x40:r=24:d=3", "-filter_complex", "[0][1]overlay=x='40+t*60':y=70", "-pix_fmt", "yuv420p", join(work, "box.mp4")]);
    const box = await t.upload(readFileSync(join(work, "box.mp4")));
    rmSync(work, { recursive: true, force: true });
    await t.ops([{ type: "add_clip", kind: "video", id: "box", src: box.url, sourceDuration: 3, duration: 3, trackId: "v1", start: 0 }]);
    assert.match((await t.api("POST", `${path}/clips/box/track`, {})).data.error, /先给这个片段加一个蒙版/);
    await t.ops([{ type: "update_clip", id: "box", mask: { shape: "ellipse", size: 0.5, feather: 0.1, x: 60 / 320, y: 0.5 } }]);
    const tracked = (await t.api("POST", `${path}/clips/box/track`, { from: 0 })).data;
    assert.equal(tracked.lostAt, undefined, JSON.stringify(tracked).slice(0, 300));
    assert.ok(tracked.seconds > 2.6, `跟了 ${tracked.seconds} 秒`);
    const keys = tracked.timeline.clips[0].keys;
    const lastX = keys.maskX.at(-1);
    assert.ok(Math.abs(lastX.v - (40 + lastX.t * 60 + 20) / 320) < 0.03, `第 ${lastX.t} 秒蒙版中心在 ${lastX.v}`);
    assert.ok(keys.maskY.every((k: { v: number }) => Math.abs(k.v - 0.5) < 0.04), "上下没怎么动");
    // 从中间再跟一次：前面的关键帧留着，后面的换掉。
    const again = (await t.api("POST", `${path}/clips/box/track`, { from: 1.5 })).data;
    const xs = again.timeline.clips[0].keys.maskX as Array<{ t: number }>;
    assert.ok(xs.some((k) => k.t < 1.5) && xs.filter((k) => k.t < 1.5).length === keys.maskX.filter((k: { t: number }) => k.t < 1.5).length);

    // 多点变速曲线导出：ffmpeg 认这个表达式，成片长度对得上。
    await t.ops([{ type: "set_speed", id: "box", speed: 1, to: 1, mid: [{ at: 0.4, speed: 1 }, { at: 0.5, speed: 3 }, { at: 0.6, speed: 1 }] }]);
    const ramped = (await t.get()).clips[0]!;
    const exported = await t.api("POST", `${path}/export`, { short: 480 });
    const done = await t.until(async () => ((await t.state()).exports as ExportRecord[]).find((e) => e.id === exported.data.id && e.status !== "running"), 4000);
    assert.equal(done.status, "succeeded", JSON.stringify(done.error));
    assert.ok(Math.abs(done.check!.seconds - ramped.duration) < 0.15, `成片 ${done.check!.seconds} 秒，时间线 ${ramped.duration} 秒`);

    // 嵌套：外面那条导出前，里面那条改过了，先自动更新再导出。
    const outer = (await t.api("POST", "/api/timelines", { projectId: t.projectId, title: "外面" })).data as Timeline;
    const nested = (await t.api("POST", `/api/timelines/${outer.id}/nest`, { timelineId: t.timeline.id })).data as Timeline;
    await t.ops([{ type: "set_speed", id: "box", speed: 2 }]);
    const out = await t.api("POST", `/api/timelines/${outer.id}/export`, { short: 480 });
    // 要先把里面那条按 1080 渲染一遍，再导外面这条，给它多一点时间。
    const finished = await t.until(async () => ((await t.state()).exports as ExportRecord[]).find((e) => e.id === out.data.id && e.status !== "running"), 4000);
    assert.equal(finished.status, "succeeded", JSON.stringify(finished.error));
    assert.ok(finished.notes.includes("导出前先更新了 1 个嵌套片段（那边改过了）。"), JSON.stringify(finished.notes));
    const after = ((await t.state()).timelines as Timeline[]).find((x) => x.id === outer.id)!.clips[0]!;
    assert.notEqual(after.src, nested.clips[0]!.src);
    assert.equal(after.nest!.revision, (await t.get()).revision);
    assert.ok(Math.abs(finished.check!.seconds - 1.5) < 0.15, `里面那条 2 倍速后 1.5 秒，成片 ${finished.check!.seconds} 秒`);
  } finally {
    t.close();
  }
});

test("色轮和曲线：导出的颜色真的偏了（亮部往橙、红曲线抬中间；暗部往蓝）", { skip: !hasFfmpeg && "这台机器没有 ffmpeg" }, async () => {
  const t = await boot();
  try {
    const work = mkdtempSync(join(tmpdir(), "sm-src-"));
    const make = (name: string, color: string) => {
      execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", `color=c=${color}:size=320x180:rate=24:duration=1`, "-pix_fmt", "yuv420p", join(work, name)]);
      return readFileSync(join(work, name));
    };
    const gray = await t.upload(make("gray.mp4", "0x808080"));
    const dark = await t.upload(make("dark.mp4", "0x303030"));
    rmSync(work, { recursive: true, force: true });
    const edited = await t.ops([
      { type: "add_clip", kind: "video", id: "warm", src: gray.url, sourceDuration: 1, trackId: "v1", start: 0, color: { wheels: { highs: { hue: 30, amount: 1 } }, curves: { r: [{ x: 0, y: 0 }, { x: 0.5, y: 0.65 }, { x: 1, y: 1 }] } } },
      { type: "add_clip", kind: "video", id: "cold", src: dark.url, sourceDuration: 1, trackId: "v1", start: 1, color: { wheels: { shadows: { hue: 240, amount: 1 } } } },
    ]);
    assert.equal(edited.status, 200, JSON.stringify(edited.data));
    const started = await t.api("POST", `/api/timelines/${t.timeline.id}/export`, { short: 480 });
    const done = await t.until(async () => ((await t.state()).exports as ExportRecord[]).find((e) => e.id === started.data.id && e.status !== "running"), 4000);
    assert.equal(done.status, "succeeded", JSON.stringify(done.error));
    const pixel = (at: number) => {
      const raw = execFileSync("ffmpeg", ["-loglevel", "error", "-ss", String(at), "-i", join(t.dataDir, "media", done.url!.slice(7)), "-frames:v", "1", "-vf", "crop=16:16:400:230,scale=1:1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
      return [raw[0]!, raw[1]!, raw[2]!] as [number, number, number];
    };
    const [r1, g1, b1] = pixel(0.5);
    assert.ok(r1 > g1 + 30 && g1 > b1 + 10 && Math.abs(g1 - 128) < 12, `中灰往橙偏、红又抬了一点，应该红 > 绿 > 蓝，绿还在 128 附近：${[r1, g1, b1]}`);
    const [r2, g2, b2] = pixel(1.5);
    assert.ok(b2 > r2 + 25 && Math.abs(r2 - g2) < 8, `深灰的暗部往蓝偏：${[r2, g2, b2]}`);
  } finally {
    t.close();
  }
});

test("镜头表送去剪辑：按镜头顺序排上主轨，没出图的镜头跳过", async () => {
  const t = await boot({ ffmpeg: "没有", ffprobe: "没有" });
  try {
    await t.api("POST", "/api/providers", { baseUrl: fakeUrl, apiKey: "k" });
    await t.api("PUT", "/api/settings", { rewritePrompts: false });
    const script = (await t.api("POST", "/api/scripts", { projectId: t.projectId, title: "日出", text: "雪山日出。\n小满探头。" })).data as Script;
    await t.api("PATCH", `/api/scripts/${script.id}`, { ratio: "9:16" });
    const scene = (await t.api("POST", `/api/scripts/${script.id}/scenes`, { op: "whole" })).data.scenes[0].id;
    for (const description of ["雪山日出", "小满探头", "还没出图的镜头"]) {
      const s = (await t.api("POST", `/api/scripts/${script.id}/scenes/${scene}/shots`, { blank: true })).data as Script;
      await t.api("PATCH", `/api/scripts/${script.id}/shots/${s.shots.at(-1)!.id}`, { description, seconds: description === "小满探头" ? 3 : 5 });
    }
    const shots = ((await t.state()).scripts[0] as Script).shots;
    await t.api("POST", `/api/scripts/${script.id}/keyframes`, { shotIds: [shots[0]!.id, shots[1]!.id] });
    await t.until(async () => ((await t.state()).tasks as any[]).filter((x) => x.status === "succeeded").length === 2);

    const sent = await t.api("POST", `/api/scripts/${script.id}/timeline`);
    assert.equal(sent.status, 200);
    assert.equal(sent.data.skipped, 1);
    const made = sent.data.timeline as Timeline;
    assert.deepEqual([made.title, made.width, made.height], ["日出", 1080, 1920], "画幅跟着剧本");
    assert.deepEqual(made.clips.map((c) => [c.name, c.kind, c.start, c.duration]), [["01 雪山日出", "image", 0, 5], ["02 小满探头", "image", 5, 3]]);
  } finally {
    t.close();
  }
});

test("时间线助手：改动先给用户看；同意后执行，并且自动留了一个版本", async () => {
  const t = await boot({ ffmpeg: "没有", ffprobe: "没有" });
  try {
    await t.api("POST", "/api/providers", { baseUrl: fakeUrl, apiKey: "k" });
    const chatModel = (await t.state()).models.find((m: any) => m.name === "chat-tools").id;
    await t.api("POST", `/api/models/${encodeURIComponent(chatModel)}/verify`);
    const image = await t.upload(solidPng(640, 360, [1, 2, 3]));
    await t.api("POST", `/api/timelines/${t.timeline.id}/media`, { src: image.url, name: "片头" });
    const chat = (await t.api("POST", "/api/chats", { projectId: t.projectId, timelineId: t.timeline.id })).data as ChatSession;
    assert.equal(chat.timelineId, t.timeline.id);
    await t.api("POST", `/api/chats/${chat.id}/messages`, { text: "开头太长了，剪短一点" });
    const session = async () => ((await t.state()).chats as ChatSession[]).find((c) => c.id === chat.id)!;
    let s = await t.until(async () => {
      const now = await session();
      return !now.running && now.items.some((i) => i.role === "tool" && i.proposal) && now;
    });
    const item = s.items.find((i) => i.role === "tool" && i.proposal) as any;
    assert.deepEqual([item.proposal.target, item.proposal.status, item.proposal.lines], ["timeline", "pending", ["把“片头”的结尾剪到第 1 秒"]]);
    assert.equal((await t.get()).clips[0]!.duration, 4, "还没同意，时间线不变");

    await t.api("POST", `/api/chats/${chat.id}/proposals/${item.id}`, { accept: true });
    s = await t.until(async () => {
      const now = await session();
      return !now.running && now.items.at(-1)?.role === "assistant" && (now.items.at(-1) as any).text === "剪好了。" && now;
    });
    const after = await t.get();
    assert.equal(after.clips[0]!.duration, 1);
    assert.deepEqual(after.versions.map((v) => [v.name, v.kind]), [["助手改动之前", "auto"]]);

    // 锁住的轨道，助手也改不了：计划在提交时就被拒绝，原因交还给模型。
    await t.ops([{ type: "update_track", id: "v1", locked: true }]);
    await t.api("POST", `/api/chats/${chat.id}/messages`, { text: "再剪短一点" });
    s = await t.until(async () => {
      const now = await session();
      return !now.running && now.items.at(-1)?.role === "assistant" && now.items.filter((i) => i.role === "user").length === 2 && now;
    });
    const refused = s.items.findLast((i) => i.role === "tool") as any;
    assert.match(refused.result, /没有成功：“主轨”这条轨锁住了/);
    assert.equal(refused.proposal, undefined);
  } finally {
    t.close();
  }
});
