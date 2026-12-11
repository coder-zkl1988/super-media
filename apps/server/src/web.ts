import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { htmlToText, readSearchResults } from "@super-media/core";

/** 读网页没成。message 是给用户看的原因。 */
export class PageError extends Error {}

/** 这个地址是不是指向本机或者内网。搜出来的、别人给的网址不许读这些地方。 */
export function isPrivateAddress(address: string): boolean {
  const a = address.toLowerCase().replace(/^\[|\]$/g, "");
  if (isIP(a) === 4) {
    const [x, y] = a.split(".").map(Number) as [number, number];
    return x === 0 || x === 10 || x === 127 || (x === 169 && y === 254) || (x === 172 && y >= 16 && y <= 31) || (x === 192 && y === 168) || (x === 100 && y >= 64 && y <= 127) || x >= 224;
  }
  if (isIP(a) === 6) {
    if (a.startsWith("::ffff:")) return isPrivateAddress(a.slice(7));
    return a === "::" || a === "::1" || a.startsWith("fc") || a.startsWith("fd") || a.startsWith("fe8") || a.startsWith("fe9") || a.startsWith("fea") || a.startsWith("feb");
  }
  return true;
}

async function guard(url: URL, allowPrivate: boolean): Promise<void> {
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new PageError("只能读 http 或 https 的网址。");
  if (allowPrivate) return;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = isIP(host) ? [host] : (await lookup(host, { all: true }).catch(() => [])).map((x) => x.address);
  if (addresses.length === 0) throw new PageError("找不到这个网站。");
  if (addresses.some(isPrivateAddress)) throw new PageError("这个网址指向本机或者内网，不读。");
}

async function get(address: string, options: { allowPrivate: boolean; timeoutMs: number; maxBytes: number; accept: string }): Promise<{ type: string; body: string; url: string }> {
  const page = await fetchBytes(address, options);
  const charset = /charset=["']?([\w-]+)/.exec(page.type)?.[1] ?? /<meta[^>]+charset=["']?([\w-]+)/i.exec(page.bytes.subarray(0, 2048).toString("latin1"))?.[1] ?? "utf-8";
  let body: string;
  try {
    body = new TextDecoder(charset).decode(page.bytes);
  } catch {
    body = new TextDecoder("utf-8").decode(page.bytes);
  }
  return { type: page.type, body, url: page.url };
}

/** 取一个地址的原始字节：只认 http/https，每跳一次都重新查是不是本机或内网，超过 maxBytes 就报错（tooBig 为真时）或者截断。 */
async function fetchBytes(address: string, options: { allowPrivate: boolean; timeoutMs: number; maxBytes: number; accept: string; tooBig?: boolean }): Promise<{ type: string; bytes: Buffer; url: string }> {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    throw new PageError("这不是一个网址。");
  }
  const signal = AbortSignal.timeout(options.timeoutMs);
  try {
    // 跳转自己跟，每跳一次都重新查一遍是不是内网。
    for (let hop = 0; hop < 4; hop += 1) {
      await guard(url, options.allowPrivate);
      const res = await fetch(url, { redirect: "manual", signal, headers: { Accept: options.accept, "User-Agent": "super-media/0.1 (local research reader)" } });
      if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
        await res.body?.cancel();
        url = new URL(res.headers.get("location")!, url);
        continue;
      }
      if (!res.ok) throw new PageError(`网站回了 ${res.status}。`);
      const type = (res.headers.get("content-type") ?? "").toLowerCase();
      const chunks: Uint8Array[] = [];
      let size = 0;
      const reader = res.body?.getReader();
      while (reader) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        size += value.length;
        if (size >= options.maxBytes) {
          await reader.cancel();
          if (options.tooBig) throw new PageError(`文件超过 ${Math.round(options.maxBytes / 1024 / 1024)}MB，太大了。`);
          break;
        }
      }
      return { type, bytes: Buffer.concat(chunks).subarray(0, options.maxBytes), url: url.href };
    }
    throw new PageError("跳转太多次了。");
  } catch (error) {
    if (error instanceof PageError) throw error;
    throw new PageError(signal.aborted ? "等了太久没有回应。" : "连不上这个网站。");
  }
}

