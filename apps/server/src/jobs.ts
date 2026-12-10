import { PROTOCOLS, ProtocolError, type JobInput, type JobState, type Wire } from "@super-media/core";
import { ApiError, type Endpoint } from "./openai";

export interface JobResult {
  bytes?: Uint8Array;
  /** 结果是一段文字（比如克隆出来的音色编号）。 */
  text?: string;
}

/** 发一个协议拼好的请求。返回 JSON，或者（binary 时）文件内容。 */
export async function send(endpoint: Endpoint, wire: Wire, signal: AbortSignal, timeoutMs = 300_000): Promise<{ json?: unknown; bytes?: Uint8Array }> {
  const url = /^https?:\/\//i.test(wire.path) ? wire.path : endpoint.baseUrl.replace(/\/+$/, "") + wire.path;
  const timeout = AbortSignal.timeout(timeoutMs);
  const headers: Record<string, string> = { Authorization: `Bearer ${endpoint.apiKey}`, ...wire.headers };
  let body: FormData | string | undefined;
  if (wire.form) {
    const form = new FormData();
    for (const part of wire.form) {
      if ("file" in part) form.append(part.name, new Blob([Buffer.from(part.file.base64, "base64")], { type: part.file.type }), part.filename);
      else form.append(part.name, part.value);
    }
    body = form;
  } else if (wire.json !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(wire.json);
  }
  let response: Response;
  try {
    response = await fetch(url, { method: wire.method, headers, body, signal: AbortSignal.any([signal, timeout]) });
  } catch (error) {
    if (signal.aborted) throw new ApiError("已取消", null);
    if (timeout.aborted) throw new ApiError(`等了 ${Math.round(timeoutMs / 1000)} 秒没有回应`, null);
    throw new ApiError(`连不上 ${url}：${(error as Error).message}`, null);
  }
  if (!response.ok) throw new ApiError(`模型服务返回 ${response.status}`, response.status, (await response.text()).slice(0, 2000));
  // 说好返回文件的接口，出错时常常回一段 JSON。当成文件存下来就成了一个打不开的文件，所以先看一眼。
  if (wire.binary && !(response.headers.get("content-type") ?? "").includes("json")) return { bytes: new Uint8Array(await response.arrayBuffer()) };
  const text = await response.text();
  try {
    const json: unknown = JSON.parse(text);
    if (wire.binary) throw new ApiError("模型服务没有返回文件", response.status, text.slice(0, 2000));
    return { json };
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError("模型服务返回的不是 JSON", response.status, text.slice(0, 2000));
  }
}

async function download(url: string, signal: AbortSignal): Promise<Uint8Array> {
  if (!/^https?:\/\//i.test(url)) throw new ApiError("模型服务给的结果地址不是一个网址", null, url.slice(0, 300));
  const timeout = AbortSignal.timeout(600_000);
  const response = await fetch(url, { signal: AbortSignal.any([signal, timeout]) }).catch((error: Error) => {
    throw new ApiError(`生成好了但下载不下来：${error.message}`, null);
  });
  if (!response.ok) throw new ApiError(`生成好了但下载时返回 ${response.status}`, response.status);
  return new Uint8Array(await response.arrayBuffer());
}

export interface JobOptions {
  protocol: string;
  custom?: unknown;
  endpoint: Endpoint;
  input: JobInput;
  signal: AbortSignal;
  pollMs: number;
  /** 已经在模型服务那边建好的任务。有就不再创建，直接接着查。 */
  resume?: string;
  /** 拿到任务编号时立刻告诉调用方，好存下来。 */
  onJob: (jobId: string) => void;
  onProgress?: (percent: number) => void;
  timeoutMs?: number;
}

/** 按协议跑完一个任务：创建，需要的话一直查到结束，然后把结果拿回来。 */
export async function runJob(options: JobOptions): Promise<JobResult> {
  const protocol = PROTOCOLS[options.protocol];
  if (!protocol) throw new ApiError(`不认识的接口格式“${options.protocol}”。去“设置 · 模型与接口”里给这个模型重新选一个。`, null);
  const { endpoint, signal, custom, input } = options;
  try {
    let state: JobState | undefined;
    let jobId = options.resume;
    if (!jobId) {
      const wire = protocol.create(input, custom);
      const sent = await send(endpoint, wire, signal);
      if (sent.bytes) return { bytes: sent.bytes };
      const created = protocol.created(sent.json, input, custom);
      if ("jobId" in created) {
        jobId = created.jobId;
        options.onJob(jobId);
      } else state = created;
    }
    const deadline = Date.now() + (options.timeoutMs ?? 40 * 60_000);
    while (!state || state.status === "pending") {
      if (state?.status === "pending" && state.progress !== undefined) options.onProgress?.(state.progress);
      if (Date.now() > deadline) throw new ApiError("等了很久模型服务还没做完。任务编号已经记下，可以稍后点“再试”接着查。", null);
      if (state) await sleep(options.pollMs, signal);
      state = protocol.polled((await send(endpoint, protocol.poll(jobId!, custom), signal, 60_000)).json, jobId!, custom);
    }
    if (state.status === "failed") throw new ApiError(`模型服务说这次没成功${state.reason ? `：${state.reason}` : ""}`, null);
    if (state.text !== undefined) return { text: state.text };
    if (state.base64) return { bytes: new Uint8Array(Buffer.from(state.base64, "base64")) };
    if (state.download) return { bytes: (await send(endpoint, state.download, signal, 600_000)).bytes };
    if (state.url) return { bytes: await download(state.url, signal) };
    throw new ApiError("模型服务说做完了，但没有给结果", null);
  } catch (error) {
    if (error instanceof ProtocolError) throw new ApiError(error.message, null);
    throw error;
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, ms);
    const abort = () => {
      clearTimeout(timer);
      reject(new ApiError("已取消", null));
    };
    signal.addEventListener("abort", abort, { once: true });
  });
}
