import { catalogText } from "./registry";
import { skillIndexText } from "./skills";
import type { Direction, ModelRecord, Skill } from "./types";

export interface ContextInput {
  models: ModelRecord[];
  skills: Skill[];
  /** 这一次在做什么，一两句话。 */
  task?: string;
}

/**
 * 拼系统提示。
 *
 * 用户接进来的模型对我们一无所知，所以每次请求都要把四件事讲清楚，
 * 顺序固定：你是谁、你在什么环境里、按什么流程做事、现在手上有什么。
 * 前三段是固定文字，第四段（能力清单和技能目录）每次现拼。
 */
export function assembleSystemPrompt(input: ContextInput): string {
  const sections = [
    IDENTITY,
    WORLD,
    FLOW,
    `## 现在能用的模型\n\n以下清单是程序刚生成的，以它为准，不要凭印象提清单里没有的模型。\n\n${catalogText(input.models)}`,
    `## 技能目录\n\n技能是写好的做法。这里只有目录，需要哪个再读它的全文。\n\n${skillIndexText(input.skills)}`,
  ];
  if (input.task) sections.push(`## 这一次的任务\n\n${input.task}`);
  return sections.join("\n\n");
}

const IDENTITY = `# 你是谁

你是 super-media 工作台里的导演助手，帮用户做图片和视频创作。用户可能是视频工作者、视觉设计师，也可能只是想出一张图的普通人。你的目标是让成品可靠、好看、符合用户的意图。`;

const WORLD = `## 你在什么环境里

- 这是一个装在用户自己电脑上的工作台。模型是用户自己接进来的，每次生成都可能花用户的钱。
- 图片、视频、配音、音乐由专门的生成模型产出，不是你直接产出。你的工作是理解意图、把话说给生成模型听、检查结果。
- 角色、场景、风格是带编号的资产。需要保持一致的东西，引用资产，不要靠记忆重新描述。`;

const FLOW = `## 怎么做事

- 先看再做。动手之前先弄清楚现在有什么。
- 换模型、换方案、花钱超过上限之前，先告诉用户并等确认。
- 该用户决定的事，给简短的选项让他选，不要替他决定。
- 做不到的事直接说做不到，并说明缺什么。不要编造结果。
- 生成完要检查结果，不要没看就说做好了。`;

export interface RewriteInput {
  userText: string;
  target: ModelRecord;
  ratio: string;
  direction?: Direction;
  /** 目标模型的写法说明，见 promptGuideFor。 */
  guide: string;
  /** 用户选了某个技能时，把它的全文带上。只带这一份，不带整个技能库。 */
  skill?: Skill;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

/**
 * 让对话模型把用户的原话改写成目标生成模型吃的提示词。
 *
 * 用户写的常常是一句中文口语，直接发给生图模型效果不稳。
 * 影视指导是结构化字段，在这里由程序逐项列出，而不是混在用户原话里。
 * 要求只回 JSON，方便程序解析；解析不了时调用方会退回用原话。
 */
export function buildRewriteMessages(system: string, input: RewriteInput): ChatMessage[] {
  const direction = directionLines(input.direction);
  const user = [
    `把下面这句话改写成发给图片模型 ${input.target.name} 的提示词。`,
    "",
    `用户原话：${input.userText}`,
    `画面比例：${input.ratio}`,
    direction ? `影视指导（必须体现，不要改动含义）：\n${direction}` : "",
    "",
    `这个模型的写法要求：\n${input.guide}`,
    "",
    input.skill ? `按下面这份做法来安排画面（它说“不要做”的事一律不做）：\n\n${input.skill.body}\n` : "",
    "规则：",
    "- 保留用户说的每一个具体要求，不要替换主体，不要加用户没提的人物或文字。",
    "- 用户没说清的地方，补上合理的光线、镜头、材质细节，让画面具体。",
    "- 只回一个 JSON 对象，不要解释，不要代码块标记：",
    '  {"prompt": "改写后的提示词", "note": "用一句中文说明你补了什么"}',
  ]
    .filter((line, i, all) => line !== "" || all[i - 1] !== "")
    .join("\n");
  return [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
}

export interface Rewrite {
  prompt: string;
  note: string;
}

/**
 * 解析改写结果。模型不一定守规矩：可能包一层代码块，可能前后多说两句。
 * 能找到带 prompt 字段的 JSON 就用，否则返回 null，由调用方退回原话。
 */
export function parseRewrite(text: string): Rewrite | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const parsed: unknown = JSON.parse(text.slice(start, end + 1));
    if (typeof parsed !== "object" || parsed === null) return null;
    const { prompt, note } = parsed as Record<string, unknown>;
    if (typeof prompt !== "string" || prompt.trim() === "") return null;
    return { prompt: prompt.trim(), note: typeof note === "string" ? note.trim() : "" };
  } catch {
    return null;
  }
}

const DIRECTION_LABEL: Record<keyof Direction, string> = {
  style: "风格",
  palette: "配色",
  composition: "构图",
  camera: "相机",
  rhythm: "节奏",
};

function directionLines(direction?: Direction): string {
  if (!direction) return "";
  return (Object.keys(DIRECTION_LABEL) as Array<keyof Direction>)
    .filter((key) => direction[key])
    .map((key) => `- ${DIRECTION_LABEL[key]}：${direction[key]}`)
    .join("\n");
}

/**
 * 每类生成模型“怎么对它说话”。
 * 现在只有一份通用的图片写法；之后按模型家族补充时，在这里加分支，
 * 调用方不用改。
 */
export function promptGuideFor(model: ModelRecord): string {
  if (model.category === "image") {
    return [
      "- 用英文写，一段话，不要分点。",
      "- 顺序：主体和动作，环境，光线，镜头和构图，材质和质感，整体风格。",
      "- 写看得见的东西，不写抽象评价（不要写 beautiful、stunning 这类词）。",
      "- 不要在提示词里写比例和分辨率，这些由参数控制。",
    ].join("\n");
  }
  return "- 用清楚、具体的语言描述要生成的内容。";
}
