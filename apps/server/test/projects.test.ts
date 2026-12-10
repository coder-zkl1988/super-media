import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { AddressInfo } from "node:net";
import type { Task } from "@super-media/core";
import { createApp } from "../src/app";
import { solidPng } from "../src/png";
import { stubMp4 } from "../src/sample";
import { readZip, writeZip } from "../src/zip";

/**
 * 第 30 阶段：项目状态和系列、默认设置（种子真的带给模型）、批量管理、画质、写文字、
 * 提示词库的来源、导出和导入工程。
 */
const calls: Array<{ path: string; json: any }> = [];
let fake: Server;
let fakeUrl: string;
let root: string;
/** 提示词来源这时候是不是坏的。 */
let feedBroken = false;
let feed: unknown = [{ title: "橘猫", category: "动物", prompt: "一只橘猫趴在窗台上晒太阳" }, { prompt: "海边的灯塔，黄昏" }];

before(async () => {
  fake = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks).toString("utf8");
    const json = String(req.headers["content-type"] ?? "").includes("json") && raw ? JSON.parse(raw) : null;
    const path = req.url!;
    calls.push({ path, json });
    const send = (payload: unknown, status = 200) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(payload));
    };
    if (path === "/feed.json") return feedBroken ? (res.writeHead(500), res.end("坏了")) : send(feed);
    if (path === "/page.html") return res.writeHead(200, { "Content-Type": "text/html" }), res.end("<html>不是 JSON</html>");
    if (path === "/v1/models") return send({ data: ["chat-plain", "gpt-image-1", "image-pro", "video-x"].map((id) => ({ id })) });
    if (path === "/v1/images/generations") return send({ data: [{ b64_json: Buffer.from(solidPng(1024, 1024, [5, 5, 5])).toString("base64") }] });
    if (path === "/v1/make-video") return send({ url: `${fakeUrl}/files/v.mp4` });
    if (path === "/v1/files/v.mp4") return res.writeHead(200, { "Content-Type": "video/mp4" }), res.end(stubMp4(5));
    const asked = String(json?.messages?.at(-1)?.content ?? "");
    if (asked.includes("只回正文")) return send({ choices: [{ message: { content: "```\n零下二十度，一次点着。\n```" } }] });
    send({ choices: [{ message: { content: "收到" } }] });
  });
  await new Promise<void>((resolve) => fake.listen(0, "127.0.0.1", resolve));
  root = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
  fakeUrl = `${root}/v1`;
});

after(() => fake.close());

async function boot(withModels = true) {
  const dataDir = mkdtempSync(join(tmpdir(), "super-media-projects-"));
  const app = createApp({ dataDir, skillsDir: join(import.meta.dirname, "../../../skills"), pollMs: 15 });
  await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  const base = `http://localhost:${(app.server.address() as AddressInfo).port}`;
  const api = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(base + path, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, data: (await res.json()) as any };
  };
  const state = async () => (await api("GET", "/api/state")).data;
  const done = async (id: string): Promise<Task> => {
    for (let i = 0; i < 400; i += 1) {
      const task = ((await state()).tasks as Task[]).find((t) => t.id === id && ["succeeded", "failed", "cancelled"].includes(t.status));
      if (task) return task;
      await new Promise((r) => setTimeout(r, 15));
    }
    throw new Error("任务一直没做完");
  };
  const close = () => {
    app.tasks.dispose();
    app.server.close();
    app.server.closeAllConnections();
    rmSync(dataDir, { recursive: true, force: true });
  };
  if (withModels) {
    await api("POST", "/api/providers", { baseUrl: fakeUrl, apiKey: "k" });
    await api("PUT", "/api/settings", { rewritePrompts: false, singleLimit: null });
  }
  const s = await state();
  const id = (name: string) => encodeURIComponent(s.models.find((m: any) => m.name === name).id);
  return { api, state, done, close, base, dataDir, id, projectId: s.projects[0].id as string };
}

