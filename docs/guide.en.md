# English deployment and usage guide

[Back to README](../README.en.md) · [中文部署教程](../部署教程.md) · [中文工程部署方式](部署方式.md)

This project runs on one Cloudflare Worker and one D1 database. Choose one deployment route below. The Telegram management interface is currently in Chinese; translations of important buttons are included here and in `/help_en`.

## Before you start

1. In official @BotFather, create a **main management bot** with `/newbot`. Store its token securely.
2. Create a **separate child bot** in BotFather. The main bot manages configuration; only the child bot serves customers.
3. Have a Cloudflare account, and create or identify the D1 database to use. For an upgrade, retain the existing Worker, D1 database, `BOT_TOKEN` and any existing `SECRET_KEY`.
4. Never commit or publicly share bot tokens. `worker.js` automatically creates the schema during initialization.

## Option A — Cloudflare dashboard, no CLI

1. In Cloudflare, create a D1 database under Storage & Databases → D1.
2. Under Workers & Pages create a Worker. Open Edit code, replace the entire sample with `worker.js`, and deploy.
3. Under Worker Settings → Bindings add the D1 database with binding name `DB`.
4. Under Variables and Secrets add `BOT_TOKEN` as a runtime Secret containing the **main** bot token.
5. For scheduled sending, add the Cron trigger `* * * * *`. Save/deploy the changes.
6. Open the Worker's public URL in a browser (not just the editor preview). Select **English**, or add `?lang=en`. Enter the main token and click Initialize. Check that the main webhook is confirmed and child synchronization counts are satisfactory.
7. Open the main bot in Telegram and send `/start`.

## Option B — Wrangler CLI

1. Install Node.js 20.19 or later. At the project root:

   ```sh
   npm ci
   npx wrangler login
   npx wrangler d1 create tg-bot-db
   ```

   If upgrading, reuse the existing D1 database instead of creating a new one.
2. Edit `wrangler.jsonc`: set the target Worker `name`, real `database_name` and `database_id`. The repository's database ID is a placeholder. Keep the binding name `DB`; do not add secrets to this file.
3. Verify and deploy:

   ```sh
   npm run check
   npm run deploy:dry-run
   npm run deploy
   npx wrangler secret put BOT_TOKEN
   ```

   Enter the token at the interactive prompt. Preserve any existing `SECRET_KEY` and other runtime secrets.
4. Open the public Worker URL with `?lang=en`, initialize with the main token, and verify the webhook and child sync. Complete Telegram setup below.

`wrangler dev` uses local simulated resources by default and is not automatically a public Telegram webhook endpoint. Configured D1 and Cron bindings are managed by `wrangler.jsonc`; ensure they match the production deployment before updating it.

## Option C — GitHub Actions

