/**
 * 剧本和分镜：把一段文字划成场、拆成镜头、认出里面的角色场景道具，生成后对着验收要求审看。
 *
 * 这几步都要问对话模型，所以这里的每一步都是一对函数：一个把问题写清楚，一个检查模型交回来的东西。
 * 检查的原则是不信模型自己说的：它说某句话出自原文，就去原文里找；找不到就不算。
 * 这个思路来自 Jellyfish（每个对象和镜头都带原文出处），审看的写法参考了 OpenMontage 的 reviewer。
 */
import type { PromptStepId } from "./types";
import { CAMERA_MOVES } from "./video";

export interface Scene {
  id: string;
  title: string;
  /** 包含原文的第几段到第几段（从 0 数，两头都算）。 */
  start: number;
  end: number;
  /** 这一场怎么拍。用户可以写，拆镜头时会带上。 */
  note: string;
}

export type ObjectKind = "character" | "scene" | "prop";

export const OBJECT_KIND_LABEL: Record<ObjectKind, string> = { character: "角色", scene: "场景", prop: "道具" };

/** 从原文里认出来的东西。采用了才会进资产库。 */
export interface StoryObject {
  id: string;
  kind: ObjectKind;
  name: string;
  /** 原文里提到它的那句话，一字不差。 */
  excerpt: string;
  /** 看得见的特征，采用时作为资产的设定。只写原文里有的。 */
  look: string;
  status: "found" | "adopted" | "ignored";
  assetId?: string;
}

export const SHOT_SIZES = ["远景", "全景", "中景", "近景", "特写", "空镜"] as const;
export type ShotSize = (typeof SHOT_SIZES)[number];

const SIZE_PHRASE: Record<ShotSize, string> = {
  远景: "extreme wide shot",
  全景: "wide shot showing the full figure and surroundings",
  中景: "medium shot from the waist up",
  近景: "close shot of head and shoulders",
  特写: "extreme close-up on a detail",
  空镜: "establishing shot with no people",
};

export interface ReviewFinding {
  /** 对的是哪一条验收要求。 */
  criterion: string;
  /** null 表示看不出来。 */
  ok: boolean | null;
  /** 具体看到了什么。 */
  note: string;
}

export interface ShotReview {
  at: string;
  taskId: string;
  /** pass：每条都过了；fail：至少一条没过；unknown：没审成（没有能看图的模型，或者模型回的看不懂）。 */
  verdict: "pass" | "fail" | "unknown";
  findings: ReviewFinding[];
  /** 没审成时的原因。 */
  reason?: string;
  /** 审的是第几张。 */
  index: number;
}

export interface Shot {
  id: string;
  sceneId: string;
  /** 出自原文的哪一句。空表示模型没给，或者给的在原文里找不到。 */
  excerpt: string;
  /** 画面里看得见什么。 */
  description: string;
  size: ShotSize;
  /** 运镜，CAMERA_MOVES 里的 id。 */
  camera: string;
  /** 出场的对象（StoryObject 的 id）。 */
  objectIds: string[];
  /** 对白、旁白或音效。 */
  line: string;
  seconds: number;
  /** 验收要求：看一眼画面就能判断对不对的话。 */
  acceptance: string[];
  keyframeTaskId?: string;
  videoTaskId?: string;
  /** 台词的配音是哪个任务出的。 */
  lineTaskId?: string;
  /** 这个镜头里出场的角色各穿哪套造型：资产编号 → 造型编号。 */
  looks?: Record<string, string>;
  review?: ShotReview;
  /** 特别的镜头：为了衔接加的过渡镜头，或者一个动效块（标题、字幕卡、片尾这类，不出关键帧，在浏览器里画）。 */
  kind?: "transition" | "motion";
  /** 动效块镜头的内容。url 是渲染好的带透明通道的视频，没渲染就没有。 */
  motion?: { block: string; params: Record<string, string | number>; url?: string; seconds?: number };
}

/** 存下来的一版：原文、划场和镜头。认出来的对象和资产有关，不跟着版本走。 */
export interface ScriptVersion {
  id: string;
  name: string;
  at: string;
  text: string;
  scenes: Scene[];
  shots: Shot[];
}

