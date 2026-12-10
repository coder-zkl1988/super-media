import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { Asset, CanvasDoc, Footage, Project, Reference, Script, Task, Timeline, Transcript } from "@super-media/core";
import type { Store } from "./store";
import { RequestError } from "./tasks";
import { readZip, writeZip, type ZipEntry } from "./zip";

/**
 * 把一个项目打成一个文件（.smproj，其实是 zip），换台电脑或者以后“导入旧工程”时再读回来。
 *
 * 里面有：项目本身、它的资产（加上它用到的共用资产）、剧本、画布、时间线、拆过的参考片、
 * 免费素材的出处、用到的素材的识别结果、这个项目里生成成功的任务（关键帧、视频、配音都挂在任务上），
 * 以及这些东西用到的 /media/ 文件。不带：对话、导演的制作记录、没成功的任务、别的项目的东西。
 */
const FORMAT = "super-media-project";
const VERSION = 1;
/** 打包或读回来的上限。全读进内存里做，太大会把电脑拖慢。 */
export const BUNDLE_LIMIT = 1_000_000_000;

interface Manifest {
  format: typeof FORMAT;
  version: number;
  exportedAt: string;
  project: Project;
  assets: Asset[];
  scripts: Script[];
  canvases: CanvasDoc[];
  timelines: Timeline[];
  references: Reference[];
  footage: Footage[];
  transcripts: Transcript[];
  tasks: Task[];
}

const MEDIA = /\/media\/([A-Za-z0-9._-]+)/g;

export function exportProject(store: Store, projectId: string): { name: string; bytes: Buffer } {
  const data = store.data;
  const project = data.projects.find((p) => p.id === projectId);
  if (!project) throw new RequestError("找不到这个项目。");
  const scripts = data.scripts.filter((s) => s.projectId === projectId);
  const canvases = data.canvases.filter((c) => c.projectId === projectId);
  const timelines = data.timelines.filter((t) => t.projectId === projectId);
  const references = data.references.filter((r) => r.projectId === projectId && r.status === "done");
  const footage = data.footage.filter((f) => f.projectId === projectId);
  const tasks = data.tasks.filter((t) => t.projectId === projectId && t.status === "succeeded");
  const docs = JSON.stringify([scripts, canvases, timelines, tasks]);
  // 共用资产只带这个项目真用到的（剧本、画布、时间线、任务里出现过它的编号）。
  const assets = data.assets.filter((a) => !a.deletedAt && (a.projectId === projectId || (a.projectId === null && docs.includes(`"${a.id}"`))));
  const body: Omit<Manifest, "transcripts"> = { format: FORMAT, version: VERSION, exportedAt: new Date().toISOString(), project, assets, scripts, canvases, timelines, references, footage, tasks };
  const media = new Set<string>();
  for (const m of JSON.stringify(body).matchAll(MEDIA)) media.add(m[1]!);
  const transcripts = data.transcripts.filter((t) => media.has(basename(t.src)));
  const manifest: Manifest = { ...body, transcripts };
  const entries: ZipEntry[] = [{ name: "project.json", data: new TextEncoder().encode(JSON.stringify(manifest)) }];
  let total = 0;
  for (const name of [...media].sort()) {
    const file = join(store.mediaDir, name);
    if (!existsSync(file)) continue;
    total += statSync(file).size;
    if (total > BUNDLE_LIMIT) throw new RequestError("这个项目用到的文件加起来超过 1GB，没法打成一个包。先在“扩展与存储”里清掉用不到的文件，或者把大视频换成轻量副本以外的更小版本。");
    entries.push({ name: `media/${name}`, data: readFileSync(file) });
  }
  const safe = project.name.replace(/[^\p{L}\p{N} _-]+/gu, "").trim().slice(0, 40) || "项目";
  return { name: `${safe}.smproj`, bytes: writeZip(entries) };
}

/**
 * 读回一个 .smproj，变成一个新项目（原来的项目不动，导两次就是两个项目）。
 * 项目、资产、剧本、画布、时间线、参考片、素材出处、任务都换新编号，里面互相引用的地方跟着换；
 * 资产重新发编号（A-xxxx）。媒体文件同名同大小的当成同一个，不重复存；同名不同内容的换个名字存。
 * 导进来的任务标成“导入的”，不算进这个月的花费。
 */
