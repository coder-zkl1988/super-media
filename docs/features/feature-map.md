# 功能对照清单

设计稿的 31 个界面，各自包含哪些功能，实现时该去读哪个参考项目的哪部分代码。

路径都是相对各项目仓库根目录，取自 2026-12-09 的最新代码。我确认过这些目录和文件存在，但**没有逐行读过里面的实现**，所以“读哪里”是起点，不保证功能全在那里。

缩写：IC = infinite-canvas，JF = Jellyfish，OM = OpenMontage，FC = FableCut，HF = hyperframes，CR = ComfyReel。

## 生成

| 界面 | 功能要点 | 实现时读哪里 |
|---|---|---|
| 快速生成 | 一句话生成图片、视频、配音、音乐、文字；参数胶囊；提示词改写；@ 主体；从文件或链接开始；模板入口；任务和花费摘要 | IC `packages/workbench/src/pages/create/`、`pages/home/`；CR `src/home/`、`src/generation/ui/` |
| 创作对话 | 图片和视频在同一段对话里；出图后直接当首帧做视频；计划卡先确认；提示词模板带变量；对话历史 | JF `front/src/pages/aiStudio/experiment/`；IC `pages/create/create-agent-plan.ts`、`create-agent-tools.ts` |

## 导演

| 界面 | 功能要点 | 实现时读哪里 |
|---|---|---|
| 制作看板 | 十二种片型；八个阶段带审批点；三个方案带估价；胶片条随素材生成点亮；剧本页；决策和花费；回放；系列 | OM `pipeline_defs/*.yaml`、`skills/pipelines/`、`backlot/`、`schemas/`、`styles/` |
| 拆参考片 | 镜头切点、节拍、能量曲线、响度；提取音乐；留下什么和换掉什么；三个差异化做法 | FC `analyze.js`、`beats.js`；OM `tools/analysis/`（`video_analyzer`、`scene_detect`、`audio_energy`）；CR `src/script/`（逐帧拉片） |
| 找素材 | 按画面意思检索；多个免费来源；授权标签；自动排序；署名清单；录屏；从网址导入 | OM `tools/video/`（`clip_search`、`corpus_builder`、`stock_sources`）、`tools/capture/`；FC `music.js`、`import-url.js`、`proxy.js` |
| 专项画面 | 3D 场景、公式动画、代码动画、手绘小剧场 | OM `tools/graphics/`（`threejs_world`、`blender_world`、`math_animate`、`code_snippet`）、`ink-theater/`、`skills/creative/3d-world-generation.md` |

## 画布

| 界面 | 功能要点 | 实现时读哪里 |
|---|---|---|
| 节点画布 | 文本、图片、视频、音频、剧本、风格、3D、备忘节点；连线即引用；图片组和主图；分镜组整组执行；节点下方输入框带 @ 引用；快捷工具条；助手围绕选中节点和上游；提案先确认；小地图、整理、版本 | IC `packages/workbench/src/components/canvas/`、`packages/shared/src/canvas/`；CR `src/canvas/`、`src/nodes/`；JF `front/src/pages/aiStudio/generationCanvas/` |
| 图片工具 | 重绘、擦除、扩图、高清、抠图、裁剪、多角度、打光、九宫格、设定图、表情调节、标注、元素编辑、图层分离、矢量化、宫格切分、样机、全景 | CR `src/tools/image/`、`workflows/*.api.json`；IC `components/canvas/canvas-node-*-dialog.tsx` |
| 3D 导演台 | 人偶体型和姿势；道具和灯光；机位预设；一句话运镜和画路径；手机当相机；输出参考帧、深度图、运镜视频 | CR `src/director3d/`、`api/vcam.py`；IC `plugins/director-desk/` |

## 分镜

| 界面 | 功能要点 | 实现时读哪里 |
|---|---|---|
| 剧本划场 | 多集目录；场次对应原文范围；拆分、合并、调范围；划场版本；智能体改稿逐条接受或撤回；拍摄解释；从原文认出角色道具；连贯性检查 | JF `front/src/pages/aiStudio/directing/`、`chapter/`；CR `src/storyboard/`、`src/script/screenplay.ts` |
| 镜头表 | 镜号、关键帧、画面、景别、运镜、出场资产、对白旁白、时长、状态；多选批量；候选数；三种视图；一致性资产；生成前检查和估价 | CR `src/script/`；JF `directing/`（`SceneStoryboardReview`、`StoryboardVisualContinuity`） |
| 视频生成 | 八种生成方式；十一种改视频工具；运镜和特效预设；候选对比；影视指导五个维度；验收要求和审看 | CR `src/generation/`、`src/direction/`、`src/tools/video/`；JF `generationCanvas/`（`AcceptanceBasisDetails`、`PostCheckPanel`） |
| 角色造型 | 主体库；多视角设定图；表情；五官、发型、妆容、服装；绑定音色；锁定长相；跨项目共用 | CR `src/charstudio/`、`src/library/`；JF `front/src/pages/aiStudio/assets/` |
| 声音 | 配音稿带停顿和语气；内置音色；录音克隆带降噪和授权确认；按描述设计音色；音乐和音效 | CR `src/audio/`、`api/voices.py`、`nodes/denoise.py`；OM `tools/audio/` |

