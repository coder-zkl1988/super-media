/**
 * 各家接口的调用格式（“调用脚本”）。
 *
 * 图片和对话有通用的兼容格式，视频、配音、音乐没有：每家的地址、字段、查询方式都不一样。
 * 这里把“怎么发请求、怎么读结果”按协议写成一组纯函数，只负责拼请求和解析返回，
 * 不发网络请求、不读文件，所以可以直接测。真正执行在服务端。
 *
 * 做法参考了 infinite-canvas 的 call-scripts。不同的是这里不执行用户写的代码：
 * 内置协议是程序里写好的；没内置的，用户用一份声明式的格式（custom）描述请求长什么样。
 */
import type { Mode } from "./types";

export interface MediaData {
  base64: string;
  /** 形如 image/png。 */
  type: string;
}

export type FormPart = { name: string; value: string } | { name: string; file: MediaData; filename: string };

/** 一次要发的请求。path 以 / 开头时接在接口地址后面，以 http 开头时原样用。 */
export interface Wire {
  method: "GET" | "POST";
  path: string;
  headers?: Record<string, string>;
  json?: unknown;
  form?: FormPart[];
  /** 返回的不是 JSON，而是文件本身。 */
  binary?: boolean;
}

export interface JobImage {
  data: MediaData;
  role: "first" | "last" | "reference";
}

export interface JobInput {
  model: string;
  prompt: string;
  images: JobImage[];
  /** 参考音频（口型、克隆声音）。 */
  audio?: MediaData;
  /** 改已有的视频时，那段视频。 */
  video?: MediaData;
  /** 用的是哪个视频工具，只动第几秒到第几秒。 */
  tool?: string;
  range?: { from: number; to: number };
  seconds?: number;
  ratio?: string;
  resolution?: string;
  withAudio?: boolean;
  /** 用户在界面上选的生成方式。 */
  mode?: Mode;
  voice?: string;
  speed?: number;
  instructions?: string;
  /** 随机种子，只有自己写的格式里用 {seed} 才会带上。 */
  seed?: number;
  /** 歌词，只有自己写的格式里用 {lyrics} 才会带上。 */
  lyrics?: string;
}

export type JobState =
  | { status: "pending"; progress?: number }
  | { status: "failed"; reason?: string }
  /** url：去这个地址下载；download：再发这个请求拿文件；base64：结果就在这里；text：结果是一段文字（比如克隆出来的音色编号）。 */
  | { status: "done"; url?: string; download?: Wire; base64?: string; text?: string };

export type Created = { jobId: string } | JobState;

export interface Protocol {
  id: string;
  label: string;
  /** 一句话说明它对应哪家、怎么填接口地址。 */
  note: string;
  /** 这个协议做得了哪些用法。 */
  modes: Mode[];
  create(input: JobInput, custom?: unknown): Wire;
  created(body: unknown, input: JobInput, custom?: unknown): Created;
  poll(jobId: string, custom?: unknown): Wire;
  polled(body: unknown, jobId: string, custom?: unknown): JobState;
}

export class ProtocolError extends Error {}

const dataUrl = (m: MediaData) => `data:${m.type};base64,${m.base64}`;
const first = (input: JobInput) => input.images.find((i) => i.role === "first");
const last = (input: JobInput) => input.images.find((i) => i.role === "last");
const refs = (input: JobInput) => input.images.filter((i) => i.role === "reference");
const obj = (value: unknown): Record<string, any> => (typeof value === "object" && value !== null ? (value as Record<string, any>) : {});

function unsupported(label: string, what: string): never {
  throw new ProtocolError(`${label}不支持${what}。换一个支持的模型，或者换一种生成方式。`);
}