/** 智能体想改的一句：原文里一字不差的一句，改成什么，为什么。接受了才改原文。 */
export interface Suggestion {
  id: string;
  from: string;
  to: string;
  reason: string;
  at: string;
}

/** 连贯性检查的一条：第几个镜头到第几个镜头之间（从 1 数），哪里没交代。 */
export interface ContinuityFinding {
  from: number;
  to: number;
  problem: string;
  /** rule：程序按规则查出来的；model：对话模型看了镜头表说的。 */
  source: "rule" | "model";
}

export interface Script {
  id: string;
  projectId: string;
  title: string;
  text: string;
  scenes: Scene[];
  objects: StoryObject[];
  shots: Shot[];
  ratio: string;
  /** 划场之后原文又改过，场次的范围可能对不上了。 */
  stale: boolean;
  /** 正在让模型干什么。 */
  working?: string;
  /** 上一次让模型干活没成的原因。 */
  error?: { message: string; raw?: string };
  /** 第几集。没有就是不分集的一份剧本。 */
  episode?: number;
  /** 定下的画面风格，每个镜头出图时带上。导演里选了风格预设的剧本才有。 */
  look?: string;
  /** 这一集的大纲。 */
  outline?: string;
  /** 存下来的版本，旧的在前，最多 30 个。 */
  versions?: ScriptVersion[];
  /** 智能体想改的句子，等用户接受或撤回。 */
  suggestions?: Suggestion[];
  /** 最近一次连贯性检查。镜头改了以后不自动重查。 */
  continuity?: { at: string; findings: ContinuityFinding[]; model?: string; note?: string };
  createdAt: string;
  updatedAt: string;
}

export class StoryError extends Error {
  constructor(
    message: string,
    /** 模型交回来的原文，方便用户看它到底说了什么。 */
    readonly raw?: string,
  ) {
    super(message);
  }
}

/** 按空行或换行把原文切成段。空白段不要。 */
export function paragraphs(text: string): string[] {
  return text
    .split(/\r?\n+/)
    .map((p) => p.trim())
    .filter(Boolean);
}

export function sceneText(script: Pick<Script, "text">, scene: Scene): string {
  return paragraphs(script.text).slice(scene.start, scene.end + 1).join("\n");
}

/** 模型可能在 JSON 前后多说话，或者包一层代码块。找出最外层的那一个对象。 */
export function extractJson(text: string): unknown {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) throw new StoryError("模型没有按要求回 JSON。", text.slice(0, 2000));
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    throw new StoryError("模型回的 JSON 有语法错误。", text.slice(0, 2000));
  }
}

const list = (value: unknown): Array<Record<string, unknown>> => (Array.isArray(value) ? value.filter((v): v is Record<string, unknown> => typeof v === "object" && v !== null) : []);
const str = (value: unknown, max = 2000): string => (typeof value === "string" ? value.trim().slice(0, max) : "");

// ---- 每一步的提示词 ----

/**
 * 剧本流程里每一步交给模型的话，用户可以改“怎么做”那部分。
 * 改不了的是程序要靠它检查结果的那几句：场要连续、景别和运镜只能从列表里挑、回什么样的 JSON、原文本身。
 */
