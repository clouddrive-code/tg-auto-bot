# Telegram Customer Service Bot · Cloudflare Workers

[简体中文](README.zh-CN.md)

[![CI](https://github.com/clouddrive-code/tg-auto-bot/actions/workflows/ci.yml/badge.svg)](https://github.com/clouddrive-code/tg-auto-bot/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[中文](README.zh-CN.md) · [English deployment and usage guide](docs/guide.en.md) · [中文教程](部署教程.md)

A Telegram customer-service and messaging bot built for Cloudflare Workers and D1. The application remains a single `worker.js`, so it can be pasted into the Cloudflare dashboard. The repository also includes Wrangler configuration, a GitHub Actions workflow and local tests.

## Features

- A main management bot and independently created child bots for private chats, member groups and Telegram Guest Mode.
- Keyword rules, fallback replies, configurable matching and priorities, media and link buttons.
- Scheduled sending and limited immediate broadcasts; automatic D1 schema setup and basic retry/diagnostic mechanisms.
- Manual Cloudflare dashboard deployment, Wrangler CLI, GitHub Actions or Cloudflare Workers Builds connected to GitHub.

## Language availability

The initialization webpage is available in Chinese and English (`?lang=en`); the Telegram bot includes Chinese and English help pages (send `/help_en` or select **English guide** under the help menu). Documentation is available in both languages. **The Telegram management interface and some operational messages are still Chinese; a complete English UI language switch is not implemented yet.** The English guide explains the Chinese button labels.

## Get started

Follow the [English deployment and usage guide](docs/guide.en.md), or use the [Chinese beginner guide](部署教程.md). Before deploying through Wrangler or CI, replace the Worker name, D1 database name and placeholder database ID in `wrangler.jsonc`. Set `BOT_TOKEN` as a Cloudflare runtime secret, never in Git. Open the public Worker URL after deployment and initialize the bot.

```sh
npm ci
npm run check
npm run deploy:dry-run
```

Node.js 20.19 or later is required for the development tools. A dry run does not deploy the Worker. Local tests do not prove that Telegram, Cloudflare, Guest Mode or GitHub deployment works in your account.

## Important limitations

- The main bot is the management panel, not a customer-facing responder. The child bot must be created separately in BotFather.
- Guest Mode needs to be enabled in BotFather and the child-bot panel. A guest-only group is not automatically a broadcast target. Guest media requires a child-bot cache and depends on Telegram format support.
- Text-rule exports do not include media, formatting, buttons, tokens or bot bindings. There is no automatic migration when changing the main `BOT_TOKEN` or `SECRET_KEY`.
- Delivery can be delayed, duplicated or fail under network/platform failures. Do not treat the system as exactly-once delivery.

## Contact & Support

- **Contact the developer**: [alexkunde2001@outlook.com](mailto:alexkunde2001@outlook.com)
- If this project helps you, consider sponsoring the developer to support ongoing maintenance:

| Network | Address |
| --- | --- |
| Ethereum | `0xab6a74B217D0F1A35c46dcfa5298cE0edB8676dD` |
| Polygon | `0xab6a74B217D0F1A35c46dcfa5298cE0edB8676dD` |
| Bitcoin | `bc1qhn4m5674pkrapty3m9euycf63vvrc25828wdk0` |
| Solana | `37zrfoYkB6RLjmKHdvgHhZmRQs62NCiTq6gnHdPhCGy6` |
| Tron | `TUgimJHWz7bpVF9J8wha7n6QtQD3TsioY1` |

> Always double-check the network and address before sending; assets sent on the wrong network cannot be recovered.
