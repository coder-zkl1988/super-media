import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { AddressInfo } from "node:net";
import type { Timeline } from "@super-media/core";
import { createApp } from "../src/app";
import type { ExportRecord } from "../src/timeline";

/** 第 36 阶段：拉平到标准响度、调整层的蒙版跟踪、按颜色只调一部分的导出。都要真的 ffmpeg。 */
const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0 && spawnSync("ffprobe", ["-version"]).status === 0;

async function boot() {
  const dataDir = mkdtempSync(join(tmpdir(), "super-media-p36-"));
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
  for (let i = 0; i < 200 && !(await state()).ffmpeg.available; i += 1) await new Promise((r) => setTimeout(r, 20));
  const projectId = (await state()).projects[0].id as string;
  const timeline = (await api("POST", "/api/timelines", { projectId, title: "" })).data as Timeline;
  const ops = (list: unknown[]) => api("POST", `/api/timelines/${timeline.id}/ops`, { ops: list });
  const close = () => {
    app.tasks.dispose();
    app.server.close();
    app.server.closeAllConnections();
    rmSync(dataDir, { recursive: true, force: true });
  };
  return { api, upload, state, ops, close, timeline, dataDir };
}

/** 用 ffmpeg 现做一段：lavfi 的输入描述，输出成指定格式的字节。 */
const make = (input: string, seconds: number, format: string, extra: string[] = []) => new Uint8Array(execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", input, "-t", String(seconds), ...extra, "-f", format, "-"], { maxBuffer: 64 << 20 }));

test("把选中的片段拉平到标准响度：小声的放大、大声的压低，没声音的跳过", { skip: !hasFfmpeg && "没有 ffmpeg" }, async () => {
  const t = await boot();
  try {
    const quiet = await t.upload(make("sine=frequency=440:sample_rate=48000", 3, "wav", ["-af", "volume=-6dB"]));
    const loud = await t.upload(make("sine=frequency=440:sample_rate=48000", 3, "wav", ["-af", "volume=12dB"]));
    const silent = await t.upload(make("anullsrc=r=48000:cl=mono", 3, "wav"));
    const r = await t.ops([
      { type: "add_clip", id: "q", kind: "audio", src: quiet.url, trackId: "a1", start: 0, duration: 3, sourceDuration: 3 },
      { type: "add_clip", id: "l", kind: "audio", src: loud.url, trackId: "a1", start: 3, duration: 3, sourceDuration: 3 },
      { type: "add_clip", id: "s", kind: "audio", src: silent.url, trackId: "a1", start: 6, duration: 3, sourceDuration: 3 },
    ]);
    assert.equal(r.status, 200, r.data.error);
    const done = await t.api("POST", `/api/timelines/${t.timeline.id}/normalize`, { clipIds: ["q", "l", "s"], target: -16 });
    assert.equal(done.status, 200, done.data.error);
    const [q, l, s] = done.data.results;
    assert.ok(q.volume > 3 && l.volume < 0.7, JSON.stringify(done.data.results));
    // 两段原来差 18 分贝；乘上音量以后都落在 −16 LUFS 附近。
    for (const one of [q, l]) assert.ok(Math.abs(one.measured + 20 * Math.log10(one.volume) + 16) < 0.2, JSON.stringify(one));
    assert.deepEqual([s.measured, s.volume], [null, undefined]);
    const clips = done.data.timeline.clips;
    assert.equal(clips.find((c: { id: string }) => c.id === "s").volume, 1);
    assert.match((await t.api("POST", `/api/timelines/${t.timeline.id}/normalize`, { clipIds: [], target: -16 })).data.error, /先选几个有声音的片段/);
    assert.match((await t.api("POST", `/api/timelines/${t.timeline.id}/normalize`, { clipIds: ["q"], target: 0 })).data.error, /−30 到 −8/);
  } finally {
    t.close();
  }
});

test("调整层的蒙版跟着下面视频里动的东西走", { skip: !hasFfmpeg && "没有 ffmpeg" }, async () => {
  const t = await boot();
  try {
    // 黑底上一块有花纹的小方块从左往右走 2 秒（纯白的方块里面是平的，跟不住）。
    const video = await t.upload(make("color=c=black:s=320x180:r=24[bg];testsrc=s=40x40:r=24[sq];[bg][sq]overlay=x='20+t*120':y=70", 2, "mp4", ["-pix_fmt", "yuv420p", "-movflags", "frag_keyframe+empty_moov"]));
    const r = await t.ops([
      { type: "add_clip", id: "v", kind: "video", src: video.url, trackId: "v1", start: 0, duration: 2, sourceDuration: 2 },
      { type: "add_track", kind: "video", id: "v2", name: "调" },
      { type: "add_clip", id: "adj", kind: "adjust", trackId: "v2", start: 0, duration: 2, color: { exposure: 0.5, contrast: 0, saturation: 0, temperature: 0, tint: 0 }, mask: { shape: "ellipse", size: 0.3, feather: 0.05, x: 0.125, y: 0.5 } },
    ]);
    assert.equal(r.status, 200, r.data.error);
    const tracked = await t.api("POST", `/api/timelines/${t.timeline.id}/clips/adj/track`, { from: 0 });
    assert.equal(tracked.status, 200, tracked.data.error);
    assert.ok(!tracked.data.flat, JSON.stringify({ ...tracked.data, timeline: undefined }));
    const keys = tracked.data.timeline.clips.find((c: { id: string }) => c.id === "adj").keys.maskX as Array<{ t: number; v: number }>;
    assert.ok(keys.length >= 2, JSON.stringify(keys));
    assert.ok(keys.at(-1)!.v > keys[0]!.v + 0.3, `蒙版往右跟了 ${JSON.stringify(keys)}`);
    // 下面没有视频的调整层说清楚。
    await t.ops([{ type: "add_clip", id: "adj2", kind: "adjust", trackId: "v2", start: 2, duration: 2, color: { exposure: 0.5, contrast: 0, saturation: 0, temperature: 0, tint: 0 }, mask: { shape: "ellipse", size: 0.3, feather: 0.05 } }]);
    assert.match((await t.api("POST", `/api/timelines/${t.timeline.id}/clips/adj2/track`, { from: 0 })).data.error, /下面这一刻没有视频/);
  } finally {
    t.close();
  }
});

test("导出：调整层只调一种颜色，红的变灰、蓝的不动", { skip: !hasFfmpeg && "没有 ffmpeg" }, async () => {
  const t = await boot();
  try {
    const picture = await t.upload(make("color=c=0xdc1e1e:s=160x90,drawbox=x=80:y=0:w=80:h=90:color=0x1e3cdc:t=fill", 0.1, "image2", ["-frames:v", "1", "-c:v", "png"]));
    const r = await t.ops([
      { type: "add_clip", kind: "image", src: picture.url, trackId: "v1", start: 0, duration: 1 },
      { type: "add_track", kind: "video", id: "v2", name: "调" },
      { type: "add_clip", kind: "adjust", trackId: "v2", start: 0, duration: 1, color: { exposure: 0, contrast: 0, saturation: -1, temperature: 0, tint: 0, qualify: { color: "#dc1e1e", range: 0.3 } } },
    ]);
    assert.equal(r.status, 200, r.data.error);
    const started = await t.api("POST", `/api/timelines/${t.timeline.id}/export`, { short: 480 });
    let record: ExportRecord | undefined;
    for (let i = 0; i < 2400 && !(record && record.status !== "running"); i += 1) {
      record = ((await t.state()).exports as ExportRecord[]).find((e) => e.id === started.data.id);
      await new Promise((res) => setTimeout(res, 25));
    }
    assert.equal(record!.status, "succeeded", JSON.stringify(record!.error));
    const raw = execFileSync("ffmpeg", ["-v", "error", "-ss", "0.5", "-i", join(t.dataDir, "media", record!.url!.slice(7)), "-frames:v", "1", "-vf", "scale=16:9", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
    const px = (x: number) => [...raw.subarray((4 * 16 + x) * 3, (4 * 16 + x) * 3 + 3)];
    const [lr, lg, lb] = px(3);
    const [rr, , rb] = px(12);
    assert.ok(Math.abs(lr! - lg!) < 20 && Math.abs(lr! - lb!) < 20, `左边红的变灰了 ${px(3)}`);
    assert.ok(rb! > 150 && rr! < 80, `右边蓝的没动 ${px(12)}`);
  } finally {
    t.close();
  }
});
