import { test } from "node:test";
import assert from "node:assert/strict";
import {
  FILM_TYPES,
  STYLE_PRESETS,
  arcOrder,
  budgetCheck,
  directionLines,
  fitOf,
  hasModelFor,
  keepParts,
  licenseTags,
  pickManifestFile,
  proposalMessage,
  readFreezes,
  readMeaning,
  readMotion,
  readStockHits,
  screenplay,
  seriesNote,
  stockRequest,
  type ModelRecord,
} from "../src/index";

const model = (category: string, modes: string[], enabled = true) => ({ category, modes, enabled }) as unknown as Pick<ModelRecord, "category" | "modes" | "enabled">;

test("12 种片型：每种都有去处，在这里做的有流程，要什么模型写明白", () => {
  assert.equal(FILM_TYPES.length, 12);
  assert.deepEqual(FILM_TYPES.map((t) => t.label), ["动画解说", "动效短片", "数字人口播", "电影感预告", "长片切短片", "真实素材蒙太奇", "实拍加动画", "翻译配音", "播客转视频", "录屏演示", "真人口播", "角色动画"]);
  for (const t of FILM_TYPES) assert.ok(t.how.kind === "production" ? t.needs.includes("chat") && t.needs.includes("image") : t.how.path.startsWith("/"), t.label);
  const models = [model("chat", ["text"]), model("image", ["text-to-image"]), model("speech", ["tts"]), model("video", ["first-frame"], false)];
  assert.deepEqual(["chat", "image", "speech", "video", "lip-sync", "transcribe"].map((n) => hasModelFor(models, n as never)), [true, true, true, false, false, false]);
  assert.ok(hasModelFor([model("video", ["lip-sync"])], "lip-sync"));
  // 片型和风格交给模型的那几句。
  const lines = directionLines({ filmType: "trailer", look: { id: "premium", text: STYLE_PRESETS.find((s) => s.id === "premium")!.look } }, "这是第 2 集");
  assert.equal(lines.length, 3);
  assert.match(lines[0]!, /^片型：电影感预告/);
  assert.match(lines[1]!, /高级极简/);
  assert.ok(proposalMessage("做个预告", 30, { audience: "露营的人", questions: [], points: ["a", "b", "c"], angles: ["x", "y"], unsure: [] }, undefined, lines).includes("画面风格已经定了"));
  assert.deepEqual(directionLines({ filmType: "stock-montage" }), [], "在别处做的片型不往提示里加");
});

test("预算上限：超了、算不出来、没设都分得清", () => {
  assert.deepEqual(budgetCheck(undefined, 3, 100), { over: false, unknown: false, left: null });
  assert.deepEqual(budgetCheck(30, 0.4, 4.2), { over: false, unknown: false, left: 29.6 });
  assert.deepEqual(budgetCheck(30, 28, 4.2), { over: true, unknown: false, left: 2 });
  assert.deepEqual(budgetCheck(30, 0, null), { over: false, unknown: true, left: 30 });
  assert.equal(budgetCheck(5, 1, 4).over, false, "正好用完不算超");
});

test("分集：告诉模型这是第几集、前面讲过什么", () => {
  assert.match(seriesNote({ episode: 1, total: 6 }, []), /第 1 集（一共 6 集）[\s\S]*交代这个系列/);
  const note = seriesNote({ episode: 3, total: 6 }, [{ episode: 1, brief: "怎么选营地", title: "第一晚" }, { episode: 2, brief: "怎么搭帐篷" }]);
  assert.match(note, /第 1 集：怎么选营地（片名“第一晚”）/);
  assert.match(note, /不要重复前面讲过的内容/);
});

test("剧本页：每场一个标题，下面是画面和“谁（怎么说）：说什么”；没划场的按原文排", () => {
  const script = {
    title: "露营炉",
    text: "",
    scenes: [{ id: "s1", title: "外景 · 雪线营地 · 清晨", start: 0, end: 1, note: "" }],
    shots: [
      { sceneId: "s1", description: "风很大。一只手拧开炉头。", line: "旁白（低声）：零下十二度，也要喝口热的。" },
      { sceneId: "s1", description: "火苗升起来。", line: "" },
      { sceneId: "s1", description: "", line: "小满：好了！" },
    ],
  } as never;
  assert.deepEqual(screenplay(script), [
    {
      heading: "外景 · 雪线营地 · 清晨",
      blocks: [
        { kind: "action", text: "风很大。一只手拧开炉头。" },
        { kind: "line", who: "旁白", how: "低声", text: "零下十二度，也要喝口热的。" },
        { kind: "action", text: "火苗升起来。" },
        { kind: "line", who: "小满", text: "好了！" },
      ],
    },
  ]);
  const raw = screenplay({ title: "草稿", text: "清晨，营地。\n\n旁白：天还没亮。", scenes: [], shots: [] } as never);
  assert.deepEqual(raw, [{ heading: "草稿", blocks: [{ kind: "action", text: "清晨，营地。" }, { kind: "line", who: "旁白", text: "天还没亮。" }] }]);
});

