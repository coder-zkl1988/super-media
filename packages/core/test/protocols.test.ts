import assert from "node:assert/strict";
import { test } from "node:test";
import { CUSTOM_EXAMPLE, PROTOCOLS, ProtocolError, VIDEO_MODES, draftModel, pick, readCustom, readMediaInfo, videoModeBlocked, videoSize, withCamera, type JobInput } from "../src/index";

const png = { base64: "AAAA", type: "image/png" };
const base: JobInput = { model: "m", prompt: "a dog runs", images: [], seconds: 5, ratio: "16:9", resolution: "720p" };

test("/videos 协议：文生和单张首帧用表单发；多了就说不支持", () => {
  const p = PROTOCOLS.videos!;
  const wire = p.create({ ...base, images: [{ data: png, role: "first" }] });
  assert.equal(wire.path, "/videos");
  assert.deepEqual(wire.form!.map((f) => f.name), ["model", "prompt", "seconds", "size", "input_reference"]);
  assert.deepEqual(wire.form!.find((f) => f.name === "size"), { name: "size", value: "1280x720" });
  assert.throws(() => p.create({ ...base, images: [{ data: png, role: "first" }, { data: png, role: "last" }] }), ProtocolError);

  assert.deepEqual(p.created({ id: "v1" }, base), { jobId: "v1" });
  assert.deepEqual(p.created({ code: 0, data: { id: "v2" } }, base), { jobId: "v2" }, "认得包在 data 里的返回");
  assert.deepEqual(p.polled({ status: "in_progress", progress: 40 }, "v1"), { status: "pending", progress: 40 });
  assert.deepEqual(p.polled({ status: "completed", video_url: "https://x/y.mp4" }, "v1"), { status: "done", url: "https://x/y.mp4" });
  assert.deepEqual(p.polled({ status: "completed" }, "v 1"), { status: "done", download: { method: "GET", path: "/videos/v%201/content", binary: true } });
  assert.deepEqual(p.polled({ status: "failed", error: { message: "内容不合规" } }, "v1"), { status: "failed", reason: "内容不合规" });
});

test("火山方舟协议：图片按角色标成首帧、尾帧或参考图", () => {
  const p = PROTOCOLS.ark!;
  const wire = p.create({ ...base, images: [{ data: png, role: "first" }, { data: png, role: "last" }], withAudio: true });
  const json = wire.json as any;
  assert.equal(wire.path, "/contents/generations/tasks");
  assert.deepEqual(json.content.map((c: any) => c.role ?? c.type), ["text", "first_frame", "last_frame"]);
  assert.equal(json.content[1].image_url.url, "data:image/png;base64,AAAA");
  assert.equal(json.ratio, "adaptive", "有首帧时画幅跟着首帧");
  assert.equal(json.generate_audio, true);
  assert.equal((p.create({ ...base, images: [{ data: png, role: "reference" }] }).json as any).content[1].role, "reference_image");
  assert.deepEqual(p.polled({ status: "succeeded", content: { video_url: "https://x/a.mp4" } }, "t"), { status: "done", url: "https://x/a.mp4" });
  assert.equal(p.polled({ status: "running" }, "t").status, "pending");
  assert.equal(p.polled({ status: "expired" }, "t").status, "failed");
});

test("可灵协议：有图走 image2video，查询地址跟着创建时的类型", () => {
  const p = PROTOCOLS.kling!;
  assert.equal(p.create(base).path, "/text2video");
  const withImage = { ...base, images: [{ data: png, role: "first" as const }] };
  const wire = p.create(withImage);
  assert.equal(wire.path, "/image2video");
  assert.equal((wire.json as any).image, "AAAA", "可灵收不带前缀的 base64");
  const created = p.created({ code: 0, data: { task_id: "k1" } }, withImage);
  assert.deepEqual(created, { jobId: "image2video/k1" });
  assert.equal(p.poll("image2video/k1").path, "/image2video/k1");
  assert.throws(() => p.created({ code: 1201, message: "余额不足" }, base), /余额不足/);
  assert.deepEqual(p.polled({ code: 0, data: { task_status: "succeed", task_result: { videos: [{ url: "https://x/k.mp4" }] } } }, "text2video/k1"), { status: "done", url: "https://x/k.mp4" });
});

test("配音协议：直接要文件，默认语速不发", () => {
  const wire = PROTOCOLS.speech!.create({ ...base, prompt: "你好", voice: "nova", speed: 1 });
  assert.deepEqual(wire, { method: "POST", path: "/audio/speech", json: { model: "m", input: "你好", voice: "nova", response_format: "mp3" }, binary: true });
});