/** 比例加清晰度换成 宽x高。清晰度是短边的像素数。 */
export function videoSize(ratio = "16:9", resolution = "720p"): string {
  const short = Number.parseInt(resolution, 10) || 720;
  const [w, h] = ratio.split(":").map(Number);
  if (!w || !h) return `${Math.round((short * 16) / 9)}x${short}`;
  const even = (n: number) => Math.round(n / 2) * 2;
  return w >= h ? `${even((short * w) / h)}x${short}` : `${short}x${even((short * h) / w)}`;
}

/**
 * /videos 协议。最早是 OpenAI 的视频接口（OpenAI 自己已在 2026 年 9 月停用），
 * 不少中转服务沿用了这个格式来转发别家的视频模型。只支持文生和单张参考图。
 */
const videos: Protocol = {
  id: "videos",
  label: "/videos 协议",
  note: "POST /videos，查询 /videos/{id}，下载 /videos/{id}/content。很多中转服务用这个格式。只支持文生和一张首帧。",
  modes: ["text-to-video", "first-frame"],
  create(input) {
    if (input.video) unsupported(this.label, "改已有的视频");
    if (last(input) || refs(input).length || input.audio) unsupported(this.label, "尾帧、多张参考图或参考音频");
    const form: FormPart[] = [
      { name: "model", value: input.model },
      { name: "prompt", value: input.prompt },
      { name: "seconds", value: String(input.seconds ?? 5) },
      { name: "size", value: videoSize(input.ratio, input.resolution) },
    ];
    const frame = first(input);
    if (frame) form.push({ name: "input_reference", file: frame.data, filename: "reference.png" });
    return { method: "POST", path: "/videos", form };
  },
  created(body) {
    const b = unwrap(body);
    if (typeof b.id !== "string") throw new ProtocolError("创建视频任务后没有拿到任务编号。");
    return { jobId: b.id };
  },
  poll: (jobId) => ({ method: "GET", path: `/videos/${encodeURIComponent(jobId)}` }),
  polled(body, jobId) {
    const b = unwrap(body);
    if (b.status === "failed" || b.status === "cancelled") return { status: "failed", reason: obj(b.error).message };
    const url = b.video_url || b.result_url || b.url || obj(b.content).video_url || obj(b.content).url;
    if (typeof url === "string") return { status: "done", url };
    if (b.status === "completed") return { status: "done", download: { method: "GET", path: `/videos/${encodeURIComponent(jobId)}/content`, binary: true } };
    return { status: "pending", progress: typeof b.progress === "number" ? b.progress : undefined };
  },
};

/** 有的中转服务把结果包在 { code, data } 里。 */
function unwrap(body: unknown): Record<string, any> {
  const b = obj(body);
  if (b.error && b.status !== "failed") throw new ProtocolError(`模型服务报错：${obj(b.error).message ?? JSON.stringify(b.error).slice(0, 300)}`);
  return b.code !== undefined && b.data !== undefined ? obj(b.data) : b;
}

/** 火山方舟（豆包 Seedance）。接口地址填到 /api/v3。 */
const ark: Protocol = {
  id: "ark",
  label: "火山方舟协议",
  note: "POST /contents/generations/tasks。豆包 Seedance 用这个，接口地址填到 /api/v3。支持首帧、首尾帧、多张参考图。",
  modes: ["text-to-video", "first-frame", "first-last-frame", "subject-reference"],
  create(input) {
    if (input.video) unsupported(this.label, "改已有的视频");
    const reference = refs(input).length > 0;
    if (reference && (first(input) || last(input))) unsupported(this.label, "同时给首尾帧和参考图");
    const content: unknown[] = [{ type: "text", text: input.prompt }];
    for (const image of input.images) {
      content.push({ type: "image_url", image_url: { url: dataUrl(image.data) }, role: image.role === "reference" ? "reference_image" : image.role === "first" ? "first_frame" : "last_frame" });
    }
    if (input.audio) content.push({ type: "audio_url", audio_url: { url: dataUrl(input.audio) }, role: "reference_audio" });
    return {
      method: "POST",
      path: "/contents/generations/tasks",
      json: {
        model: input.model,
        content,
        duration: input.seconds ?? 5,
        resolution: input.resolution ?? "720p",
        // 有首帧时画幅跟着首帧走。
        ratio: first(input) ? "adaptive" : (input.ratio ?? "16:9"),
        generate_audio: input.withAudio ?? false,
        watermark: false,
      },
    };
  },
  created(body) {
    const b = obj(body);
    if (typeof b.id !== "string") throw new ProtocolError(`创建视频任务后没有拿到任务编号：${JSON.stringify(b).slice(0, 300)}`);
    return { jobId: b.id };
  },
  poll: (jobId) => ({ method: "GET", path: `/contents/generations/tasks/${encodeURIComponent(jobId)}` }),
  polled(body) {
    const b = obj(body);
    if (b.status === "succeeded" && typeof obj(b.content).video_url === "string") return { status: "done", url: b.content.video_url };
    if (b.status === "queued" || b.status === "running") return { status: "pending" };
    return { status: "failed", reason: obj(b.error).message ?? (typeof b.status === "string" ? `状态是 ${b.status}` : undefined) };
  },
};