export const PROMPT_STEPS: Array<{ id: PromptStepId; label: string; what: string; fixed: string; rules: string }> = [
  {
    id: "divide",
    label: "划场",
    what: "把剧本按地点和时间划成一场一场。",
    fixed: "段落编号、场要连续盖住所有段落、回 JSON 的格式",
    rules: ["把下面的剧本划成场。一场 = 同一个地点、同一段连续的时间。地点变了或者时间跳了就是新的一场。", "title 写“地点 · 时间或天气”，比如“雪山顶 · 清晨”，只用原文里有的信息，不要编。"].join("\n"),
  },
  {
    id: "extract",
    label: "认对象",
    what: "从剧本里找出要在画面上保持一致的角色、场景和道具。",
    fixed: "资产库里已有的名字、回 JSON 的格式、原文",
    rules: [
      "从下面的剧本里找出需要在画面上保持一致的东西：角色（character）、场景（scene）、反复出现或有剧情作用的道具和服装（prop）。",
      "规则：",
      "- 只找原文里明确写到的，不要补充原文没有的人和物。",
      "- excerpt 必须是原文里的原话，一字不差地抄一句最能说明它的。抄不出原话的不要列。",
      "- look 写看得见的特征（年龄、体型、颜色、材质、天气、光线），只写原文里有的；原文没写就留空，不要编。",
      "- 同一个东西只列一次，用原文里最常用的叫法当 name。",
    ].join("\n"),
  },
  {
    id: "shots",
    label: "拆镜头",
    what: "把一场戏拆成一个个能出关键帧和视频的镜头。",
    fixed: "景别、运镜、时长的可选范围，可用对象，回 JSON 的格式，原文",
    rules: [
      "把下面这一场戏拆成镜头。每个镜头之后会先出一张关键帧，再用它生成一段视频，所以每个镜头必须是一个看得见的、能在几秒里发生完的画面。",
      "规则：",
      "- 一个镜头只拍一件事。原文一句话里有两个动作就拆成两个镜头。按原文顺序，不要漏句，也不要加原文没有的情节。",
      "- excerpt：这个镜头出自原文的哪一句，一字不差地抄。纯粹为了衔接而加的镜头，excerpt 留空。",
      "- description：画面里看得见什么。主体是谁、在做什么、在哪、光线怎样。不写心理活动，不写“表现出……的感觉”。",
      "- line：这个镜头里的对白、旁白或关键音效，原文有就抄，没有就留空。",
      "- acceptance：2 到 4 条验收要求。每条都必须是看一眼这张关键帧就能判断对错的事实（谁在画面里、在哪一侧、什么颜色、什么动作），不要写“有氛围”“好看”这种没法判断的。",
    ].join("\n"),
  },
];

/** 这一步现在用哪段说明：用户选的那一版，没有就用默认的。 */
export function stepRules(id: PromptStepId, saved?: { versions: Array<{ text: string }>; use: number }): string {
  const own = saved && saved.use >= 0 ? saved.versions[saved.use]?.text.trim() : "";
  return own || PROMPT_STEPS.find((s) => s.id === id)!.rules;
}

// ---- 划场 ----

export function divideMessages(text: string, rules?: string): Array<{ role: "user"; content: string }> {
  const numbered = paragraphs(text).map((p, i) => `[${i}] ${p}`).join("\n");
  return [
    {
      role: "user",
      content: [
        rules?.trim() || PROMPT_STEPS[0]!.rules,
        "每一段前面有编号。场必须按顺序、连续、不重叠，并且合起来盖住所有段落：第一场从 0 开始，每一场的 start 等于上一场的 end 加一，最后一场的 end 是最后一段的编号。",
        '只回 JSON，不要别的话：{"scenes":[{"title":"...","start":0,"end":1}]}',
        "",
        numbered,
      ].join("\n"),
    },
  ];
}

/** 检查划场结果：必须连续、不重叠、盖住全部段落。不合格就整份不要，不去猜它本来想怎么划。 */
export function readDivision(reply: string, paragraphCount: number): Array<Pick<Scene, "title" | "start" | "end">> {
  const scenes = list((extractJson(reply) as { scenes?: unknown }).scenes);
  if (scenes.length === 0) throw new StoryError("模型没有划出任何一场。", reply.slice(0, 2000));
  let next = 0;
  const out = scenes.map((s, i) => {
    const start = Number(s.start);
    const end = Number(s.end);
    if (!Number.isInteger(start) || !Number.isInteger(end) || start !== next || end < start || end >= paragraphCount) {
      throw new StoryError(`模型划的第 ${i + 1} 场范围不对（${String(s.start)} 到 ${String(s.end)}），场次要连续并且不能超出原文。`, reply.slice(0, 2000));
    }
    next = end + 1;
    return { title: str(s.title, 80) || `第 ${i + 1} 场`, start, end };
  });
  if (next !== paragraphCount) throw new StoryError(`模型划的场只盖到第 ${next} 段，原文一共 ${paragraphCount} 段。`, reply.slice(0, 2000));
  return out;
}

