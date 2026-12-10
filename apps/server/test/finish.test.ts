import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { AddressInfo } from "node:net";
import type { Timeline, Transcript } from "@super-media/core";
import { createApp } from "../src/app";
import { solidPng } from "../src/png";
import { stubMp4 } from "../src/sample";
import type { ExportRecord } from "../src/timeline";

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0 && spawnSync("ffprobe", ["-version"]).status === 0;

/** 假的语音识别接口：记下收到了什么；whisper-plain 不给词级时间。 */
let fake: Server;
let fakeUrl: string;
const received: string[] = [];
const asked: string[] = [];
before(async () => {
  fake = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const send = (payload: unknown, status = 200) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(payload));
    };
    if (req.url === "/v1/models") return send({ data: [{ id: "whisper-plain" }, { id: "whisper-words" }, { id: "whisper-long" }, { id: "chat-pick" }] });
    if (req.url === "/v1/chat/completions") {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if (body.tools) return send({ choices: [{ message: { content: null, tool_calls: [{ id: "p", function: { name: "ping", arguments: "{}" } }] } }] });
      asked.push(String(body.messages.at(-1).content));
      // 第一段是好的；第二段行号超出范围；第三段和第一段重叠。
      return send({ choices: [{ message: { content: '好的：```json\n{"picks":[{"from":1,"to":3,"title":"保暖三件事","why":"开头直接给结论"},{"from":5,"to":99,"title":"越界"},{"from":2,"to":4,"title":"重叠"}]}\n```' } }] });
    }
    if (req.url === "/v1/audio/transcriptions") {
      const raw = Buffer.concat(chunks).toString("latin1");
      received.push(raw);
      const field = (name: string) => new RegExp(`name="${name.replace(/[[\]]/g, "\\$&")}"\\r\\n\\r\\n([^\\r]*)`).exec(raw)?.[1];
      if (field("model") === "whisper-plain") return send({ text: "嗯 今天 聊聊 露营" });
      // 六句话，每句 2 秒，句子之间停 1 秒。
      if (field("model") === "whisper-long") return send({ words: ["睡袋。", "防潮垫。", "热水。", "帐篷。", "头灯。", "炉子。"].map((word, i) => ({ word, start: 1 + i * 3, end: 3 + i * 3 })) });
      return send({ language: "chinese", text: "嗯今天聊聊露营", words: [{ word: "嗯", start: 0.2, end: 0.5 }, { word: "今天", start: 0.6, end: 1 }, { word: "聊聊", start: 1, end: 1.4 }, { word: "露营", start: 3, end: 3.6 }] });
    }
    send({}, 404);
  });
  await new Promise<void>((resolve) => fake.listen(0, "127.0.0.1", resolve));
  fakeUrl = `http://127.0.0.1:${(fake.address() as AddressInfo).port}/v1`;
});
after(() => fake.close());