1. Push this project to your own GitHub repository. Edit and commit `wrangler.jsonc` with the actual Worker name and D1 name/ID. Create the D1 database first; reuse it for upgrades.
2. Under repository Settings → Secrets and variables → Actions add `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. The API token must have the necessary account/Worker deployment permissions.
3. `.github/workflows/deploy.yml` runs tests and deploys on pushes to `main` or manual dispatch. Change the branch in the workflow if appropriate.
4. Set `BOT_TOKEN` as a **runtime Secret** in the Worker settings on Cloudflare. Preserve any existing `SECRET_KEY`. GitHub deployment secrets are not runtime bot secrets.
5. Open the public URL, initialize, and test the main and child bots. A successful GitHub deployment alone does not initialize Telegram.

## Option D — Cloudflare Workers Builds + GitHub

1. Push the project to your GitHub repository. Edit and commit `wrangler.jsonc` with the real Worker name and D1 name/ID.
2. Create a Worker connected to Git or connect an existing Worker from its Settings → Builds. Select the repository, production branch and project root.
3. Set build command `npm ci && npm run check && npm run validate:config` and deploy command `npx wrangler deploy`.
4. Set runtime Secret `BOT_TOKEN` in Worker Settings → Variables and Secrets, not only as a build variable. Preserve existing secrets.
5. Open the public Worker URL and initialize. Disable the GitHub Actions deployment if using Workers Builds for the same production Worker. Use separate test databases and bots for previews; do not let preview webhooks take over production bots.

See the official [Workers Builds configuration](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/) and [GitHub Actions guide](https://developers.cloudflare.com/workers/ci-cd/external-cicd/github-actions/).

## Telegram usage

### Add a child bot

In the main bot send `/start`, choose **上传密钥** (Upload token), and privately send the child bot token. Choose **当前 BOT** (Current bots), select the child and confirm it is active and **被动回复** (automatic reply) is enabled. Open the child bot and press Start.

### Create a keyword rule

Choose **话术设置** (Scripts) → **新建话术** (New script), send a name and then the reply text. Choose **设置 / 修改触发词** (Set/edit trigger words) and send one trigger per line. Create additional scripts for additional questions. Under the child bot settings choose **绑定回复话术** (Bind reply script) to select a fallback. Trigger rules are shared across child bots owned by the same management account. Matching is keyword-based, not AI.

### Private chats and member groups

Users must start a child bot before it can send them private messages. For a member group, add the child bot and allow it to post. To receive ordinary group messages, use `/setprivacy` in BotFather, select the child and Disable; remove and re-add the bot afterward. Set the group reply mode in the main panel. Guest Mode is a different feature.

### Guest Mode without joining a group

1. Open the [BotFather Mini App](https://t.me/BotFather?startapp) and enable **Guest Mode** for the child bot.
2. In the main panel select the child bot and enable both automatic replies and **访客模式** (Guest Mode). Configure rules and a fallback.
3. When upgrading an existing deployment, initialize again to synchronize active child webhooks.
4. In an ordinary group the child has not joined, mention `@your_child_bot` and ask a question. The child can answer without joining or group admin rights.

Guest Mode does not grant group history access or enroll the group as a broadcast target. Secret chats and protected-content groups are excluded. One result is sent per guest call. For media, first successfully send the same media through the child in a normal private chat or member group to create its cache. Media format support and delivery depend on Telegram; text fallback may be used. See [Telegram's Guest Mode documentation](https://core.telegram.org/bots/features#guest-bots).

### Scheduled sending and backups

Set the Cron trigger, add the child to target groups or as a channel admin with posting rights, then configure the auto-send script, interval and range in the child settings. Guest-only groups are not scheduled targets. Each scheduled run handles up to 10 due chats; Send Now selects at most 40 active targets. Private users must contact the bot first. Send only to consenting targets and follow Telegram rules.

Text-rule import/export is available under the script list, but it excludes media, formatting, link buttons, tokens and bot bindings. It is not a full backup.

## Security and upgrade notes

The main panel is open to multiple users when `ALLOWED_USER_IDS` is unset. Configure it with comma-separated numeric Telegram user IDs to restrict access. `ADMIN_IDS` grants access to system administration and panel authorization controls. This does not restrict customer access to child bots.

Keep your existing D1 binding and keys during upgrades. There is no automatic migration of child-token encryption when replacing the main `BOT_TOKEN` or `SECRET_KEY`; changing them can make stored child tokens unreadable. Tokens that have leaked should be revoked through BotFather, with a recovery plan for existing configuration.

## Troubleshooting

- **Missing DB or token:** Verify the actual D1 ID/name, `DB` binding and runtime `BOT_TOKEN`; open the public Worker URL, not the editor preview.
- **Bot not responding:** Initialize after deployment; check the child is active, replies are on, a script has content, and the child webhook is not managed by another service. Use **运行诊断** (Diagnostics).
- **Guest call not responding:** Enable Guest Mode in both BotFather and the main panel, sync existing child webhooks, check trigger/fallback content and platform restrictions, and wait if rate limited.
- **Buttons stop spinning but no result:** The early acknowledgment only means the click was received. Wait for the updated panel or progress result; do not repeatedly trigger broadcasts.
- **Tests:** `npm run check` and `npm run deploy:dry-run` are local checks, not proof of a successful real deployment or end-to-end Telegram delivery.