/** 可灵。接口地址填到 /v1/videos，密钥填已经签好的 JWT。 */
const kling: Protocol = {
  id: "kling",
  label: "可灵协议",
  note: "POST /text2video 或 /image2video。接口地址填到 /v1/videos，密钥填签好的 JWT。支持首帧、首尾帧。",
  modes: ["text-to-video", "first-frame", "first-last-frame"],
  create(input) {
    if (input.video) unsupported(this.label, "改已有的视频");
    if (refs(input).length || input.audio) unsupported(this.label, "多张参考图或参考音频");
    const head = first(input);
    const tail = last(input);
    if (tail && !head) unsupported(this.label, "只给尾帧不给首帧");
    const json: Record<string, unknown> = { model_name: input.model, prompt: input.prompt, duration: String(input.seconds ?? 5), aspect_ratio: input.ratio ?? "16:9" };
    // 可灵的图片字段收不带前缀的 base64。
    if (head) json.image = head.data.base64;
    if (tail) json.image_tail = tail.data.base64;
    return { method: "POST", path: head ? "/image2video" : "/text2video", json };
  },
  created(body, input) {
    const b = obj(body);
    const id = obj(b.data).task_id;
    if (b.code !== 0 || typeof id !== "string") throw new ProtocolError(`可灵没有接受这个任务：${b.message ?? JSON.stringify(b).slice(0, 300)}`);
    // 查询的地址取决于当初是哪种任务，所以把它记在编号里。
    return { jobId: `${first(input) ? "image2video" : "text2video"}/${id}` };
  },
  poll(jobId) {
    const [kind, id] = jobId.includes("/") ? jobId.split("/") : ["text2video", jobId];
    return { method: "GET", path: `/${kind}/${encodeURIComponent(id!)}` };
  },
  polled(body) {
    const b = obj(body);
    const data = obj(b.data);
    if (b.code !== 0) return { status: "failed", reason: b.message };
    if (data.task_status === "succeed") {
      const url = obj(obj(data.task_result).videos?.[0]).url;
      return typeof url === "string" ? { status: "done", url } : { status: "failed", reason: "任务成功了但没有给视频地址" };
    }
    if (data.task_status === "submitted" || data.task_status === "processing") return { status: "pending" };
    return { status: "failed", reason: data.task_status_msg };
  },
};

