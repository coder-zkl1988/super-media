/**
 * 别的来源变成动效：网页、演示稿、代码改动、参考片。
 *
 * 这里只有纯的解析和排时间：网页只当文字读（不执行里面的脚本），diff 只当文字读，参考片只用切点。
 * 抓网页、量切点、渲染这些有副作用的事在服务端和浏览器里做。
 */
import { readMotionParams, type MotionParams } from "./motion";

export interface PageInfo {
  title: string;
  description: string;
  /** 页面里的几个小标题或列表项，当要点用。 */
  points: string[];
  /** 网站名，没有就用域名。 */
  site: string;
}

export interface PlannedBlock {
  block: string;
  params: MotionParams;
  seconds: number;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", middot: "·", mdash: "—", ndash: "–", hellip: "…", ldquo: "“", rdquo: "”", lsquo: "‘", rsquo: "’", copy: "©", reg: "®", trade: "™" };

function decode(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
    if (code[0] === "#") {
      const n = code[1] === "x" || code[1] === "X" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : "";
    }
    return ENTITIES[code.toLowerCase()] ?? whole;
  });
}

/** 去掉标签，合并空白。 */
const plain = (html: string) => decode(html.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();

const attr = (tag: string, name: string) => {
  const m = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
  return m ? decode(m[2] ?? m[3] ?? m[4] ?? "").trim() : "";
};

/**
 * 从一段网页文字里读出标题、简介、要点、网站名。只做文字处理：脚本、样式、模板里的东西先整段扔掉，
 * 不会执行任何东西，也不去取页面引用的别的文件。
 */
export function readPageInfo(html: string, url: string): PageInfo {
  const body = html.slice(0, 2_000_000).replace(/<!--[\s\S]*?-->/g, " ").replace(/<(script|style|noscript|template|svg|iframe)\b[\s\S]*?<\/\1\s*>/gi, " ");
  const metas = [...body.matchAll(/<meta\b[^>]*>/gi)].map((m) => m[0]);
  const meta = (...keys: string[]) => {
    for (const key of keys) {
      const tag = metas.find((t) => attr(t, "property").toLowerCase() === key || attr(t, "name").toLowerCase() === key);
      const value = tag && attr(tag, "content");
      if (value) return value.replace(/\s+/g, " ").trim();
    }
    return "";
  };
  const first = (tag: string) => {
    const m = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}\\s*>`, "i").exec(body);
    return m ? plain(m[1]!) : "";
  };
  let host = "";
  try {
    host = new URL(url).hostname.replace(/^www\./, "");
  } catch {
    host = "";
  }
  const title = (meta("og:title", "twitter:title") || first("title") || first("h1") || host).slice(0, 60);
  const description = (meta("og:description", "description", "twitter:description") || "").slice(0, 120);
  const seen = new Set<string>([title]);
  const pick = (tags: string) => {
    const out: string[] = [];
    for (const m of body.matchAll(new RegExp(`<(${tags})\\b[^>]*>([\\s\\S]*?)<\\/\\1\\s*>`, "gi"))) {
      const text = plain(m[2]!);
      if (text.length < 2 || text.length > 40 || seen.has(text) || /^(首页|登录|注册|菜单|搜索|home|log ?in|sign ?(in|up)|menu|search|cookie)/i.test(text)) continue;
      seen.add(text);
      out.push(text);
      if (out.length >= 5) break;
    }
    return out;
  };
  const headings = pick("h2|h3");
  const points = headings.length >= 2 ? headings : [...headings, ...pick("li")].slice(0, 5);
  return { title, description, points, site: (meta("og:site_name", "application-name") || host).slice(0, 30) };
}

/** 网页做成一小段产品介绍：大标题、要点、片尾。 */
export function pageBlocks(info: PageInfo): PlannedBlock[] {
  const out: PlannedBlock[] = [{ block: "title", params: readMotionParams("title", { title: info.title, subtitle: info.description.slice(0, 40) }), seconds: 4 }];
  if (info.points.length) out.push({ block: "bullets", params: readMotionParams("bullets", { title: "能做什么", items: info.points.join("\n") }), seconds: Math.min(8, 2 + info.points.length * 1.1) });
  out.push({ block: "end-card", params: readMotionParams("end-card", { headline: "去看看", action: "打开网站", handle: info.site }), seconds: 4 });
  return out;
}

export interface DiffFile {
  file: string;
  /** 带 + - 空格前缀的行，第一段改动（hunk）开头。 */
  lines: string[];
  added: number;
  removed: number;
}

/** 读 git diff：按文件分开，数加了几行删了几行。不是 diff 的文字返回空。 */
export function parseUnifiedDiff(text: string): DiffFile[] {
  const files: DiffFile[] = [];
  let current: DiffFile | null = null;
  let inHunk = false;
  const rows = text.replace(/\r/g, "").split("\n");
  for (const [i, raw] of rows.entries()) {
    // 不带 diff --git 的 diff -u：下一个文件的 --- / +++ 两行出现时，上一段改动就结束了。
    if (raw.startsWith("--- ") && rows[i + 1]?.startsWith("+++ ")) inHunk = false;
    const git = /^diff --git a\/(.+?) b\/(.+)$/.exec(raw);
    const plus = /^\+\+\+ (?:b\/)?(.+)$/.exec(raw);
    if (git) {
      current = { file: git[2]!, lines: [], added: 0, removed: 0 };
      files.push(current);
      inHunk = false;
      continue;
    }
    if (/^--- /.test(raw) && !inHunk) continue;
    if (plus && !inHunk) {
      const name = plus[1]!.trim();
      if (!current || (current.lines.length && name !== current.file)) {
        current = { file: name, lines: [], added: 0, removed: 0 };
        files.push(current);
      } else if (name !== "/dev/null") current.file = name;
      continue;
    }
    if (/^@@/.test(raw)) {
      if (!current) {
        current = { file: "改动", lines: [], added: 0, removed: 0 };
        files.push(current);
      }
      inHunk = true;
      continue;
    }
    if (!current || !inHunk) continue;
    if (/^(index |new file|deleted file|similarity|rename |Binary files)/.test(raw)) continue;
    if (raw.startsWith("+")) current.added += 1;
    else if (raw.startsWith("-")) current.removed += 1;
    else if (!raw.startsWith(" ") && raw !== "") continue;
    current.lines.push(raw === "" ? " " : raw);
  }
  return files.filter((f) => f.added + f.removed > 0);
}

/** 代码改动做成更新说明：标题、改了哪些文件、每个文件一段前后对比（最多 4 个文件）。 */
export function diffBlocks(text: string, title = "这次更新"): PlannedBlock[] {
  const files = parseUnifiedDiff(text);
  if (!files.length) throw new Error("没读出改动。贴 git diff 的输出，要有 @@ 开头的那几行和 +、- 开头的行。");
  const added = files.reduce((n, f) => n + f.added, 0);
  const removed = files.reduce((n, f) => n + f.removed, 0);
  const out: PlannedBlock[] = [{ block: "title", params: readMotionParams("title", { title, subtitle: `改了 ${files.length} 个文件，加 ${added} 行，删 ${removed} 行` }), seconds: 3.5 }];
  if (files.length > 1) out.push({ block: "bullets", params: readMotionParams("bullets", { title: "改了哪些", items: files.slice(0, 5).map((f) => `${f.file.split("/").pop()}  +${f.added} −${f.removed}`).join("\n") }), seconds: Math.min(8, 2 + files.length) });
  for (const f of files.slice(0, 4)) {
    // 太长的只取改动附近：从第一处改动往前留两行。
    const firstChange = f.lines.findIndex((l) => l.startsWith("+") || l.startsWith("-"));
    const lines = f.lines.slice(Math.max(0, firstChange - 2), Math.max(0, firstChange - 2) + 40);
    out.push({ block: "code", params: readMotionParams("code", { title: f.file.split("/").pop(), code: lines.map((l) => l.slice(0, 65)).join("\n"), mode: "diff" }), seconds: Math.min(12, Math.max(5, 3 + lines.length * 0.25)) });
  }
  return out;
}

/** 演示稿的备注：一页一段，用单独一行的 --- 或空行隔开。 */
export function splitNotes(text: string, pages: number): string[] {
  const byRule = text.replace(/\r/g, "").split(/\n\s*-{3,}\s*\n/);
  const parts = (byRule.length > 1 ? byRule : text.replace(/\r/g, "").split(/\n\s*\n/)).map((p) => p.replace(/\s+/g, " ").trim());
  return Array.from({ length: pages }, (_, i) => (parts[i] ?? "").slice(0, 600));
}

/** 一段话切成字幕行：先按句号问号这类断开，太长的再按逗号或硬切，每行不超过 max 个字。 */
export function captionLines(text: string, max = 18): string[] {
  const out: string[] = [];
  for (const sentence of text.split(/(?<=[。！？!?；;])\s*/)) {
    let rest = sentence.trim();
    while ([...rest].length > max) {
      const chars = [...rest];
      const window = chars.slice(0, max).join("");
      const at = Math.max(window.lastIndexOf("，"), window.lastIndexOf(","), window.lastIndexOf("、"), window.lastIndexOf(" "));
      const cut = at >= max / 3 ? [...window.slice(0, at + 1)].length : max;
      out.push(chars.slice(0, cut).join("").trim());
      rest = chars.slice(cut).join("").trim();
    }
    if (rest) out.push(rest);
  }
  return out.filter(Boolean);
}

/**
 * 演示稿做成讲解视频的时间表：每页按备注念完要多久（每秒约 4.5 个字，前后各留一点），最少 3 秒、最多 30 秒；
 * 备注切成字幕行，按字数分这一页的时间。
 */
export function slidePlan(notes: string[]): Array<{ start: number; seconds: number; lines: Array<{ text: string; start: number; end: number }> }> {
  let at = 0;
  return notes.map((note) => {
    const rows = captionLines(note);
    const chars = rows.reduce((n, r) => n + [...r].length, 0);
    const seconds = Math.round(Math.min(30, Math.max(3, chars / 4.5 + 1.2)) * 10) / 10;
    const start = at;
    let cursor = start + 0.4;
    const speak = seconds - 0.8;
    const lines = rows.map((text) => {
      const len = (speak * [...text].length) / Math.max(1, chars);
      const line = { text, start: Math.round(cursor * 1000) / 1000, end: Math.round((cursor + len) * 1000) / 1000 };
      cursor += len;
      return line;
    });
    at = Math.round((at + seconds) * 1000) / 1000;
    return { start, seconds, lines };
  });
}

/** 参考片的切点变成一个个镜头。太短的（不到 0.2 秒）并到前一个里。 */
export function referenceShots(cuts: number[], seconds: number): Array<{ start: number; end: number }> {
  const points = [0, ...cuts.filter((c) => c > 0 && c < seconds).sort((a, b) => a - b), seconds];
  const shots: Array<{ start: number; end: number }> = [];
  for (let i = 1; i < points.length; i += 1) {
    const start = points[i - 1]!;
    const end = points[i]!;
    if (end - start < 0.2 && shots.length) shots[shots.length - 1]!.end = end;
    else if (end - start >= 0.05) shots.push({ start, end });
  }
  return shots;
}