## 剪辑

| 界面 | 功能要点 | 实现时读哪里 |
|---|---|---|
| 时间线 | 轨道锁定、隐藏、独显、编辑目标；五种修剪工具；提走和抽掉；关键帧和曲线；蒙版和跟踪；调整层；转场；标记；入出点；吸附；素材库带离线重链；人和智能体同时编辑 | FC `edit-ops.js`、`doc-merge.js`、`doc-guard.js`、`mask.js`、`tracker.js`、`motion.js`、`media-lib.js`、`mcp-server.js`；CR `src/timeline/` |
| 文字剪辑 | 本机语音识别；点词跳转、删词剪画面；剪停顿和口头禅；四种字幕样式；切短片并排名；高光 | FC `transcribe.js`、`transcripts.js`、`captions.js`、`silence.js`、`clips.js`、`highlights.js` |
| 调色 | 四种示波器；色轮、曲线、滑杆；一键风格；按颜色或蒙版局部调；复制调色；调整层 | FC `color.js`、`frame-stats.js` |
| 混音 | 每轨推子、声像、静音、独听、电平；总线；效果链和人声预设；降噪；自动压低音乐；响度标准 | FC `audio-fx.js`、`ducking.js`、`denoise.js`、`loudness.js` |
| 动效 | 动效块目录；块是一段可改的网页；品牌套件；从网址、参考片、演示稿生成 | HF `registry/`、`packages/core/`、`packages/studio/`、`themes/`；CR `src/opening/` |
| 版本与审片 | 自动和手动版本；对比和恢复；逐条撤回；多条序列；审片链接和按时间码的意见 | FC `history.js`、`sequences.js`、`reframe.js`；HF `packages/studio/src/components/share/` |
| 交付 | 平台预设多选；批量队列；导出后读回校验；翻译字幕和配音；署名清单；发布包；剪映和 Premiere 工程 | FC `delivery.js`、`export-jobs.js`、`encode-profiles.js`；CR `src/timeline/jianying.ts`、`premiere.ts`；OM `pipeline_defs/localization-dub.yaml`、`tools/publishers/` |
| 导出面板 | 交付的快捷版：格式、画幅、清晰度、字幕、导出前检查 | 同上 |
| 手机版 | 竖屏布局；面板变成底部抽屉；触控 | FC `touch.js`、`layout.js` |

## 资产

| 界面 | 功能要点 | 实现时读哪里 |
|---|---|---|
| 资产库 | 按类型、标签、文件夹、评级整理；跨项目共用；回收站；提示词库带多个来源 | IC `packages/workbench/src/pages/assets/`、`pages/prompts/`；CR `src/library/`；JF `assets/` |
| 项目 | 全部项目；阶段和备注；从模板新建；项目默认风格和种子；做过的流程可重用；系列 | FC `projects.js`、`workflows.js`、`templates.js`；JF `front/src/pages/aiStudio/project/`；CR `src/home/` |
| 导入 | 设计稿三种带法并自动核对；读出品牌变量；网址、演示稿、别的视频工程 | HF `skills/figma/`、`skills/reverse-any-video/`、`skills/slideshow/`、`skills/remotion-to-hyperframes/` |

## 系统

| 界面 | 功能要点 | 实现时读哪里 |
|---|---|---|
| 任务中心 | 所有生成任务；进度、取消、重试；超限等确认；为什么选这个模型；今日花费 | JF `front/src/pages/aiStudio/components/`（`TaskCenter`）；OM `schemas/artifacts/cost_log.schema.json`、`tools/*/…_selector` |
| 模型与接口 | Base URL 和 Key；本地显卡；每种任务默认用谁和偏好 | IC `packages/model-runtime/`；JF `front/src/pages/aiStudio/models/`；CR `api/providers.py`、`api/remote.py` |
| 智能体与技能 | 选智能体和放手程度；权限开关；MCP 配置；技能库；自定义动作；流程小助手；提示词模板 | CR `bot/`、`src/agent/`、`src/skills/`、`src/actionkit/`、`skills/`、`api/mcp_tools/`；JF `agents/`、`prompts/` |
| 插件与存储 | 插件市场；调用脚本；模型能力验证；主题和画布背景；存储占用；回收站；备份 | IC `packages/plugin-sdk/`、`plugins/`、`packages/model-runtime/src/call-scripts/`；JF `models/`（`ModelCapabilityVerifications`） |
| 渲染 | 本机、云端、分段并行；并行段数；批量出片；渲染前检查；渲染记录 | HF `packages/aws-lambda/`、`packages/producer/`、`docs/deploy/`、`packages/cli/src/commands/`（`lint`、`validate`、`layout-audit`、`contrast-audit`） |

## 明确没做进设计稿的

- 具体模型和供应商名单。几个项目加起来上百个，设计稿只用“高质量档、快速档”这类泛称。接哪些，由能力注册表决定（见架构文档第 1 条）。
- OM 的角色动画流水线（SVG 骨骼、姿势库）只在片型里列了名字，没有单独的编辑界面。
- HF 的演示稿模式（可翻页、带讲稿的幻灯片）只作为导入来源出现，没有单独的播放界面。
- FC 的多声道音频（5.1、7.1）和广播级编码设置，归在交付的“自定义”里，没有展开。
