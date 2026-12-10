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
      { path: "/", label: "快速生成" },
      { path: "/lab", label: "创作对话" },
    ],
  },
  {
    label: "导演",
    sticker: "clapper",
    screens: [
      { path: "/director", label: "制作看板" },
      { path: "/director/reference", label: "拆参考片" },
      { path: "/director/footage", label: "找素材" },
      { path: "/director/special", label: "专项画面" },
    ],
  },
  {
    label: "画布",
    sticker: "nodes",
    screens: [
      { path: "/canvas", label: "节点画布" },
      { path: "/canvas/image-tools", label: "图片工具" },
      { path: "/canvas/director-3d", label: "3D 导演台" },
    ],
  },
  {
    label: "分镜",
    sticker: "frames",
    screens: [
      { path: "/story/scenes", label: "剧本划场" },
      { path: "/story", label: "镜头表" },
      { path: "/story/video", label: "视频生成" },
      { path: "/story/character", label: "角色造型" },
      { path: "/story/audio", label: "声音" },
    ],
  },
  {
    label: "剪辑",
    sticker: "scissors",
    screens: [
      { path: "/edit", label: "时间线" },
      { path: "/edit/transcript", label: "文字剪辑" },
      { path: "/edit/color", label: "调色" },
      { path: "/edit/mixer", label: "混音" },
      { path: "/edit/motion", label: "动效" },
      { path: "/edit/versions", label: "版本与审片" },
      { path: "/edit/delivery", label: "交付" },
    ],
  },
  {
    label: "资产",
    sticker: "box",
    screens: [
      { path: "/assets", label: "资产库" },
      { path: "/assets/projects", label: "项目" },
      { path: "/assets/import", label: "导入" },
    ],
  },
];

/** 右上角的入口，不属于六个工作区。 */
export const SETTINGS: Screen[] = [
  { path: "/settings/models", label: "模型与接口" },
  { path: "/settings/agents", label: "智能体与技能" },
  { path: "/settings/plugins", label: "扩展与存储" },
];

export const ALL_SCREENS: Screen[] = [...AREAS.flatMap((a) => a.screens), ...SETTINGS];
