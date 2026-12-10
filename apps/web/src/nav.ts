import type { StickerName } from "./stickers";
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
  /**
   * 不放在页签上的页面，按设计稿是从别处进来的：
   * - "never"：一直不显示（对话是快速生成里“一句话 / 对话”的切换）；
   * - "unless-here"：只在正打开它时显示（图片工具是从画布上选中的图片打开的）。
   */
  hidden?: "never" | "unless-here";
  /** 搜索框里也能搜到的说法，帮人从“我要干什么”找到页面。 */
  keywords?: string[];
}

export interface Area {
  label: string;
  /** 导航上这个工作区的贴纸。 */
  sticker: StickerName;
  screens: Screen[];
}

export const AREAS: Area[] = [
  {
    label: "生成",
    sticker: "spark",
    screens: [
      { path: "/", label: "快速生成", keywords: ["出图", "生成图片", "生成视频", "配音", "音乐", "一句话"] },
      { path: "/lab", label: "创作对话", hidden: "never", keywords: ["对话", "聊天", "助手"] },
    ],
  },
  {
    label: "导演",
    sticker: "clapper",
    screens: [
      { path: "/director", label: "制作看板", keywords: ["一句话成片", "导演", "流水线"] },
      { path: "/director/reference", label: "拆参考片", keywords: ["参考片", "翻拍", "节奏"] },
      { path: "/director/footage", label: "找素材", keywords: ["免费素材", "图库", "空镜"] },
    ],
  },
  {
    label: "画布",
    sticker: "nodes",
    screens: [
      { path: "/canvas", label: "节点画布", keywords: ["节点", "工作流", "连线"] },
      { path: "/canvas/director-3d", label: "3D 导演台", keywords: ["3D", "机位", "运镜", "人偶", "姿势"] },
      { path: "/canvas/image-tools", label: "图片工具", hidden: "unless-here", keywords: ["重绘", "擦除", "扩图", "高清", "抠图", "打光", "九宫格", "修图"] },
    ],
  },
  {
    label: "分镜",
    sticker: "frames",
    screens: [
      { path: "/story/scenes", label: "剧本划场", keywords: ["剧本", "分场"] },
      { path: "/story", label: "镜头表", keywords: ["分镜", "关键帧", "镜头"] },
      { path: "/story/video", label: "视频生成", keywords: ["图生视频", "首尾帧", "改已有的视频", "续写", "去字幕"] },
      { path: "/story/audio", label: "声音", keywords: ["配音", "音乐", "音效", "克隆声音", "音色"] },
    ],
  },
  {
    label: "剪辑",
    sticker: "scissors",
    screens: [
      { path: "/edit", label: "时间线", keywords: ["剪辑", "剪片", "轨道"] },
      { path: "/edit/transcript", label: "文字剪辑", keywords: ["字幕", "识别", "切条", "切短片", "口播"] },
      { path: "/edit/color", label: "调色", keywords: ["色轮", "曲线", "示波器"] },
      { path: "/edit/mixer", label: "混音", keywords: ["响度", "降噪", "均衡"] },
      { path: "/edit/motion", label: "动效", keywords: ["标题", "片尾", "专项画面", "代码动画", "公式", "函数图像"] },
      { path: "/edit/versions", label: "版本与审片", keywords: ["版本", "审片", "意见"] },
      { path: "/edit/delivery", label: "交付", keywords: ["导出", "成片", "平台", "翻译"] },
    ],
  },
  {
    label: "资产",
    sticker: "box",
    screens: [
      { path: "/assets", label: "资产库", keywords: ["资产", "导入图片", "文件夹", "收藏"] },
      { path: "/assets/character", label: "角色造型", keywords: ["角色", "造型", "设定图", "多视角"] },
      { path: "/assets/projects", label: "项目", keywords: ["项目", "模板", "品牌"] },
    ],
  },
];

/** 右上角的入口，不属于六个工作区。 */
export const SETTINGS: Screen[] = [
  { path: "/settings/models", label: "模型与接口", keywords: ["模型", "接口", "密钥", "花费上限"] },
  { path: "/settings/agents", label: "智能体与技能", keywords: ["智能体", "技能", "动作", "做过的流程"] },
  { path: "/settings/plugins", label: "扩展与存储", keywords: ["存储", "MCP", "调用格式"] },
];

export const ALL_SCREENS: Screen[] = [...AREAS.flatMap((a) => a.screens), ...SETTINGS];

/**
 * 搬过家的页面：老地址还能打开，转到新地方。
 * 角色造型从“分镜”搬到“资产”，专项画面并进“动效”，导入拆到资产库里。
 */
export const MOVED: Record<string, string> = {
  "/story/character": "/assets/character",
  "/director/special": "/edit/motion?part=special",
  "/assets/import": "/assets?import=1",
};
