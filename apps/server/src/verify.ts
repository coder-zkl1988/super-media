import type { CheckResult, Mode, ModelRecord } from "@super-media/core";
import { ApiError, chat, type Endpoint } from "./openai";
import { solidPng } from "./png";

/**
 * 验证一个对话模型到底能做什么：能不能回话、能不能看图、能不能调用工具。
 *
 * 三项各发一个最小请求。看图和工具两项通过了，就把对应的用法加到模型记录上；
 * 没通过就去掉。这样能力清单反映的是测出来的事实，而不是按名字猜的。
 *
 * 图片、视频等生成模型不在这里测：测一次就是真出一张图，要花用户的钱。
 * 它们在第一次真正生成成功后自动标为已验证。
 */
export async function verifyChatModel(endpoint: Endpoint, model: ModelRecord): Promise<ModelRecord> {
  const checks: { text: CheckResult; vision: CheckResult; tools: CheckResult } = { text: "skipped", vision: "skipped", tools: "skipped" };
  let detail: string | undefined;

  try {
    const reply = await chat(endpoint, model.name, [{ role: "user", content: "只回复两个字：收到" }], { timeoutMs: 30_000 });
    checks.text = reply.text.trim() ? "ok" : "fail";
    if (checks.text === "fail") detail = "模型回了空内容";
  } catch (error) {
    checks.text = "fail";
    detail = describe(error);
  }

  // 最基本的回话都不行，后两项就不用测了。
  if (checks.text === "ok") {
    const png = Buffer.from(solidPng(16, 16, [255, 0, 0])).toString("base64");
    try {
      await chat(
        endpoint,
        model.name,
        [
          {
            role: "user",
            content: [
              { type: "text", text: "这张图主要是什么颜色？用一个词回答。" },
              { type: "image_url", image_url: { url: `data:image/png;base64,${png}` } },
            ],
          },
        ],
        { timeoutMs: 30_000 },
      );
      checks.vision = "ok";
    } catch {
      checks.vision = "fail";
    }

    try {
      const reply = await chat(endpoint, model.name, [{ role: "user", content: "调用 ping 工具，参数 word 填 hello。" }], {
        timeoutMs: 30_000,
        tools: [
          {
            type: "function",
            function: {
              name: "ping",
              description: "测试工具调用是否可用",
              parameters: { type: "object", properties: { word: { type: "string" } }, required: ["word"] },
            },
          },
        ],
      });
      checks.tools = reply.toolCalls.some((c) => c.name === "ping") ? "ok" : "fail";
    } catch {
      checks.tools = "fail";
    }
  }

  const modes = new Set<Mode>(model.modes);
  if (checks.text === "ok") modes.add("text");
  setMode(modes, "vision", checks.vision);
  setMode(modes, "tools", checks.tools);

  return {
    ...model,
    modes: [...modes],
    verify: { state: checks.text === "ok" ? "verified" : "failed", at: new Date().toISOString(), checks, detail },
  };
}

function setMode(modes: Set<Mode>, mode: Mode, result: CheckResult): void {
  if (result === "ok") modes.add(mode);
  else if (result === "fail") modes.delete(mode);
}

function describe(error: unknown): string {
  if (error instanceof ApiError) return error.raw ? `${error.message}：${error.raw}` : error.message;
  return error instanceof Error ? error.message : String(error);
}
