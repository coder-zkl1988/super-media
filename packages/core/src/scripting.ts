/**
 * 剧本划场和镜头表的第二批工具：分集、版本、让智能体写剧本和改句子、连贯性检查。
 *
 * 和 story.ts 一样的原则：模型交回来的东西先检查再用。它说要改哪一句，就去原文里一字不差地找；
 * 找不到就不算。它说哪两个镜头之间有问题，镜号要在范围里。
 */
import { StoryError, extractJson, paragraphs, type ContinuityFinding, type Scene, type Script, type ScriptVersion, type Shot, type Suggestion } from "./story";

const str = (value: unknown, max = 2000): string => (typeof value === "string" ? value.trim().slice(0, max) : "");
const list = (value: unknown): Array<Record<string, unknown>> => (Array.isArray(value) ? value.filter((v): v is Record<string, unknown> => typeof v === "object" && v !== null) : []);

// ---- 分集 ----

/** 这个项目里下一集是第几集。 */
export function nextEpisode(scripts: Array<Pick<Script, "episode">>): number {
  return Math.max(0, ...scripts.map((s) => s.episode ?? 0)) + 1;
}

/** 剧本在列表里叫什么：分了集的写“第 n 集 · 名字”。 */
export function scriptLabel(script: Pick<Script, "episode" | "title">): string {
  return script.episode ? `第 ${script.episode} 集 · ${script.title}` : script.title;
}

/** 读“第几集”：1 到 999 的整数；null 或空字符串是不分集。 */
export function readEpisode(value: unknown): number | undefined {
  if (value === null || value === "" || value === undefined) return undefined;
  if (typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 999) return value;
  throw new StoryError("第几集要是 1 到 999 之间的整数。");
}

// ---- 版本 ----

export const VERSION_LIMIT = 30;

/** 和上一个版本比，现在有几处改动没存：原文改了算一处，每一场的增删、改名、改范围各算一处，镜头的增删改各算一处。 */
export function unsavedChanges(script: Pick<Script, "text" | "scenes" | "shots" | "versions">): number {
  const last = script.versions?.at(-1);
  if (!last) return 0;
  let changes = last.text === script.text ? 0 : 1;
  const before = new Map(last.scenes.map((s) => [s.id, s]));
  const now = new Map(script.scenes.map((s) => [s.id, s]));
  for (const [id, scene] of now) {
    const old = before.get(id);
    if (!old || old.title !== scene.title || old.start !== scene.start || old.end !== scene.end || old.note !== scene.note) changes += 1;
  }
  for (const id of before.keys()) if (!now.has(id)) changes += 1;
  const shotsBefore = new Map(last.shots.map((s) => [s.id, JSON.stringify(shotCore(s))]));
  const shotsNow = new Map(script.shots.map((s) => [s.id, JSON.stringify(shotCore(s))]));
  for (const [id, shot] of shotsNow) if (shotsBefore.get(id) !== shot) changes += 1;
  for (const id of shotsBefore.keys()) if (!shotsNow.has(id)) changes += 1;
  return changes;
}

/** 镜头里算“内容”的部分。审看结果、配音任务这些是生成出来的，不算改动。 */
function shotCore(shot: Shot) {
  return { sceneId: shot.sceneId, description: shot.description, size: shot.size, camera: shot.camera, line: shot.line, seconds: shot.seconds, objectIds: shot.objectIds, acceptance: shot.acceptance, motion: shot.motion ? { block: shot.motion.block, params: shot.motion.params } : undefined };
}

/** 把现在的样子存成一版，最多留 VERSION_LIMIT 个，多了去掉最旧的。 */
export function addVersion(script: Script, id: string, name: string, at: string): ScriptVersion {
  const version: ScriptVersion = { id, name: name.trim().slice(0, 40) || `划场 v${(script.versions?.length ?? 0) + 1}`, at, text: script.text, scenes: structuredClone(script.scenes), shots: structuredClone(script.shots) };
  script.versions = [...(script.versions ?? []), version].slice(-VERSION_LIMIT);
  return version;
}

