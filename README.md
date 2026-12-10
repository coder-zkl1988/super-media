# super-media

一站式多媒体工作台：让视频工作者、图片视觉工作者和有生图需求的普通用户在一个地方完成创作。

第 1 阶段已完成：填一个兼容 OpenAI 格式的接口地址和密钥，就能出图。其余功能按 [开发路线](docs/roadmap.md) 依次做。

## 跑起来

需要 Node.js 22 或更高。

```bash
npm install
npm run build      # 构建界面
npm start          # 启动，然后打开 http://localhost:7788
```

打开后先去右上角“设置”，填接口地址（一般到 `/v1` 为止）和 API Key。

数据和密钥保存在 `~/.super-media`，可以用环境变量 `SUPER_MEDIA_DATA` 换位置。这个程序没有登录，只在本机用，不要开放到局域网或公网。

没有密钥也想看看流程：

```bash
npx tsx scripts/fake-provider.ts   # 假接口，出的图是纯色块
```

然后在设置里填地址 `http://127.0.0.1:7799/v1`，密钥随便填。

## 开发

```bash
npm run dev         # 服务和界面一起起，改代码自动刷新，打开 http://localhost:5173
npm test            # 测试
npm run typecheck   # 类型检查
```

| 目录 | 内容 |
|---|---|
| `packages/core` | 不依赖运行环境的核心逻辑：能力记录、选模型、技能、上下文组装、花费闸门、图片检查 |
| `apps/server` | 本地服务：模型接入、任务队列、文件存储 |
| `apps/web` | 界面 |
| `skills` | 技能，一份一个 Markdown 文件 |

## 文档

| 文档 | 内容 |
|---|---|
| [docs/architecture/generation-quality.md](docs/architecture/generation-quality.md) | 生成质量的底层逻辑：模型怎么接入、怎么让大模型知道自己手上有什么、怎么保证出来的东西可靠 |
| [docs/features/feature-map.md](docs/features/feature-map.md) | 31 个设计界面对应哪些功能、参考了哪个开源项目的哪部分代码 |
| [docs/references.md](docs/references.md) | 六个参考项目的定位、许可证和使用边界 |
| [docs/roadmap.md](docs/roadmap.md) | 十个阶段的开发路线和每个阶段做完的标准 |
| [docs/decisions.md](docs/decisions.md) | 开发中不等确认直接定的事 |

## 设计稿

界面现在用的是“无界 Wujie”设计系统（黑白灰的界面，彩色的贴纸），说明见 [docs/design-system.md](docs/design-system.md)。

最初的设计稿在 Claude 的 Design 画布里，共 31 个界面，画的时候用的是另一套（凌跃）取值，布局和功能没变，颜色、字体、图标已经不一样了：
<https://claude.ai/code/artifact/5371c19f-3a0c-46b9-a42a-9bfc80806c88>

这个链接目前只有作者本人能打开。

## 许可证

[AGPL-3.0](LICENSE)。

## 开发顺序的约定

1. 读参考项目的代码，了解功能（已完成，见功能对照清单）。
2. 把功能迁移到设计稿（已完成）。
3. 实现某个功能时，再细读对应开源项目的实现逻辑。功能对照清单里给出了每个功能该读哪里。
