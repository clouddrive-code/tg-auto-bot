# Security

- Keep `BOT_TOKEN` (and `SECRET_KEY`, if set) in Cloudflare Secrets or local
  `.dev.vars`; never commit real values. `.dev.vars.example` lists names only.
- Set `ALLOWED_USER_IDS` to your own Telegram ID(s): when it is empty, anyone
  can use the main control panel.
- If a bot token leaks, revoke it via @BotFather (`/revoke`), update the
  Cloudflare Secret and reinitialize the webhooks.
- Report security issues privately to the repository owner instead of opening
  a public issue with exploit details.