test("找素材的新来源：公共档案、航天影像、百科共享都不要密钥，读得出标题、许可和要下载的文件", () => {
  assert.match(stockRequest("archive", "https://archive.org", "", "snow tent", "any").url, /advancedsearch\.php\?q=%28snow\+tent%29\+AND\+mediatype%3A%28movies%29/);
  assert.match(stockRequest("nasa", "https://images-api.nasa.gov", "", "launch", "any").url, /search\?q=launch&media_type=video/);
  assert.match(stockRequest("commons", "https://commons.wikimedia.org", "", "rain", "any").url, /gsrsearch=filemime%3Avideo%2Fwebm\+rain/);

  const archive = readStockHits("archive", { response: { docs: [{ identifier: "night_rain_1958", title: "Night Rain", subject: ["rain", "street"], description: "<p>A wet <b>street</b>.</p>", licenseurl: "http://creativecommons.org/licenses/by-nd/4.0/", creator: "Someone" }, { identifier: "bad id/../x" }] } });
  assert.equal(archive.length, 1);
  assert.deepEqual([archive[0]!.file, archive[0]!.manifest, archive[0]!.license, archive[0]!.noDerivs, archive[0]!.credit], ["https://archive.org/metadata/night_rain_1958", true, "CC BY-ND 4.0", true, true]);
  assert.deepEqual(licenseTags(archive[0]!), ["可商用", "要署名", "不能改"]);
  assert.match(archive[0]!.words!, /Night Rain rain street {1,2}A wet {1,2}street/);

  const nasa = readStockHits("nasa", { collection: { items: [{ href: "https://images-assets.nasa.gov/video/A1/collection.json", data: [{ nasa_id: "A1", title: "Launch at night", keywords: ["rocket", "night"], center: "KSC" }], links: [{ rel: "preview", href: "https://images-assets.nasa.gov/video/A1/A1~thumb.jpg" }] }] } });
  assert.deepEqual([nasa[0]!.author, nasa[0]!.manifest, nasa[0]!.thumb], ["KSC", true, "https://images-assets.nasa.gov/video/A1/A1~thumb.jpg"]);
  assert.equal(pickManifestFile("nasa", nasa[0]!.file, ["http://images-assets.nasa.gov/video/A1/A1~orig.mp4", "http://images-assets.nasa.gov/video/A1/A1~medium.mp4", "http://images-assets.nasa.gov/video/A1/A1~thumb.jpg"]), "https://images-assets.nasa.gov/video/A1/A1~medium.mp4");
  assert.equal(
    pickManifestFile("archive", "https://archive.org/metadata/night_rain_1958", { metadata: { identifier: "night_rain_1958" }, files: [{ name: "rain.ogv", size: "10" }, { name: "rain 1080.mp4", size: "900000000", height: "1080" }, { name: "rain_512kb.mp4", size: "4000000", height: "360" }, { name: "rain.mp4", size: "30000000", height: "720" }] }),
    "https://archive.org/download/night_rain_1958/rain.mp4",
  );
  assert.equal(pickManifestFile("archive", "https://archive.org/metadata/x", { files: [{ name: "a.ogv" }] }), null);

  const commons = readStockHits("commons", {
    query: {
      pages: {
        "2": { pageid: 2, index: 2, title: "File:Rain_on_window.webm", imageinfo: [{ url: "https://upload.wikimedia.org/x/Rain_on_window.webm", thumburl: "https://upload.wikimedia.org/x/t.jpg", descriptionurl: "https://commons.wikimedia.org/wiki/File:Rain_on_window.webm", mime: "video/webm", width: 1280, height: 720, duration: 12.5, extmetadata: { LicenseShortName: { value: "CC BY-SA 4.0" }, LicenseUrl: { value: "https://creativecommons.org/licenses/by-sa/4.0" }, Artist: { value: '<a href="x">Ann</a>' } } }] },
        "1": { pageid: 1, index: 1, title: "File:Old_film.webm", imageinfo: [{ url: "https://upload.wikimedia.org/x/Old_film.webm", mime: "video/webm", width: 640, height: 480, duration: 30, extmetadata: { LicenseShortName: { value: "Public domain" } } }] },
        "3": { pageid: 3, index: 3, title: "File:Clip.ogv", imageinfo: [{ url: "https://upload.wikimedia.org/x/Clip.ogv", mime: "video/ogg" }] },
      },
    },
  });
  assert.deepEqual(commons.map((h) => [h.title, h.license, h.author, h.credit]), [["Old_film", "公有领域", "维基共享资源上的作者", false], ["Rain_on_window", "CC BY-SA 4.0", "Ann", true]]);
  assert.deepEqual(licenseTags(commons[0]!), ["可商用"]);
  assert.deepEqual(licenseTags({ provider: "pexels" }), ["可商用"]);
  assert.deepEqual(licenseTags({ provider: "mine" }), ["你自己的"]);
});