/** 通用的文字转语音格式：直接返回音频文件，不用查询。 */
export const SPEECH_VOICES = ["alloy", "ash", "ballad", "coral", "echo", "fable", "onyx", "nova", "sage", "shimmer", "verse"];
const speech: Protocol = {
  id: "speech",
  label: "/audio/speech 协议",
  note: "POST /audio/speech，直接返回音频文件。大多数兼容接口的配音模型用这个。",
  modes: ["tts"],
  create(input) {
    const json: Record<string, unknown> = { model: input.model, input: input.prompt, voice: input.voice || SPEECH_VOICES[0], response_format: "mp3" };
    if (input.speed && input.speed !== 1) json.speed = input.speed;
    if (input.instructions) json.instructions = input.instructions;
    return { method: "POST", path: "/audio/speech", json, binary: true };
  },
  created: () => ({ status: "failed", reason: "这个协议直接返回文件，不该走到这里" }),
  poll: () => {
    throw new ProtocolError("这个协议不需要查询。");
  },
  polled: () => ({ status: "failed" }),
};

// ---- 自己写的格式 ----

/**
 * 用户用一份 JSON 描述某个接口怎么调。没有内置协议的模型（音乐、放大、抠图、克隆声音……）靠它接进来。
 * 请求里可以用花括号占位：{model} {prompt} {seconds} {ratio} {resolution} {size} {voice} {speed} {instructions} {seed} {lyrics}
 * {image}（第一张图的 data URL）{image_base64} {last_image} {images}（全部图片的 data URL 列表）{audio} {jobId}。
 * 整个值就是一个占位符时保留原来的类型（数字还是数字，列表还是列表）。
 */
export interface CustomProtocol {
  create: { method?: "GET" | "POST"; path: string; body?: unknown; headers?: Record<string, string> };
  /** 创建后的返回里，任务编号在哪（用点分隔的路径，如 data.task_id）。不填表示创建请求直接给出结果。 */
  jobId?: string;
  poll?: { path: string; headers?: Record<string, string> };
  /** 查询返回里，状态在哪。 */
  status?: string;
  /** 哪些状态值算完成、算失败。其余的都当成还在跑。 */
  done?: string[];
  failed?: string[];
  /** 结果在哪。 */
  result?: string;
  /** 结果是什么：url 是下载地址，base64 是文件内容，text 是一段文字。file 表示返回的整个内容就是文件。 */
  resultType?: "url" | "base64" | "text" | "file";
}

export function readCustom(input: unknown): CustomProtocol {
  const c = obj(input);
  const create = obj(c.create);
  if (typeof create.path !== "string" || !create.path) throw new ProtocolError("自定义格式里要写 create.path（请求发到哪）。");
  if (c.jobId !== undefined && (typeof c.jobId !== "string" || typeof obj(c.poll).path !== "string")) throw new ProtocolError("写了 jobId 就要同时写 poll.path（去哪查结果）。");
  if (c.jobId && typeof c.status !== "string") throw new ProtocolError("要查询的任务需要写 status（状态在返回里的哪）。");
  const type = c.resultType ?? "url";
  if (!["url", "base64", "text", "file"].includes(type)) throw new ProtocolError("resultType 只能是 url、base64、text 或 file。");
  if (type !== "file" && typeof c.result !== "string") throw new ProtocolError("要写 result（结果在返回里的哪），或者把 resultType 设成 file。");
  const list = (v: unknown, fallback: string[]) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : fallback);
  return {
    create: { method: create.method === "GET" ? "GET" : "POST", path: create.path, body: create.body, headers: obj(create.headers) },
    jobId: c.jobId,
    poll: c.jobId ? { path: c.poll.path, headers: obj(c.poll.headers) } : undefined,
    status: c.status,
    done: list(c.done, ["succeeded", "success", "completed", "done", "SUCCESS"]),
    failed: list(c.failed, ["failed", "error", "cancelled", "FAILED"]),
    result: c.result,
    resultType: type,
  };
}

/** 按点分隔的路径取值，支持数字下标：data.videos.0.url。 */
export function pick(body: unknown, path: string | undefined): unknown {
  if (!path) return undefined;
  let value: any = body;
  for (const key of path.split(".")) {
    if (value === null || typeof value !== "object") return undefined;
    value = value[key];
  }
  return value;
}

