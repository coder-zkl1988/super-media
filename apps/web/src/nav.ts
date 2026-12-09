/**
 * 整个产品的导航，和设计稿一一对应。
 * phase 是这个界面计划在第几阶段做（见 docs/roadmap.md）；
 * 已经做好的没有 phase。还没做的界面会如实显示“还没做”，而不是空壳假装能用。
 */
export interface Screen {
  path: string;
  label: string;
  phase?: number;
  /** 做好之后这里能干什么，给“还没做”的页面用。 */
  will?: string[];
}

export interface Area {
  label: string;
  screens: Screen[];
}

export const AREAS: Area[] = [
  {
    label: "生成",
    screens: [
      { path: "/", label: "快速生成" },
      { path: "/lab", label: "创作对话", phase: 2, will: ["图片和视频在同一段对话里做", "出图后直接当首帧做视频", "动手前先给计划让你确认"] },
    ],
  },
  {
    label: "导演",
    screens: [
      { path: "/director", label: "制作看板", phase: 9, will: ["一句话成片，按研究、提案、脚本、素材、剪辑、合成走", "每个要你拍板的地方停下来等你", "花费和决定都留记录"] },
      { path: "/director/reference", label: "拆参考片", phase: 9, will: ["拆出镜头切点、节拍和能量曲线", "给出留下什么、换掉什么", "三个差异化做法各带估价"] },
      { path: "/director/footage", label: "找素材", phase: 9, will: ["按画面意思找免费素材", "标明授权并自动生成署名清单"] },
      { path: "/director/special", label: "专项画面", phase: 9, will: ["3D 场景", "公式和图形动画", "代码动画", "手绘小剧场"] },
    ],
  },
  {
    label: "画布",
    screens: [
      { path: "/canvas", label: "节点画布", phase: 3, will: ["文本、图片、视频等节点连线成流程", "助手围绕选中的节点和它的上游工作", "分镜组整组执行"] },
      { path: "/canvas/image-tools", label: "图片工具", phase: 3, will: ["重绘、擦除、扩图、高清、抠图", "多角度、打光、九宫格", "图层分离、矢量化、样机"] },
      { path: "/canvas/director-3d", label: "3D 导演台", phase: 10, will: ["摆人偶、道具、灯光和机位", "录运镜，输出参考帧和深度图"] },
    ],
  },
  {
    label: "分镜",
    screens: [
      { path: "/story/scenes", label: "剧本划场", phase: 5, will: ["把剧本划成场次并对上原文", "智能体改稿逐条接受或撤回"] },
      { path: "/story", label: "镜头表", phase: 5, will: ["每个镜头的景别、运镜、资产、对白", "批量出关键帧，生成前检查和估价"] },
      { path: "/story/video", label: "视频生成", phase: 4, will: ["文生、图生、首尾帧等八种方式", "候选对比，验收要求自动审看"] },
      { path: "/story/character", label: "角色造型", phase: 4, will: ["多视角设定图保持长相一致", "绑定音色，跨项目共用"] },
      { path: "/story/audio", label: "声音", phase: 4, will: ["配音、音乐、音效", "克隆声音和设计音色"] },
    ],
  },
  {
    label: "剪辑",
    screens: [
      { path: "/edit", label: "时间线", phase: 6, will: ["多轨剪辑，人和智能体同时改", "关键帧、蒙版、转场、调整层"] },
      { path: "/edit/transcript", label: "文字剪辑", phase: 7, will: ["删词就是剪画面", "一键字幕，长视频切短片"] },
      { path: "/edit/color", label: "调色", phase: 7, will: ["示波器、色轮、曲线", "一键风格和局部调色"] },
      { path: "/edit/mixer", label: "混音", phase: 7, will: ["每轨推子和效果链", "降噪、自动压低音乐、响度标准"] },
      { path: "/edit/motion", label: "动效", phase: 8, will: ["动效块目录", "品牌套件"] },
      { path: "/edit/versions", label: "版本与审片", phase: 8, will: ["自动留版本，对比和恢复", "多条序列，审片链接"] },
      { path: "/edit/delivery", label: "交付", phase: 8, will: ["平台预设和批量导出", "导出后读回校验", "翻译字幕和配音"] },
    ],
  },
  {
    label: "资产",
    screens: [
      { path: "/assets", label: "资产库", phase: 2, will: ["角色、场景、风格等带编号的资产", "提示词库"] },
      { path: "/assets/projects", label: "项目", phase: 2, will: ["全部项目，从模板新建", "做过的流程可以重用"] },
      { path: "/assets/import", label: "导入", phase: 10, will: ["设计稿、网址、演示稿导入"] },
    ],
  },
];

/** 右上角的入口，不属于六个工作区。 */
export const SETTINGS: Screen[] = [
  { path: "/settings/models", label: "模型与接口" },
  { path: "/settings/agents", label: "智能体与技能", phase: 2, will: ["选智能体和放手程度", "技能库和自定义动作", "让外面的智能体通过 MCP 连进来"] },
  { path: "/settings/plugins", label: "插件与存储", phase: 10, will: ["插件市场", "存储占用、回收站、备份"] },
  { path: "/settings/render", label: "渲染", phase: 8, will: ["本机、云端、分段并行", "渲染前检查"] },
];

export const ALL_SCREENS: Screen[] = [...AREAS.flatMap((a) => a.screens), ...SETTINGS];
