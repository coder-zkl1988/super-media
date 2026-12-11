import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { AddressInfo } from "node:net";
import type { Reference, Timeline } from "@super-media/core";
import { createApp, type AppOptions } from "../src/app";
import type { ExportRecord } from "../src/timeline";

/** 第 37 阶段：网址做成产品介绍、参考片还原成时间线、动效存成动图。 */
const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0 && spawnSync("ffprobe", ["-version"]).status === 0;

async function boot(extra: Partial<AppOptions> = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), "super-media-p37-"));
  const app = createApp({ dataDir, skillsDir: join(import.meta.dirname, "../../../skills"), ...extra });
  await app.ready;
  await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  const base = `http://localhost:${(app.server.address() as AddressInfo).port}`;
  const api = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(base + path, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, data: (await res.json()) as any };
  };
  const upload = async (bytes: Uint8Array) => (await (await fetch(`${base}/api/uploads`, { method: "POST", body: bytes })).json()) as any;
  const state = async () => (await api("GET", "/api/state")).data;
  for (let i = 0; i < 200 && hasFfmpeg && !(await state()).ffmpeg.available; i += 1) await new Promise((r) => setTimeout(r, 20));
  const projectId = (await state()).projects[0].id as string;
  const close = () => {
    app.tasks.dispose();
    app.server.close();
    app.server.closeAllConnections();
    rmSync(dataDir, { recursive: true, force: true });
  };
  return { app, api, upload, state, close, dataDir, base, projectId };
}

test("贴网址做产品介绍：只取文字、跟跳转；本机和内网的地址默认不取", async () => {
  const site = createServer((req, res) => {
    if (req.url === "/old") return void res.writeHead(302, { location: "/product" }).end();
    if (req.url === "/file") return void res.writeHead(200, { "content-type": "image/png" }).end("png");
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`<html><head><title>山野帐篷</title><meta name="description" content="一分钟搭好的帐篷"><script>fetch("/steal")</script></head><body><h2>很轻</h2><h2>防风</h2><h2>两分钟收好</h2></body></html>`);
  });
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
  const open = await boot({ allowLocalPages: true });
  const closed = await boot();
  try {
    const r = await open.api("POST", "/api/motion/from-page", { url: `${url}/old` });
    assert.equal(r.status, 200, r.data.error);
    assert.deepEqual([r.data.info.title, r.data.info.description, r.data.info.points], ["山野帐篷", "一分钟搭好的帐篷", ["很轻", "防风", "两分钟收好"]]);
    assert.deepEqual(r.data.blocks.map((b: { block: string }) => b.block), ["title", "bullets", "end-card"]);
    assert.match((await open.api("POST", "/api/motion/from-page", { url: `${url}/file` })).data.error, /不是网页/);
    assert.match((await open.api("POST", "/api/motion/from-page", { url: "file:///etc/passwd" })).data.error, /http/);
    // 正常情况下（没有为测试打开），本机地址一律不取。
    const refused = await closed.api("POST", "/api/motion/from-page", { url: `${url}/product` });
    assert.equal(refused.status, 400);
    assert.match(refused.data.error, /本机或者内网/);
  } finally {
    open.close();
    closed.close();
    site.close();
  }
});

