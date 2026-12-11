import { ccLicense } from "./cine";

/**
 * 素材来源。视频有 Pexels、Pixabay（要密钥），和三个不用密钥的公开接口：Internet Archive（公共档案）、
 * NASA 影像库（航天影像）、维基共享资源（百科共享）；音效是 Freesound，音乐是 Jamendo。
 * mine（自己传的、录的、从参考片里提的）和 link（从网址导入的文件）不是能搜的站，只是素材库里一条素材的来历。
 * 这里把各家的返回整理成同一个样子。具体能怎么用以它们当时的条款为准，不替用户下结论。
 */
export type StockProvider = "pexels" | "pixabay" | "archive" | "nasa" | "commons" | "freesound" | "jamendo" | "mine" | "link";

export const STOCK_PROVIDERS: Record<StockProvider, { label: string; group: string; kind: "video" | "audio" | "own"; keyless?: boolean; keyUrl: string; license: string; licenseUrl: string }> = {
  pexels: { label: "Pexels", group: "免费图库", kind: "video", keyUrl: "https://www.pexels.com/api/", license: "Pexels License", licenseUrl: "https://www.pexels.com/license/" },
  pixabay: { label: "Pixabay", group: "免费图库", kind: "video", keyUrl: "https://pixabay.com/api/docs/", license: "Pixabay Content License", licenseUrl: "https://pixabay.com/service/license-summary/" },
  archive: { label: "Internet Archive", group: "公共档案", kind: "video", keyless: true, keyUrl: "https://archive.org/advancedsearch.php", license: "每一条自己的许可（很多没写）", licenseUrl: "https://help.archive.org/help/rights/" },
  nasa: { label: "NASA 影像库", group: "航天影像", kind: "video", keyless: true, keyUrl: "https://images.nasa.gov/", license: "NASA 媒体使用规定", licenseUrl: "https://www.nasa.gov/nasa-brand-center/images-and-media/" },
  commons: { label: "维基共享资源", group: "百科共享", kind: "video", keyless: true, keyUrl: "https://commons.wikimedia.org/", license: "每个文件自己的许可", licenseUrl: "https://commons.wikimedia.org/wiki/Commons:Reusing_content_outside_Wikimedia" },
  freesound: { label: "Freesound", group: "音效", kind: "audio", keyUrl: "https://freesound.org/apiv2/apply", license: "每一条的知识共享许可", licenseUrl: "https://freesound.org/help/faq/#licenses" },
  jamendo: { label: "Jamendo", group: "音乐", kind: "audio", keyUrl: "https://devportal.jamendo.com/", license: "每一首的知识共享许可", licenseUrl: "https://www.jamendo.com/legal/creative-commons" },
  mine: { label: "我的素材", group: "我的素材", kind: "own", keyless: true, keyUrl: "", license: "你自己的", licenseUrl: "" },
  link: { label: "网址导入", group: "我的素材", kind: "own", keyless: true, keyUrl: "", license: "从网址导入，许可你自己确认", licenseUrl: "" },
};

export interface StockHit {
  provider: StockProvider;
  id: string;
  /** 封面图。 */
  thumb: string;
  /** 小尺寸的预览视频，没有就只显示封面。 */
  preview: string | null;
  seconds: number;
  width: number;
  height: number;
  author: string;
  authorUrl: string;
  pageUrl: string;
  /** 要下载的那个文件。只留在服务端，不发给界面。 */
  file: string;
  /** 音乐和音效才有：名字、这一条的许可。 */
  title?: string;
  license?: string;
  licenseUrl?: string;
  /** 要不要署名、能不能商用（null 是看不出来）。 */
  credit?: boolean;
  commercial?: boolean | null;
  /** 标题、标签、描述里的词，用来算和要找的东西贴不贴。 */
  words?: string;
  /** file 不是文件本身，是一份文件清单（NASA、Internet Archive），导入时再去里面挑一个。 */
  manifest?: boolean;
  /** 许可里写了不能改编（ND）。 */
  noDerivs?: boolean;
}