/** 在某一段前面把一场拆成两场。 */
export function splitScene(scenes: Scene[], sceneId: string, at: number, newId: string): Scene[] {
  const scene = scenes.find((s) => s.id === sceneId);
  if (!scene) throw new StoryError("找不到这一场。");
  if (!Number.isInteger(at) || at <= scene.start || at > scene.end) throw new StoryError("只能在这一场中间的某一段前面拆开。");
  return scenes.flatMap((s) => (s.id === sceneId ? [{ ...s, end: at - 1 }, { id: newId, title: `${s.title}（后半）`, start: at, end: s.end, note: "" }] : [s]));
}

/** 把一场并进它前面那一场。返回新的场次，以及被并掉的那一场的镜头该归到哪。 */
export function mergeScene(scenes: Scene[], sceneId: string): { scenes: Scene[]; into: string } {
  const index = scenes.findIndex((s) => s.id === sceneId);
  if (index < 0) throw new StoryError("找不到这一场。");
  if (index === 0) throw new StoryError("第一场前面没有可以并进去的场。");
  const previous = scenes[index - 1]!;
  const merged = { ...previous, end: scenes[index]!.end, note: [previous.note, scenes[index]!.note].filter(Boolean).join("\n") };
  return { scenes: scenes.flatMap((s, i) => (i === index ? [] : i === index - 1 ? [merged] : [s])), into: previous.id };
}

/** 原文改了以后，让场次的范围至少不越界。范围对不对要用户重新确认。 */
export function clampScenes(scenes: Scene[], paragraphCount: number): Scene[] {
  if (paragraphCount === 0) return [];
  const kept = scenes.filter((s) => s.start < paragraphCount).map((s) => ({ ...s, end: Math.min(s.end, paragraphCount - 1) }));
  if (kept.length) kept[kept.length - 1] = { ...kept[kept.length - 1]!, end: paragraphCount - 1 };
  return kept;
}

// ---- 认对象 ----

export function extractMessages(text: string, known: Array<{ kind: string; name: string }>, rules?: string): Array<{ role: "user"; content: string }> {
  return [
    {
      role: "user",
      content: [
        rules?.trim() || PROMPT_STEPS[1]!.rules,
        known.length ? `- 这些已经在资产库里了，名字要和它们对上，不要另起名字：${known.map((k) => `${k.name}（${k.kind}）`).join("、")}` : "",
        '只回 JSON，不要别的话：{"objects":[{"kind":"character","name":"...","excerpt":"...","look":"..."}]}',
        "",
        text,
      ]
        .filter((line) => line !== "")
        .join("\n"),
    },
  ];
}

/** 去掉空白后比，这样模型把换行抄成空格之类的不算错。 */
function squash(text: string): string {
  return text.replace(/\s+/g, "");
}

export function quotedFrom(source: string, excerpt: string): boolean {
  const e = squash(excerpt);
  return e.length > 0 && squash(source).includes(e);
}

/** 检查认出来的对象：出处在原文里找不到的丢掉，并数一下丢了几个。 */
export function readObjects(reply: string, text: string): { objects: Array<Pick<StoryObject, "kind" | "name" | "excerpt" | "look">>; dropped: number } {
  const raw = list((extractJson(reply) as { objects?: unknown }).objects);
  const seen = new Set<string>();
  const objects: Array<Pick<StoryObject, "kind" | "name" | "excerpt" | "look">> = [];
  let dropped = 0;
  for (const item of raw) {
    const kind = item.kind as ObjectKind;
    const name = str(item.name, 60);
    const excerpt = str(item.excerpt, 500);
    if (!(kind in OBJECT_KIND_LABEL) || !name || !quotedFrom(text, excerpt)) {
      dropped += 1;
      continue;
    }
    if (seen.has(`${kind}:${name}`)) continue;
    seen.add(`${kind}:${name}`);
    objects.push({ kind, name, excerpt, look: str(item.look, 500) });
  }
  return { objects, dropped };
}

// ---- 拆镜头 ----