test("自己写的格式：占位符按原类型填，没给的可选项不发", () => {
  const p = PROTOCOLS.custom!;
  const config = { ...CUSTOM_EXAMPLE, create: { path: "/music/generations", body: { model: "{model}", prompt: "风格：{prompt}", duration: "{seconds}", image: "{image}", refs: "{images}" } } };
  const wire = p.create({ ...base, seconds: 30 }, config);
  assert.deepEqual(wire.json, { model: "m", prompt: "风格：a dog runs", duration: 30, refs: [] });
  assert.deepEqual(p.created({ id: 7 }, base, config), { jobId: "7" });
  assert.equal(p.poll("a/b", config).path, "/music/generations/a%2Fb");
  assert.deepEqual(p.polled({ status: "succeeded", audio_url: "https://x/a.mp3" }, "7", config), { status: "done", url: "https://x/a.mp3" });
  assert.equal(p.polled({ status: "working" }, "7", config).status, "pending");
  assert.equal(p.polled({ status: "failed" }, "7", config).status, "failed");

  // 不用查询、结果直接在返回里的接口。
  const sync = { create: { path: "/upscale", body: { image: "{image_base64}" } }, result: "data.0.b64", resultType: "base64" };
  assert.deepEqual(p.created({ data: [{ b64: "data:image/png;base64,QUJD" }] }, base, sync), { status: "done", base64: "QUJD" });
  assert.equal(p.create(base, { create: { path: "/tts" }, resultType: "file" }).binary, true);

  assert.throws(() => readCustom({}), /create\.path/);
  assert.throws(() => readCustom({ create: { path: "/x" }, jobId: "id" }), /poll\.path/);
  assert.throws(() => readCustom({ create: { path: "/x" } }), /要写 result/);
  assert.equal(pick({ a: [{ b: 1 }] }, "a.0.b"), 1);
});

test("按名字猜协议；八种生成方式缺什么说什么", () => {
  assert.equal(draftModel("p", "doubao-seedance-pro").protocol, "ark");
  assert.deepEqual(draftModel("p", "doubao-seedance-pro").modes, ["text-to-video", "first-frame", "first-last-frame", "subject-reference"]);
  assert.equal(draftModel("p", "kling-v2").protocol, "kling");
  assert.equal(draftModel("p", "some-video-model").protocol, "videos");
  assert.equal(draftModel("p", "tts-1").protocol, "speech");
  assert.equal(draftModel("p", "gpt-image").protocol, undefined);

  assert.equal(VIDEO_MODES.length, 8);
  const models = [draftModel("p", "some-video-model")];
  assert.equal(videoModeBlocked(VIDEO_MODES[0]!, models), null);
  assert.match(videoModeBlocked(VIDEO_MODES[2]!, models)!, /没有标“首尾帧”/);
  assert.match(videoModeBlocked(VIDEO_MODES[0]!, [])!, /还没有接视频模型/);
  assert.equal(videoSize("9:16", "1080p"), "1080x1920");
  assert.match(withCamera("a dog", "push"), /Camera: slow push-in/);
});

test("认视频和音频文件，读 MP4 的时长", () => {
  // 一个最小的 MP4：ftyp + moov(mvhd)，时间刻度 1000，时长 5000。
  const box = (name: string, body: Uint8Array) => {
    const out = new Uint8Array(8 + body.length);
    new DataView(out.buffer).setUint32(0, out.length);
    out.set(new TextEncoder().encode(name), 4);
    out.set(body, 8);
    return out;
  };
  const mvhd = new Uint8Array(100);
  new DataView(mvhd.buffer).setUint32(12, 1000);
  new DataView(mvhd.buffer).setUint32(16, 5000);
  const ftyp = box("ftyp", new TextEncoder().encode("isom\0\0\0\0isom"));
  const moov = box("moov", box("mvhd", mvhd));
  const mp4 = new Uint8Array([...ftyp, ...moov]);
  assert.deepEqual(readMediaInfo(mp4), { kind: "video", ext: "mp4", mime: "video/mp4", seconds: 5 });
  assert.equal(readMediaInfo(new TextEncoder().encode("ID3\x03\0\0\0\0\0\0\0\0\0"))!.ext, "mp3");
  assert.equal(readMediaInfo(new TextEncoder().encode("RIFF\0\0\0\0WAVEfmt "))!.ext, "wav");
  assert.equal(readMediaInfo(new TextEncoder().encode("这不是媒体文件，只是一段文字")), null);
});