test("项目状态、系列和默认设置：能改能清，不对的说清楚", async () => {
  const t = await boot(false);
  try {
    let r = await t.api("PATCH", `/api/projects/${t.projectId}`, { status: "shooting", series: " 新品季 ", defaults: { style: "胶片写实", ratio: "9:16", seed: 1234 } });
    assert.equal(r.status, 200, r.data.error);
    assert.equal(r.data.status, "shooting");
    assert.equal(r.data.series, "新品季");
    assert.deepEqual(r.data.defaults, { style: "胶片写实", ratio: "9:16", seed: 1234 });
    // 只改一项，别的照旧；“进行中”就是没有状态。
    r = await t.api("PATCH", `/api/projects/${t.projectId}`, { status: "active", series: "", defaults: { seed: null } });
    assert.equal(r.data.status, undefined);
    assert.equal(r.data.series, undefined);
    assert.deepEqual(r.data.defaults, { style: "胶片写实", ratio: "9:16" });
    r = await t.api("PATCH", `/api/projects/${t.projectId}`, { defaults: { style: "", ratio: null } });
    assert.equal(r.data.defaults, undefined, "全清空了就不留空对象");
    for (const [body, message] of [
      [{ status: "finished" }, /草稿、进行中、拍摄中、等你拍板、已完成/],
      [{ defaults: { ratio: "宽屏" } }, /宽:高/],
      [{ defaults: { seed: -3 } }, /整数/],
      [{ defaults: "16:9" }, /格式不对/],
    ] as const) {
      const bad = await t.api("PATCH", `/api/projects/${t.projectId}`, body);
      assert.equal(bad.status, 400);
      assert.match(bad.data.error, message);
    }
  } finally {
    t.close();
  }
});

test("批量管理：一起改状态、系列、归档；至少留一个没归档的", async () => {
  const t = await boot(false);
  try {
    const a = (await t.api("POST", "/api/projects", { name: "春季新品" })).data.id;
    const b = (await t.api("POST", "/api/projects", { name: "门店开业" })).data.id;
    assert.match((await t.api("POST", "/api/projects/batch", { ids: [] })).data.error, /先勾上/);
    assert.match((await t.api("POST", "/api/projects/batch", { ids: [a, "nope"], status: "done" })).data.error, /找不到/);
    assert.equal((await t.state()).projects.find((p: any) => p.id === a).status, undefined, "有一个找不到就一个都不改");
    let r = await t.api("POST", "/api/projects/batch", { ids: [a, b], status: "done", series: "开春" });
    assert.equal(r.status, 200, r.data.error);
    const projects = (await t.state()).projects as any[];
    for (const id of [a, b]) {
      const p = projects.find((x) => x.id === id);
      assert.deepEqual([p.status, p.series], ["done", "开春"]);
    }
    assert.match((await t.api("POST", "/api/projects/batch", { ids: [a, b], status: "later" })).data.error, /项目状态只能是/);
    r = await t.api("POST", "/api/projects/batch", { ids: [a, b], archived: true });
    assert.equal(r.status, 200);
    assert.match((await t.api("POST", "/api/projects/batch", { ids: [t.projectId], archived: true })).data.error, /至少要留一个/);
    r = await t.api("POST", "/api/projects/batch", { ids: [a], archived: false, series: "" });
    assert.deepEqual([r.data[0].archived, r.data[0].series], [false, undefined]);
  } finally {
    t.close();
  }
});

test("项目固定了种子：自己写格式里有 {seed} 的模型真的收到这个数", async () => {
  const t = await boot();
  try {
    await t.api("PATCH", `/api/projects/${t.projectId}`, { defaults: { seed: 1234 } });
    const custom = { create: { path: "/make-video", body: { model: "{model}", prompt: "{prompt}", seed: "{seed}", seconds: "{seconds}" } }, result: "url" };
    const set = await t.api("PATCH", `/api/models/${t.id("video-x")}`, { category: "video", modes: ["text-to-video"], protocol: "custom", custom, price: 0.1 });
    assert.equal(set.status, 200, set.data.error);
    calls.length = 0;
    const made = await t.api("POST", "/api/generate/video", { prompt: "雪山上的日出", mode: "text", seconds: 5, ratio: "16:9", projectId: t.projectId });
    assert.equal(made.status, 200, made.data.error);
    const task = await t.done(made.data.id);
    assert.equal(task.status, "succeeded", task.error?.message);
    assert.equal(task.request.seed, 1234);
    const sent = calls.find((c) => c.path === "/v1/make-video")!.json;
    assert.equal(sent.seed, 1234, "整个占位换成了数字");
    // 别的项目没固定种子，就不带。
    const other = (await t.api("POST", "/api/projects", { name: "别的" })).data.id;
    calls.length = 0;
    const second = await t.done((await t.api("POST", "/api/generate/video", { prompt: "海边", mode: "text", seconds: 5, ratio: "16:9", projectId: other })).data.id);
    assert.equal(second.request.seed, undefined);
    assert.equal(calls.find((c) => c.path === "/v1/make-video")!.json.seed, undefined);
  } finally {
    t.close();
  }
});