async function boot(bin?: { ffmpeg: string; ffprobe: string }) {
  const dataDir = mkdtempSync(join(tmpdir(), "super-media-finish-"));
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
  const exportIt = async (): Promise<ExportRecord & { file: string }> => {
    const started = await api("POST", `/api/timelines/${timeline.id}/export`, { short: 480 });
    assert.equal(started.status, 200, JSON.stringify(started.data));
    for (let i = 0; i < 2400; i += 1) {
      const record = ((await state()).exports as ExportRecord[]).find((e) => e.id === started.data.id);
      if (record && record.status !== "running") {
        assert.equal(record.status, "succeeded", JSON.stringify(record.error));
        return { ...record, file: join(dataDir, "media", record.url!.slice(7)) };
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error("导出一直没结束");
  };
  return { api, upload, state, close, projectId, timeline, ops, get, exportIt, dataDir };
}

test("语音识别：没接模型时说清楚缺什么；模型不给词的时间时说换一个；识别出来的词能用来剪", async () => {
  const t = await boot({ ffmpeg: "没有", ffprobe: "没有" });
  try {
    const video = await t.upload(stubMp4(6));
    const added = await t.api("POST", `/api/timelines/${t.timeline.id}/media`, { src: video.url, name: "口播" });
    const clip = added.data.clips[0];
    let res = await t.api("POST", "/api/transcripts", { src: video.url });
    assert.equal(res.status, 400);
    assert.match(res.data.error, /还没有能做语音识别的模型/);

    await t.api("POST", "/api/providers", { baseUrl: fakeUrl, apiKey: "k" });
    const models = ((await t.state()).models as any[]).filter((m) => m.category === "speech" && m.name !== "whisper-long");
    assert.deepEqual(models.map((m) => [m.name, m.category, m.modes, m.protocol]), [["whisper-plain", "speech", ["transcribe"], undefined], ["whisper-words", "speech", ["transcribe"], undefined]], "名字像语音识别的，自动认出来");
    const plain = models.find((m) => m.name === "whisper-plain").id;
    const words = models.find((m) => m.name === "whisper-words").id;

    res = await t.api("POST", "/api/transcripts", { src: video.url, modelId: plain });
    assert.match(res.data.error, /没有给每个词的时间/);
    assert.equal((await t.state()).transcripts.length, 0);

    res = await t.api("POST", "/api/transcripts", { src: video.url, modelId: words });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    const sent = received.at(-1)!;
    assert.match(sent, /name="model"\r\n\r\nwhisper-words/);
    assert.match(sent, /name="response_format"\r\n\r\nverbose_json/);
    assert.match(sent, /name="timestamp_granularities\[\]"\r\n\r\nword/);
    assert.match(sent, /name="file"; filename="[^"]+\.mp4"\r\nContent-Type: video\/mp4/, "没有 ffmpeg 时直接发原文件");
    const stored = (await t.state()).transcripts as Transcript[];
    assert.deepEqual([stored.length, stored[0]!.src, stored[0]!.words.length, stored[0]!.language], [1, video.url, 4, "chinese"]);
    assert.equal((await t.state()).models.find((m: any) => m.id === words).verify.state, "verified", "真的识别成功过，这个模型就算验证过了");
    assert.deepEqual((await t.state()).transcribing, []);

    // 剪掉“嗯”和“聊聊”到“露营”之间的停顿。
    res = await t.api("POST", `/api/timelines/${t.timeline.id}/cut`, { clipId: clip.id, ranges: [{ from: 0, to: 0.55 }, { from: 1.4, to: 3 }] });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.deepEqual((await t.get()).clips.map((c) => [c.start, c.duration, c.offset]), [[0, 0.85, 0.55], [0.85, 3, 3]]);
    // 剪开以后是两个片段。再各剪一刀，一次交上去：算一步。
    const [first, second] = (await t.get()).clips;
    res = await t.api("POST", `/api/timelines/${t.timeline.id}/cut`, { cuts: [{ clipId: first!.id, ranges: [{ from: 1, to: 1.4 }] }, { clipId: second!.id, ranges: [{ from: 3, to: 3.6 }] }] });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.deepEqual((await t.get()).clips.map((c) => [c.start, c.duration, c.offset]), [[0, 0.45, 0.55], [0.45, 2.4, 3.6]], "第二个片段是在第一个剪完的位置上接着算的");
    await t.api("POST", `/api/timelines/${t.timeline.id}/undo`);
    assert.equal((await t.get()).clips.length, 2, "两个片段一起剪算一步");
    await t.api("POST", `/api/timelines/${t.timeline.id}/undo`);
    assert.deepEqual((await t.get()).clips.map((c) => [c.id, c.duration]), [[clip.id, 6]], "一次删词是一步，撤销一下就回来");
    assert.match((await t.api("POST", `/api/timelines/${t.timeline.id}/cut`, { clipId: clip.id, ranges: [{ from: 50, to: 60 }] })).data.error, /不在这个片段用到的那段素材里/);

    // 路径只认素材库里的文件。
    assert.equal((await t.api("POST", "/api/transcripts", { src: "/etc/passwd" })).status, 400);
  } finally {
    t.close();
  }
});

test("长内容切短片：模型只回行号，核对过的才留下；另存成一条新的时间线", async () => {
  const t = await boot({ ffmpeg: "没有", ffprobe: "没有" });
  try {
    const video = await t.upload(stubMp4(20));
    const clip = (await t.api("POST", `/api/timelines/${t.timeline.id}/media`, { src: video.url, name: "长口播" })).data.clips[0];
    assert.match((await t.api("POST", `/api/timelines/${t.timeline.id}/highlights`, { clipId: clip.id })).data.error, /还没有识别过/);
    await t.api("POST", "/api/providers", { baseUrl: fakeUrl, apiKey: "k" });
    const all = (await t.state()).models as any[];
    await t.api("POST", "/api/transcripts", { src: video.url, modelId: all.find((m) => m.name === "whisper-long").id });
    await t.api("POST", `/api/models/${encodeURIComponent(all.find((m) => m.name === "chat-pick").id)}/verify`);

    const picked = await t.api("POST", `/api/timelines/${t.timeline.id}/highlights`, { clipId: clip.id });
    assert.equal(picked.status, 200, JSON.stringify(picked.data));
    assert.deepEqual(picked.data, [{ from: 1, to: 9, title: "保暖三件事", why: "开头直接给结论", text: "睡袋，防潮垫，热水" }], "越界和重叠的被丢掉，文字取自识别结果");
    assert.match(asked.at(-1)!, /1 \[1\.0–3\.0\] 睡袋\n2 \[4\.0–6\.0\] 防潮垫/);

    const made = await t.api("POST", `/api/timelines/${t.timeline.id}/short`, { clipId: clip.id, from: 1, to: 9, title: "保暖三件事" });
    assert.equal(made.status, 200, JSON.stringify(made.data));
    assert.deepEqual([made.data.title, made.data.clips.length, made.data.clips[0].start, made.data.clips[0].offset, made.data.clips[0].duration], ["保暖三件事", 1, 0, 0.85, 8.45], "前后各留一点气口");
    assert.equal((await t.get()).clips[0]!.duration, 20, "原来的时间线不动");
    assert.equal((await t.state()).timelines.length, 2);

    // 一次做好几条，换成竖屏：画面放大到铺满（这里没有 ffprobe，按原时间线的宽高算），不留黑边。
    const shorts = (body: Record<string, unknown>) => t.api("POST", `/api/timelines/${t.timeline.id}/shorts`, { clipId: clip.id, ...body });
    const tall = await shorts({ ratio: "9:16", picks: [{ from: 1, to: 9, title: "保暖三件事" }, { from: 10, to: 15, title: "帐篷和头灯" }] });
    assert.equal(tall.status, 200, JSON.stringify(tall.data));
    assert.deepEqual(
      tall.data.map((x: Timeline) => [x.title, x.width, x.height, x.clips[0]!.offset, x.clips[0]!.keys.scale]),
      [
        ["保暖三件事", 1080, 1920, 0.85, [{ t: 0, v: 3.16 }]],
        ["帐篷和头灯", 1080, 1920, 9.85, [{ t: 0, v: 3.16 }]],
      ],
    );
    const same = await shorts({ ratio: "2:1", picks: [{ from: 1, to: 9, title: "原样" }] });
    assert.deepEqual([same.data[0].width, same.data[0].height, same.data[0].clips[0].keys], [1920, 1080, {}], "不认识的画幅当作和原来一样");
    assert.match((await shorts({ ratio: "9:16", picks: [] })).data.error, /先挑出要做成短片的段落/);
    assert.match((await shorts({ ratio: "9:16", picks: Array.from({ length: 9 }, () => ({ from: 1, to: 2 })) })).data.error, /最多做 8 条/);
    assert.match((await shorts({ ratio: "9:16", picks: [{ from: 5, to: 2 }] })).data.error, /起止时间不对/);
    assert.equal((await t.state()).timelines.length, 5);
  } finally {
    t.close();
  }
});

test("导出实测：调色真的改了颜色，变速真的改了长度，响度拉到了目标，音乐给人声让了路", { skip: !hasFfmpeg && "这台机器没有 ffmpeg" }, async () => {
  const t = await boot();
  try {
    const work = mkdtempSync(join(tmpdir(), "sm-src-"));
    const make = (name: string, args: string[]) => {
      execFileSync("ffmpeg", ["-loglevel", "error", "-y", ...args, join(work, name)]);
      return readFileSync(join(work, name));
    };
    /** 一帧的平均颜色。 */
    const colorAt = (file: string, at: number) => [...execFileSync("ffmpeg", ["-loglevel", "error", "-ss", String(at), "-i", file, "-frames:v", "1", "-vf", "scale=1:1:flags=area", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"])];
    /** 一段时间里某个频率附近的平均音量（dB）。 */
    const levelAt = (file: string, from: number, hz: number) => Number(/mean_volume: (-?[\d.]+) dB/.exec(spawnSync("ffmpeg", ["-hide_banner", "-ss", String(from), "-t", "1.5", "-i", file, "-af", `bandpass=f=${hz}:width_type=h:w=60,volumedetect`, "-f", "null", "-"]).stderr.toString())?.[1]);

    const red = await t.upload(solidPng(640, 360, [200, 60, 40]));
    const voice = await t.upload(make("voice.wav", ["-f", "lavfi", "-i", "sine=frequency=330:duration=4", "-af", "volume=2"]));
    const music = await t.upload(make("music.wav", ["-f", "lavfi", "-i", "sine=frequency=880:duration=10", "-af", "volume=0.25"]));
    const video = await t.upload(make("v.mp4", ["-f", "lavfi", "-i", "testsrc2=size=320x180:rate=24:duration=4", "-pix_fmt", "yuv420p"]));
    rmSync(work, { recursive: true, force: true });
    const media = (body: Record<string, unknown>) => t.api("POST", `/api/timelines/${t.timeline.id}/media`, body);

    // 0–3 秒：原样的红。3–6 秒：去掉饱和度的同一张图。6–8 秒：4 秒的视频 2 倍速。
    await media({ src: red.url, name: "原色", duration: 3 });
    await media({ src: red.url, name: "去色", duration: 3 });
    const withVideo = (await media({ src: video.url, name: "快放" })).data as Timeline;
    const [, grey, fast] = withVideo.clips;
    // 人声只在 5–9 秒，音乐铺满 10 秒。
    await media({ src: voice.url, trackId: "a1", start: 5, name: "人声" });
    await media({ src: music.url, trackId: "a2", start: 0, name: "音乐" });
    let res = await t.ops([{ type: "update_clip", id: grey!.id, color: { saturation: -1 } }, { type: "set_speed", id: fast!.id, speed: 2 }]);
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal((await t.get()).clips.find((c) => c.id === fast!.id)!.duration, 2);

    const plain = await t.exportIt();
    assert.equal(plain.check!.seconds, 10);
    const [r, g, b] = colorAt(plain.file, 1);
    assert.ok(r! > 160 && g! < 90 && b! < 80, `原色应该还是红的，实际 ${[r, g, b]}`);
    const mono = colorAt(plain.file, 4);
    assert.ok(Math.max(...mono) - Math.min(...mono) < 12, `去色后三个通道应该差不多，实际 ${mono}`);
    assert.ok(typeof plain.check!.loudness === "number" && plain.check!.loudness > -19, `没设目标时就是原来的响度，实测 ${plain.check!.loudness}`);
    const before = [levelAt(plain.file, 1, 880), levelAt(plain.file, 6.5, 880)];
    assert.ok(Math.abs(before[0]! - before[1]!) < 1.5, `没开让路时音乐前后一样响，实际 ${before}`);

    // 整片压暗，响度拉到 −23，音乐轨给人声让路。
    res = await t.ops([{ type: "set_master", grade: { exposure: -0.6 }, loudness: -23 }, { type: "update_track", id: "a2", fx: { duck: true } }]);
    assert.equal(res.status, 200, JSON.stringify(res.data));
    const finished = await t.exportIt();
    assert.deepEqual(finished.check!.problems, []);
    assert.ok(Math.abs(finished.check!.loudness! - -23) <= 1, `响度目标 −23，实测 ${finished.check!.loudness}`);
    assert.ok(finished.check!.peak! <= 0, `峰值不该超过 0，实测 ${finished.check!.peak}`);
    assert.ok(colorAt(finished.file, 1)[0]! < r! - 40, "整片调暗后红色通道明显变低");
    const after = [levelAt(finished.file, 1, 880), levelAt(finished.file, 6.5, 880)];
    assert.ok(after[0]! - after[1]! > 6, `人声在的时候音乐应该被压低 6dB 以上，实际 ${after}`);
  } finally {
    t.close();
  }
});