/** 导进素材库的一条素材，带着它的来历。 */
export interface Footage {
  id: string;
  projectId: string;
  url: string;
  provider: StockProvider;
  stockId: string;
  author: string;
  authorUrl: string;
  pageUrl: string;
  license: string;
  licenseUrl: string;
  /** 当时搜的是什么。 */
  query: string;
  seconds: number | null;
  width: number | null;
  height: number | null;
  importedAt: string;
  /** 音乐和音效、图片。没有就是视频。 */
  kind?: "audio" | "image";
  title?: string;
  /** 要不要署名（音乐和音效按每一条的许可，视频按素材站的条款不强制）。 */
  credit?: boolean;
  /** 能不能商用（null 是看不出来），能不能改编。 */
  commercial?: boolean | null;
  noDerivs?: boolean;
  /** 录屏里画面停住的地方（秒），放上时间线时跳过。 */
  pauses?: Array<[number, number]>;
  /** 是录屏。 */
  recording?: boolean;
}

const text = (v: unknown) => (typeof v === "string" ? v : "");
const base = (options: { base?: string }) => (options.base ?? "").replace(/\/$/, "");
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** 搜索请求。Pexels 的密钥放请求头，Pixabay 的放网址参数里。 */
export function stockRequest(provider: StockProvider, base: string, key: string, query: string, orientation: "landscape" | "portrait" | "any"): { url: string; headers: Record<string, string> } {
  const q = query.trim().slice(0, 100);
  if (provider === "pexels") {
    const params = new URLSearchParams({ query: q, per_page: "24" });
    if (orientation !== "any") params.set("orientation", orientation);
    return { url: `${base}/v1/videos/search?${params}`, headers: { Authorization: key } };
  }
  if (provider === "freesound") {
    const params = new URLSearchParams({ query: q, fields: "id,name,duration,license,username,previews,url", page_size: "24" });
    return { url: `${base}/apiv2/search/?${params}`, headers: { Authorization: `Token ${key}` } };
  }
  if (provider === "jamendo") {
    const params = new URLSearchParams({ client_id: key, format: "json", limit: "24", search: q, audioformat: "mp32" });
    return { url: `${base}/v3.0/tracks/?${params}`, headers: {} };
  }
  if (provider === "archive") {
    const params = new URLSearchParams({ q: `(${q}) AND mediatype:(movies)`, rows: "24", output: "json" });
    for (const f of ["identifier", "title", "description", "subject", "creator", "licenseurl"]) params.append("fl[]", f);
    return { url: `${base}/advancedsearch.php?${params}`, headers: {} };
  }
  if (provider === "nasa") return { url: `${base}/search?${new URLSearchParams({ q, media_type: "video" })}`, headers: {} };
  if (provider === "commons") {
    // 只要 WebM：剪辑和导出都认；OGV 的画面得先转。
    const params = new URLSearchParams({ action: "query", format: "json", generator: "search", gsrnamespace: "6", gsrsearch: `filemime:video/webm ${q}`, gsrlimit: "24", prop: "imageinfo", iiprop: "url|size|mime|extmetadata", iiurlwidth: "480" });
    return { url: `${base}/w/api.php?${params}`, headers: {} };
  }
  return { url: `${base}/api/videos/?${new URLSearchParams({ key, q, per_page: "24", safesearch: "true" })}`, headers: {} };
}

/** 挑一个要下载的文件：最接近全高清的 MP4，太大的不要。 */
function pickFile<T extends { width: number; height: number; url: string }>(files: T[]): T | undefined {
  const usable = files.filter((f) => f.url && Math.min(f.width, f.height) >= 360);
  return usable.sort((a, b) => Math.abs(Math.min(a.width, a.height) - 1080) - Math.abs(Math.min(b.width, b.height) - 1080))[0];
}