test("画质选“高”：只发给认这个参数的模型（gpt-image），别的模型不发，免得被拒", async () => {
  const t = await boot();
  try {
    calls.length = 0;
    let made = await t.api("POST", "/api/generate/image", { prompt: "一杯拿铁", ratio: "1:1", count: 1, modelId: decodeURIComponent(t.id("gpt-image-1")), quality: "high", projectId: t.projectId });
    assert.equal(made.status, 200, made.data.error);
    let task = await t.done(made.data.id);
    assert.equal(task.status, "succeeded", task.error?.message);
    assert.equal(task.request.quality, "high");
    assert.equal(calls.find((c) => c.path === "/v1/images/generations")!.json.quality, "high");
    calls.length = 0;
    made = await t.api("POST", "/api/generate/image", { prompt: "一杯拿铁", ratio: "1:1", count: 1, modelId: decodeURIComponent(t.id("image-pro")), quality: "high", projectId: t.projectId });
    task = await t.done(made.data.id);
    assert.equal(task.status, "succeeded", task.error?.message);
    assert.equal("quality" in calls.find((c) => c.path === "/v1/images/generations")!.json, false);
    // 标准画质哪个模型都不发。
    calls.length = 0;
    made = await t.api("POST", "/api/generate/image", { prompt: "一杯拿铁", ratio: "1:1", count: 1, modelId: decodeURIComponent(t.id("gpt-image-1")), projectId: t.projectId });
    task = await t.done(made.data.id);
    assert.equal(task.request.quality, undefined);
    assert.equal("quality" in calls.find((c) => c.path === "/v1/images/generations")!.json, false);
  } finally {
    t.close();
  }
});

test("写文字：交给对话模型，去掉代码块记号；没有对话模型时说清楚", async () => {
  const bare = await boot(false);
  try {
    const r = await bare.api("POST", "/api/generate/text", { prompt: "露营炉新品", kind: "copy" });
    assert.equal(r.status, 400);
    assert.match(r.data.error, /写文字要一个对话模型/);
  } finally {
    bare.close();
  }
  const t = await boot();
  try {
    assert.match((await t.api("POST", "/api/generate/text", { prompt: " ", kind: "copy" })).data.error, /说说要写什么/);
    calls.length = 0;
    const r = await t.api("POST", "/api/generate/text", { prompt: "露营炉新品，零下也能点着", kind: "title" });
    assert.equal(r.status, 200, r.data.error);
    assert.deepEqual(r.data, { text: "零下二十度，一次点着。", model: "chat-plain" });
    const asked = calls.find((c) => c.path === "/v1/chat/completions")!.json.messages.at(-1).content;
    assert.match(asked, /5 个标题/);
    assert.match(asked, /露营炉新品，零下也能点着/);
    assert.equal((await t.state()).tasks.length, 0, "写文字不进任务列表");
  } finally {
    t.close();
  }
});

test("提示词来源：加的时候要取得到；之后取不到就留着上一次的，记下原因", async () => {
  const t = await boot(false);
  try {
    feedBroken = false;
    assert.match((await t.api("POST", "/api/prompt-sources", { url: "ftp://x" })).data.error, /http 或 https/);
    const html = await t.api("POST", "/api/prompt-sources", { url: `${root}/page.html` });
    assert.equal(html.status, 400);
    assert.match(html.data.error, /取不到.*不是 JSON/);
    assert.equal((await t.state()).promptSources.length, 0, "第一次就取不到的不留");

    const added = await t.api("POST", "/api/prompt-sources", { name: "团队的", url: `${root}/feed.json`, every: "week" });
    assert.equal(added.status, 200, added.data.error);
    const id = added.data.id as string;
    assert.deepEqual(
      added.data.entries.map((e: any) => [e.category, e.title]),
      [
        ["动物", "橘猫"],
        ["未分类", "海边的灯塔，黄昏"],
      ],
    );
    assert.equal(added.data.every, "week");
    assert.ok(added.data.fetchedAt);

    // 来源坏了：再取一次，报错记下来，上次的内容还在。
    feedBroken = true;
    let r = await t.api("POST", `/api/prompt-sources/${id}/refresh`);
    assert.equal(r.status, 200);
    assert.ok(r.data.error);
    assert.equal(r.data.entries.length, 2);
    assert.equal(r.data.fetchedAt, added.data.fetchedAt);
    // 修好了，内容换成新的，报错清掉。
    feedBroken = false;
    feed = { prompts: [{ prompt: "新的一条" }] };
    r = await t.api("POST", `/api/prompt-sources/${id}/refresh`);
    assert.equal(r.data.error, undefined);
    assert.deepEqual(r.data.entries.map((e: any) => e.prompt), ["新的一条"]);

    r = await t.api("PATCH", `/api/prompt-sources/${id}`, { name: "改个名", every: "manual" });
    assert.deepEqual([r.data.name, r.data.every], ["改个名", "manual"]);
    // 状态里带着来源，浏览器能看到。
    assert.equal((await t.state()).promptSources[0].name, "改个名");
    await t.api("DELETE", `/api/prompt-sources/${id}`);
    assert.equal((await t.state()).promptSources.length, 0);
    assert.match((await t.api("POST", `/api/prompt-sources/${id}/refresh`)).data.error, /找不到/);
  } finally {
    feed = [{ title: "橘猫", category: "动物", prompt: "一只橘猫趴在窗台上晒太阳" }, { prompt: "海边的灯塔，黄昏" }];
    t.close();
  }
});

