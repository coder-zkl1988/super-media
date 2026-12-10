import type { ChatMessage } from "@super-media/core";

/** 调用模型服务失败。raw 是对方返回的原文，界面会原样给用户看。 */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    readonly raw?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export interface Endpoint {
  baseUrl: string;
  apiKey: string;
}

interface CallOptions {
  method?: "GET" | "POST";
  body?: unknown;
  /** 带文件的请求用表单发，这时不传 body。 */
  form?: FormData;
  timeoutMs: number;
  signal?: AbortSignal;
}

async function call(endpoint: Endpoint, path: string, options: CallOptions): Promise<unknown> {
  const url = endpoint.baseUrl.replace(/\/+$/, "") + path;
  const timeout = AbortSignal.timeout(options.timeoutMs);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  let response: Response;
  try {
    response = await fetch(url, {
      method: options.method ?? "POST",
      // 表单的 Content-Type 带分隔符，要让 fetch 自己写。
      headers: options.form ? { Authorization: `Bearer ${endpoint.apiKey}` } : { Authorization: `Bearer ${endpoint.apiKey}`, "Content-Type": "application/json" },
      body: options.form ?? (options.body === undefined ? undefined : JSON.stringify(options.body)),
      signal,
    });
  } catch (error) {
    if (options.signal?.aborted) throw new ApiError("已取消", null);
    if (timeout.aborted) throw new ApiError(`等了 ${Math.round(options.timeoutMs / 1000)} 秒没有回应`, null);
    throw new ApiError(`连不上 ${url}：${(error as Error).message}`, null);
  }
  const text = await response.text();
  if (!response.ok) {
    throw new ApiError(`模型服务返回 ${response.status}`, response.status, text.slice(0, 2000));
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new ApiError("模型服务返回的不是 JSON", response.status, text.slice(0, 2000));
  }
}

/** 列出这个接口下的模型名。 */
export async function listModels(endpoint: Endpoint): Promise<string[]> {
  const body = (await call(endpoint, "/models", { method: "GET", timeoutMs: 20_000 })) as { data?: Array<{ id?: unknown }> };
  if (!Array.isArray(body.data)) throw new ApiError("模型列表的格式不认识", 200, JSON.stringify(body).slice(0, 2000));
  return body.data.map((m) => m.id).filter((id): id is string => typeof id === "string" && id !== "").sort();
}

export interface ChatTool {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export type ChatContent = string | Array<{ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } }>;

export interface ChatResult {
  text: string;
  toolCalls: Array<{ id: string; name: string; arguments: string }>;
}

/** 发给对话接口的一条消息。带工具调用的多轮对话需要 tool_calls 和 tool 角色，所以这里不收得太紧。 */
export type WireMessage =
  | { role: "system" | "user"; content: ChatContent }
  | { role: "assistant"; content: string | null; tool_calls?: Array<{ id: string; type: "function"; function: { name: string; arguments: string } }> }
  | { role: "tool"; tool_call_id: string; content: string };