export function importProject(store: Store, bytes: Buffer): Project {
  if (bytes.length > BUNDLE_LIMIT) throw new RequestError("文件太大了，最多 1GB。");
  let entries: ZipEntry[];
  try {
    entries = readZip(bytes, { entries: 50_000, total: BUNDLE_LIMIT * 2 });
  } catch (error) {
    throw new RequestError(`读不出这个工程文件：${error instanceof Error ? error.message : String(error)}`);
  }
  const head = entries.find((e) => e.name === "project.json");
  if (!head) throw new RequestError("这不是本程序导出的工程文件（里面没有 project.json）。");
  let manifest: Manifest;
  try {
    manifest = JSON.parse(new TextDecoder().decode(head.data)) as Manifest;
  } catch {
    throw new RequestError("工程文件里的 project.json 坏了。");
  }
  if (manifest?.format !== FORMAT) throw new RequestError("这不是本程序导出的工程文件。");
  if (typeof manifest.version !== "number" || manifest.version > VERSION) throw new RequestError("这个工程文件是更新的版本导出的，先把程序升级到新版再导。");
  const list = <T>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);
  if (!manifest.project || typeof manifest.project.id !== "string" || typeof manifest.project.name !== "string") throw new RequestError("工程文件里没有项目信息。");

  // 媒体文件：同名同大小的当成同一个；同名不同内容的换名字。
  const renamed = new Map<string, string>();
  for (const entry of entries) {
    if (!entry.name.startsWith("media/")) continue;
    const name = basename(entry.name);
    if (!/^[A-Za-z0-9._-]+$/.test(name)) continue;
    const target = join(store.mediaDir, name);
    if (existsSync(target) && statSync(target).size === entry.data.byteLength) continue;
    const final = existsSync(target) ? `imp-${randomUUID().slice(0, 8)}-${name}` : name;
    writeFileSync(join(store.mediaDir, final), entry.data);
    if (final !== name) renamed.set(name, final);
  }

  // 换编号：把整份内容里这些编号原样出现的地方（作为 JSON 字符串）都换掉。编号都是随机串，不会撞上正文。
  const ids = new Map<string, string>();
  const fresh = (old: unknown, short = false) => {
    if (typeof old === "string" && old && !ids.has(old)) ids.set(old, short ? randomUUID().slice(0, 8) : randomUUID());
  };
  fresh(manifest.project.id, true);
  for (const group of [manifest.assets, manifest.scripts, manifest.canvases, manifest.timelines, manifest.references, manifest.footage, manifest.transcripts, manifest.tasks]) {
    for (const item of list<{ id?: string }>(group)) fresh(item.id);
  }
  let text = JSON.stringify({ ...manifest, version: VERSION });
  text = text.replace(/"((?:[^"\\]|\\.)*)"/g, (whole, inner: string) => {
    const swapped = ids.get(inner);
    if (swapped) return JSON.stringify(swapped);
    if (!inner.includes("/media/") || renamed.size === 0) return whole;
    return JSON.stringify(JSON.parse(whole).replace(MEDIA, (m: string, name: string) => (renamed.has(name) ? `/media/${renamed.get(name)}` : m)));
  });
  const next = JSON.parse(text) as Manifest;

  const data = store.data;
  // 同名的项目已经有了（比如导回自己这台电脑），名字后面标一下，免得两个分不清。
  const name = data.projects.some((p) => p.name === next.project.name) ? `${next.project.name.slice(0, 36)}（导入）` : next.project.name;
  const project: Project = { ...next.project, name, archived: false, createdAt: new Date().toISOString() };
  data.projects.unshift(project);
  for (const asset of list<Asset>(next.assets).reverse()) data.assets.unshift({ ...asset, projectId: project.id, code: store.nextAssetCode() });
  data.scripts.unshift(...list<Script>(next.scripts).map((s) => ({ ...s, projectId: project.id })));
  data.canvases.unshift(...list<CanvasDoc>(next.canvases).map((c) => ({ ...c, projectId: project.id })));
  data.timelines.unshift(...list<Timeline>(next.timelines).map((t) => ({ ...t, projectId: project.id })));
  data.references.unshift(...list<Reference>(next.references).map((r) => ({ ...r, projectId: project.id })));
  data.footage.unshift(...list<Footage>(next.footage).map((f) => ({ ...f, projectId: project.id })));
  // 同一个素材已经识别过的不重复加。
  const known = new Set(data.transcripts.map((t) => t.src));
  data.transcripts.push(...list<Transcript>(next.transcripts).filter((t) => !known.has(t.src)));
  data.tasks.push(...list<Task>(next.tasks).map((t) => ({ ...t, projectId: project.id, imported: true })));
  data.tasks.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return project;
}
