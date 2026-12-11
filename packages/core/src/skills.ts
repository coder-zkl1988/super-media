import type { Skill } from "./types";

/**
 * 解析一份技能文件。格式是很简单的头部加正文：
 *
 *   ---
 *   name: 产品主视觉
 *   description: 一句话说它做什么
 *   when: 什么时候该用
 *   ---
 *   正文……
 *
 * 只认这三个键，不引入 YAML 解析器。头部缺了必填项就返回 null，
 * 调用方会跳过并报告，而不是带着半个技能运行。
 */
export function parseSkill(id: string, source: string): Skill | null {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(source);
  if (!match) return null;
  const head: Record<string, string> = {};
  for (const line of (match[1] ?? "").split(/\r?\n/)) {
    const i = line.indexOf(":");
    if (i > 0) head[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  const { name, description, when, category } = head;
  const body = (match[2] ?? "").trim();
  if (!name || !description || !body) return null;
  return { id, name, description, when: when ?? "", body, ...(category && (SKILL_CATEGORIES as readonly string[]).includes(category) ? { category } : {}) };
}

/** 设计稿上技能库的分类。“我的”不是写在文件里的分类，是用户自己写的那些。 */
export const SKILL_CATEGORIES = ["专业影视", "商业广告", "短剧漫剧", "动漫游戏", "音乐 MV", "通用"] as const;

/** 用户在界面里写的技能，存成一个 Markdown 文件。字段收拾干净，正文最多 2 万字。 */
export function skillSource(input: { name: unknown; description: unknown; when?: unknown; category?: unknown; body: unknown }): { id: string; source: string } {
  const line = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[\r\n]+/g, " ").trim().slice(0, max) : "");
  const name = line(input.name, 40);
  const description = line(input.description, 120);
  const when = line(input.when, 120);
  const category = (SKILL_CATEGORIES as readonly string[]).includes(String(input.category)) ? String(input.category) : "通用";
  const body = typeof input.body === "string" ? input.body.replace(/\r/g, "").trim().slice(0, 20_000) : "";
  if (!name) throw new Error("技能要有个名字。");
  if (!description) throw new Error("用一句话说说这个技能做什么。");
  if (body.length < 20) throw new Error("正文写具体一点（至少 20 个字）：先弄清什么、怎么做、做完怎么检查。");
  if (/^---\s*$/m.test(body)) throw new Error("正文里不能有单独一行的 ---，那是文件头的分隔线。");
  const id = `my-${[...name].map((ch) => (/[a-z0-9]/i.test(ch) ? ch.toLowerCase() : ch.codePointAt(0)!.toString(36))).join("").slice(0, 40)}`;
  return { id, source: `---\nname: ${name}\ndescription: ${description}\nwhen: ${when}\ncategory: ${category}\n---\n${body}\n` };
}

/**
 * 放进系统提示的技能目录：只有名字和一句话用途。
 * 正文不放。模型判断要用哪个，再通过工具读全文。
 * 把所有技能全文塞进去会稀释注意力，也更贵。
 */
export function skillIndexText(skills: Skill[]): string {
  if (skills.length === 0) return "现在没有可用的技能。";
  return skills.map((s) => `- ${s.id}：${s.name}。${s.description}${s.when ? `（${s.when}）` : ""}`).join("\n");
}

export function findSkill(skills: Skill[], id: string): Skill | undefined {
  return skills.find((s) => s.id === id);
}