test("导出工程再导入：换了编号、带上文件、资产重新编号、导进来的任务不算这个月的花费", async () => {
  const t = await boot();
  const there = await boot(false);
  try {
    // 在源项目里攒点东西：一张生成的图（有花费）、一个带图的资产、一份剧本、一块画布、一条时间线。
    await t.api("PATCH", `/api/models/${t.id("gpt-image-1")}`, { price: 0.04 });
    const made = await t.api("POST", "/api/generate/image", { prompt: "雪山上的柴犬", ratio: "1:1", count: 1, modelId: decodeURIComponent(t.id("gpt-image-1")), projectId: t.projectId });
    const task = await t.done(made.data.id);
    assert.equal(task.status, "succeeded", task.error?.message);
    const image = task.outputs[0]!.url;
    const asset = (await t.api("POST", "/api/assets", { projectId: t.projectId, kind: "character", name: "柴犬", description: "白色围巾", image })).data;
    assert.ok(asset.id, JSON.stringify(asset));
    const script = (await t.api("POST", "/api/scripts", { projectId: t.projectId, title: "雪山之约", text: "第一场。柴犬爬上山顶。" })).data;
    const canvas = (await t.api("POST", "/api/canvases", { projectId: t.projectId, title: "主画布" })).data;
    await t.api("POST", `/api/canvases/${canvas.id}/ops`, { ops: [{ type: "add_node", nodeType: "image", id: "n1", title: "柴犬", taskId: task.id, x: 0, y: 0 }] });
    const timeline = (await t.api("POST", "/api/timelines", { projectId: t.projectId, title: "成片" })).data;
    await t.api("PATCH", `/api/projects/${t.projectId}`, { name: "雪山之约", status: "waiting", series: "新品季", defaults: { seed: 9 } });

    const res = await fetch(`${t.base}/api/projects/${t.projectId}/export`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "application/zip");
    assert.match(res.headers.get("content-disposition")!, /filename\*=UTF-8''.*\.smproj/);
    const bytes = Buffer.from(await res.arrayBuffer());
    const names = readZip(bytes).map((e) => e.name);
    assert.ok(names.includes("project.json"));
    assert.ok(names.includes(`media/${image.slice("/media/".length)}`), names.join());

    // 导到另一台“电脑”上。
    const spentBefore = (await there.state()).spent;
    const imported = await fetch(`${there.base}/api/projects/import`, { method: "POST", body: bytes });
    const project = (await imported.json()) as any;
    assert.equal(imported.status, 200, project.error);
    assert.notEqual(project.id, t.projectId);
    assert.deepEqual([project.name, project.status, project.series, project.defaults?.seed, project.archived], ["雪山之约", "waiting", "新品季", 9, false]);
    const s = await there.state();
    const mine = <T extends { projectId: string | null }>(list: T[]) => list.filter((x) => x.projectId === project.id);
    const [newAsset] = mine<any>(s.assets);
    assert.equal(newAsset.name, "柴犬");
    assert.notEqual(newAsset.id, asset.id);
    assert.match(newAsset.code, /^A-\d+/);
    assert.equal(newAsset.images[0], image, "文件名没撞，照原名存");
    assert.ok(existsSync(join(there.dataDir, "media", image.slice("/media/".length))));
    assert.deepEqual(readFileSync(join(there.dataDir, "media", image.slice("/media/".length))), readFileSync(join(t.dataDir, "media", image.slice("/media/".length))));
    const [newTask] = mine<any>(s.tasks);
    assert.notEqual(newTask.id, task.id);
    assert.equal(newTask.imported, true);
    assert.equal(s.spent, spentBefore, "导进来的任务钱是在别处花的");
    const [newScript] = mine<any>(s.scripts);
    assert.notEqual(newScript.id, script.id);
    assert.equal(newScript.title, "雪山之约");
    const [newCanvas] = mine<any>(s.canvases);
    assert.notEqual(newCanvas.id, canvas.id);
    assert.equal(newCanvas.nodes[0].taskId, newTask.id, "画布里引用的任务跟着换了编号");
    assert.equal(mine<any>(s.timelines)[0].title, timeline.title);
    // 新项目里没有一处还写着旧编号（文件名里带着旧任务编号不算，那是文件的名字）。
    const strings: string[] = [];
    const walk = (v: unknown): void => void (typeof v === "string" ? strings.push(v) : v && typeof v === "object" ? Object.values(v).forEach(walk) : undefined);
    walk([mine<any>(s.assets), mine<any>(s.tasks), mine<any>(s.scripts), mine<any>(s.canvases), mine<any>(s.timelines), project]);
    for (const old of [t.projectId, task.id, asset.id, script.id, canvas.id, timeline.id]) assert.equal(strings.includes(old), false, old);

    // 再导一次是另一个项目；同名同大小的文件不重复存。
    const again = (await (await fetch(`${there.base}/api/projects/import`, { method: "POST", body: bytes })).json()) as any;
    assert.notEqual(again.id, project.id);
    assert.equal(again.name, `${project.name}（导入）`, "同名的标一下");
    const s2 = await there.state();
    assert.equal(s2.projects.length, 3);
    assert.equal(s2.assets.find((a: any) => a.projectId === again.id).images[0], image, "同一个文件，没有另存一份改名的");
    const codes = s2.assets.map((a: any) => a.code);
    assert.equal(new Set(codes).size, codes.length, "资产编号不重复");
  } finally {
    t.close();
    there.close();
  }
});