export interface ShotPlanInput {
  /** 这一场的原文。 */
  text: string;
  title: string;
  note: string;
  objects: Array<{ name: string; kind: ObjectKind; look: string }>;
  /** 一个镜头最长几秒（视频模型的上限）。 */
  maxSeconds: number;
}

export function shotsMessages(input: ShotPlanInput, rules?: string): Array<{ role: "user"; content: string }> {
  return [
    {
      role: "user",
      content: [
        `这一场叫“${input.title}”。`,
        rules?.trim() || PROMPT_STEPS[2]!.rules,
        "下面这几项只能这样填：",
        `- size：只能是 ${SHOT_SIZES.join("、")} 之一。`,
        `- camera：只能是 ${CAMERA_MOVES.map((c) => `${c.id}（${c.label}）`).join("、")} 之一。拿不准就用 static。`,
        "- objects：这个镜头里出场的对象，只能用下面“可用对象”里的名字。",
        `- seconds：这个镜头几秒，整数，2 到 ${input.maxSeconds}。`,
        input.note ? `导演对这一场的要求：${input.note}` : "",
        input.objects.length ? `可用对象：\n${input.objects.map((o) => `- ${o.name}（${OBJECT_KIND_LABEL[o.kind]}）${o.look ? `：${o.look}` : ""}`).join("\n")}` : "可用对象：没有。objects 一律留空。",
        '只回 JSON，不要别的话：{"shots":[{"excerpt":"...","description":"...","size":"中景","camera":"static","objects":["..."],"line":"","seconds":4,"acceptance":["...","..."]}]}',
        "",
        "这一场的原文：",
        input.text,
      ]
        .filter((line) => line !== "")
        .join("\n"),
    },
  ];
}

export type PlannedShot = Omit<Shot, "id" | "sceneId" | "objectIds"> & { objects: string[]; unquoted: boolean };

/** 检查拆出来的镜头。出处对不上原文的把出处清空并记下来；景别、运镜、时长不合法的改成稳妥的默认值。 */
export function readShots(reply: string, input: ShotPlanInput): PlannedShot[] {
  const raw = list((extractJson(reply) as { shots?: unknown }).shots);
  const names = new Set(input.objects.map((o) => o.name));
  const shots = raw.flatMap((item): PlannedShot[] => {
    const description = str(item.description, 1000);
    if (!description) return [];
    const excerpt = str(item.excerpt, 500);
    const quoted = !excerpt || quotedFrom(input.text, excerpt);
    const seconds = Number(item.seconds);
    return [
      {
        excerpt: quoted ? excerpt : "",
        unquoted: !quoted,
        description,
        size: (SHOT_SIZES as readonly string[]).includes(item.size as string) ? (item.size as ShotSize) : "中景",
        camera: CAMERA_MOVES.some((c) => c.id === item.camera) ? (item.camera as string) : "static",
        objects: (Array.isArray(item.objects) ? item.objects : []).filter((n): n is string => typeof n === "string" && names.has(n)),
        line: str(item.line, 500),
        seconds: Number.isFinite(seconds) ? Math.min(input.maxSeconds, Math.max(2, Math.round(seconds))) : Math.min(4, input.maxSeconds),
        acceptance: (Array.isArray(item.acceptance) ? item.acceptance : []).map((a) => str(a, 200)).filter(Boolean).slice(0, 6),
      },
    ];
  });
  if (shots.length === 0) throw new StoryError("模型没有拆出任何镜头。", reply.slice(0, 2000));
  return shots;
}

/** 一个镜头的关键帧提示词：景别 + 画面。出场对象的设定由引用的资产附上，这里不重复写。 */
export function shotPrompt(shot: Pick<Shot, "description" | "size">): string {
  return `${shot.description}\n\nShot size: ${SIZE_PHRASE[shot.size]}. A single still frame from a film.`;
}

// ---- 审看 ----

