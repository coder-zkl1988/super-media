import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CAMERA_EFFECTS,
  CAMERA_MOVES,
  DIRECTION_FIELDS,
  DIRECTION_SETS,
  ccLicense,
  directionText,
  footageCredit,
  mergeDirection,
  musicBriefMessages,
  readDirection,
  readLyrics,
  readMusicBrief,
  readStockHits,
  speechText,
  stockRequest,
  videoTool,
  videoToolPrompt,
  withCamera,
} from "../src/index";

test("运镜和特效都写进提示词；每一种都有说明", () => {
  assert.equal(withCamera("雪山日出", "push", "bullet-time"), "雪山日出\n\nCamera: slow push-in toward the subject.\nEffect: bullet-time effect: time freezes mid-action while the camera orbits around the frozen subject.");
  assert.equal(withCamera("雪山日出", undefined, "whip-pan"), "雪山日出\n\nEffect: fast whip pan with strong motion blur, used as a transition.");
  assert.equal(withCamera(" 雪山日出 ", "", "nope"), "雪山日出");
  assert.deepEqual(
    CAMERA_MOVES.map((c) => c.label),
    ["固定", "推镜", "拉镜", "左摇", "右摇", "环绕", "跟拍", "升降", "手持"],
  );
  for (const c of [...CAMERA_MOVES, ...CAMERA_EFFECTS]) assert.ok(c.hint && c.phrase, c.id);
  assert.ok(CAMERA_EFFECTS.some((c) => c.label === "子弹时间") && CAMERA_EFFECTS.some((c) => c.label === "甩镜转场"));
});

test("影视指导：读法、写进提示词的样子、这一镜盖过项目的、现成的几套都是完整的", () => {
  assert.deepEqual(readDirection({ style: "  纪实   手持 ", palette: "", camera: 3, rhythm: "长".repeat(60) }), { style: "纪实 手持", rhythm: "长".repeat(40) });
  assert.equal(readDirection({}), undefined);
  assert.equal(readDirection(null), undefined);
  assert.throws(() => readDirection("纪实"), /格式不对/);
  assert.equal(directionText({ style: "纪实手持", camera: "35mm" }), "风格：纪实手持；相机：35mm");
  assert.equal(directionText(undefined), "");
  assert.deepEqual(mergeDirection({ style: "电影感", palette: "冷蓝" }, { style: "动画" }), { style: "动画", palette: "冷蓝" });
  assert.equal(mergeDirection(undefined, undefined), undefined);
  for (const set of DIRECTION_SETS) for (const f of DIRECTION_FIELDS) assert.ok(set.direction[f.key], `${set.name} 缺 ${f.label}`);
});

test("台词里的停顿和语气：认标记的模型换成标记；不认的停顿变省略号、语气去掉并说出来", () => {
  const text = "零下十二度，[停 0.5 秒]也要喝口热的。[笑声]你等了一夜？[叹气][停 2 秒]走吧。";
  assert.deepEqual(speechText(text, true), { text: '零下十二度，<break time="0.5s" />也要喝口热的。[laughs]你等了一夜？[sighs]<break time="2s" />走吧。', dropped: [] });
  assert.deepEqual(speechText(text, false), { text: "零下十二度，……也要喝口热的。你等了一夜？" + "……".repeat(4) + "走吧。", dropped: ["笑声", "叹气"] });
  // 停顿的长短有上下限：超过 5 秒按 5 秒，省略号最多 4 个。
  assert.equal(speechText("好[停 9 秒]的", true).text, '好<break time="5s" />的');
  assert.equal(speechText("好[停 9 秒]的", false).text, "好" + "……".repeat(4) + "的");
  assert.equal(speechText("[呼吸][咳嗽]开始", false).text, "开始");
  assert.equal(speechText("没有标记", false).dropped.length, 0);
});

test("按画面配乐：问法里带上时长和要求；读回来的描述带上速度，不合理的速度不要", () => {
  const ask = musicBriefMessages(26.4, "不要鼓");
  assert.match(ask, /26 秒/);
  assert.match(ask, /用户的要求：不要鼓/);
  assert.deepEqual(readMusicBrief('好的 {"prompt":"warm solo piano, sunrise","bpm":72.4,"mood":"安静、开阔"}'), { prompt: "warm solo piano, sunrise, 72 BPM", bpm: 72, mood: "安静、开阔" });
  assert.equal(readMusicBrief('{"prompt":"ambient pad, 60 BPM","bpm":60}').prompt, "ambient pad, 60 BPM", "已经写了 BPM 的不重复加");
  assert.equal(readMusicBrief('{"prompt":"x","bpm":999}').bpm, null);
  assert.throws(() => readMusicBrief('{"bpm":80}'), /没给出音乐描述/);
  assert.equal(readLyrics("  [主歌]\r\n雪落在山脊上  "), "[主歌]\n雪落在山脊上");
  assert.equal(readLyrics("   "), undefined);
  assert.equal(readLyrics("字".repeat(4000))!.length, 3000);
});

