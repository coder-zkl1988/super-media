# super-media

一站式多媒体工作台：让视频工作者、图片视觉工作者和有生图需求的普通用户在一个地方完成创作。

目前处于**设计完成、准备开发**的阶段，仓库里先放文档。

## 文档

| 文档 | 内容 |
|---|---|
| [docs/architecture/generation-quality.md](docs/architecture/generation-quality.md) | 生成质量的底层逻辑：模型怎么接入、怎么让大模型知道自己手上有什么、怎么保证出来的东西可靠 |
| [docs/features/feature-map.md](docs/features/feature-map.md) | 31 个设计界面对应哪些功能、参考了哪个开源项目的哪部分代码 |
| [docs/references.md](docs/references.md) | 六个参考项目的定位、许可证和使用边界 |

## 设计稿

设计稿在 Claude 的 Design 画布里，共 31 个界面，使用凌跃设计系统：
<https://claude.ai/code/artifact/5371c19f-3a0c-46b9-a42a-9bfc80806c88>

这个链接目前只有作者本人能打开。

## 开发顺序的约定

1. 读参考项目的代码，了解功能（已完成，见功能对照清单）。
2. 把功能迁移到设计稿（已完成）。
3. 实现某个功能时，再细读对应开源项目的实现逻辑。功能对照清单里给出了每个功能该读哪里。