export async function chat(
  endpoint: Endpoint,
  model: string,
  messages: Array<{ role: ChatMessage["role"]; content: ChatContent }> | WireMessage[],
  options: { tools?: ChatTool[]; signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<ChatResult> {
  // 不传 max_tokens：新旧接口对这个参数的名字不一致，传错会直接报 400。
  const body = (await call(endpoint, "/chat/completions", {
    body: { model, messages, ...(options.tools ? { tools: options.tools } : {}) },
    timeoutMs: options.timeoutMs ?? 60_000,
    signal: options.signal,
  })) as { choices?: Array<{ message?: { content?: unknown; tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }> } }> };
  const message = body.choices?.[0]?.message;
  if (!message) throw new ApiError("对话接口没有返回内容", 200, JSON.stringify(body).slice(0, 2000));
  return {
    text: typeof message.content === "string" ? message.content : "",
    // 有的兼容接口不给调用编号，自己补一个，后面回传结果时要对得上。
    toolCalls: (message.tool_calls ?? []).map((c, i) => ({ id: c.id || `call_${Date.now()}_${i}`, name: c.function?.name ?? "", arguments: c.function?.arguments ?? "" })),
  };
}

export interface GeneratedImage {
  bytes: Uint8Array;
}

/**
 * 出图。接口可能返回 base64，也可能返回一个地址，两种都接。
 * 不传 response_format：较新的图片模型不认这个参数。
 * 有的模型一次只出一张，所以拿到的不够数时再补请求，直到够数或者不再有进展。
 */
/**
 * 画质参数只发给明确认它的模型：gpt-image 系列收 quality=high，dall-e-3 收 quality=hd。
 * 别的兼容接口不一定认，乱发可能被拒，所以不发，按模型自己的默认出。
 */
export function imageQuality(model: string, quality: "standard" | "high" | undefined): string | undefined {
  if (quality !== "high") return undefined;
  if (/gpt-image/i.test(model)) return "high";
  if (/dall-e-3/i.test(model)) return "hd";
  return undefined;
}

export async function generateImages(
  endpoint: Endpoint,
  request: { model: string; prompt: string; count: number; size: string; quality?: "standard" | "high" },
  signal?: AbortSignal,
): Promise<GeneratedImage[]> {
  const quality = imageQuality(request.model, request.quality);
  const images: GeneratedImage[] = [];
  let attempts = 0;
  while (images.length < request.count && attempts < request.count + 1) {
    attempts += 1;
    const want = attempts === 1 ? request.count : 1;
    const body = (await call(endpoint, "/images/generations", {
      body: { model: request.model, prompt: request.prompt, n: want, size: request.size, ...(quality ? { quality } : {}) },
      timeoutMs: 300_000,
      signal,
    })) as { data?: Array<{ b64_json?: unknown; url?: unknown }> };
    if (!Array.isArray(body.data) || body.data.length === 0) {
      throw new ApiError("出图接口没有返回图片", 200, JSON.stringify(body).slice(0, 2000));
    }
    for (const item of body.data) {
      if (images.length >= request.count) break;
      images.push(await readImage(item, signal));
    }
  }
  return images;
}

async function readImage(item: { b64_json?: unknown; url?: unknown }, signal?: AbortSignal): Promise<GeneratedImage> {
  if (typeof item.b64_json === "string") return { bytes: new Uint8Array(Buffer.from(item.b64_json, "base64")) };
  if (typeof item.url === "string" && /^https?:\/\//.test(item.url)) return { bytes: await download(item.url, signal) };
  throw new ApiError("出图接口返回的图片既没有数据也没有地址", 200, JSON.stringify(item).slice(0, 500));
}

/**
 * 改图：把一张已有的图（可以带涂抹区域）和一句话发给 /images/edits。
 * 用表单上传文件，这是各家兼容接口支持得最广的写法。
 * mask 里透明的地方是要改的；不带 mask 时，原图里透明的地方会被补上（扩图靠这个）。
 */
export async function editImages(
  endpoint: Endpoint,
  request: { model: string; prompt: string; count: number; size: string; image: Uint8Array; imageType: string; mask?: Uint8Array; more?: Array<{ bytes: Uint8Array; type: string }> },
  signal?: AbortSignal,
): Promise<GeneratedImage[]> {
  const images: GeneratedImage[] = [];
  let attempts = 0;
  while (images.length < request.count && attempts < request.count + 1) {
    attempts += 1;
    const form = new FormData();
    form.set("model", request.model);
    form.set("prompt", request.prompt);
    form.set("n", String(attempts === 1 ? request.count : 1));
    form.set("size", request.size);
    const name = (type: string, i: number) => `image${i || ""}.${type === "image/jpeg" ? "jpg" : "png"}`;
    if (request.more?.length) {
      // 多张图时字段名带方括号，这是接口对“一组图”的写法。
      form.append("image[]", new Blob([request.image], { type: request.imageType }), name(request.imageType, 0));
      request.more.forEach((m, i) => form.append("image[]", new Blob([m.bytes], { type: m.type }), name(m.type, i + 1)));
    } else {
      form.set("image", new Blob([request.image], { type: request.imageType }), name(request.imageType, 0));
    }
    if (request.mask) form.set("mask", new Blob([request.mask], { type: "image/png" }), "mask.png");
    const body = (await call(endpoint, "/images/edits", { form, timeoutMs: 300_000, signal })) as { data?: Array<{ b64_json?: unknown; url?: unknown }> };
    if (!Array.isArray(body.data) || body.data.length === 0) throw new ApiError("改图接口没有返回图片", 200, JSON.stringify(body).slice(0, 2000));
    for (const item of body.data) {
      if (images.length >= request.count) break;
      images.push(await readImage(item, signal));
    }
  }
  return images;
}

async function download(url: string, signal?: AbortSignal): Promise<Uint8Array> {
  const timeout = AbortSignal.timeout(120_000);
  const response = await fetch(url, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout }).catch((error: Error) => {
    throw new ApiError(`图片生成了但下载不下来：${error.message}`, null);
  });
  if (!response.ok) throw new ApiError(`图片生成了但下载时返回 ${response.status}`, response.status);
  return new Uint8Array(await response.arrayBuffer());
}