test("贴不贴：要找的词有多少出现在标题和标签里；模型给的近义词也算一点；中文按两个字一组", () => {
  assert.equal(fitOf("rain night street", "rainy night on a wet street").label, "很贴");
  assert.equal(fitOf("rain night street", "night city lights").label, "较贴");
  assert.equal(fitOf("rain night street", "mountain sunrise").label, "一般");
  assert.equal(fitOf("雨夜路口", "rain at night, empty crossroad").label, "一般", "中文和英文对不上");
  assert.equal(fitOf("雨夜路口", "rain at night, empty crossroad", [], "rain night crossroad").label, "很贴", "模型改写的英文搜索词全对上");
  assert.equal(fitOf("雨夜路口", "rain on a roof", [], "rain night crossroad").label, "较贴", "对上三个里的一个");
  assert.equal(fitOf("雨夜路口", "sunny beach", ["wet street"], "rain night crossroad").label, "一般");
  assert.equal(fitOf("雨夜路口", "wet street", ["wet street"], "rain night crossroad").label, "较贴", "近义词只加一点");
  assert.equal(fitOf("雨夜路口", "城市雨夜的路口").label, "很贴");
  // Pexels 没有标题，用页面地址里那一串词。
  const pexels = readStockHits("pexels", { videos: [{ id: 9, url: "https://www.pexels.com/video/rain-falling-on-a-window-at-night-856789/", image: "https://x/i.jpg", duration: 8, user: { name: "A" }, video_files: [{ file_type: "video/mp4", quality: "hd", width: 1920, height: 1080, link: "https://x/v.mp4" }] }] });
  assert.equal(pexels[0]!.words, "rain falling on a window at night");
  assert.deepEqual(readMeaning({ search: "rain night crossroad!", similar: ["wet street", 3, "城市夜景"] }), { search: "rain night crossroad", similar: ["wet street", "城市夜景"] });
  assert.throws(() => readMeaning({ similar: [] }), /英文关键词/);
});

test("按情绪起伏排、录屏去停顿、量画面动得多不多", () => {
  const order = arcOrder([
    { id: "a", energy: 9 },
    { id: "b", energy: 2 },
    { id: "c", energy: null },
    { id: "d", energy: 5 },
    { id: "e", energy: 14 },
  ]);
  assert.deepEqual(order.map((x) => x.id), ["d", "a", "e", "b", "c"], "从静到动，最静的落在最后，量不出来的放最后");
  assert.deepEqual(arcOrder([{ id: "x", energy: 3 }, { id: "y", energy: 1 }]).map((v) => v.id), ["y", "x"]);

  const log = "[freezedetect @ 0x1] lavfi.freezedetect.freeze_start: 2.5\n[freezedetect] lavfi.freezedetect.freeze_duration: 3\n[freezedetect] lavfi.freezedetect.freeze_end: 5.5\n[freezedetect] lavfi.freezedetect.freeze_start: 8\n";
  assert.deepEqual(readFreezes(log, 10), [[2.5, 5.5], [8, 10]]);
  assert.deepEqual(keepParts(10, [[2.5, 5.5], [8, 10]]), [[0, 2.8], [5.2, 8.3]]);
  assert.deepEqual(keepParts(6, []), [[0, 6]]);
  assert.equal(readMotion("x lavfi.signalstats.YAVG=120\nlavfi.signalstats.YAVG=2\nlavfi.signalstats.YAVG=4"), 3, "第一帧是整张画面的亮度，不算");
  assert.equal(readMotion("nothing"), null);
});
