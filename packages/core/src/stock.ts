/**
 * 免费素材站。只接了公开文档写明接口的两家：Pexels 和 Pixabay，都要用户自己去申请密钥。
 * 这里把两家各自的返回整理成同一个样子。授权说明写的是两家官网的许可名字和链接，
 * 具体能怎么用以它们当时的条款为准，不替用户下结论。
 */
export type StockProvider = "pexels" | "pixabay";

export const STOCK_PROVIDERS: Record<StockProvider, { label: string; keyUrl: string; license: string; licenseUrl: string }> = {
  pexels: { label: "Pexels", keyUrl: "https://www.pexels.com/api/", license: "Pexels License", licenseUrl: "https://www.pexels.com/license/" },
  pixabay: { label: "Pixabay", keyUrl: "https://pixabay.com/api/docs/", license: "Pixabay Content License", licenseUrl: "https://pixabay.com/service/license-summary/" },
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
}

const text = (v: unknown) => (typeof v === "string" ? v : "");
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** 搜索请求。Pexels 的密钥放请求头，Pixabay 的放网址参数里。 */
export function stockRequest(provider: StockProvider, base: string, key: string, query: string, orientation: "landscape" | "portrait" | "any"): { url: string; headers: Record<string, string> } {
  const q = query.trim().slice(0, 100);
  if (provider === "pexels") {
    const params = new URLSearchParams({ query: q, per_page: "24" });
    if (orientation !== "any") params.set("orientation", orientation);
    return { url: `${base}/v1/videos/search?${params}`, headers: { Authorization: key } };
  }
  return { url: `${base}/api/videos/?${new URLSearchParams({ key, q, per_page: "24", safesearch: "true" })}`, headers: {} };
}

/** 挑一个要下载的文件：最接近全高清的 MP4，太大的不要。 */
function pickFile<T extends { width: number; height: number; url: string }>(files: T[]): T | undefined {
  const usable = files.filter((f) => f.url && Math.min(f.width, f.height) >= 360);
  return usable.sort((a, b) => Math.abs(Math.min(a.width, a.height) - 1080) - Math.abs(Math.min(b.width, b.height) - 1080))[0];
}

export function readStockHits(provider: StockProvider, body: unknown, orientation: "landscape" | "portrait" | "any" = "any", options: { allowHttp?: boolean } = {}): StockHit[] {
  // 只认 https 的地址。allowHttp 只给测试里的假素材站用。
  const https = (v: unknown) => (typeof v === "string" && (options.allowHttp ? /^https?:\/\// : /^https:\/\//).test(v) ? v : "");
  const o = (body ?? {}) as Record<string, unknown>;
  const hits: StockHit[] = [];
  if (provider === "pexels") {
    for (const row of Array.isArray(o.videos) ? (o.videos as Array<Record<string, unknown>>) : []) {
      const files = (Array.isArray(row.video_files) ? (row.video_files as Array<Record<string, unknown>>) : []).filter((f) => f.file_type === "video/mp4" && f.quality !== "hls").map((f) => ({ width: num(f.width), height: num(f.height), url: https(f.link) }));
      const file = pickFile(files);
      const small = [...files].filter((f) => f.url).sort((a, b) => a.width * a.height - b.width * b.height)[0];
      const user = (row.user ?? {}) as Record<string, unknown>;
      if (!file || !row.id) continue;
      hits.push({ provider, id: String(row.id), thumb: https(row.image), preview: small?.url ?? null, seconds: num(row.duration), width: file.width, height: file.height, author: text(user.name) || "Pexels 上的作者", authorUrl: https(user.url), pageUrl: https(row.url), file: file.url });
    }
  } else {
    for (const row of Array.isArray(o.hits) ? (o.hits as Array<Record<string, unknown>>) : []) {
      const sizes = Object.values((row.videos ?? {}) as Record<string, Record<string, unknown>>).map((f) => ({ width: num(f?.width), height: num(f?.height), url: https(f?.url), thumbnail: https(f?.thumbnail) }));
      const file = pickFile(sizes);
      const small = [...sizes].filter((f) => f.url).sort((a, b) => a.width * a.height - b.width * b.height)[0];
      if (!file || !row.id) continue;
      const user = text(row.user);
      hits.push({ provider, id: String(row.id), thumb: file.thumbnail || small?.thumbnail || "", preview: small?.url ?? null, seconds: num(row.duration), width: file.width, height: file.height, author: user || "Pixabay 上的作者", authorUrl: user && row.user_id ? `https://pixabay.com/users/${encodeURIComponent(user)}-${row.user_id}/` : "", pageUrl: https(row.pageURL), file: file.url });
    }
  }
  // Pixabay 的接口不能按横竖筛，自己筛一遍。
  return hits.filter((h) => orientation === "any" || (orientation === "landscape" ? h.width >= h.height : h.height > h.width));
}

/** 署名的一行字。 */
export function footageCredit(f: Pick<Footage, "provider" | "author" | "pageUrl" | "license">): string {
  return `视频素材：${f.author}（${STOCK_PROVIDERS[f.provider].label}），${f.license}${f.pageUrl ? `，${f.pageUrl}` : ""}`;
}
