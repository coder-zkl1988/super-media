import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { STOCK_PROVIDERS, readMediaInfo, readStockHits, stockRequest, type Footage, type StockHit, type StockProvider } from "@super-media/core";
import { ApiError } from "./openai";
import type { Store } from "./store";
import { RequestError, type TaskManager } from "./tasks";
import type { TimelineManager } from "./timeline";

const BASES: Record<StockProvider, string> = { pexels: "https://api.pexels.com", pixabay: "https://pixabay.com", freesound: "https://freesound.org", jamendo: "https://api.jamendo.com" };
const NAMES = "Pexels、Pixabay、Freesound 和 Jamendo";
const MAX_BYTES = 300 * 1024 * 1024;
const secret = (provider: StockProvider) => `stock:${provider}`;

/**
 * 找免费素材：去素材站搜，挑中的下载到本机素材库，并记下作者、出处和许可。
 *
 * 下载哪个文件由服务端决定：界面只说“要第几条搜索结果”，网址是刚才素材站返回的那一个。
 * 这样本地服务不会被用来去拿任意网址。
 */
export class StockManager {
  /** 最近搜到的结果。界面导入时只报编号，文件地址从这里取。 */
  private recent = new Map<string, { hit: StockHit; query: string }>();

  constructor(
    private store: Store,
    private tasks: TaskManager,
    private timelines: TimelineManager,
    /** 测试时把素材站换成假的。 */
    private bases: Partial<Record<StockProvider, string>> = {},
  ) {}

  /** 给界面看：哪家填了密钥。密钥本身不往外发。 */
  status(): Record<StockProvider, { hint: string }> {
    return Object.fromEntries((Object.keys(STOCK_PROVIDERS) as StockProvider[]).map((p) => [p, { hint: this.store.keyHint(secret(p)) }])) as Record<StockProvider, { hint: string }>;
  }

  setKey(provider: string, key: string): void {
    if (!(provider in STOCK_PROVIDERS)) throw new RequestError(`只接了 ${NAMES}。`);
    const value = key.trim();
    if (value.length > 200) throw new RequestError("这个密钥太长了，不像是对的。");
    this.store.setKey(secret(provider as StockProvider), value || null);
    this.tasks.emit("change");
  }

  async search(input: { provider: string; query: string; orientation: string }): Promise<Array<Omit<StockHit, "file">>> {
    if (!(input.provider in STOCK_PROVIDERS)) throw new RequestError(`只接了 ${NAMES}。`);
    const provider = input.provider as StockProvider;
    const query = input.query.trim();
    if (!query) throw new RequestError(STOCK_PROVIDERS[provider].kind === "audio" ? "写几个词说说要找什么声音。" : "写几个词说说要找什么画面。");
    const key = this.store.key(secret(provider));
    if (!key) throw new RequestError(`还没填 ${STOCK_PROVIDERS[provider].label} 的密钥。去它的网站免费申请一个，填在上面。`);
    const orientation = input.orientation === "landscape" || input.orientation === "portrait" ? input.orientation : "any";
    const request = stockRequest(provider, this.bases[provider] ?? BASES[provider], key, query, orientation);
    let response: Response;
    try {
      response = await fetch(request.url, { headers: request.headers, signal: AbortSignal.timeout(30_000) });
    } catch (error) {
      throw new ApiError(`连不上 ${STOCK_PROVIDERS[provider].label}：${(error as Error).message}`, null);
    }
    const body = await response.text();
    if (!response.ok) throw new ApiError(response.status === 401 || response.status === 403 ? `${STOCK_PROVIDERS[provider].label} 不认这个密钥（${response.status}）。检查一下有没有填错。` : `${STOCK_PROVIDERS[provider].label} 返回 ${response.status}`, response.status, body.slice(0, 1000));
    let hits: StockHit[];
    try {
      hits = readStockHits(provider, JSON.parse(body), orientation, { allowHttp: !!this.bases[provider] });
    } catch {
      throw new ApiError(`${STOCK_PROVIDERS[provider].label} 返回的不是 JSON`, response.status, body.slice(0, 1000));
    }
    for (const hit of hits) this.recent.set(`${provider}:${hit.id}`, { hit, query });
    // 只记最近的几百条，够导入用就行。
    for (const k of [...this.recent.keys()].slice(0, Math.max(0, this.recent.size - 400))) this.recent.delete(k);
    return hits.map(({ file: _file, ...rest }) => rest);
  }

  /** 把一条搜索结果下载到素材库。 */
  async import(input: { projectId: string; provider: string; id: string }): Promise<Footage> {
    if (!this.store.data.projects.some((p) => p.id === input.projectId)) throw new RequestError("找不到这个项目。");
    const found = this.recent.get(`${input.provider}:${input.id}`);
    if (!found) throw new RequestError("这条结果过期了，重新搜一次再导入。");
    const existing = this.store.data.footage.find((f) => f.projectId === input.projectId && f.provider === found.hit.provider && f.stockId === found.hit.id);
    if (existing) return existing;
    const { hit } = found;
    const provider = STOCK_PROVIDERS[hit.provider];
    let response: Response;
    try {
      response = await fetch(hit.file, { signal: AbortSignal.timeout(300_000) });
    } catch (error) {
      throw new ApiError(`素材下载不下来：${(error as Error).message}`, null);
    }
    if (!response.ok || !response.body) throw new ApiError(`素材下载不下来，${provider.label} 返回 ${response.status}`, response.status);
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.length;
      if (size > MAX_BYTES) throw new RequestError("这个素材超过 300MB，太大了。换一条。");
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks);
    // 不信素材站说的类型，看文件本身。
    const info = readMediaInfo(bytes);
    const audio = provider.kind === "audio";
    if (info?.kind !== (audio ? "audio" : "video")) throw new ApiError(audio ? "下载回来的不是音频文件。" : "下载回来的不是视频文件。", response.status);
    const name = `stock-${randomUUID()}.${info.ext}`;
    writeFileSync(join(this.store.mediaDir, name), bytes);
    const probed = await this.timelines.probe(`/media/${name}`).catch(() => null);
    const footage: Footage = {
      id: randomUUID().slice(0, 8),
      projectId: input.projectId,
      url: `/media/${name}`,
      provider: hit.provider,
      stockId: hit.id,
      author: hit.author,
      authorUrl: hit.authorUrl,
      pageUrl: hit.pageUrl,
      // 音乐和音效每一条有自己的许可；视频按整站的。
      license: hit.license ?? provider.license,
      licenseUrl: hit.licenseUrl ?? provider.licenseUrl,
      query: found.query.slice(0, 100),
      seconds: probed?.seconds ?? info.seconds ?? (hit.seconds || null),
      width: audio ? null : (probed?.width ?? (hit.width || null)),
      height: audio ? null : (probed?.height ?? (hit.height || null)),
      importedAt: new Date().toISOString(),
      ...(audio ? { kind: "audio" as const, title: hit.title, credit: hit.credit ?? true } : {}),
    };
    this.store.data.footage.unshift(footage);
    this.store.save();
    this.tasks.emit("change");
    return footage;
  }

  remove(footageId: string): void {
    const before = this.store.data.footage.length;
    this.store.data.footage = this.store.data.footage.filter((f) => f.id !== footageId);
    if (this.store.data.footage.length === before) throw new RequestError("找不到这条素材。");
    // 文件留着：可能已经用在时间线上了。
    this.store.save();
    this.tasks.emit("change");
  }
}