function fill(template: unknown, vars: Record<string, unknown>): unknown {
  if (typeof template === "string") {
    const whole = /^\{(\w+)\}$/.exec(template);
    if (whole && whole[1]! in vars) return vars[whole[1]!];
    return template.replace(/\{(\w+)\}/g, (raw, key: string) => (key in vars && vars[key] !== undefined ? String(vars[key]) : raw));
  }
  if (Array.isArray(template)) return template.map((item) => fill(item, vars));
  if (template && typeof template === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(template)) {
      const filled = fill(value, vars);
      // 没给的可选项（比如没有尾帧）整个字段不发，而不是发一个空值。
      if (filled !== undefined) out[key] = filled;
    }
    return out;
  }
  return template;
}

function customResult(c: CustomProtocol, body: unknown): JobState {
  const value = pick(body, c.result);
  if (typeof value !== "string" || !value) return { status: "failed", reason: `在返回里的 ${c.result} 没有找到结果` };
  if (c.resultType === "base64") return { status: "done", base64: value.replace(/^data:[^,]+,/, "") };
  if (c.resultType === "text") return { status: "done", text: value };
  return { status: "done", url: value };
}

const custom: Protocol = {
  id: "custom",
  label: "自己写格式",
  note: "没有内置协议的接口，用一份 JSON 描述请求发到哪、带什么、结果在哪。",
  modes: [],
  create(input, config) {
    const c = readCustom(config);
    const images = input.images.map((i) => dataUrl(i.data));
    const vars: Record<string, unknown> = {
      model: input.model,
      prompt: input.prompt,
      seconds: input.seconds,
      ratio: input.ratio,
      resolution: input.resolution,
      size: videoSize(input.ratio, input.resolution),
      voice: input.voice,
      speed: input.speed,
      instructions: input.instructions,
      image: images[0],
      image_base64: input.images[0]?.data.base64,
      last_image: last(input) ? dataUrl(last(input)!.data) : undefined,
      images,
      audio: input.audio ? dataUrl(input.audio) : undefined,
      video: input.video ? dataUrl(input.video) : undefined,
      video_base64: input.video?.base64,
      tool: input.tool,
      from: input.range?.from,
      to: input.range?.to,
      seed: input.seed,
      lyrics: input.lyrics,
    };
    return { method: c.create.method ?? "POST", path: String(fill(c.create.path, vars)), headers: c.create.headers, json: c.create.method === "GET" ? undefined : fill(c.create.body ?? {}, vars), binary: c.resultType === "file" && !c.jobId };
  },
  created(body, _input, config) {
    const c = readCustom(config);
    if (!c.jobId) return customResult(c, body);
    const id = pick(body, c.jobId);
    if (typeof id !== "string" && typeof id !== "number") throw new ProtocolError(`在返回里的 ${c.jobId} 没有找到任务编号：${JSON.stringify(body).slice(0, 300)}`);
    return { jobId: String(id) };
  },
  poll(jobId, config) {
    const c = readCustom(config);
    return { method: "GET", path: String(fill(c.poll!.path, { jobId: encodeURIComponent(jobId) })), headers: c.poll!.headers };
  },
  polled(body, _jobId, config) {
    const c = readCustom(config);
    const status = String(pick(body, c.status) ?? "");
    if (c.failed!.includes(status)) return { status: "failed", reason: `状态是 ${status}` };
    if (c.done!.includes(status)) return customResult(c, body);
    return { status: "pending" };
  },
};

export const PROTOCOLS: Record<string, Protocol> = { videos, ark, kling, speech, custom };

/** 一份能直接改的自定义格式示例，界面上当起点用。 */
export const CUSTOM_EXAMPLE: CustomProtocol = {
  create: { path: "/music/generations", body: { model: "{model}", prompt: "{prompt}", duration: "{seconds}" } },
  jobId: "id",
  poll: { path: "/music/generations/{jobId}" },
  status: "status",
  done: ["succeeded"],
  failed: ["failed"],
  result: "audio_url",
  resultType: "url",
};
