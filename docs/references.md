# 参考项目

六个项目都在 2026-12-09 克隆过最新代码，读的是功能层面（节点和工具注册表、MCP 接口清单、流水线定义、界面文案），没有逐行读实现。

| 项目 | 定位 | 许可证 | 我们主要借鉴什么 |
|---|---|---|---|
| [basketikun/infinite-canvas](https://github.com/basketikun/infinite-canvas) | 面向图片创作的无限画布工作台 | MIT | 节点画布、围绕选中节点的助手、提示词库、插件系统、自定义接口调用脚本 |
| [Forget-C/Jellyfish](https://github.com/Forget-C/Jellyfish) | AI 短剧制作工作台 | Apache-2.0 | 剧本划场、共享资产库、验收要求与审看、助手提案先审批再生效、模型能力验证 |
| [OpenMontageInc/OpenMontage](https://github.com/OpenMontageInc/OpenMontage) | 让编程助手变成视频制作工作室 | **AGPL-3.0** | 流水线和阶段、能力注册表与打分选择、预算闸门、渲染前后质量关卡、制作看板 |
| [ronak-create/FableCut](https://github.com/ronak-create/FableCut) | 智能体可驱动的浏览器剪辑器 | MIT | 时间线即一份 JSON、人和智能体同时编辑、版本、文字剪辑、调色混音、交付校验 |
| [heygen-com/hyperframes](https://github.com/heygen-com/hyperframes) | 用网页写视频并确定性渲染 | Apache-2.0 | 动效块目录、品牌套件、设计稿导入、分段并行渲染、渲染前检查 |
| [jtydhr88/ComfyReel](https://github.com/jtydhr88/ComfyReel) | 跑在 ComfyUI 里的影视创作画布 | MIT | 图片和视频工具全集、影视指导、角色造型、3D 导演台、技能库、自定义动作 |

## 使用边界（需要你确认）

以下是我读许可证文件得出的理解，不是法律意见，正式开发前建议找懂开源许可的人确认。

- **OpenMontage 是 AGPL-3.0。** 如果直接复制或改写它的代码放进我们的产品，并且产品对外提供服务，按这个许可证我们的相关代码也要以 AGPL 开源。稳妥的做法是只借鉴思路和产品设计，代码自己写，不照搬它的文件。
- **MIT 和 Apache-2.0 的四个项目**可以复用代码，但要保留原作者的版权和许可声明；Apache-2.0 的还要保留 NOTICE 文件并说明改了什么。
- **infinite-canvas** 的 README 额外要求二次开发保留原作者信息和前端页面标识。我们不是它的分支，但如果直接用它的代码，需要照做。
- **ComfyReel** 内含从其他项目移植的代码（语音降噪、音频分离），各有自己的许可证，用到那部分时要单独看。
- 各项目接入的第三方模型和素材源各有自己的服务条款，和代码许可证无关。
