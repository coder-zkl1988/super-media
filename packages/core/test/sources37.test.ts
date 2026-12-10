import { test } from "node:test";
import assert from "node:assert/strict";
import { captionLines, diffBlocks, pageBlocks, parseUnifiedDiff, readPageInfo, referenceShots, slidePlan, splitNotes } from "../src/index";

test("网页只当文字读：标题、简介、小标题，脚本和样式里的东西不算", () => {
  const html = `<!doctype html><html><head>
    <title>旧标题</title>
    <meta property="og:title" content="山野帐篷 &amp; 睡袋">
    <meta name="description" content="零下二十度也能睡的&#x4e2d;空棉睡袋">
    <meta property="og:site_name" content="山野装备">
    <style>h2 { color: red }</style>
    <script>document.write("<h2>脚本写出来的</h2>")</script>
  </head><body>
    <nav><ul><li>首页</li><li>登录</li></ul></nav>
    <!-- <h2>注释里的</h2> -->
    <h1>山野帐篷 &amp; 睡袋</h1>
    <h2>三季帐篷 <small>新款</small></h2>
    <h2>冬季睡袋</h2>
    <h3>防潮垫</h3>
    <template><h2>模板里的</h2></template>
  </body></html>`;
  const info = readPageInfo(html, "https://www.shanye.example/products?id=1");
  assert.deepEqual(info, { title: "山野帐篷 & 睡袋", description: "零下二十度也能睡的中空棉睡袋", points: ["三季帐篷 新款", "冬季睡袋", "防潮垫"], site: "山野装备" });
  // 小标题不够时拿列表项凑，导航那几项跳过；什么都没有时用域名。
  assert.deepEqual(readPageInfo("<li>首页</li><li>轻</li><li>一分钟搭好</li><li>防风</li>", "https://x.example").points, ["一分钟搭好", "防风"]);
  assert.equal(readPageInfo("", "https://www.x.example/").title, "x.example");
  const blocks = pageBlocks(info);
  assert.deepEqual(blocks.map((b) => b.block), ["title", "bullets", "end-card"]);
  assert.equal(blocks[1]!.params.items, "三季帐篷 新款\n冬季睡袋\n防潮垫");
  assert.equal(blocks[2]!.params.handle, "山野装备");
});

test("代码改动做成更新说明：git diff 和 diff -u 都能读，按文件分开数行", () => {
  const git = [
    "diff --git a/src/plan.py b/src/plan.py",
    "index 1111..2222 100644",
    "--- a/src/plan.py",
    "+++ b/src/plan.py",
    "@@ -1,3 +1,3 @@",
    " def turn_back(now):",
    "-    return now.hour >= 15",
    "+    return now.hour >= 14",
    "diff --git a/README.md b/README.md",
    "--- a/README.md",
    "+++ b/README.md",
    "@@ -1 +1,2 @@",
    " # 登山计划",
    "+下午两点前必须掉头。",
    "\\ No newline at end of file",
  ].join("\n");
  assert.deepEqual(parseUnifiedDiff(git).map((f) => [f.file, f.added, f.removed, f.lines.length]), [["src/plan.py", 1, 1, 3], ["README.md", 1, 0, 2]]);
  const plain = ["--- a.txt\t2024", "+++ a.txt\t2024", "@@ -1 +1 @@", "-旧", "+新", "--- b.txt", "+++ b.txt", "@@ -0,0 +1 @@", "+加的"].join("\n");
  assert.deepEqual(parseUnifiedDiff(plain).map((f) => [f.file.split("\t")[0], f.added, f.removed]), [["a.txt", 1, 1], ["b.txt", 1, 0]]);
  assert.deepEqual(parseUnifiedDiff("随便一段话\n+不是 diff"), []);

  const blocks = diffBlocks(git, "v1.2 更新");
  assert.deepEqual(blocks.map((b) => b.block), ["title", "bullets", "code", "code"]);
  assert.equal(blocks[0]!.params.subtitle, "改了 2 个文件，加 2 行，删 1 行");
  assert.equal(blocks[2]!.params.mode, "diff");
  assert.equal(blocks[2]!.params.title, "plan.py");
  assert.ok(String(blocks[2]!.params.code).includes("+    return now.hour >= 14"));
  assert.throws(() => diffBlocks("没有改动"), /没读出改动/);
});

test("演示稿做成讲解视频：备注按页分开，按字数排时间，切成字幕行", () => {
  assert.deepEqual(splitNotes("第一页\n---\n第二页\n第二页第二行\n---\n第三页", 4), ["第一页", "第二页 第二页第二行", "第三页", ""]);
  assert.deepEqual(splitNotes("第一页\n\n第二页", 2), ["第一页", "第二页"]);
  const rows = captionLines("清晨五点我们从营地出发，沿着山脊一路往上走，风很大。终于看到了日出！");
  assert.ok(rows.every((r) => [...r].length <= 18), rows.join("|"));
  assert.equal(rows.join(""), "清晨五点我们从营地出发，沿着山脊一路往上走，风很大。终于看到了日出！");
  const plan = slidePlan(["", "清晨五点我们从营地出发，沿着山脊一路往上走，风很大。终于看到了日出！"]);
  assert.equal(plan[0]!.seconds, 3, "没有备注的页也留 3 秒");
  assert.deepEqual(plan[0]!.lines, []);
  assert.equal(plan[1]!.start, 3);
  assert.ok(plan[1]!.seconds > 8 && plan[1]!.seconds < 12, String(plan[1]!.seconds));
  const lines = plan[1]!.lines;
  assert.ok(lines[0]!.start >= 3 && lines.at(-1)!.end <= 3 + plan[1]!.seconds);
  for (let i = 1; i < lines.length; i += 1) assert.ok(lines[i]!.start >= lines[i - 1]!.end - 0.001);
});

test("参考片的切点变成镜头，太碎的并到前一个", () => {
  assert.deepEqual(referenceShots([1, 2.5], 4), [{ start: 0, end: 1 }, { start: 1, end: 2.5 }, { start: 2.5, end: 4 }]);
  assert.deepEqual(referenceShots([2.5, 1, 1.1, 9], 4), [{ start: 0, end: 1.1 }, { start: 1.1, end: 2.5 }, { start: 2.5, end: 4 }]);
  assert.deepEqual(referenceShots([], 3), [{ start: 0, end: 3 }]);
});
