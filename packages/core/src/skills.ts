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
  const { name, description, when } = head;
  const body = (match[2] ?? "").trim();
  if (!name || !description || !body) return null;
  return { id, name, description, when: when ?? "", body };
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