export function reviewMessages(shot: Pick<Shot, "description" | "acceptance">, objects: Array<{ name: string; look: string }>, imageCount: number): string {
  return [
    `下面附了 ${imageCount} 张图，是同一个镜头的 ${imageCount > 1 ? "几个候选" : "关键帧"}。请只看第 1 张，对照验收要求逐条检查。`,
    `这个镜头要拍的是：${shot.description}`,
    objects.length ? `出场对象应有的样子：\n${objects.map((o) => `- ${o.name}：${o.look || "没有设定"}`).join("\n")}` : "",
    "验收要求：",
    ...shot.acceptance.map((a, i) => `${i + 1}. ${a}`),
    "规则：",
    "- 每一条都要给结论。ok 为 true 表示画面里确实是这样，false 表示不是，null 表示这张图看不出来。",
    "- note 写你在画面里具体看到了什么，要能对上画面的位置（左边、前景、角色的手……）。没看到就写没看到，不要猜。",
    "- 另外检查明显的生成缺陷：手和脸变形、多出来的肢体、文字乱码。有就加一条 criterion 为“没有明显的生成缺陷”、ok 为 false 的结论并说明在哪。",
    "- 不合格的要说怎么改提示词才可能修好。",
    '只回 JSON，不要别的话：{"findings":[{"criterion":"...","ok":true,"note":"..."}]}',
  ]
    .filter((line) => line !== "")
    .join("\n");
}

/** 检查审看结果。每条验收要求都得有结论；模型漏掉的补成“没给结论”，不当成通过。 */
export function readReview(reply: string, acceptance: string[]): Pick<ShotReview, "verdict" | "findings"> {
  const raw = list((extractJson(reply) as { findings?: unknown }).findings);
  const given = raw.map((f): ReviewFinding => ({ criterion: str(f.criterion, 200), ok: f.ok === true ? true : f.ok === false ? false : null, note: str(f.note, 500) })).filter((f) => f.criterion);
  const used = new Set<number>();
  const findings = acceptance.map((criterion, i): ReviewFinding => {
    // 先按原话对；模型常常会改写要求的措辞，对不上时按顺序对。
    let hit = given.findIndex((f, k) => !used.has(k) && squash(f.criterion) === squash(criterion));
    if (hit < 0 && given[i] && !used.has(i) && !acceptance.some((a) => squash(a) === squash(given[i]!.criterion))) hit = i;
    if (hit < 0) return { criterion, ok: null, note: "模型没有给这一条的结论" };
    used.add(hit);
    return { ...given[hit]!, criterion };
  });
  // 模型额外指出的问题（比如生成缺陷）也留着。
  const extra = given.filter((f, k) => !used.has(k) && f.ok === false);
  const all = [...findings, ...extra];
  const verdict = all.some((f) => f.ok === false) ? "fail" : all.every((f) => f.ok === true) ? "pass" : "unknown";
  return { verdict, findings: all };
}

/** 一个镜头现在到哪一步了，给界面和筛选用。 */
export function shotState(shot: Shot, statusOf: (taskId: string) => string | undefined): "没出图" | "生成中" | "等你确认" | "没成功" | "没过" | "待审" | "已就绪" | "待渲染" {
  // 动效块镜头不出关键帧，渲染好了就能用。
  if (shot.kind === "motion") return shot.motion?.url ? "已就绪" : "待渲染";
  if (!shot.keyframeTaskId) return "没出图";
  const status = statusOf(shot.keyframeTaskId);
  if (status === "queued" || status === "running") return "生成中";
  if (status === "awaiting_approval") return "等你确认";
  if (status !== "succeeded") return "没成功";
  if (!shot.review || shot.review.taskId !== shot.keyframeTaskId) return "待审";
  return shot.review.verdict === "fail" ? "没过" : shot.review.verdict === "pass" ? "已就绪" : "待审";
}

/**
 * 一句台词是谁说的：开头是“名字：”或者“名字:”，名字是 names 里的一个（最长的先认）。
 * 认出来就返回说话的人和他说的话；“旁白：”这类返回 null，交给旁白的音色。
 */
export function speakerOf(line: string, names: string[]): { name: string; words: string } | null {
  const text = line.trim();
  for (const name of [...names].filter(Boolean).sort((a, b) => b.length - a.length)) {
    const m = new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*[:：]\\s*`).exec(text);
    if (m) {
      const words = text.slice(m[0].length).trim();
      return words ? { name, words } : null;
    }
  }
  return null;
}