test("导入：不是工程文件、版本更新、坏了的包，都说清楚，不留半个项目", async () => {
  const t = await boot(false);
  const send = async (body: Uint8Array) => {
    const res = await fetch(`${t.base}/api/projects/import`, { method: "POST", body });
    return { status: res.status, data: (await res.json()) as any };
  };
  try {
    const enc = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
    let r = await send(new TextEncoder().encode("hello"));
    assert.equal(r.status, 400);
    assert.match(r.data.error, /读不出这个工程文件/);
    r = await send(writeZip([{ name: "readme.txt", data: enc("hi") }]));
    assert.match(r.data.error, /没有 project.json/);
    r = await send(writeZip([{ name: "project.json", data: enc({ format: "something-else" }) }]));
    assert.match(r.data.error, /不是本程序导出的/);
    r = await send(writeZip([{ name: "project.json", data: enc({ format: "super-media-project", version: 99, project: { id: "p", name: "x" } }) }]));
    assert.match(r.data.error, /更新的版本/);
    r = await send(writeZip([{ name: "project.json", data: new TextEncoder().encode("{坏了") }]));
    assert.match(r.data.error, /坏了/);
    assert.equal((await t.state()).projects.length, 1);
  } finally {
    t.close();
  }
});

test("zip：写出来能读回来；不安全的路径、校验不对、不认识的压缩方式都拒绝", () => {
  const entries = [
    { name: "project.json", data: new TextEncoder().encode(JSON.stringify({ a: "中文".repeat(200) })) },
    { name: "media/a.png", data: solidPng(8, 8, [1, 2, 3]) },
    { name: "media/empty.txt", data: new Uint8Array() },
  ];
  const zip = writeZip(entries);
  const back = readZip(zip);
  assert.deepEqual(
    back.map((e) => [e.name, Buffer.from(e.data).toString("base64")]),
    entries.map((e) => [e.name, Buffer.from(e.data).toString("base64")]),
  );
  // 不安全的名字。
  for (const name of ["../evil.txt", "/abs.txt", "a/../../b.txt", "C:\\x.txt"]) {
    assert.throws(() => readZip(writeZip([{ name, data: new Uint8Array([1]) }])), /不安全的文件名/, name);
  }
  // 校验不对：改一个字节的内容（png 是原样存的，好找）。
  const broken = Buffer.from(writeZip([{ name: "media/a.png", data: solidPng(8, 8, [1, 2, 3]) }]));
  broken[30 + "media/a.png".length + 20]! ^= 0xff;
  assert.throws(() => readZip(broken), /校验/);
  // 压缩方式改成不认识的（12 = bzip2）。
  const odd = Buffer.from(writeZip([{ name: "media/a.png", data: solidPng(8, 8, [1, 2, 3]) }]));
  odd.writeUInt16LE(12, 8);
  const central = odd.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  odd.writeUInt16LE(12, central + 10);
  assert.throws(() => readZip(odd), /压缩方式/);
  assert.throws(() => readZip(Buffer.from("not a zip at all")), /zip/i);
});
