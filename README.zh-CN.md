# Telegram 客服机器人 · Cloudflare Workers

[English](README.md)

[![CI](https://github.com/clouddrive-code/tg-auto-bot/actions/workflows/ci.yml/badge.svg)](https://github.com/clouddrive-code/tg-auto-bot/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[English](README.md) · [中文手动部署与使用教程](部署教程.md) · [其他部署方式](docs/部署方式.md) · [English guide](docs/guide.en.md)

一个以 Cloudflare Worker 和 D1 运行的 Telegram 客服与消息发送项目。代码核心仍是单文件 `worker.js`，可直接粘贴到 Cloudflare 控制台；仓库额外提供 Wrangler 配置、GitHub Actions 和测试，用于标准工程化部署。

## 功能

- 主控制机器人配置话术及子机器人；子机器人支持关键词客服、私聊、已加入的群和 Telegram Guest Mode。
- 可配置触发词、匹配方式、优先级、图片与链接按钮；支持定时发送和有限批量立即发送。
- D1 自动建表；对部分失败进行退避及记录；支持文字规则导入/导出。
- Cloudflare 控制台手动部署、Wrangler 本地部署、GitHub Actions 或 Cloudflare Workers Builds 连接 Git 仓库。

**语言状态：**初始化网页支持中文和英文；Telegram 中提供中英文分主题使用教程（英文教程可在「使用教程」中点击 English guide，或发送 `/help_en`）；项目文档提供中英文。**Telegram 操作面板和部分错误消息目前仍为中文，尚未实现完整中英文界面切换。**

## 快速开始

- 不使用命令行：[中文手动部署与使用教程](部署教程.md)。
- 使用 Wrangler、GitHub Actions 或 Cloudflare Git 连接：[部署方式说明](docs/部署方式.md)。
- English: [README](README.md) and [deployment and usage guide](docs/guide.en.md).

## 运行与约束

- 每次生产部署前，在 `wrangler.jsonc` 配置真实 Worker 名称、D1 数据库名称及 ID；保留 `DB` 绑定名和已有生产 D1。示例 ID 只是占位值。
- `BOT_TOKEN` 必须通过 Cloudflare Secret 配置，**不得提交到仓库或写入配置文件**。部署后访问公开 Worker 网址，输入主 Token 初始化并同步子机器人 Webhook。
- 部署文件中的 Cron 默认每分钟检查。定时发送每次最多处理 10 个到期目标；立即群发每次最多选取 40 个活跃目标。
- Guest Mode 需在 BotFather 和子机器人面板分别开启；不加入的群不会被自动收录为群发目标。访客媒体需要先通过子机器人普通会话缓存，不支持的格式可能失败或退回文字。
- 主机器人只负责控制，不为普通访客触发客服规则。访客回复是关键词匹配，不是 AI。
- 文字规则备份不含媒体、格式、按钮、Token 或绑定。主 `BOT_TOKEN` 和 `SECRET_KEY` 暂无自动迁移；更换或重置前应充分评估数据恢复风险。
- 并发、网络故障和 Telegram 限流仍可能导致延迟、重复或失败；不保证消息恰好一次送达。真实部署及 Guest Mode 能力需在你的账号和目标群实际验证。

## 验证

安装 Node.js 20.19 或更高版本后：

```sh
npm ci
npm run check
npm run deploy:dry-run
```

`check` 包含语法和本地模拟测试；dry-run 不会执行真实部署。它们不能替代真实 Telegram、Cloudflare 和 GitHub 端到端测试。

## 项目结构

```text
worker.js                  Cloudflare Worker 单文件核心
wrangler.jsonc             Wrangler / Workers Builds 配置（需填写 D1）
.github/workflows/deploy.yml GitHub Actions 部署工作流
package.json / package-lock.json  开发依赖和锁文件
tests/                     本地测试
部署教程.md                中文控制台手动部署和使用
README.zh-CN.md, docs/        中英文部署说明
```

## 联系与赞助

- **联系开发者**：[alexkunde2001@outlook.com](mailto:alexkunde2001@outlook.com)
- 如果这个项目对你有帮助，欢迎赞助开发者，支持持续维护与更新：

| 网络 | 收款地址 |
| --- | --- |
| Ethereum | `0xab6a74B217D0F1A35c46dcfa5298cE0edB8676dD` |
| Polygon | `0xab6a74B217D0F1A35c46dcfa5298cE0edB8676dD` |
| Bitcoin | `bc1qhn4m5674pkrapty3m9euycf63vvrc25828wdk0` |
| Solana | `37zrfoYkB6RLjmKHdvgHhZmRQs62NCiTq6gnHdPhCGy6` |
| Tron | `TUgimJHWz7bpVF9J8wha7n6QtQD3TsioY1` |

> 转账前请务必核对网络与地址；不同网络的资产不可互转，误转无法找回。