/** 读一个网页，变成纯文字。不执行网页里的任何东西。 */
export async function readPage(address: string, options: { allowPrivate?: boolean; maxChars?: number } = {}): Promise<{ title: string; text: string; url: string }> {
  const page = await get(address, { allowPrivate: options.allowPrivate === true, timeoutMs: 12_000, maxBytes: 1_500_000, accept: "text/html,application/xhtml+xml,text/plain;q=0.9" });
  if (!/text\/html|xhtml|text\/plain/.test(page.type)) throw new PageError("这不是一个能读的网页（可能是图片、视频或者文件）。");
  const read = /text\/plain/.test(page.type) ? { title: "", text: page.body.slice(0, options.maxChars ?? 4000) } : htmlToText(page.body, options.maxChars ?? 4000);
  if (read.text.replace(/\s/g, "").length < 80) throw new PageError("这个网页里读不出多少字（可能要登录，或者内容是脚本加载的）。");
  return { ...read, url: page.url };
}

/** 读一个网页的原始 HTML，只当文字用、不执行。做产品介绍时要从里面挑标题、简介、小标题。 */
export async function readHtml(address: string, options: { allowPrivate?: boolean } = {}): Promise<{ html: string; url: string }> {
  const page = await get(address, { allowPrivate: options.allowPrivate === true, timeoutMs: 12_000, maxBytes: 2_000_000, accept: "text/html,application/xhtml+xml" });
  if (!/text\/html|xhtml/.test(page.type)) throw new PageError("这个网址给的不是网页（可能是图片、视频或者文件）。");
  return { html: page.body, url: page.url };
}

/**
 * 读一个返回 JSON 的地址（提示词库的来源）。地址是用户自己填的，可以在本机或局域网里，所以不拦内网。
 * 最多 2MB、12 秒。
 */
export async function readJson(address: string): Promise<unknown> {
  const page = await get(address, { allowPrivate: true, timeoutMs: 12_000, maxBytes: 2_000_000, accept: "application/json" });
  try {
    return JSON.parse(page.body);
  } catch {
    throw new PageError("这个地址回的不是 JSON。");
  }
}

/**
 * 用用户自己配的搜索服务搜一下。地址里的 {q} 换成要搜的话。
 * 搜索服务是用户自己填的，可以在本机（比如自己跑的 SearXNG），所以不拦内网。
 */
export async function search(template: string, query: string, max = 3): Promise<Array<{ url: string; title: string; snippet: string }>> {
  if (!template.includes("{q}")) throw new PageError("搜索地址里要有 {q}，它会被换成要搜的话。");
  const page = await get(template.replaceAll("{q}", encodeURIComponent(query)), { allowPrivate: true, timeoutMs: 12_000, maxBytes: 2_000_000, accept: "application/json" });
  let json: unknown;
  try {
    json = JSON.parse(page.body);
  } catch {
    throw new PageError("搜索服务回的不是 JSON。地址要指向它的 JSON 接口（SearXNG 是在地址后面加 format=json）。");
  }
  return readSearchResults(json, max);
}

/**
 * 取一个媒体文件（从网址导入素材用）：同样只认 http/https、不进本机和内网，最多 300MB、5 分钟。
 * 是不是视频、声音、图片由调用的地方看文件本身判断，不信网站说的类型。
 */
export async function readFile(address: string, options: { allowPrivate?: boolean; maxBytes?: number } = {}): Promise<{ type: string; bytes: Buffer; url: string }> {
  return fetchBytes(address, { allowPrivate: options.allowPrivate === true, timeoutMs: 300_000, maxBytes: options.maxBytes ?? 300 * 1024 * 1024, accept: "video/*,audio/*,image/*,*/*;q=0.5", tooBig: true });
}
