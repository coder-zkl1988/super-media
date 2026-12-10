import assert from "node:assert/strict";
import { test } from "node:test";
import { BUILTIN_PROMPTS, PROMPT_CATEGORIES, WRITING_KINDS, promptSourceDue, readProjectDefaults, readPromptFeed, readSeries, readWriting, spentInMonth, writingMessage, type PromptSource } from "../src/index";

test("项目默认设置：读风格、比例、种子，空的去掉，不对的说清楚", () => {
  assert.deepEqual(readProjectDefaults({ style: " 胶片写实 ", ratio: "16:9", seed: 42 }), { style: "胶片写实", ratio: "16:9", seed: 42 });
  // 只改给了的那几项，其余照旧。
  assert.deepEqual(readProjectDefaults({ ratio: "9:16" }, { style: "水墨", seed: 7 }), { style: "水墨", ratio: "9:16", seed: 7 });
  // null 或空字符串就是去掉。
  assert.deepEqual(readProjectDefaults({ style: "", ratio: null, seed: null }, { style: "水墨", ratio: "1:1", seed: 7 }), {});
  assert.deepEqual(readProjectDefaults({ seed: 0 }), { seed: 0 });
  assert.deepEqual(readProjectDefaults({ seed: 2147483647 }), { seed: 2147483647 });
  assert.throws(() => readProjectDefaults({ ratio: "宽屏" }), /宽:高/);
  assert.throws(() => readProjectDefaults({ ratio: "0:9" }), /宽:高/);
  assert.throws(() => readProjectDefaults({ seed: -1 }), /0 到 2147483647/);
  assert.throws(() => readProjectDefaults({ seed: 1.5 }), /整数/);
  assert.throws(() => readProjectDefaults({ seed: "42" }), /整数/);
  assert.throws(() => readProjectDefaults({ seed: 2147483648 }), /整数/);
  assert.throws(() => readProjectDefaults([]), /格式不对/);
  assert.throws(() => readProjectDefaults("16:9"), /格式不对/);
  // 风格名最多 40 个字。
  assert.equal(readProjectDefaults({ style: "长".repeat(60) }).style?.length, 40);
});

test("系列名去掉两头空白、最多 20 个字，空的就是没有", () => {
  assert.equal(readSeries("  新品季 "), "新品季");
  assert.equal(readSeries(""), undefined);
  assert.equal(readSeries("   "), undefined);
  assert.equal(readSeries(12), undefined);
  assert.equal(readSeries("系".repeat(30))?.length, 20);
});

test("内置提示词：每条都有类别、标题和正文，编号不重复，类别都在列表里", () => {
  assert.ok(BUILTIN_PROMPTS.length >= 10);
  assert.equal(new Set(BUILTIN_PROMPTS.map((p) => p.id)).size, BUILTIN_PROMPTS.length);
  for (const p of BUILTIN_PROMPTS) {
    assert.ok(p.id.startsWith("builtin-"));
    assert.equal(p.source, "builtin");
    assert.ok(PROMPT_CATEGORIES.includes(p.category), p.category);
    assert.ok(p.title.trim() && p.prompt.length > 20);
  }
  // 每一类都至少有一条。
  for (const c of PROMPT_CATEGORIES) assert.ok(BUILTIN_PROMPTS.some((p) => p.category === c), c);
});

test("读提示词来源：认列表和 {prompts}，没 prompt 的跳过，标题和类别有默认", () => {
  const list = readPromptFeed([{ prompt: "一只橘猫趴在窗台上晒太阳，午后的光", title: "橘猫", category: "动物" }, { prompt: "  " }, "海边的灯塔，黄昏，长曝光的云"], "src1");
  assert.deepEqual(
    list.map((p) => [p.id, p.category, p.title]),
    [
      ["src1-0", "动物", "橘猫"],
      ["src1-2", "未分类", "海边的灯塔，黄昏，长曝光的云".slice(0, 16)],
    ],
  );
  assert.ok(list.every((p) => p.source === "src1"));
  assert.equal(readPromptFeed({ prompts: [{ prompt: "一张图" }] }, "s").length, 1);
  // 最多 500 条、每条最多 2000 字。
  assert.equal(readPromptFeed(Array.from({ length: 700 }, (_, i) => ({ prompt: `第 ${i} 条` })), "s").length, 500);
  assert.equal(readPromptFeed([{ prompt: "字".repeat(3000) }], "s")[0]!.prompt.length, 2000);
  assert.throws(() => readPromptFeed({ items: [] }, "s"), /不是提示词列表/);
  assert.throws(() => readPromptFeed("hello", "s"), /不是提示词列表/);
  assert.throws(() => readPromptFeed([{ title: "只有标题" }], "s"), /没有一条能用/);
});

test("提示词来源什么时候该重新取：手动的不取，每天/每周按上次取到的时间，失败的隔一小时", () => {
  const now = Date.parse("2026-12-10T12:00:00Z");
  const base: PromptSource = { id: "s", name: "来源", url: "http://x/p.json", every: "day", entries: [] };
  assert.equal(promptSourceDue({ ...base, every: "manual" }, now), false);
  assert.equal(promptSourceDue(base, now), true, "从没取到过就该取");
  assert.equal(promptSourceDue({ ...base, fetchedAt: "2026-12-10T00:00:00Z" }, now), false);
  assert.equal(promptSourceDue({ ...base, fetchedAt: "2026-12-09T11:00:00Z" }, now), true);
  assert.equal(promptSourceDue({ ...base, every: "week", fetchedAt: "2026-12-05T12:00:00Z" }, now), false);
  assert.equal(promptSourceDue({ ...base, every: "week", fetchedAt: "2026-12-03T11:00:00Z" }, now), true);
  // 上一次没取成：一小时内不再试，过了一小时再试。
  assert.equal(promptSourceDue({ ...base, fetchedAt: "2026-12-01T00:00:00Z", error: "连不上", triedAt: "2026-12-10T11:30:00Z" }, now), false);
  assert.equal(promptSourceDue({ ...base, fetchedAt: "2026-12-01T00:00:00Z", error: "连不上", triedAt: "2026-12-10T10:30:00Z" }, now), true);
});

test("写文字：要求加上用户说的，只要正文；读回来去掉代码块记号，空的算没写出来", () => {
  assert.deepEqual(
    WRITING_KINDS.map((k) => k.id),
    ["copy", "title", "script", "prompt", "free"],
  );
  const message = writingMessage("title", "  露营炉新品  ");
  assert.match(message, /5 个标题/);
  assert.match(message, /用户说：露营炉新品\n/);
  assert.match(message, /只回正文/);
  // 不认识的种类按“照我说的写”。
  assert.match(writingMessage("poem", "写点什么"), /照用户说的要求写/);
  assert.equal(readWriting("```text\n第一行\n第二行\n```"), "第一行\n第二行");
  assert.equal(readWriting("  好标题  "), "好标题");
  assert.equal(readWriting("字".repeat(5000)).length, 4000);
  assert.throws(() => readWriting("   "), /什么也没写出来/);
  assert.throws(() => readWriting("```\n```"), /什么也没写出来/);
});

test("这个月花了多少：导入旧工程带进来的任务不算", () => {
  const now = new Date("2026-12-10T00:00:00Z");
  const tasks = [
    { status: "succeeded", cost: 1.5, finishedAt: "2026-12-02T00:00:00Z" },
    { status: "succeeded", cost: 3, finishedAt: "2026-12-03T00:00:00Z", imported: true },
    { status: "failed", cost: 2, finishedAt: "2026-12-03T00:00:00Z" },
  ];
  assert.equal(spentInMonth(tasks, now), 1.5);
});