// ---- 让智能体写剧本 ----

export type WriteHow = "original" | "adapt" | "reference";

export const WRITE_HOW: Array<{ id: WriteHow; label: string; hint: string }> = [
  { id: "original", label: "原创剧本", hint: "按大纲和你说的要求写一份新的" },
  { id: "adapt", label: "故事改编", hint: "把你贴的故事改成能拍的剧本" },
  { id: "reference", label: "照参考片拉片", hint: "照一条拆好的参考片的节奏和结构写" },
];

export interface WriteInput {
  how: WriteHow;
  title: string;
  outline: string;
  /** 用户说的要求；故事改编时是故事原文。 */
  brief: string;
  /** 照参考片写时，参考片拆出来的东西。 */
  reference?: { name: string; seconds: number; cuts: number; summary: string; keep: string[] };
}

export function writeMessages(input: WriteInput): Array<{ role: "user"; content: string }> {
  const head = {
    original: "写一份短片剧本。",
    adapt: "把下面这个故事改编成一份短片剧本。保留故事里的人物、地点和事件，不要加新的人物。",
    reference: "照下面这条参考片的节奏和结构，写一份新的短片剧本。学它的段落安排和节奏，不要照抄它的内容。",
  }[input.how];
  const lines = [
    head,
    "写法：一段一行，每段写一个画面里看得见的事：谁、在哪、在做什么、光线和天气；对白写成“名字：说的话”单独一行；旁白写成“旁白：……”。",
    "每换一个地点或者时间跳了，新起一段，并在这一段开头写清楚地点和时间，比如“清晨，雪山顶。”",
    "只回剧本正文，不要标题、不要场次编号、不要解释，不要用 Markdown 标记。",
  ];
  if (input.title) lines.push("", `片名：${input.title}`);
  if (input.outline) lines.push("", `大纲：${input.outline}`);
  if (input.reference) {
    const r = input.reference;
    lines.push("", `参考片“${r.name}”：${Math.round(r.seconds)} 秒，${r.cuts + 1} 个镜头。`, r.summary ? `它是这样的：${r.summary}` : "", r.keep.length ? `值得学的：${r.keep.join("；")}` : "");
  }
  if (input.brief) lines.push("", input.how === "adapt" ? `故事原文：\n${input.brief}` : `要求：${input.brief}`);
  return [{ role: "user", content: lines.filter((l, i, all) => l !== "" || all[i - 1] !== "").join("\n") }];
}

