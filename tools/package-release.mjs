// Builds release artifacts:
// - dist/tg-auto-bot-worker.js   single-file Worker (paste into Cloudflare dashboard)
// - dist/tg-auto-bot-pages.zip   Cloudflare Pages Direct Upload package (_worker.js + index.html)
// NOTE: Pages has no Cron triggers, so scheduled sending does not run on Pages;
// webhook/customer-service features work with a D1 binding named DB.
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';

await mkdir('dist/pages', { recursive: true });
await copyFile('worker.js', 'dist/tg-auto-bot-worker.js');
await copyFile('worker.js', 'dist/pages/_worker.js');
await writeFile('dist/pages/index.html', `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>tg-auto-bot</title></head>
<body><h1>tg-auto-bot</h1><p>Telegram customer-service bot is running on Cloudflare Pages.
Bind a D1 database as DB and set the BOT_TOKEN secret in Pages settings, then open this site to initialize.</p></body></html>
`);
await writeFile('dist/pages/README-PAGES.txt', `Cloudflare Pages 版说明 / Pages edition notes
- 上传本 ZIP 到 Cloudflare Pages（Direct Upload），根目录包含 _worker.js 与 index.html。
- 必须在 Pages 设置中绑定 D1 数据库（变量名 DB），并添加 Secret：BOT_TOKEN。
- 重要限制：Cloudflare Pages 不支持 Cron 定时触发器，因此「定时自动发送」在 Pages 版不会运行；
  关键词客服、私聊、群组回复、立即群发等 Webhook 功能可正常使用。
  需要定时发送请使用 Workers 单文件版（tg-auto-bot-worker.js）并添加 Cron 触发器 * * * * *。
`);
execFileSync('zip', ['-r', '../tg-auto-bot-pages.zip', '.'], { cwd: 'dist/pages', stdio: 'inherit' });
console.log('Release artifacts written to dist/');
