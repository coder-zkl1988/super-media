import { AUTONOMY_LABEL, type Autonomy } from "./library";

export interface ToolSpec {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, required });

/**
 * 助手能用的工具。描述写给模型看，所以每条都说清楚：什么时候用、会发生什么、花不花钱。
 * 生成类工具不保证立刻执行：会不会先停下来等用户批准，由放手程度和花费上限决定，
 * 模型只管发起，然后根据返回的状态告诉用户。
 */
export const AGENT_TOOLS: ToolSpec[] = [
  {
    type: "function",
    function: {
      name: "update_plan",
      description: "多步任务先列计划。第一次调用列出全部步骤（都标 pending），开始某一步时标 in_progress，做完标 completed。每次传完整的步骤列表。",
      parameters: obj({ steps: { type: "array", items: obj({ title: { type: "string" }, status: { type: "string", enum: ["pending", "in_progress", "completed"] } }, ["title", "status"]) } }, ["steps"]),
    },
  },
  {
    type: "function",
    function: { name: "list_models", description: "查看现在接了哪些模型、各自能做什么。系统提示里已有一份，只有在怀疑它过时时才需要再查。", parameters: obj({}) },
  },
  {
    type: "function",
    function: { name: "read_skill", description: "读一份技能的全文。系统提示里只有技能目录；决定用某个技能后，先读全文再照着做。", parameters: obj({ id: { type: "string", description: "技能目录里的 id" } }, ["id"]) },
  },
  {
    type: "function",
    function: {
      name: "search_assets",
      description: "在用户的资产库里找角色、场景、风格、图片等。需要保持一致的东西先来这里找，找到就在生成时引用它的 id，不要自己重新描述。",
      parameters: obj({ query: { type: "string", description: "名字或设定里的关键词，留空表示列出全部" }, kind: { type: "string", enum: ["character", "scene", "prop", "style", "image", "prompt", "text"] } }),
    },
  },
  {
    type: "function",
    function: {
      name: "generate_image",
      description:
        "发起一次图片生成，会花用户的钱。prompt 直接发给图片模型，所以要写成图片模型吃的样子：用英文，一段话，按“主体和动作、环境、光线、镜头和构图、材质、整体风格”的顺序，写看得见的东西，不写比例。" +
        "引用资产时把 id 放进 asset_ids，程序会把它们的设定附上。这个调用会等到生成结束才返回；如果需要用户先批准，它会一直等到用户批准或取消。",
      parameters: obj(
        {
          prompt: { type: "string" },
          ratio: { type: "string", description: "形如 16:9、1:1、9:16" },
          count: { type: "integer", minimum: 1, maximum: 8 },
          asset_ids: { type: "array", items: { type: "string" } },
        },
        ["prompt", "ratio", "count"],
      ),
    },
  },
  {
    type: "function",
    function: {
      name: "look_at_result",
      description: "看一次生成任务出来的图。生成完成后先看再下结论，不要没看就说做好了。如果你不能看图，这个工具会如实告诉你，并只给出技术检查的结果。",
      parameters: obj({ task_id: { type: "string" } }, ["task_id"]),
    },
  },
  {
    type: "function",
    function: {
      name: "save_asset",
      description: "把某次生成的一张图存进资产库，之后可以反复引用。只在用户要求保存，或者这张图明显要在后面反复用（比如定下来的角色形象）时才存。",
      parameters: obj(
        {
          task_id: { type: "string" },
          index: { type: "integer", description: "第几张，从 1 开始" },
          kind: { type: "string", enum: ["character", "scene", "prop", "style", "image"] },
          name: { type: "string" },
          description: { type: "string", description: "看得见的特征，之后生成时会原样附给模型" },
        },
        ["task_id", "index", "kind", "name", "description"],
      ),
    },
  },
];

/** 放进系统提示“这一次的任务”里的对话说明。 */
export function chatTaskText(projectName: string, autonomy: Autonomy, canSee: boolean): string {
  const rule = {
    ask: "用户要求每一步都先问。任何生成都会停下来等他批准；发起之前用一两句话说清楚你要生成什么。",
    balanced: "多步任务先用 update_plan 列计划再动手。生成超过花费上限时会停下来等用户批准，其余直接执行。",
    free: "用户希望你尽量自己推进。能判断的就自己定，只有真正该他决定的事才问。超过花费上限时仍然会停下来等他批准。",
  }[autonomy];
  return [
    `你在项目「${projectName}」的创作对话里。用户说一句话，你负责把事情做成。`,
    `放手程度：${AUTONOMY_LABEL[autonomy]}。${rule}`,
    canSee ? "你能看图。每次生成完成后用 look_at_result 看一眼，再告诉用户结果和你发现的问题。" : "你不能看图。生成完成后如实告诉用户你没法检查画面内容，只转述技术检查的结果。",
    "回复用简体中文，简短，直接说结果。生成的图片用户在界面上能直接看到，不用描述链接。",
    "一次生成失败时，把原因告诉用户并给出下一步选择，不要自己换模型反复重试。",
  ].join("\n");
}