/** 读模型写回来的剧本：去掉代码块记号和 Markdown 标题、加粗，至少要有一段。 */
export function readDraft(reply: string): string {
  const text = reply
    .replace(/^```[a-z]*\s*\n?|\n?```\s*$/g, "")
    .split(/\r?\n/)
    .map((line) => line.replace(/^#{1,6}\s+/, "").replace(/\*\*(.+?)\*\*/g, "$1").trimEnd())
    .join("\n")
    .trim()
    .slice(0, 200_000);
  if (paragraphs(text).length === 0) throw new StoryError("模型什么也没写出来。", reply.slice(0, 2000));
  return text;
}

// ---- 让智能体改句子 ----

export function suggestMessages(text: string, ask: string): Array<{ role: "user"; content: string }> {
  return [
    {
      role: "user",
      content: [
        `按这个要求改下面的剧本：${ask.trim()}`,
        "一次只改需要改的句子，不要整篇重写。每一处改动写成：from 是原文里要改的那一句，必须和原文一字不差（包括标点）；to 是改成什么，不能换行；reason 用一句话说为什么这么改。最多 10 处。",
        '只回 JSON，不要别的话：{"changes":[{"from":"...","to":"...","reason":"..."}]}',
        "",
        text,
      ].join("\n"),
    },
  ];
}

/** 检查模型想改的句子：原文里找不到的、没改动的、改成多行的都不要。 */
export function readSuggestions(reply: string, text: string, makeId: () => string, at: string): { suggestions: Suggestion[]; dropped: number } {
  const changes = list((extractJson(reply) as { changes?: unknown }).changes);
  const out: Suggestion[] = [];
  let dropped = 0;
  for (const c of changes.slice(0, 10)) {
    const from = typeof c.from === "string" ? c.from.trim() : "";
    const to = str(c.to, 1000);
    if (!from || from.length > 1000 || !text.includes(from) || !to || to === from || /[\r\n]/.test(to) || out.some((s) => s.from === from)) {
      dropped += 1;
      continue;
    }
    out.push({ id: makeId(), from, to, reason: str(c.reason, 200), at });
  }
  if (out.length === 0) throw new StoryError(dropped ? `模型想改的 ${dropped} 处在原文里都找不到，或者没改动。换个说法再试一次。` : "模型觉得不用改。", reply.slice(0, 2000));
  return { suggestions: out, dropped };
}

/** 接受一处改动：把原文里第一次出现的那一句换掉。段落数不变，所以场次的范围不用动。 */
export function applySuggestion(text: string, suggestion: Pick<Suggestion, "from" | "to">): string {
  const at = text.indexOf(suggestion.from);
  if (at < 0) throw new StoryError("原文里已经找不到这一句了（可能已经手动改过）。撤回这一处吧。");
  return text.slice(0, at) + suggestion.to + text.slice(at + suggestion.from.length);
}

/** 这一处改动落在哪一场（按它在原文的哪一段）。找不到就是 null。 */
export function suggestionScene(text: string, scenes: Scene[], suggestion: Pick<Suggestion, "from">): string | null {
  const paras = paragraphs(text);
  const index = paras.findIndex((p) => p.includes(suggestion.from));
  if (index < 0) return null;
  return scenes.find((s) => index >= s.start && index <= s.end)?.id ?? null;
}

// ---- 连贯性检查 ----

interface CheckObject {
  id: string;
  kind: string;
  name: string;
}

/**
 * 按规则查镜头表，不用模型：
 * 1. 同一个角色两次出场之间换了地方（出场的场景资产不一样），中间没有一个镜头交代他怎么过去的；
 * 2. 换到新的一场，第一个镜头就是近景或特写，没交代在哪；
 * 3. 同一场里挨着的两个镜头景别、运镜、出场都一样，看着像跳了一下。
 * 过渡镜头和动效块镜头不参与。
 */
export function continuityRules(shots: Shot[], objects: CheckObject[]): ContinuityFinding[] {
  const out: ContinuityFinding[] = [];
  const of = (shot: Shot, kind: string) => shot.objectIds.map((id) => objects.find((o) => o.id === id)).filter((o): o is CheckObject => !!o && o.kind === kind);
  const plain = (shot: Shot | undefined) => !!shot && !shot.kind;
  // 1. 角色换了地方没交代。
  for (const character of objects.filter((o) => o.kind === "character")) {
    let last: { index: number; places: string[] } | null = null;
    for (const [index, shot] of shots.entries()) {
      if (shot.kind === "motion" || !shot.objectIds.includes(character.id)) continue;
      const places = of(shot, "scene").map((o) => o.id);
      // 过渡镜头本身就是在交代，不查它，只记下它把人带到了哪。
      if (shot.kind !== "transition" && last && places.length && last.places.length && !places.some((p) => last!.places.includes(p))) {
        const to = of(shot, "scene").map((o) => o.name).join("、");
        const from = last.places.map((id) => objects.find((o) => o.id === id)?.name).join("、");
        // 中间隔着过渡镜头就算交代过了。
        const bridged = shots.slice(last.index + 1, index).some((s) => s.kind === "transition");
        if (!bridged) out.push({ from: last.index + 1, to: last.index + 2, problem: `${character.name}从${from}到了${to}，位置没交代`, source: "rule" });
      }
      if (places.length) last = { index, places };
    }
  }
  // 2 和 3。
  for (const [index, shot] of shots.entries()) {
    const before = shots[index - 1];
    if (!plain(shot) || !before) continue;
    if (before.sceneId !== shot.sceneId && (shot.size === "近景" || shot.size === "特写")) {
      out.push({ from: index, to: index + 1, problem: `换到新的一场，第一个镜头就是${shot.size}，没交代在哪`, source: "rule" });
    }
    if (plain(before) && before.sceneId === shot.sceneId && before.size === shot.size && before.camera === shot.camera && before.objectIds.length > 0 && [...before.objectIds].sort().join() === [...shot.objectIds].sort().join()) {
      out.push({ from: index, to: index + 1, problem: `两个镜头景别、运镜和出场都一样，接在一起像跳了一下`, source: "rule" });
    }
  }
  return out.sort((a, b) => a.from - b.from || a.to - b.to);
}

export function continuityMessages(shots: Shot[], objects: CheckObject[], sceneTitle: (sceneId: string) => string): Array<{ role: "user"; content: string }> {
  const rows = shots.map((shot, i) => {
    const cast = shot.objectIds.map((id) => objects.find((o) => o.id === id)?.name).filter(Boolean).join("、");
    const kind = shot.kind === "motion" ? "（动效块，不是实拍画面）" : shot.kind === "transition" ? "（过渡镜头）" : "";
    return `${i + 1}. [${sceneTitle(shot.sceneId)}] ${shot.size}，${shot.description || "（没写画面）"}${kind}${cast ? `；出场：${cast}` : ""}${shot.line ? `；声音：${shot.line}` : ""}`;
  });
  return [
    {
      role: "user",
      content: [
        "下面是一条短片的镜头表，按顺序编号。像场记一样查连贯性：人物的位置和方向、道具在不在、时间和光线、动作接不接得上、看的人会不会糊涂。",
        "只说真有问题的地方，每条写在哪两个镜头之间（from 和 to 是镜号，to 比 from 大），problem 用一句话说哪里没交代。没问题就回空列表。最多 8 条。",
        '只回 JSON，不要别的话：{"findings":[{"from":2,"to":3,"problem":"..."}]}',
        "",
        ...rows,
      ].join("\n"),
    },
  ];
}

/** 检查模型说的连贯性问题：镜号要在范围里、to 大于 from，话不能是空的。 */
export function readContinuity(reply: string, count: number): { findings: ContinuityFinding[]; dropped: number } {
  const given = list((extractJson(reply) as { findings?: unknown }).findings);
  const findings: ContinuityFinding[] = [];
  let dropped = 0;
  for (const f of given.slice(0, 8)) {
    const from = Number(f.from);
    const to = Number(f.to);
    const problem = str(f.problem, 200);
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to <= from || to > count || !problem) {
      dropped += 1;
      continue;
    }
    findings.push({ from, to, problem, source: "model" });
  }
  return { findings, dropped };
}

// ---- 合并资产 ----

/** 合并两个资产：留下 keep，把 drop 的图、标签、造型并进来，设定只在 keep 没写时才用 drop 的。 */
export function mergeAssetFields<T extends { images: string[]; tags: string[]; description: string; looks?: Array<{ id: string }>; voiceRef?: unknown }>(keep: T, drop: T): T {
  return {
    ...keep,
    images: [...new Set([...keep.images, ...drop.images])].slice(0, 24),
    tags: [...new Set([...keep.tags, ...drop.tags])].slice(0, 20),
    description: keep.description.trim() ? keep.description : drop.description,
    looks: keep.looks || drop.looks ? [...(keep.looks ?? []), ...(drop.looks ?? []).filter((l) => !keep.looks?.some((k) => k.id === l.id))] : undefined,
    voiceRef: keep.voiceRef ?? drop.voiceRef,
  };
}
