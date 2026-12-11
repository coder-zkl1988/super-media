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
      name: "generate_video",
      description:
        "发起一次视频生成，会花用户的钱，而且比图片贵得多、慢得多，所以先确认画面想清楚了再发。prompt 用英文写一段：主体做什么动作、环境、光线、镜头怎么动，只写这几秒里发生的一件事。" +
        "first_task_id 是拿之前某次生成的图当首帧（last_task_id 是尾帧）；不给就是纯文字生成。要保持角色长相时把资产 id 放进 asset_ids 并把 mode 设为 reference。" +
        "这个调用会等到生成结束才返回，可能要几分钟。能不能用某种方式取决于接了什么视频模型，系统提示的模型清单里写着。",
      parameters: obj(
        {
          prompt: { type: "string" },
          ratio: { type: "string", description: "形如 16:9、9:16、1:1" },
          seconds: { type: "integer", minimum: 1, maximum: 60 },
          candidates: { type: "integer", minimum: 1, maximum: 4, description: "出几个候选，默认 1" },
          mode: { type: "string", enum: ["text", "image", "first-last", "reference"] },
          first_task_id: { type: "string" },
          last_task_id: { type: "string" },
          asset_ids: { type: "array", items: { type: "string" } },
        },
        ["prompt", "ratio", "seconds"],
      ),
    },
  },
  {
    type: "function",
    function: {
      name: "generate_speech",
      description: "把一段稿子念出来（配音），会花用户的钱。text 是要念的原文，用用户要的语言，不要翻译。voice 用模型清单里列出的音色名，或者音色资产的 id。",
      parameters: obj({ text: { type: "string" }, voice: { type: "string" }, speed: { type: "number", minimum: 0.25, maximum: 4 }, instructions: { type: "string", description: "语气要求，比如“平静、慢一点”。不是所有模型都认" } }, ["text", "voice"]),
    },
  },
  {
    type: "function",
    function: {
      name: "generate_music",
      description: "生成一段音乐或音效，会花用户的钱。prompt 描述风格、乐器、情绪、速度。只有接了音乐模型时才能用。",
      parameters: obj({ prompt: { type: "string" }, seconds: { type: "integer", minimum: 1, maximum: 600 }, kind: { type: "string", enum: ["music", "sfx"] } }, ["prompt", "seconds"]),
    },
  },
  {
    type: "function",
    function: {
      name: "look_at_result",
      description: "看一次生成任务出来的图。生成完成后先看再下结论，不要没看就说做好了。如果你不能看图，这个工具会如实告诉你，并只给出技术检查的结果。只能看图片；视频和声音你看不了、听不了，要如实告诉用户让他自己检查。",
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

/** 把做顺手的流程存成技能。只在用户明确要求时用。 */
export const SAVE_SKILL_TOOL: ToolSpec = {
  type: "function",
  function: {
    name: "save_skill",
    description:
      "只有用户明确说“把刚才的做法存成技能”“记成一个技能”这类话时才用，不要自己主动存。把这次做顺手的流程写成一份技能，存进用户自己的技能库，下次他或者你都能直接用。" +
      "body 写成照着就能做的步骤：先弄清楚什么、按什么顺序做、每一步用什么、做完怎么检查。只写这次真的做过、做成了的，不要写没试过的。",
    parameters: obj(
      {
        name: { type: "string", description: "短名字，比如“悬疑短片”" },
        description: { type: "string", description: "一句话说它做什么" },
        when: { type: "string", description: "什么时候用它" },
        category: { type: "string", enum: ["专业影视", "商业广告", "短剧漫剧", "动漫游戏", "音乐 MV", "通用"] },
        body: { type: "string" },
      },
      ["name", "description", "body"],
    ),
  },
};

/** 画布助手多出来的工具。 */
export const CANVAS_TOOLS: ToolSpec[] = [
  {
    type: "function",
    function: {
      name: "canvas_get_state",
      description: "读画布现在的样子：每个节点的编号、类型、标题、位置、内容摘要、生成状态，以及连线。系统提示里的概览是这一轮开始时的，改过画布之后要再读一次。",
      parameters: obj({}),
    },
  },
  {
    type: "function",
    function: {
      name: "canvas_apply",
      description:
        "改画布。把这次要做的所有改动写成一批操作一起交上来，不要一个操作调一次。用户没有设成“尽量自己做”时，这批改动会先给用户看，他同意了才执行；这时调用会立刻返回“等用户决定”，你就停下来等，不要重复提交。" +
        "操作类型：add_node（type 为 text、script、image、video、audio、note、group；文本、剧本和备忘用 text 填内容；图片用 prompt、ratio、count；视频用 prompt、ratio、seconds；声音节点 audioKind 为 speech 时用 text 填要念的稿子并用 voice 指定音色，为 music 时用 prompt 描述、seconds 定时长；可给 id、title、x、y，不给位置就自动排在右边）、" +
        "update_node（id 加要改的字段）、move_nodes（items 里每项 id 加 x、y 或 dx、dy）、delete_nodes（ids）、connect（from 上游、to 下游）、disconnect（id，或 from 加 to）、" +
        "group（ids、title，storyboard 为 true 就是按序号整组执行的分镜组）、ungroup（id）、set_group（ids、groupId，groupId 为 null 表示移出分组）。" +
        "规则：只有文本和图片能当上游；图片、视频、声音节点能接上游，声音节点只能接文本。文本上游的内容会拼进下游的提示词；图片连到图片是当参考图，图片连到视频是当首帧（连两张就是首帧和尾帧）。同一批里后面的操作可以引用前面新加节点的 id，所以要连线的新节点请自己起 id。" +
        "run 里列出改完后要马上生成的节点编号（图片、视频、声音都可以），会花用户的钱。提示词写用户想要的画面即可，生成时程序会再按目标模型改写。",
      parameters: obj(
        {
          summary: { type: "string", description: "一句话告诉用户你打算怎么改、为什么" },
          ops: { type: "array", items: { type: "object" } },
          run: { type: "array", items: { type: "string" } },
        },
        ["summary", "ops"],
      ),
    },
  },
];

/** 画布助手的任务说明，接在 chatTaskText 后面。 */
export function canvasTaskText(overview: string, autonomy: Autonomy): string {
  return [
    "你现在是一张节点画布的助手。用户在画布上用节点和连线搭生成流程，你帮他看懂、修改和执行这张画布。",
    "在这里，生成图片优先通过画布来做：用 canvas_apply 加图片节点、连上游，并把要生成的节点放进 run。这样结果会留在画布上，用户能接着用。只有用户明确说不要放到画布上时才用 generate_image。",
    autonomy === "free" ? "用户让你尽量自己做，canvas_apply 会直接执行。" : "canvas_apply 交上去的改动会先给用户看，他同意了才执行，这一轮到你提交为止。所以调用 canvas_apply 的同一条回复里，先用一两句话说清楚你打算怎么改、为什么。",
    "用户说“这个节点”“它”时，指的是概览里标着“用户正选中它”的节点。",
    "画布现在的样子：",
    overview,
  ].join("\n");
}

/** 时间线助手多出来的工具。 */
export const TIMELINE_TOOLS: ToolSpec[] = [
  {
    type: "function",
    function: { name: "timeline_get_state", description: "读时间线现在的样子：每条轨、每个片段的编号、起止时间、素材长度、转场和关键帧。系统提示里的概览是这一轮开始时的，改过之后要再读一次。", parameters: obj({}) },
  },
  {
    type: "function",
    function: {
      name: "timeline_apply",
      description:
        "改时间线。把这次要做的所有改动写成一批操作一起交上来。用户没有设成“尽量自己做”时，这批改动会先给用户看，他同意了才执行；执行前程序会自动留一个版本，可以恢复。" +
        "时间单位都是秒。操作类型：add_clip（kind 为 video、image、audio，或 adjust：调整层，不要 src，放在画面轨上，用 color 调它下面所有画面，要给 start 和 duration；src 用任务结果或素材的 /media/ 地址；可给 trackId、start、duration、offset，不给 start 就接在那条轨的末尾；视频和声音要给 sourceDuration）、" +
        "move_clip（id、start，可加 trackId 换轨）、trim_clip（id、edge 为 start 或 end、to 是时间线上的秒数；ripple 为 true 时同一条轨后面的片段跟着挪）、roll_edit（id 是剪辑点左边的片段、to 是剪辑点挪到第几秒，两边一长一短总长不变）、slide_clip（id、start，片段夹在前后两个中间挪，前后的跟着伸缩）、slip_clip（id、offset 是从素材的第几秒用起）、remove_range（from、to、ripple：去掉这一段时间里的内容，ripple 为 true 时后面的往前合拢，否则留空；可给 trackIds 只动几条轨）、set_range（in、out，或 range: null 取消）、add_marker（t、label）、update_marker（id，可改 t、label）、remove_marker（id）、split_clip（id、at）、delete_clips（ids，ripple 为 true 时后面的片段往前合拢）、" +
        "update_clip（id 加要改的：name、volume、fadeIn、fadeOut、transition{type: none|dissolve|dip, duration}、mask{shape: none|ellipse|rect, size, feather}、chroma{color 如 #00ff00, similarity 0.01 到 0.6, blend 0 到 0.5}（抠掉绿幕或蓝幕，写 null 取消）、color{exposure, contrast, saturation, temperature, tint，还有分区的明暗 shadows、mids、highs，每项 −1 到 1，0 是不动}）、set_speed（id、speed 为 0.25 到 4，片段在时间线上跟着变长变短；再给 to 就是变速曲线，速度从 speed 匀速变到 to，做了曲线的片段不能再剪和切，要先用同样的 speed 不带 to 去掉曲线）、set_key（id、prop 为 x|y|scale|opacity|mask（蒙版大小，0.05 到 1，要先有蒙版）|volume（音量线，只能用在有声音的片段上，0 到 2，乘在片段音量上）、t 是片段里的第几秒、v 是值，v 为 null 表示删掉这一帧）、" +
        "add_track（kind 为 video 或 audio、name）、update_track（id 加 name、locked、off、volume（0 到 2）、fx{highpass 赫兹, denoise 0 到 3, compress, duck：别的轨有声音时自动压低这条轨，常用在音乐轨, eq{low, mid, high 各 −12 到 12 分贝}, limit：峰值不超过 −1 分贝}、bus：送到哪个编组的 id，null 是不送）、remove_track（id）、add_bus（name，可给 volume 和 fx：几条轨先混成一组再一起处理）、update_bus（id 加 name、volume、fx）、remove_bus（id）、set_master（grade 是整条片子的调色，格式同 color；loudness 是导出时的响度目标，常用 −14（短视频）、−16（播客）、−23（广播），null 是不处理）。" +
        "规则：同一条轨上的片段不能重叠；画面片段放画面轨，声音片段放声音轨；锁住的轨道你改不了，不要去试，告诉用户。靠上的画面轨盖住靠下的。",
      parameters: obj({ summary: { type: "string", description: "一句话告诉用户你打算怎么改、为什么" }, ops: { type: "array", items: { type: "object" } } }, ["summary", "ops"]),
    },
  },
];

export function timelineTaskText(overview: string, autonomy: Autonomy): string {
  return [
    "你现在是一条时间线的剪辑助手。用户在时间线上排片段、修剪、加转场，你帮他看懂、修改这条时间线。",
    autonomy === "free" ? "用户让你尽量自己做，timeline_apply 会直接执行。" : "timeline_apply 交上去的改动会先给用户看，他同意了才执行，这一轮到你提交为止。所以调用 timeline_apply 的同一条回复里，先用一两句话说清楚你打算怎么改、为什么。",
    "你看不了视频、听不了声音。剪在哪、节奏对不对，只能根据片段的名字、时长和用户的描述来判断；拿不准就问，不要假装看过。",
    "用户说“这个片段”“它”时，指的是概览后面列出的选中片段。",
    "时间线现在的样子：",
    overview,
  ].join("\n");
}