export function readStockHits(provider: StockProvider, body: unknown, orientation: "landscape" | "portrait" | "any" = "any", options: { allowHttp?: boolean; base?: string } = {}): StockHit[] {
  // 只认 https 的地址。allowHttp 只给测试里的假素材站用。
  const https = (v: unknown) => (typeof v === "string" && (options.allowHttp ? /^https?:\/\// : /^https:\/\//).test(v) ? v : "");
  const o = (body ?? {}) as Record<string, unknown>;
  const hits: StockHit[] = [];
  if (provider === "freesound") {
    for (const row of Array.isArray(o.results) ? (o.results as Array<Record<string, unknown>>) : []) {
      const previews = (row.previews ?? {}) as Record<string, unknown>;
      const file = https(previews["preview-hq-mp3"]) || https(previews["preview-lq-mp3"]);
      if (!file || !row.id) continue;
      const licenseUrl = text(row.license);
      const license = ccLicense(licenseUrl);
      const user = text(row.username);
      hits.push({ provider, id: String(row.id), thumb: "", preview: file, seconds: num(row.duration), width: 0, height: 0, author: user || "Freesound 上的作者", authorUrl: user ? `https://freesound.org/people/${encodeURIComponent(user)}/` : "", pageUrl: https(row.url), file, title: text(row.name).slice(0, 80), license: license.label, licenseUrl, credit: license.credit, commercial: license.commercial });
    }
    return hits;
  }
  if (provider === "jamendo") {
    for (const row of Array.isArray(o.results) ? (o.results as Array<Record<string, unknown>>) : []) {
      // 作者没开放下载的，接口给的下载地址是空的，不列出来。
      const file = row.audiodownload_allowed === false ? "" : https(row.audiodownload);
      if (!file || !row.id) continue;
      const licenseUrl = text(row.license_ccurl);
      const license = ccLicense(licenseUrl);
      hits.push({ provider, id: String(row.id), thumb: https(row.image) || https(row.album_image), preview: https(row.audio) || file, seconds: Number(row.duration) || 0, width: 0, height: 0, author: text(row.artist_name) || "Jamendo 上的音乐人", authorUrl: "", pageUrl: https(row.shareurl), file, title: text(row.name).slice(0, 80), license: license.label, licenseUrl, credit: license.credit, commercial: license.commercial });
    }
    return hits;
  }
  if (provider === "archive") {
    const docs = ((o.response ?? {}) as Record<string, unknown>).docs;
    for (const row of Array.isArray(docs) ? (docs as Array<Record<string, unknown>>) : []) {
      const idf = text(row.identifier);
      if (!/^[\w.-]{1,120}$/.test(idf)) continue;
      const flat = (v: unknown) => (Array.isArray(v) ? v.map(text).join(" ") : text(v));
      const licenseUrl = text(row.licenseurl);
      const license = licenseUrl ? ccLicense(licenseUrl) : { label: "没写许可（自己去页面上确认）", credit: true, commercial: null };
      const archiveBase = options.allowHttp ? base(options) : "https://archive.org";
      hits.push({ provider, id: idf, thumb: `${archiveBase}/services/img/${idf}`, preview: null, seconds: 0, width: 0, height: 0, author: flat(row.creator).slice(0, 60) || "Internet Archive 上的上传者", authorUrl: "", pageUrl: `https://archive.org/details/${idf}`, file: `${archiveBase}/metadata/${idf}`, manifest: true, title: flat(row.title).slice(0, 80), license: license.label, licenseUrl, credit: license.credit, commercial: license.commercial, noDerivs: /-nd/i.test(licenseUrl), words: [flat(row.title), flat(row.subject), flat(row.description).replace(/<[^>]*>/g, " ").slice(0, 300)].join(" ") });
    }
    return hits;
  }
  if (provider === "nasa") {
    const items = ((o.collection ?? {}) as Record<string, unknown>).items;
    for (const row of Array.isArray(items) ? (items as Array<Record<string, unknown>>) : []) {
      const data = (Array.isArray(row.data) ? row.data[0] : {}) as Record<string, unknown>;
      const nasaId = text(data.nasa_id);
      const manifest = https(row.href);
      if (!nasaId || !manifest) continue;
      const links = Array.isArray(row.links) ? (row.links as Array<Record<string, unknown>>) : [];
      const thumb = https(links.find((l) => l.rel === "preview")?.href);
      const keywords = Array.isArray(data.keywords) ? data.keywords.map(text).join(" ") : "";
      hits.push({ provider, id: nasaId, thumb, preview: null, seconds: 0, width: 0, height: 0, author: text(data.photographer) || text(data.center) || "NASA", authorUrl: "", pageUrl: `https://images.nasa.gov/details/${encodeURIComponent(nasaId)}`, file: manifest, manifest: true, title: text(data.title).slice(0, 80), license: "NASA 媒体使用规定（一般不受版权保护）", licenseUrl: STOCK_PROVIDERS.nasa.licenseUrl, credit: true, commercial: true, words: [text(data.title), keywords, text(data.description).slice(0, 300)].join(" ") });
    }
    return hits;
  }
  if (provider === "commons") {
    const pages = Object.values(((o.query ?? {}) as Record<string, unknown>).pages ?? {}) as Array<Record<string, unknown>>;
    for (const row of pages.sort((a, b) => num(a.index) - num(b.index))) {
      const info = (Array.isArray(row.imageinfo) ? row.imageinfo[0] : {}) as Record<string, unknown>;
      const file = https(info.url);
      if (!file || text(info.mime) !== "video/webm") continue;
      const meta = (info.extmetadata ?? {}) as Record<string, { value?: unknown }>;
      const value = (k: string) => text(meta[k]?.value).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
      const short = value("LicenseShortName");
      const licenseUrl = value("LicenseUrl");
      const license = /public domain|公有领域|pd-/i.test(short) ? { label: "公有领域", credit: false, commercial: true } : licenseUrl ? ccLicense(licenseUrl) : { label: short || "看原页面", credit: true, commercial: null };
      const title = text(row.title).replace(/^File:/, "").replace(/\.webm$/i, "");
      hits.push({ provider, id: String(row.pageid ?? title), thumb: https(info.thumburl), preview: file, seconds: num(info.duration), width: num(info.width), height: num(info.height), author: value("Artist").slice(0, 60) || "维基共享资源上的作者", authorUrl: "", pageUrl: https(info.descriptionurl), file, title: title.slice(0, 80), license: short && license.label !== "公有领域" && !license.label.includes(short) ? `${license.label}（${short}）` : license.label, licenseUrl, credit: value("AttributionRequired") === "false" ? false : license.credit, commercial: license.commercial, noDerivs: /\bnd\b|-nd/i.test(short + licenseUrl), words: [title.replace(/[_-]+/g, " "), value("ImageDescription").slice(0, 300), value("Categories")].join(" ") });
    }
    return hits.filter((h) => orientation === "any" || !h.width || (orientation === "landscape" ? h.width >= h.height : h.height > h.width));
  }
  if (provider === "pexels") {
    for (const row of Array.isArray(o.videos) ? (o.videos as Array<Record<string, unknown>>) : []) {
      const files = (Array.isArray(row.video_files) ? (row.video_files as Array<Record<string, unknown>>) : []).filter((f) => f.file_type === "video/mp4" && f.quality !== "hls").map((f) => ({ width: num(f.width), height: num(f.height), url: https(f.link) }));
      const file = pickFile(files);
      const small = [...files].filter((f) => f.url).sort((a, b) => a.width * a.height - b.width * b.height)[0];
      const user = (row.user ?? {}) as Record<string, unknown>;
      if (!file || !row.id) continue;
      // Pexels 的视频没有标题，页面地址里那一串英文就是它的描述。
      const raw = /\/video\/([^/]+?)(?:-\d+)?\/?$/.exec(text(row.url))?.[1] ?? "";
      const slug = /^\d+$/.test(raw) ? "" : raw.replace(/-/g, " ");
      hits.push({ provider, id: String(row.id), thumb: https(row.image), preview: small?.url ?? null, seconds: num(row.duration), width: file.width, height: file.height, author: text(user.name) || "Pexels 上的作者", authorUrl: https(user.url), pageUrl: https(row.url), file: file.url, words: slug });
    }
  } else {
    for (const row of Array.isArray(o.hits) ? (o.hits as Array<Record<string, unknown>>) : []) {
      const sizes = Object.values((row.videos ?? {}) as Record<string, Record<string, unknown>>).map((f) => ({ width: num(f?.width), height: num(f?.height), url: https(f?.url), thumbnail: https(f?.thumbnail) }));
      const file = pickFile(sizes);
      const small = [...sizes].filter((f) => f.url).sort((a, b) => a.width * a.height - b.width * b.height)[0];
      if (!file || !row.id) continue;
      const user = text(row.user);
      hits.push({ provider, id: String(row.id), thumb: file.thumbnail || small?.thumbnail || "", preview: small?.url ?? null, seconds: num(row.duration), width: file.width, height: file.height, author: user || "Pixabay 上的作者", authorUrl: user && row.user_id ? `https://pixabay.com/users/${encodeURIComponent(user)}-${row.user_id}/` : "", pageUrl: https(row.pageURL), file: file.url, words: text(row.tags) });
    }
  }
  // Pixabay 的接口不能按横竖筛，自己筛一遍。
  return hits.filter((h) => orientation === "any" || (orientation === "landscape" ? h.width >= h.height : h.height > h.width));
}

/** 署名的一行字。 */
export function footageCredit(f: Pick<Footage, "provider" | "author" | "pageUrl" | "license" | "kind" | "title">): string {
  const what = f.kind === "audio" ? (f.provider === "jamendo" ? "音乐" : "音效") : "视频素材";
  return `${what}：${f.title ? `《${f.title}》，` : ""}${f.author}（${STOCK_PROVIDERS[f.provider].label}），${f.license}${f.pageUrl ? `，${f.pageUrl}` : ""}`;
}

/**
 * NASA 和 Internet Archive 的搜索结果只给一份文件清单，导入时再从清单里挑一个视频文件：
 * NASA 挑 ~medium.mp4（没有就 ~orig.mp4）；Internet Archive 挑 MP4，最接近 720 高的那个，太大的不要。
 * 只认 https（测试里的假站除外），只认清单所在网站给的地址。
 */
export function pickManifestFile(provider: StockProvider, manifestUrl: string, body: unknown, options: { allowHttp?: boolean } = {}): string | null {
  const ok = (u: string) => (options.allowHttp ? /^https?:\/\//.test(u) : /^https:\/\//.test(u));
  if (provider === "nasa") {
    const urls = (Array.isArray(body) ? body : []).filter((u): u is string => typeof u === "string").map((u) => u.replace(/^http:\/\//, options.allowHttp ? "http://" : "https://"));
    return urls.find((u) => ok(u) && /~medium\.mp4$/i.test(u)) ?? urls.find((u) => ok(u) && /~orig\.mp4$/i.test(u)) ?? urls.find((u) => ok(u) && /\.mp4$/i.test(u)) ?? null;
  }
  if (provider === "archive") {
    const o = (body ?? {}) as Record<string, unknown>;
    const id = text(((o.metadata ?? {}) as Record<string, unknown>).identifier) || (/\/metadata\/([\w.-]+)$/.exec(manifestUrl)?.[1] ?? "");
    const files = (Array.isArray(o.files) ? (o.files as Array<Record<string, unknown>>) : []).filter((f) => /\.mp4$/i.test(text(f.name)) && Number(f.size || 0) < 300 * 1024 * 1024);
    if (!id || !files.length) return null;
    const height = (f: Record<string, unknown>) => Number(f.height) || 480;
    const best = files.sort((a, b) => Math.abs(height(a) - 720) - Math.abs(height(b) - 720))[0]!;
    const root = manifestUrl.replace(/\/metadata\/[\w.-]+$/, "");
    return `${root}/download/${id}/${text(best.name).split("/").map(encodeURIComponent).join("/")}`;
  }
  return null;
}

/** 许可的三个小标签：能不能商用、要不要署名、能不能改。看不出来的不标。 */
export function licenseTags(f: { provider: StockProvider; commercial?: boolean | null; credit?: boolean; noDerivs?: boolean }): string[] {
  if (f.provider === "mine") return f.credit ? ["别人的", "只能参考"] : ["你自己的"];
  if (f.provider === "link") return ["许可自己确认"];
  const site = f.provider === "pexels" || f.provider === "pixabay";
  const commercial = site ? true : f.commercial;
  const credit = site ? false : f.credit;
  return [...(commercial === true ? ["可商用"] : commercial === false ? ["不能商用"] : []), ...(credit ? ["要署名"] : []), ...(f.noDerivs ? ["不能改"] : [])];
}

/** 把一句话切成要对的词：英文按空格，中文按两个字一组。 */
function terms(text: string): string[] {
  const out = new Set<string>();
  for (const word of text.toLowerCase().match(/[a-z0-9]+|[\u4e00-\u9fff]+/g) ?? []) {
    if (/^[a-z0-9]+$/.test(word)) {
      if (word.length >= 2 && !["the", "and", "of", "in", "on", "at", "to", "with", "a", "an"].includes(word)) out.add(word.replace(/(ies|es|s)$/, (m) => (m === "ies" ? "y" : "")));
    } else if (word.length <= 2) out.add(word);
    else for (let i = 0; i < word.length - 1; i += 1) out.add(word.slice(i, i + 2));
  }
  return [...out];
}

/**
 * 一条结果和要找的东西贴不贴：用户那句话、或者模型改写的英文搜索词，有多少出现在它的标题、标签、描述里（取对得上多的那个）；
 * 模型给的近义词对上了再加一点。只看文字，不看画面。很贴 / 较贴 / 一般。
 */
export function fitOf(query: string, words: string | undefined, similar: string[] = [], search = ""): { score: number; label: "很贴" | "较贴" | "一般" } {
  const have = new Set(terms(words ?? ""));
  const share = (list: string[]) => (list.length ? list.filter((w) => have.has(w)).length / list.length : 0);
  const primary = Math.max(share(terms(query)), share(terms(search)));
  const bonus = share(similar.flatMap(terms)) * 0.4;
  const score = Math.min(1, primary + bonus);
  return { score: Math.round(score * 100) / 100, label: score >= 0.6 ? "很贴" : score >= 0.3 ? "较贴" : "一般" };
}

/**
 * 按情绪起伏排：先按画面动得多不多从静到动排，再把最静的一条挪到最后——
 * 开头平稳、一路往上走到最激烈、最后落回来。energy 是量出来的画面变化量。
 */
export function arcOrder<T extends { energy: number | null }>(items: T[]): T[] {
  const known = items.filter((i) => i.energy !== null).sort((a, b) => a.energy! - b.energy!);
  const unknown = items.filter((i) => i.energy === null);
  if (known.length < 3) return [...known, ...unknown];
  return [...known.slice(1), known[0]!, ...unknown];
}

/** 录屏里停住的地方去掉以后，剩下的几段（秒）。停住的两头各留一点，免得切得太急。 */
export function keepParts(seconds: number, pauses: Array<[number, number]>, margin = 0.3): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let at = 0;
  for (const [a, b] of [...pauses].sort((x, y) => x[0] - y[0])) {
    const cutFrom = Math.min(seconds, a + margin);
    // 停到结尾的，后面不留尾巴。
    const cutTo = b >= seconds - 0.01 ? seconds : Math.max(cutFrom, b - margin);
    if (cutFrom - at >= 0.2) out.push([Math.round(at * 100) / 100, Math.round(cutFrom * 100) / 100]);
    at = Math.max(at, cutTo);
  }
  if (seconds - at >= 0.2) out.push([Math.round(at * 100) / 100, Math.round(seconds * 100) / 100]);
  return out;
}

/** 读 ffmpeg freezedetect 的输出：画面停住的几段（秒）。停到结尾没写结束的，算到结尾。 */
export function readFreezes(log: string, seconds: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let start: number | null = null;
  for (const m of log.matchAll(/freeze_(start|end):\s*([\d.]+)/g)) {
    const t = Number(m[2]);
    if (m[1] === "start") start = t;
    else if (start !== null) {
      out.push([Math.round(start * 100) / 100, Math.round(t * 100) / 100]);
      start = null;
    }
  }
  if (start !== null && seconds - start > 0.2) out.push([Math.round(start * 100) / 100, Math.round(seconds * 100) / 100]);
  return out;
}

/** 读 ffmpeg 里相邻两帧差了多少（signalstats 的 YAVG，0 到 255）的平均值：越大画面动得越多。读不到就是 null。 */
export function readMotion(log: string): number | null {
  const values = [...log.matchAll(/lavfi\.signalstats\.YAVG=([\d.]+)/g)].map((m) => Number(m[1])).filter((v) => Number.isFinite(v));
  // 第一帧没有上一帧可比，是整张画面的亮度，不算。
  const used = values.slice(1);
  return used.length ? Math.round((used.reduce((a, b) => a + b, 0) / used.length) * 100) / 100 : null;
}

/** “按意思找”：让对话模型把一句话（多半是中文）改写成素材站认得的英文搜索词，再给几个意思相近的词。 */
export function meaningMessage(query: string): string {
  return [
    `用户想找一段视频素材，他是这么说的：${query.slice(0, 200)}`,
    "免费素材站大多只认英文关键词，而且按标题和标签匹配。",
    "1. 把他要的画面改写成 2 到 5 个英文关键词，最能搜到这个画面的那几个，空格隔开，不要句子；",
    "2. 再给 4 到 8 个意思相近、素材标题里可能出现的词（英文或中文都行），用来判断搜到的结果贴不贴。",
    '只回一个 JSON：{"search":"英文关键词","similar":["近义词"]}',
  ].join("\n");
}

export function readMeaning(answer: unknown): { search: string; similar: string[] } {
  const o = (answer ?? {}) as Record<string, unknown>;
  const search = typeof o.search === "string" ? o.search.replace(/[^\w\s-]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) : "";
  const similar = Array.isArray(o.similar) ? o.similar.filter((x): x is string => typeof x === "string" && !!x.trim()).map((x) => x.trim().slice(0, 30)).slice(0, 8) : [];
  if (!search) throw new Error("模型没给出能搜的英文关键词。");
  return { search, similar };
}