test("知识共享许可：看网址认出名字、要不要署名、能不能商用", () => {
  assert.deepEqual(ccLicense("http://creativecommons.org/publicdomain/zero/1.0/"), { label: "CC0（公共领域）", credit: false, commercial: true });
  assert.deepEqual(ccLicense("http://creativecommons.org/licenses/by/4.0/"), { label: "CC BY 4.0", credit: true, commercial: true });
  assert.deepEqual(ccLicense("http://creativecommons.org/licenses/by-nc-sa/3.0/"), { label: "CC BY-NC-SA 3.0", credit: true, commercial: false });
  assert.deepEqual(ccLicense("http://artlibre.org/licence/lal/"), { label: "自由艺术许可（LAL）", credit: true, commercial: true });
  assert.deepEqual(ccLicense("https://example.com/eula"), { label: "其他许可（看原页面）", credit: true, commercial: null });
  assert.equal(ccLicense("").label, "没写许可");
});

test("找现成的声音：Freesound 和 Jamendo 的请求和返回整理成同一个样子；不让下载的不列", () => {
  const fs = stockRequest("freesound", "https://freesound.org", "KEY", " wind snow ", "any");
  assert.equal(fs.headers.Authorization, "Token KEY", "密钥放请求头，不放网址里");
  assert.match(fs.url, /^https:\/\/freesound\.org\/apiv2\/search\/\?query=wind\+snow&fields=id%2Cname%2Cduration%2Clicense%2Cusername%2Cpreviews%2Curl&page_size=24$/);
  const jm = stockRequest("jamendo", "https://api.jamendo.com", "CID", "piano", "any");
  assert.match(jm.url, /^https:\/\/api\.jamendo\.com\/v3\.0\/tracks\/\?client_id=CID&format=json&limit=24&search=piano&audioformat=mp32$/);

  const sounds = readStockHits("freesound", {
    results: [
      { id: 1, name: "Wind on ridge", duration: 12.5, license: "http://creativecommons.org/licenses/by/4.0/", username: "snowman", url: "https://freesound.org/people/snowman/sounds/1/", previews: { "preview-hq-mp3": "https://cdn.freesound.org/previews/1-hq.mp3" } },
      { id: 2, name: "没有试听", duration: 3, license: "", username: "x", previews: {} },
      { id: 3, name: "http 的不要", duration: 3, license: "", username: "x", previews: { "preview-hq-mp3": "http://cdn/3.mp3" } },
    ],
  });
  assert.deepEqual(
    sounds.map((h) => [h.id, h.title, h.author, h.authorUrl, h.license, h.credit, h.commercial, h.file, h.seconds]),
    [["1", "Wind on ridge", "snowman", "https://freesound.org/people/snowman/", "CC BY 4.0", true, true, "https://cdn.freesound.org/previews/1-hq.mp3", 12.5]],
  );
  const tracks = readStockHits("jamendo", {
    headers: { status: "success" },
    results: [
      { id: "887209", name: "Morning", duration: "216", artist_name: "We Are FM", license_ccurl: "http://creativecommons.org/licenses/by-nc-sa/3.0/", audio: "https://prod-1.storage.jamendo.com/?trackid=887209&format=mp31", audiodownload: "https://prod-1.storage.jamendo.com/download/track/887209/mp32/", audiodownload_allowed: true, shareurl: "https://www.jamendo.com/track/887209", image: "https://usercontent.jamendo.com/x.jpg" },
      { id: "2", name: "不让下载", duration: "100", artist_name: "x", audiodownload_allowed: false, audiodownload: "", audio: "" },
    ],
  });
  assert.deepEqual(
    tracks.map((h) => [h.id, h.title, h.author, h.seconds, h.license, h.credit, h.commercial, h.preview?.slice(0, 30)]),
    [["887209", "Morning", "We Are FM", 216, "CC BY-NC-SA 3.0", true, false, "https://prod-1.storage.jamendo"]],
  );
  assert.equal(
    footageCredit({ provider: "jamendo", author: "We Are FM", pageUrl: "https://www.jamendo.com/track/887209", license: "CC BY-NC-SA 3.0", kind: "audio", title: "Morning" }),
    "音乐：《Morning》，We Are FM（Jamendo），CC BY-NC-SA 3.0，https://www.jamendo.com/track/887209",
  );
  assert.equal(footageCredit({ provider: "freesound", author: "snowman", pageUrl: "", license: "CC0（公共领域）", kind: "audio" }), "音效：snowman（Freesound），CC0（公共领域）");
  assert.match(footageCredit({ provider: "pexels", author: "a", pageUrl: "", license: "Pexels License" }), /^视频素材：/);
});

test("视频转绘：要写画风，写进去的话要求动作和构图不变", () => {
  const tool = videoTool("stylize")!;
  assert.equal(tool.label, "视频转绘");
  assert.throws(() => videoToolPrompt(tool, {}), /需要写一句话/);
  assert.match(videoToolPrompt(tool, { prompt: "黏土动画" }), /in this visual style: 黏土动画\. Keep every subject, movement/);
});
