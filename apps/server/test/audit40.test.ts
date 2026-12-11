import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { AddressInfo } from "node:net";
import type { Timeline } from "@super-media/core";
import { createApp } from "../src/app";
import { solidPng } from "../src/png";

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0 && spawnSync("ffprobe", ["-version"]).status === 0;

async function boot() {
  const dataDir = mkdtempSync(join(tmpdir(), "super-media-audit-"));
  const app = createApp({ dataDir, skillsDir: join(import.meta.dirname, "../../../skills"), pollMs: 10 });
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
    app.localize.dispose();
    app.tasks.dispose();
    app.server.close();
    app.server.closeAllConnections();
    rmSync(dataDir, { recursive: true, force: true });
  };
  return { app, api, upload, state, close, projectId: (await state()).projects[0].id as string };
}

test("一直在改的时间线每 10 分钟自动留一版：留改之前的样子，不重复留，空的不留", async () => {
  const t = await boot();
  try {
    const timeline = (await t.api("POST", "/api/timelines", { projectId: t.projectId, title: "自动留版", ratio: "16:9" })).data as Timeline;
    const path = `/api/timelines/${timeline.id}`;
    const get = async () => ((await t.state()).timelines as Timeline[]).find((x) => x.id === timeline.id)!;
    const stored = () => t.app.store.data.timelines.find((x) => x.id === timeline.id)!;
    const png = await t.upload(solidPng(64, 36, [10, 20, 30]));
    const longAgo = () => new Date(Date.now() - 11 * 60_000).toISOString();

    // 建好超过 10 分钟，但还是空的：不留。
    stored().createdAt = longAgo();
    await t.api("POST", `${path}/ops`, { ops: [{ type: "add_clip", kind: "image", id: "a", src: png.url, start: 0, duration: 2 }] });
    assert.equal((await get()).versions.length, 0, "空时间线不留");
    // 刚改过、建好还不到 10 分钟：不留。
    stored().createdAt = new Date().toISOString();
    await t.api("POST", `${path}/ops`, { ops: [{ type: "move_clip", id: "a", start: 1 }] });
    assert.equal((await get()).versions.length, 0);
    // 离上次超过 10 分钟：改之前先留一版，留的是改之前的样子。
    stored().createdAt = longAgo();
    await t.api("POST", `${path}/ops`, { ops: [{ type: "move_clip", id: "a", start: 3 }] });
    let versions = (await get()).versions;
    assert.equal(versions.length, 1);
    assert.equal(versions[0]!.kind, "auto");
    assert.match(versions[0]!.name, /^\d{1,2}:\d{2} 自动存的$/);
    assert.equal(versions[0]!.clips[0]!.start, 1, "留的是改之前的样子");
    // 紧接着再改，不再留。
    await t.api("POST", `${path}/ops`, { ops: [{ type: "move_clip", id: "a", start: 4 }] });
    assert.equal((await get()).versions.length, 1);
    // 最近一版过了 10 分钟，但和现在一模一样：不留重复的。
    await t.api("POST", `${path}/versions`, { name: "手动" });
    stored().versions[0]!.at = longAgo();
    await t.api("POST", `${path}/ops`, { ops: [{ type: "move_clip", id: "a", start: 5 }] });
    versions = (await get()).versions;
    assert.deepEqual(versions.map((v) => v.kind), ["manual", "auto"]);
  } finally {
    t.close();
  }
});

test("存储：磁盘还剩多少；清掉轻量副本（还在做时不让清），清完能再做", { skip: !hasFfmpeg && "这台机器没有 ffmpeg" }, async () => {
  const t = await boot();
  try {
    const report = (await t.api("GET", "/api/storage")).data;
    assert.ok(report.disk.free > 0 && report.disk.total >= report.disk.free);

    const clip = execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=640x360:r=24:d=1", "-pix_fmt", "yuv420p", "-movflags", "frag_keyframe+empty_moov", "-f", "mp4", "-"], { maxBuffer: 64 << 20 });
    const video = await t.upload(clip);
    const timeline = (await t.api("POST", "/api/timelines", { projectId: t.projectId, title: "副本", ratio: "16:9" })).data as Timeline;
    await t.api("POST", `/api/timelines/${timeline.id}/ops`, { ops: [{ type: "add_clip", kind: "video", src: video.url, start: 0, duration: 1, sourceDuration: 1 }] });
    await t.api("POST", `/api/timelines/${timeline.id}/proxies`);
    assert.match((await t.api("POST", "/api/storage/clean", { what: "proxies" })).data.error, /还在做/);
    await t.app.timelines.proxiesDone();
    const made = (await t.state()).proxies[0];
    assert.equal(made.status, "ready");
    const before = (await t.api("GET", "/api/storage")).data.groups.find((g: any) => g.id === "proxy");
    assert.equal(before.count, 1);

    const cleaned = (await t.api("POST", "/api/storage/clean", { what: "proxies" })).data;
    assert.deepEqual([cleaned.removed, cleaned.bytes], [1, before.bytes]);
    assert.deepEqual((await t.state()).proxies, []);
    assert.equal((await t.api("GET", "/api/storage")).data.groups.find((g: any) => g.id === "proxy").count, 0);
    assert.match((await t.api("POST", "/api/storage/clean", { what: "别的" })).data.error, /轻量副本/);
    // 清掉以后还能再做。
    await t.api("POST", `/api/timelines/${timeline.id}/proxies`);
    await t.app.timelines.proxiesDone();
    assert.equal((await t.state()).proxies[0].status, "ready");
  } finally {
    t.close();
  }
});
