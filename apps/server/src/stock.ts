import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { STOCK_PROVIDERS, arcOrder, fitOf, keepParts, pickManifestFile, readFreezes, readMediaInfo, readMotion, readStockHits, stockRequest, type Footage, type StockHit, type StockProvider, type Timeline } from "@super-media/core";
import { PageError, readFile } from "./web";
import { ApiError } from "./openai";
import type { Store } from "./store";
import { RequestError, type TaskManager } from "./tasks";
import type { TimelineManager } from "./timeline";

const BASES: Record<StockProvider, string> = { pexels: "https://api.pexels.com", pixabay: "https://pixabay.com", archive: "https://archive.org", nasa: "https://images-api.nasa.gov", commons: "https://commons.wikimedia.org", freesound: "https://freesound.org", jamendo: "https://api.jamendo.com", mine: "", link: "" };
const NAMES = "Pexels、Pixabay、Internet Archive、NASA 影像库、维基共享资源、Freesound 和 Jamendo";
/** 能搜的站：不包括“我的素材”和“网址导入”。 */
const searchable = (provider: string): provider is StockProvider => provider in STOCK_PROVIDERS && STOCK_PROVIDERS[provider as StockProvider].kind !== "own";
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
  status(): Partial<Record<StockProvider, { hint: string }>> {
    // 只列要密钥的那几家；不要密钥的（公共档案、航天影像、百科共享）和“我的素材”不在这里。
    return Object.fromEntries((Object.keys(STOCK_PROVIDERS) as StockProvider[]).filter((p) => !STOCK_PROVIDERS[p].keyless).map((p) => [p, { hint: this.store.keyHint(secret(p)) }]));
  }

  setKey(provider: string, key: string): void {
    if (!searchable(provider) || STOCK_PROVIDERS[provider].keyless) throw new RequestError(`只有 Pexels、Pixabay、Freesound 和 Jamendo 要密钥。`);
    const value = key.trim();
    if (value.length > 200) throw new RequestError("这个密钥太长了，不像是对的。");
    this.store.setKey(secret(provider as StockProvider), value || null);
    this.tasks.emit("change");
  }

  /**
   * 去一个站搜。extra 是模型给的近义词和英文搜索词（“按意思找”时有）：用 search 去搜，
   * 再把每条结果的标题、标签和要找的词对一遍，标上很贴 / 较贴 / 一般，贴的排前面。
   */
  async search(input: { provider: string; query: string; orientation: string; search?: string; extra?: string[] }): Promise<Array<Omit<StockHit, "file"> & { fit: { score: number; label: string } }>> {
    if (!searchable(input.provider)) throw new RequestError(`只接了 ${NAMES}。`);
    const provider = input.provider;
    const query = input.query.trim();
    if (!query) throw new RequestError(STOCK_PROVIDERS[provider].kind === "audio" ? "写几个词说说要找什么声音。" : "写几个词说说要找什么画面。");
    const key = STOCK_PROVIDERS[provider].keyless ? "" : this.store.key(secret(provider));
    if (!key && !STOCK_PROVIDERS[provider].keyless) throw new RequestError(`还没填 ${STOCK_PROVIDERS[provider].label} 的密钥。去它的网站免费申请一个，填在上面。`);
    const orientation = input.orientation === "landscape" || input.orientation === "portrait" ? input.orientation : "any";
    const request = stockRequest(provider, this.bases[provider] ?? BASES[provider], key ?? "", (input.search ?? "").trim() || query, orientation);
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
      hits = readStockHits(provider, JSON.parse(body), orientation, { allowHttp: !!this.bases[provider], base: this.bases[provider] });
    } catch {
      throw new ApiError(`${STOCK_PROVIDERS[provider].label} 返回的不是 JSON`, response.status, body.slice(0, 1000));
    }
    for (const hit of hits) this.recent.set(`${provider}:${hit.id}`, { hit, query });
    // 只记最近的几百条，够导入用就行。
    for (const k of [...this.recent.keys()].slice(0, Math.max(0, this.recent.size - 400))) this.recent.delete(k);
    const extra = (input.extra ?? []).filter((x) => typeof x === "string").slice(0, 12);
    const ranked = hits.map((hit, rank) => ({ hit, rank, fit: fitOf(query, hit.words, extra, input.search ?? "") }));
    ranked.sort((a, b) => b.fit.score - a.fit.score || a.rank - b.rank);
    return ranked.map(({ hit: { file: _file, ...rest }, fit }) => ({ ...rest, fit }));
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
    const fileUrl = hit.manifest ? await this.resolve(hit) : hit.file;
    let response: Response;
    try {
      response = await fetch(fileUrl, { signal: AbortSignal.timeout(300_000) });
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
      ...(audio ? { kind: "audio" as const, title: hit.title, credit: hit.credit ?? true } : hit.title ? { title: hit.title } : {}),
      ...(!audio && hit.credit !== undefined ? { credit: hit.credit } : {}),
      ...(hit.commercial !== undefined ? { commercial: hit.commercial } : {}),
      ...(hit.noDerivs ? { noDerivs: true } : {}),
    };
    this.store.data.footage.unshift(footage);
    this.store.save();
    this.tasks.emit("change");
    return footage;
  }

  /** NASA、Internet Archive：先取那份文件清单，再挑一个视频文件。只认清单所在网站给的地址。 */
  private async resolve(hit: StockHit): Promise<string> {
    const label = STOCK_PROVIDERS[hit.provider].label;
    let body: unknown;
    try {
      const res = await fetch(hit.file, { signal: AbortSignal.timeout(30_000) });
      if (!res.ok) throw new Error(`返回 ${res.status}`);
      body = await res.json();
    } catch (error) {
      throw new ApiError(`${label} 的文件清单取不下来：${(error as Error).message}`, null);
    }
    const file = pickManifestFile(hit.provider, hit.file, body, { allowHttp: !!this.bases[hit.provider] });
    if (!file) throw new RequestError(`${label} 这一条里没有能用的 MP4 文件（可能只有别的格式，或者太大）。换一条。`);
    if (new URL(file).host !== new URL(hit.file).host) throw new ApiError(`${label} 给的文件不在它自己的网站上，不下载。`, null);
    return file;
  }

  /** 自己传的、录的、从参考片里提出来的：记成“我的素材”。录屏顺便找出画面停住的地方。 */
  async addOwn(input: { projectId: string; src: string; name: string; recording?: boolean; title?: string; author?: string; license?: string }): Promise<Footage> {
    if (!this.store.data.projects.some((p) => p.id === input.projectId)) throw new RequestError("找不到这个项目。");
    let info = await this.timelines.probe(input.src);
    // 浏览器录的 WebM 文件头里没写总长度，剪辑和找停顿都要长度：用 ffmpeg 原样重新封装一遍（不重新编码）。
    if (input.recording && info.kind === "video" && this.timelines.ffmpeg.available) {
      const name = `rec-${randomUUID()}.webm`;
      await this.timelines.run(["-hide_banner", "-loglevel", "error", "-y", "-i", this.tasks.mediaFile(input.src), "-c", "copy", join(this.store.mediaDir, name)]).catch(() => "");
      const remuxed = await this.timelines.probe(`/media/${name}`).catch(() => null);
      if (remuxed?.kind === "video" && remuxed.seconds) {
        input = { ...input, src: `/media/${name}` };
        info = remuxed;
      }
    }
    if (info.kind !== "video" && info.kind !== "audio" && info.kind !== "image") throw new RequestError("这不是视频、声音或者图片文件。");
    const pauses = input.recording && info.kind === "video" && info.seconds && this.timelines.ffmpeg.available ? readFreezes(await this.timelines.run(["-hide_banner", "-i", this.tasks.mediaFile(input.src), "-map", "0:v:0", "-vf", "freezedetect=n=0.003:d=1.5", "-f", "null", "-"]), info.seconds) : undefined;
    return this.save({ projectId: input.projectId, provider: "mine", src: input.src, info, name: input.name, query: input.recording ? "录屏" : "自己传的", ...(input.title ? { title: input.title } : {}), ...(input.author ? { author: input.author } : {}), ...(input.license ? { license: input.license } : {}), ...(pauses ? { pauses, recording: true } : input.recording ? { recording: true } : {}) });
  }

  /** 从网址导入一个文件（直接的视频、声音、图片地址）。网页不收：视频网站上的片子不下载（决定 127）。 */
  async fromUrl(input: { projectId: string; url: string; allowPrivate?: boolean }): Promise<Footage> {
    if (!this.store.data.projects.some((p) => p.id === input.projectId)) throw new RequestError("找不到这个项目。");
    if (!/^https?:\/\//i.test(input.url.trim())) throw new RequestError("贴一个 http:// 或 https:// 开头的文件地址。");
    let file: { type: string; bytes: Buffer; url: string };
    try {
      file = await readFile(input.url.trim(), { allowPrivate: input.allowPrivate });
    } catch (error) {
      throw error instanceof PageError ? new RequestError(`没取到：${error.message}`) : error;
    }
    const info = readMediaInfo(file.bytes);
    if (!info) throw new RequestError(/html/i.test(file.type) ? "这是一个网页，不是视频、声音或图片文件。视频网站上的片子本程序不下载；能拿到直接的文件地址（.mp4、.mp3、.jpg 这种）再贴。" : "取回来的不是视频、声音或者图片文件。");
    const name = `link-${randomUUID()}.${info.ext}`;
    writeFileSync(join(this.store.mediaDir, name), file.bytes);
    const probed = await this.timelines.probe(`/media/${name}`).catch(() => null);
    const base = decodeURIComponent(new URL(file.url).pathname.split("/").pop() || "网址导入").slice(0, 60);
    return this.save({ projectId: input.projectId, provider: "link", src: `/media/${name}`, info: probed ?? { kind: info.kind, seconds: info.seconds, width: null, height: null }, name: base, query: base, pageUrl: file.url });
  }

  private save(input: { projectId: string; provider: "mine" | "link"; src: string; info: { kind: string; seconds?: number | null; width?: number | null; height?: number | null }; name: string; query: string; title?: string; pageUrl?: string; pauses?: Array<[number, number]>; recording?: boolean; author?: string; license?: string }): Footage {
    const meta = STOCK_PROVIDERS[input.provider];
    const footage: Footage = {
      id: randomUUID().slice(0, 8),
      projectId: input.projectId,
      url: input.src,
      provider: input.provider,
      stockId: input.src,
      author: input.author ?? (input.provider === "mine" ? "你" : (() => { try { return new URL(input.pageUrl!).hostname; } catch { return "网址"; } })()),
      authorUrl: "",
      pageUrl: input.pageUrl ?? "",
      license: input.license ?? meta.license,
      licenseUrl: "",
      query: input.query.slice(0, 100),
      seconds: input.info.seconds ?? null,
      width: input.info.width ?? null,
      height: input.info.height ?? null,
      importedAt: new Date().toISOString(),
      title: (input.title ?? input.name).slice(0, 80),
      // 自己的不用署名；别人的（从参考片里提的音乐）要。
      credit: !!input.license,
      ...(input.info.kind === "audio" ? { kind: "audio" as const } : input.info.kind === "image" ? { kind: "image" as const } : {}),
      ...(input.pauses ? { pauses: input.pauses } : {}),
      ...(input.recording ? { recording: true } : {}),
    };
    this.store.data.footage.unshift(footage);
    this.store.save();
    this.tasks.emit("change");
    return footage;
  }

  /** 量一条视频素材画面动得多不多（前 30 秒，每秒 4 帧）。量过的记在素材上。 */
  private async energy(f: Footage): Promise<number | null> {
    if (f.kind) return null;
    const cached = (f as Footage & { energy?: number | null }).energy;
    if (cached !== undefined) return cached;
    const log = await this.timelines.run(["-hide_banner", "-t", "30", "-i", this.tasks.mediaFile(f.url), "-an", "-vf", "fps=4,scale=160:-2,format=gray,tblend=all_mode=difference,signalstats,metadata=print:key=lavfi.signalstats.YAVG", "-f", "null", "-"]);
    const value = readMotion(log);
    (f as Footage & { energy?: number | null }).energy = value;
    return value;
  }

  /**
   * 把挑好的几条素材放进时间线：按情绪起伏排（画面从静到动，最后落回最静的一条），或者照挑的顺序。
   * 视频接在画面轨上，录屏跳过停住的地方，图片每张 4 秒；声音从头垫在声音轨上。没给时间线就新建一条。
   */
  async arrange(input: { projectId: string; ids: string[]; timelineId?: string; order: "arc" | "picked" }): Promise<{ timeline: Timeline; order: Array<{ id: string; name: string; energy: number | null }> }> {
    const items = input.ids.map((x) => this.store.data.footage.find((f) => f.id === x && f.projectId === input.projectId)).filter((f): f is Footage => !!f);
    if (!items.length) throw new RequestError("先挑几条素材。");
    if (items.length > 60) throw new RequestError("一次最多 60 条。");
    if (!this.timelines.ffmpeg.available && input.order === "arc") throw new RequestError("按情绪排要用 ffmpeg 量画面，这台电脑上没有找到。可以先照挑的顺序放。");
    const pictures = items.filter((f) => f.kind !== "audio");
    const sounds = items.filter((f) => f.kind === "audio");
    const measured = await Promise.all(pictures.map(async (f) => ({ f, energy: input.order === "arc" ? await this.energy(f) : null })));
    const ordered = input.order === "arc" ? arcOrder(measured) : measured;
    const first = pictures.find((f) => f.width && f.height);
    const timeline = input.timelineId ? this.timelines.find(input.timelineId) : this.timelines.create(input.projectId, "找素材 · 按情绪排", first ? `${first.width}:${first.height}` : "16:9");
    if (timeline.projectId !== input.projectId) throw new RequestError("这条时间线不在这个项目里。");
    const round = (n: number) => Math.round(n * 1000) / 1000;
    let at = timeline.clips.filter((c) => c.trackId === "v1").reduce((end, c) => Math.max(end, c.start + c.duration), 0);
    const ops: unknown[] = [];
    for (const { f } of ordered) {
      const name = (f.title ?? f.query).slice(0, 16) || "素材";
      if (f.kind === "image") {
        ops.push({ type: "add_clip", kind: "image", src: f.url, trackId: "v1", start: round(at), duration: 4, name });
        at += 4;
        continue;
      }
      const info = await this.timelines.probe(f.url).catch(() => null);
      const seconds = info?.seconds ?? f.seconds;
      if (!seconds) continue;
      for (const [a, b] of f.pauses?.length ? keepParts(seconds, f.pauses) : [[0, seconds] as [number, number]]) {
        ops.push({ type: "add_clip", kind: "video", src: f.url, trackId: "v1", start: round(at), duration: round(b - a), offset: round(a), sourceDuration: seconds, hasAudio: info?.hasAudio ?? false, name });
        at += b - a;
      }
    }
    let soundAt = 0;
    for (const f of sounds) {
      const seconds = (await this.timelines.probe(f.url).catch(() => null))?.seconds ?? f.seconds;
      if (!seconds) continue;
      ops.push({ type: "add_clip", kind: "audio", src: f.url, trackId: "a1", start: round(soundAt), sourceDuration: seconds, name: (f.title ?? f.query).slice(0, 16) });
      soundAt += seconds;
    }
    if (!ops.length) throw new RequestError("挑的素材都读不出长度。");
    const done = this.timelines.apply(timeline.id, ops);
    if (!input.timelineId) this.timelines.forget(timeline.id);
    this.store.save();
    return { timeline: done, order: ordered.map(({ f, energy }) => ({ id: f.id, name: f.title ?? f.query, energy })) };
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