test("把参考片还原成能改的工程：按切点拆镜头、声音单独一条、每一刀一个标记，导出来和原片一样", { skip: !hasFfmpeg && "没有 ffmpeg" }, async () => {
  const t = await boot();
  try {
    // 红 1 秒、蓝 1.5 秒、绿 1 秒，带一段声音。
    const film = new Uint8Array(
      execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=red:s=320x180:r=24:d=1", "-f", "lavfi", "-i", "color=c=blue:s=320x180:r=24:d=1.5", "-f", "lavfi", "-i", "color=c=green:s=320x180:r=24:d=1", "-f", "lavfi", "-i", "sine=frequency=330:sample_rate=48000:duration=3.5", "-filter_complex", "[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]", "-map", "[v]", "-map", "3:a", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-movflags", "frag_keyframe+empty_moov", "-f", "mp4", "-"], { maxBuffer: 64 << 20 }),
    );
    const saved = await t.upload(film);
    const r = await t.api("POST", "/api/timelines/from-reference", { projectId: t.projectId, src: saved.url, name: "三色" });
    assert.equal(r.status, 200, r.data.error);
    assert.equal(r.data.shots, 3);
    assert.equal(r.data.measured, true);
    const timeline = r.data.timeline as Timeline;
    assert.equal(timeline.title, "三色 · 还原");
    assert.deepEqual([timeline.width, timeline.height], [1920, 1080]);
    const shots = timeline.clips.filter((c) => c.kind === "video").sort((a, b) => a.start - b.start);
    assert.deepEqual(shots.map((c) => [c.name, Math.round(c.start * 10) / 10, Math.round(c.offset * 10) / 10, c.hasAudio]), [["镜头 01", 0, 0, false], ["镜头 02", 1, 1, false], ["镜头 03", 2.5, 2.5, false]]);
    assert.equal(timeline.clips.filter((c) => c.kind === "audio").length, 1);
    assert.deepEqual(timeline.markers?.map((m) => [Math.round(m.t * 10) / 10, m.label]), [[1, "第 1 刀"], [2.5, "第 2 刀"]]);

    const started = await t.api("POST", `/api/timelines/${timeline.id}/export`, { short: 480 });
    assert.equal(started.status, 200, started.data.error);
    let record: ExportRecord | undefined;
    for (let i = 0; i < 2400 && !(record && record.status !== "running"); i += 1) {
      record = ((await t.state()).exports as ExportRecord[]).find((e) => e.id === started.data.id);
      await new Promise((res) => setTimeout(res, 25));
    }
    assert.equal(record!.status, "succeeded", JSON.stringify(record!.error));
    const file = join(t.dataDir, "media", record!.url!.slice(7));
    const pixel = (at: number) => [...execFileSync("ffmpeg", ["-v", "error", "-ss", String(at), "-i", file, "-frames:v", "1", "-vf", "scale=1:1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"])];
    const [r0, , b0] = pixel(0.5);
    const [r1, , b1] = pixel(1.8);
    const [, g2] = pixel(3);
    assert.ok(r0! > 180 && b0! < 60, `第一个镜头是红的 ${pixel(0.5)}`);
    assert.ok(b1! > 180 && r1! < 60, `第二个镜头是蓝的 ${pixel(1.8)}`);
    assert.ok(g2! > 90, `第三个镜头是绿的 ${pixel(3)}`);
    assert.match(execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type", "-of", "csv=p=0", file]).toString(), /audio/);

    // 拆过的参考片直接用它量好的切点，不再量。
    const ref: Reference = { id: "ref1", projectId: t.projectId, name: "拆过的", src: saved.url, status: "done", seconds: 3.5, width: 320, height: 180, cuts: [2], energy: [], stats: { shots: 2, average: 1.75, shortest: 1.5, longest: 2, opening: 2, ending: 1.5, loudestAt: null }, sawFrames: false, createdAt: new Date().toISOString() };
    t.app.store.data.references.push(ref);
    const again = await t.api("POST", "/api/timelines/from-reference", { referenceId: "ref1" });
    assert.equal(again.status, 200, again.data.error);
    assert.deepEqual([again.data.shots, again.data.measured, (again.data.timeline as Timeline).width], [2, false, 1920]);
    assert.match((await t.api("POST", "/api/timelines/from-reference", { referenceId: "nope" })).data.error, /找不到/);
    assert.match((await t.api("POST", "/api/timelines/from-reference", { projectId: t.projectId, src: (await t.upload(new Uint8Array(execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=duration=1", "-f", "wav", "-"])))).url })).data.error, /不是一个能读出长度的视频/);
  } finally {
    t.close();
  }
});

test("动效存成动图：透明的地方还是透明，帧率最多 15", { skip: !hasFfmpeg && "没有 ffmpeg" }, async () => {
  const t = await boot();
  try {
    const frames = execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=red@0.0:s=64x36:r=30,format=rgba,drawbox=x=8:y=8:w=20:h=20:color=yellow@1:t=fill", "-frames:v", "30", "-f", "image2pipe", "-c:v", "png", "-"], { maxBuffer: 64 << 20 });
    const res = await fetch(`${t.base}/api/motion/render?fps=30&format=gif`, { method: "POST", body: new Uint8Array(frames) });
    const data = (await res.json()) as { url?: string; seconds?: number; error?: string };
    assert.equal(res.status, 200, data.error);
    assert.match(data.url!, /^\/media\/motion-.+\.gif$/);
    const file = join(t.dataDir, "media", data.url!.slice(7));
    assert.ok(existsSync(file));
    const probe = execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-count_frames", "-show_entries", "stream=codec_name,nb_read_frames,width", "-of", "csv=p=0", file]).toString().trim();
    const [codec, width, count] = probe.split(",");
    assert.deepEqual([codec, width], ["gif", "64"]);
    assert.ok(Number(count) <= 16 && Number(count) >= 14, `一秒 30 帧送进去，动图里留 15 帧左右：${probe}`);
    const corner = [...execFileSync("ffmpeg", ["-v", "error", "-i", file, "-frames:v", "1", "-vf", "crop=4:4:56:28,scale=1:1", "-f", "rawvideo", "-pix_fmt", "rgba", "-"])];
    assert.ok(corner[3]! < 40, `角上透明 ${corner}`);

    // 透明 → 盖满（好几帧一样）→ 又透明：盖满的那几帧要一直是满的，最后要真的变回透明。
    const seq = execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=black@0.0:s=64x36:r=15:d=0.2,format=rgba", "-f", "lavfi", "-i", "color=c=0x171717:s=64x36:r=15:d=0.6,format=rgba", "-f", "lavfi", "-i", "color=c=black@0.0:s=64x36:r=15:d=0.4,format=rgba", "-filter_complex", "[0][1][2]concat=n=3:v=1:a=0", "-f", "image2pipe", "-c:v", "png", "-"], { maxBuffer: 64 << 20 });
    const made = (await (await fetch(`${t.base}/api/motion/render?fps=15&format=gif`, { method: "POST", body: new Uint8Array(seq) })).json()) as { url: string };
    const alphas = [...execFileSync("ffmpeg", ["-v", "error", "-i", join(t.dataDir, "media", made.url.slice(7)), "-fps_mode", "passthrough", "-vf", "scale=1:1", "-f", "rawvideo", "-pix_fmt", "rgba", "-"])].filter((_, i) => i % 4 === 3);
    assert.equal(alphas.length, 18, alphas.join(","));
    assert.deepEqual([alphas.slice(0, 3), alphas.slice(3, 12).every((a) => a > 240), alphas.slice(13).every((a) => a < 15)], [[0, 0, 0], true, true], alphas.join(","));
  } finally {
    t.close();
  }
});
