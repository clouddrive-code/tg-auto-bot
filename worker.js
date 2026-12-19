/**
 * ============================================================================
 * Telegram 高自定义自动回复 & 定时自动发消息机器人（单 Worker 控制台部署版）
 * ============================================================================
 *
 * 【功能说明】
 * - 1:1 复刻 @gtqnbbot 交互体验与原生彩色按钮（已彻底移除底部的两个推广按钮）
 * - 支持自定义文字（完整保留粗体/斜体/超链接/剧透等格式）、图片/视频/GIF/音频/语音/文件（最大 10MB）
 * - 支持自定义多列跳转链接按钮（每行 1~4 个，支持直接填 @用户名 自动转链接）
 * - 支持添加多个访客子机器人，分别设置「被动自动回复话术」与「定时自动发送话术」
 * - 支持群组、频道、私聊定时自动轮播发送，以及一键立即群发
 *
 * 【Cloudflare 控制台仅需配置的 3 项】
 * 1. D1 数据库绑定 ：变量名称填 DB
 * 2. 变量和机密    ：添加变量名 BOT_TOKEN ，值填从 @BotFather 获取的主机器人 Token
 * 3. Cron 触发器   ：添加 * * * * * （每分钟检查一次定时发送任务）
 *
 * （可选高级变量，新手无需填写）
 * - ALLOWED_USER_IDS : 允许使用主控制面板的 Telegram 数字 ID（多个用逗号分隔；留空则所有人可用）
 * - ADMIN_IDS        : 管理员 Telegram 数字 ID（可在主页查看全局统计）
 * - SECRET_KEY       : 自定义主加密盐值（留空则自动基于 BOT_TOKEN 安全派生）
 * ============================================================================
 */

let schemaInitialized = false;

// ============================================================================
// 1. 数据库表结构自动初始化（无需手动执行任何 SQL）
// ============================================================================

const SCHEMA_SQL_LIST = [
  `CREATE TABLE IF NOT EXISTS users (
    user_id INTEGER PRIMARY KEY,
    username TEXT,
    first_name TEXT,
    status TEXT NOT NULL DEFAULT 'normal',
    state TEXT,
    state_data TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS scripts (
    id TEXT PRIMARY KEY,
    owner_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    is_default INTEGER NOT NULL DEFAULT 0,
    content TEXT,
    entities TEXT,
    media_type TEXT,
    media_file_id TEXT,
    media_file_name TEXT,
    media_mime_type TEXT,
    link_buttons TEXT NOT NULL DEFAULT '[]',
    columns INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_scripts_owner ON scripts(owner_id, is_default DESC, created_at ASC)`,
  `CREATE TABLE IF NOT EXISTS script_keywords (
    script_id TEXT PRIMARY KEY,
    keywords TEXT NOT NULL DEFAULT '[]'
  )`,
  `CREATE TABLE IF NOT EXISTS rule_options (
    script_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 1,
    mode TEXT NOT NULL DEFAULT 'contains', priority INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS bot_options (
    bot_id TEXT PRIMARY KEY, guest_enabled INTEGER NOT NULL DEFAULT 1
  )`,
  `CREATE TABLE IF NOT EXISTS update_receipts (
    bot_key TEXT NOT NULL, update_id INTEGER NOT NULL, state TEXT NOT NULL,
    lease_until INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    PRIMARY KEY(bot_key, update_id)
  )`,
  `CREATE TABLE IF NOT EXISTS schedule_leases (
    bot_id TEXT NOT NULL, chat_id INTEGER NOT NULL, lease_until INTEGER NOT NULL DEFAULT 0,
    retry_at INTEGER NOT NULL DEFAULT 0, failures INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(bot_id, chat_id)
  )`,
  `CREATE TABLE IF NOT EXISTS guest_rate (
    bot_id TEXT NOT NULL, scope TEXT NOT NULL, window INTEGER NOT NULL, count INTEGER NOT NULL,
    PRIMARY KEY(bot_id,scope)
  )`,
  `CREATE TABLE IF NOT EXISTS panel_access (
    user_id INTEGER PRIMARY KEY, added_by INTEGER NOT NULL, created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS rule_revision (owner_id INTEGER PRIMARY KEY, revision INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS reply_errors (id TEXT PRIMARY KEY, bot_id TEXT NOT NULL, kind TEXT NOT NULL, error TEXT NOT NULL, created_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_reply_errors_bot_time ON reply_errors(bot_id,created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS bots (
    id TEXT PRIMARY KEY,
    owner_id INTEGER NOT NULL,
    telegram_bot_id INTEGER NOT NULL UNIQUE,
    username TEXT NOT NULL,
    first_name TEXT,
    token_encrypted TEXT NOT NULL,
    reply_enabled INTEGER NOT NULL DEFAULT 1,
    script_id TEXT,
    group_mode TEXT NOT NULL DEFAULT 'welcome',
    auto_enabled INTEGER NOT NULL DEFAULT 0,
    auto_script_id TEXT,
    auto_interval INTEGER NOT NULL DEFAULT 3600,
    auto_target TEXT NOT NULL DEFAULT 'all',
    last_auto_at INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_bots_owner ON bots(owner_id, created_at ASC)`,
  `CREATE INDEX IF NOT EXISTS idx_bots_schedule ON bots(active, auto_enabled)`,
  `CREATE TABLE IF NOT EXISTS chats (
    bot_id TEXT NOT NULL,
    chat_id INTEGER NOT NULL,
    chat_type TEXT NOT NULL,
    title TEXT,
    username TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    last_reply_at INTEGER NOT NULL DEFAULT 0,
    last_sent_at INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY(bot_id, chat_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_chats_due ON chats(bot_id, active, last_sent_at ASC)`,
  `CREATE TABLE IF NOT EXISTS media_cache (
    bot_id TEXT NOT NULL,
    source_file_id TEXT NOT NULL,
    cached_file_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY(bot_id, source_file_id)
  )`,
  `CREATE TABLE IF NOT EXISTS broadcast_logs (
    id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL,
    chat_id INTEGER NOT NULL,
    ok INTEGER NOT NULL,
    error TEXT,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_broadcast_logs_time ON broadcast_logs(created_at)`,
  ...["INSERT","UPDATE","DELETE"].map(op => `CREATE TRIGGER IF NOT EXISTS rev_scripts_${op.toLowerCase()} AFTER ${op} ON scripts BEGIN
    INSERT INTO rule_revision(owner_id,revision) VALUES(${op === "DELETE" ? "OLD" : "NEW"}.owner_id,1)
    ON CONFLICT(owner_id) DO UPDATE SET revision=revision+1; END`),
  ...["script_keywords","rule_options"].flatMap(table => ["INSERT","UPDATE","DELETE"].map(op => `CREATE TRIGGER IF NOT EXISTS rev_${table}_${op.toLowerCase()} AFTER ${op} ON ${table} BEGIN
    INSERT INTO rule_revision(owner_id,revision)
      SELECT owner_id,1 FROM scripts WHERE id=${op === "DELETE" ? "OLD" : "NEW"}.script_id
      ON CONFLICT(owner_id) DO UPDATE SET revision=revision+1; END`))
];

async function ensureSchema(env, force = false) {
  if (schemaInitialized && !force) return;
  await env.DB.batch(SCHEMA_SQL_LIST.map((sql) => env.DB.prepare(sql)));
  schemaInitialized = true;
}

// ============================================================================
// 2. 环境变量读取与加密安全模块（HMAC-SHA256 + AES-256-GCM）
// ============================================================================

function getMainToken(env) {
  return String(env.BOT_TOKEN || env.MAIN_BOT_TOKEN || "").trim();
}

function getMasterSeed(env) {
  const custom = String(env.SECRET_KEY || env.TOKEN_ENCRYPTION_KEY || "").trim();
  const token = getMainToken(env);
  return custom ? `${custom}::${token}` : token;
}

async function hmacBytes(seed, label) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(seed),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(label));
  return new Uint8Array(sig);
}

async function getWebhookSecret(env) {
  const explicit = String(env.WEBHOOK_SECRET || "").trim();
  if (explicit) return explicit;
  const bytes = await hmacBytes(getMasterSeed(env), "tg-auto-bot-webhook-secret-v1");
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function deriveAesKey(env) {
  const rawKey = await hmacBytes(getMasterSeed(env), "tg-auto-bot-aes-256-gcm-v1");
  return crypto.subtle.importKey("raw", rawKey, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

async function encryptToken(plainToken, env) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveAesKey(env);
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    new TextEncoder().encode(plainToken)
  );
  const joined = new Uint8Array(iv.length + encrypted.byteLength);
  joined.set(iv);
  joined.set(new Uint8Array(encrypted), iv.length);
  let binary = "";
  for (let i = 0; i < joined.length; i++) binary += String.fromCharCode(joined[i]);
  return btoa(binary);
}

async function decryptToken(cipherText, env) {
  const binary = atob(cipherText);
  const joined = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) joined[i] = binary.charCodeAt(i);
  const iv = joined.slice(0, 12);
  const data = joined.slice(12);
  const key = await deriveAesKey(env);
  const decrypted = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, data);
  return new TextDecoder().decode(decrypted);
}

function constantTimeEqual(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

// ============================================================================
// 3. Telegram API 客户端与跨机器人多媒体自动中转缓存
// ============================================================================

class TelegramError extends Error {
  constructor(status, description, parameters) {
    super(description);
    this.status = status;
    this.description = description;
    this.parameters = parameters;
  }
}

async function tgApi(token, method, body = {}) {
  const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body)
  });
  const result = await response.json();
  if (!result.ok) {
    throw new TelegramError(
      response.status,
      result.description || "Telegram API 调用失败",
      result.parameters
    );
  }
  return result.result;
}

async function tgApiForm(token, method, formData) {
  const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    body: formData
  });
  const result = await response.json();
  if (!result.ok) {
    throw new TelegramError(
      response.status,
      result.description || "Telegram API 上传失败",
      result.parameters
    );
  }
  return result.result;
}

function buttons(rows) {
  return { inline_keyboard: rows };
}

function parseLinkButtons(script) {
  try {
    const parsed = JSON.parse(script.link_buttons || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function layoutLinks(script) {
  const links = parseLinkButtons(script);
  const cols = Math.max(1, Math.min(4, Number(script.columns) || 1));
  const rows = [];
  for (let i = 0; i < links.length; i += cols) {
    rows.push(links.slice(i, i + cols).map((b) => ({ text: b.text, url: b.url })));
  }
  return rows;
}

function normalizeButtonUrl(raw) {
  const value = String(raw || "").trim();
  if (!value) return null;
  if (/^@[A-Za-z0-9_]{3,64}$/.test(value)) {
    return `https://t.me/${value.slice(1)}`;
  }
  if (/^(t\.me|telegram\.me)\/.+/i.test(value)) {
    return `https://${value}`;
  }
  try {
    const url = new URL(value);
    if (["http:", "https:", "tg:"].includes(url.protocol)) {
      return url.toString();
    }
    return null;
  } catch {
    return null;
  }
}

const SEND_METHOD_MAP = {
  photo: { method: "sendPhoto", field: "photo", defaultName: "image.jpg", defaultMime: "image/jpeg" },
  video: { method: "sendVideo", field: "video", defaultName: "video.mp4", defaultMime: "video/mp4" },
  audio: { method: "sendAudio", field: "audio", defaultName: "audio.mp3", defaultMime: "audio/mpeg" },
  voice: { method: "sendVoice", field: "voice", defaultName: "voice.ogg", defaultMime: "audio/ogg" },
  animation: { method: "sendAnimation", field: "animation", defaultName: "anim.mp4", defaultMime: "video/mp4" },
  document: { method: "sendDocument", field: "document", defaultName: "file.bin", defaultMime: "application/octet-stream" }
};

function extractSentFileId(msg, preferredType) {
  if (preferredType === "photo" && msg.photo?.length) {
    return msg.photo[msg.photo.length - 1].file_id;
  }
  if (msg[preferredType]?.file_id) return msg[preferredType].file_id;
  if (msg.photo?.length) return msg.photo[msg.photo.length - 1].file_id;
  return (
    msg.document?.file_id ||
    msg.video?.file_id ||
    msg.animation?.file_id ||
    msg.audio?.file_id ||
    msg.voice?.file_id ||
    null
  );
}

async function sendMediaByFileId(token, chatId, mediaType, fileId, caption, entities, markup) {
  const spec = SEND_METHOD_MAP[mediaType] || SEND_METHOD_MAP.document;
  return tgApi(token, spec.method, {
    chat_id: chatId,
    [spec.field]: fileId,
    caption: caption || undefined,
    caption_entities: caption && entities?.length ? entities : undefined,
    reply_markup: markup
  });
}

async function transferAndSendMedia(env, childToken, botId, chatId, script, caption, entities, markup) {
  const mainToken = getMainToken(env);
  const mediaType = script.media_type || "document";
  const sourceFileId = script.media_file_id;
  const spec = SEND_METHOD_MAP[mediaType] || SEND_METHOD_MAP.document;

  const fileInfo = await tgApi(mainToken, "getFile", { file_id: sourceFileId });
  if (!fileInfo.file_path) {
    throw new Error("无法从主机器人读取媒体文件（请确保文件不超过 10MB）");
  }
  const fileResp = await fetch(`https://api.telegram.org/file/bot${mainToken}/${fileInfo.file_path}`);
  if (!fileResp.ok) {
    throw new Error(`下载主机器人媒体失败（HTTP ${fileResp.status}）`);
  }
  const buffer = await fileResp.arrayBuffer();
  const extName = fileInfo.file_path.split("/").pop() || spec.defaultName;
  const fileName = script.media_file_name || extName;
  const mimeType = script.media_mime_type || spec.defaultMime;

  const form = new FormData();
  form.append("chat_id", String(chatId));
  form.append(spec.field, new File([buffer], fileName, { type: mimeType }));
  if (caption) {
    form.append("caption", caption);
    if (entities?.length) {
      form.append("caption_entities", JSON.stringify(entities));
    }
  }
  if (markup) {
    form.append("reply_markup", JSON.stringify(markup));
  }

  const sentMsg = await tgApiForm(childToken, spec.method, form);
  const newFileId = extractSentFileId(sentMsg, mediaType);
  if (newFileId) {
    const ts = nowSec();
    await env.DB.prepare(
      `INSERT INTO media_cache(bot_id, source_file_id, cached_file_id, created_at)
       VALUES(?, ?, ?, ?)
       ON CONFLICT(bot_id, source_file_id) DO UPDATE SET
         cached_file_id = excluded.cached_file_id,
         created_at = excluded.created_at`
    )
      .bind(botId, sourceFileId, newFileId, ts)
      .run();
  }
}

async function sendScript({ env, token, botId, chatId, script, extraRows = [] }) {
  const mainToken = getMainToken(env);
  const keyboard = [...layoutLinks(script), ...extraRows];
  const markup = keyboard.length ? { inline_keyboard: keyboard } : undefined;
  let entities;
  try {
    entities = script.entities ? JSON.parse(script.entities) : undefined;
  } catch {
    entities = undefined;
  }

  if (!script.media_type || !script.media_file_id) {
    await tgApi(token, "sendMessage", {
      chat_id: chatId,
      text: script.content || "这条话术还没有设置内容。",
      entities: script.content && entities?.length ? entities : undefined,
      reply_markup: markup,
      link_preview_options: { is_disabled: false }
    });
    return;
  }

  // Telegram 媒体配文上限为 1024 字符；若超长则先发媒体再发完整富文本+按钮
  const isLongCaption = Boolean(script.content && script.content.length > 1024);
  const caption = isLongCaption ? undefined : script.content || undefined;
  const mediaMarkup = isLongCaption ? undefined : markup;

  if (!botId || token === mainToken) {
    await sendMediaByFileId(token, chatId, script.media_type, script.media_file_id, caption, entities, mediaMarkup);
  } else {
    const cached = await env.DB.prepare(
      "SELECT cached_file_id FROM media_cache WHERE bot_id = ? AND source_file_id = ?"
    )
      .bind(botId, script.media_file_id)
      .first();

    if (cached?.cached_file_id) {
      try {
        await sendMediaByFileId(token, chatId, script.media_type, cached.cached_file_id, caption, entities, mediaMarkup);
      } catch (err) {
        if (err instanceof TelegramError && /wrong file identifier|file reference/i.test(err.description)) {
          await env.DB.prepare("DELETE FROM media_cache WHERE bot_id = ? AND source_file_id = ?")
            .bind(botId, script.media_file_id)
            .run();
          await transferAndSendMedia(env, token, botId, chatId, script, caption, entities, mediaMarkup);
        } else {
          throw err;
        }
      }
    } else {
      await transferAndSendMedia(env, token, botId, chatId, script, caption, entities, mediaMarkup);
    }
  }

  if (isLongCaption && script.content) {
    await tgApi(token, "sendMessage", {
      chat_id: chatId,
      text: script.content,
      entities: entities?.length ? entities : undefined,
      reply_markup: markup,
      link_preview_options: { is_disabled: false }
    });
  }
}

async function answerCallback(token, id, text, alert = false) {
  try {
    await tgApi(token, "answerCallbackQuery", {
      callback_query_id: id,
      text: text ? String(text).slice(0, 195) : undefined,
      show_alert: alert
    });
  } catch {
    // 忽略过期的按钮回调
  }
}

async function editText(token, chatId, messageId, text, markup) {
  try {
    await tgApi(token, "editMessageText", {
      chat_id: chatId,
      message_id: messageId,
      text,
      reply_markup: markup
    });
  } catch (err) {
    if (err instanceof TelegramError) {
      if (err.description.includes("message is not modified")) return;
      if (err.description.includes("there is no text in the message to edit")) {
        await sendText(token, chatId, text, markup);
        return;
      }
    }
    throw err;
  }
}

async function sendText(token, chatId, text, markup) {
  await tgApi(token, "sendMessage", { chat_id: chatId, text, reply_markup: markup });
}

function errorText(err) {
  if (err instanceof TelegramError) return err.description;
  return err instanceof Error ? err.message : String(err);
}

// ============================================================================
// 4. 数据存储辅助层
// ============================================================================

const nowSec = () => Math.floor(Date.now() / 1000);
const newUuid = () => crypto.randomUUID();
const shortId = () => crypto.randomUUID().replace(/-/g, "").slice(0, 16);

function parseIdSet(csv) {
  const out = new Set();
  if (!csv) return out;
  for (const part of String(csv).split(/[\s,]+/)) {
    const n = Number(part.trim());
    if (Number.isInteger(n) && n > 0) out.add(n);
  }
  return out;
}

function isAdmin(env, userId) {
  return parseIdSet(env.ADMIN_IDS).has(userId);
}

async function isUserAllowed(env, userId) {
  if (isAdmin(env, userId)) return true;
  const configured = String(env.ALLOWED_USER_IDS || "").trim();
  if (!configured) return true;
  const allowSet = parseIdSet(configured);
  if (allowSet.has(userId)) return true;
  const row = await env.DB.prepare("SELECT user_id FROM panel_access WHERE user_id=?").bind(userId).first();
  return Boolean(row);
}

async function ensureDefaultScript(env, ownerId) {
  const existing = await env.DB.prepare(
    "SELECT * FROM scripts WHERE owner_id = ? ORDER BY is_default DESC, created_at ASC LIMIT 1"
  )
    .bind(ownerId)
    .first();
  if (existing) return existing;

  const id = shortId();
  const ts = nowSec();
  await env.DB.prepare(
    `INSERT INTO scripts(id, owner_id, name, is_default, created_at, updated_at)
     VALUES(?, ?, '默认话术', 1, ?, ?)`
  )
    .bind(id, ownerId, ts, ts)
    .run();

  return env.DB.prepare("SELECT * FROM scripts WHERE id = ?").bind(id).first();
}

async function upsertUser(env, user) {
  const ts = nowSec();
  await env.DB.prepare(
    `INSERT INTO users(user_id, username, first_name, status, created_at, updated_at)
     VALUES(?, ?, ?, 'normal', ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       username = excluded.username,
       first_name = excluded.first_name,
       updated_at = excluded.updated_at`
  )
    .bind(user.id, user.username || null, user.first_name || null, ts, ts)
    .run();

  await ensureDefaultScript(env, user.id);
  return env.DB.prepare("SELECT * FROM users WHERE user_id = ?").bind(user.id).first();
}

async function getUser(env, userId) {
  return env.DB.prepare("SELECT * FROM users WHERE user_id = ?").bind(userId).first();
}

async function setState(env, userId, state, data = null) {
  await env.DB.prepare("UPDATE users SET state = ?, state_data = ?, updated_at = ? WHERE user_id = ?")
    .bind(state, data === null ? null : JSON.stringify(data), nowSec(), userId)
    .run();
}

function readStateData(userRow) {
  try {
    return JSON.parse(userRow?.state_data || "{}");
  } catch {
    return {};
  }
}

async function getScript(env, ownerId, id) {
  return env.DB.prepare("SELECT * FROM scripts WHERE id = ? AND owner_id = ?").bind(id, ownerId).first();
}

async function getBot(env, ownerId, id) {
  return env.DB.prepare("SELECT * FROM bots WHERE id = ? AND owner_id = ?").bind(id, ownerId).first();
}

async function resolveReplyScript(env, bot) {
  if (bot.script_id) {
    const selected = await getScript(env, bot.owner_id, bot.script_id);
    if (selected) return selected;
  }
  return ensureDefaultScript(env, bot.owner_id);
}

async function resolveAutoScript(env, bot) {
  if (bot.auto_script_id) {
    const selected = await getScript(env, bot.owner_id, bot.auto_script_id);
    if (selected) return selected;
  }
  return resolveReplyScript(env, bot);
}

async function touchScript(env, id, fields) {
  const entries = Object.entries(fields);
  if (!entries.length) return;
  const sql = entries.map(([name]) => `${name} = ?`).join(", ");
  await env.DB.prepare(`UPDATE scripts SET ${sql}, updated_at = ? WHERE id = ?`)
    .bind(...entries.map(([, v]) => v), nowSec(), id)
    .run();
}

async function upsertChat(env, botId, chat, active = 1) {
  const ts = nowSec();
  const title = chat.title || chat.first_name || chat.username || String(chat.id);
  await env.DB.prepare(
    `INSERT INTO chats(bot_id, chat_id, chat_type, title, username, active, created_at, updated_at)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(bot_id, chat_id) DO UPDATE SET
       chat_type = excluded.chat_type,
       title = COALESCE(excluded.title, chats.title),
       username = COALESCE(excluded.username, chats.username),
       active = excluded.active,
       updated_at = excluded.updated_at`
  )
    .bind(botId, chat.id, chat.type, title, chat.username || null, active, ts, ts)
    .run();
}

// ============================================================================
// 5. 网页端可视化实时状态检测与一键激活向导（直接访问 Worker 链接即可使用）
// ============================================================================

async function inspectLiveStatus(env, origin) {
  const hasDb = Boolean(env.DB);
  const mainToken = getMainToken(env);
  const hasToken = /^\d{6,14}:[A-Za-z0-9_-]{20,}$/.test(mainToken);
  const status = {
    hasDb,
    hasToken,
    dbTablesReady: false,
    tableCount: 0,
    botUsername: null,
    botFirstName: null,
    webhookUrl: null,
    webhookMatched: false,
    pendingCount: 0,
    lastErrorMessage: null,
    inspectError: null
  };

  if (hasDb) {
    try {
      const rows = await env.DB.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('users','scripts','bots','chats','media_cache','broadcast_logs','script_keywords','rule_options','bot_options','update_receipts','schedule_leases','guest_rate','panel_access','rule_revision','reply_errors')"
      ).all();
      status.tableCount = rows.results?.length || 0;
      status.dbTablesReady = status.tableCount >= 15;
    } catch (err) {
      status.inspectError = errorText(err);
    }
  }

  if (hasToken) {
    try {
      const [me, wh] = await Promise.all([
        tgApi(mainToken, "getMe"),
        tgApi(mainToken, "getWebhookInfo")
      ]);
      status.botUsername = me.username || String(me.id);
      status.botFirstName = me.first_name || me.username || "Bot";
      status.webhookUrl = wh.url || "";
      status.webhookMatched = wh.url === `${origin}/webhook/main`;
      status.pendingCount = Number(wh.pending_update_count || 0);
      status.lastErrorMessage = wh.last_error_message || null;
    } catch (err) {
      status.inspectError = errorText(err);
    }
  }

  return status;
}

async function renderSetupPage(env, requestUrl) {
  const origin = String(env.BASE_URL || new URL(requestUrl).origin).replace(/\/$/, "");
  const live = await inspectLiveStatus(env, origin);
  const allReady = live.hasDb && live.hasToken;
  const isRunning = allReady && live.dbTablesReady && live.webhookMatched;
  const isPreviewSandbox = /\.cloudflareworkers\.com$/i.test(new URL(requestUrl).hostname);

  const liveBannerHtml = isRunning
    ? `<div id="liveBanner" class="banner banner-ok">
        <div class="banner-title">🟢 当前状态：已成功启动并正常运行！</div>
        <div class="banner-body">
          • 主控制机器人：<b>@${live.botUsername}</b>（${live.botFirstName}）<br/>
          • D1 数据库表：<b>✅ 已就绪（${live.tableCount}/15 张核心表已创建）</b><br/>
          • Telegram 回调：<b>✅ 已绑定至当前域名</b>（待处理队列 ${live.pendingCount} 条）
          ${live.lastErrorMessage ? `<br/>• 最近一次回调提示：${live.lastErrorMessage}` : ""}
        </div>
        <a class="open-tg" href="https://t.me/${live.botUsername}" target="_blank" rel="noopener">👉 直接打开 Telegram 进入 @${live.botUsername} 发送 /start</a>
      </div>`
    : `<div id="liveBanner" class="banner ${allReady ? "banner-warn" : "banner-err"}">
        <div class="banner-title">${allReady ? "🟡 当前状态：配置已就绪，等待一键初始化启动" : "🔴 当前状态：尚未完成 Cloudflare 基础绑定"}</div>
        <div class="banner-body">
          ${live.botUsername ? `• 已识别到机器人：<b>@${live.botUsername}</b><br/>` : ""}
          • D1 数据库表：<b>${live.dbTablesReady ? `✅ 已建表 (${live.tableCount}/15)` : "⏳ 尚未初始化建表"}</b><br/>
          • Webhook 绑定：<b>${live.webhookMatched ? "✅ 已绑定当前域名" : (live.webhookUrl ? `⚠️ 当前绑在其他地址 (${live.webhookUrl})` : "⏳ 尚未绑定")}</b>
          ${live.inspectError ? `<br/>• 检测提示：${live.inspectError}` : ""}
        </div>
      </div>`;

  const previewWarnHtml = isPreviewSandbox
    ? `<div class="banner banner-err" style="margin-bottom:16px;">
        <div class="banner-title">⚠️ 请勿在代码编辑器右侧预览窗操作！</div>
        <div class="banner-body">你当前处于 Cloudflare 编辑器的临时预览窗口。请先点击右上角 <b>部署 (Deploy)</b>，然后用浏览器新标签页打开你的正式 <b>*.workers.dev</b> 网址再点击启动按钮。</div>
      </div>`
    : "";

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>TG 机器人控制台 · 状态检测与一键启动</title>
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; }
    body {
      margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
      font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
      background: #0d1017; color: #e6edf3; padding: 20px;
    }
    .card {
      width: 100%; max-width: 600px; background: #161b26; border: 1px solid #283145;
      border-radius: 16px; padding: 26px; box-shadow: 0 20px 60px rgba(0,0,0,.5);
    }
    h1 { margin: 0 0 6px; font-size: 20px; }
    .sub { margin: 0 0 16px; color: #94a3b8; font-size: 13.5px; line-height: 1.6; }
    .url-box {
      background: #0d111a; border: 1px solid #232c3f; border-radius: 10px;
      padding: 9px 13px; font-family: ui-monospace, Menlo, monospace;
      font-size: 12.5px; color: #a78bfa; word-break: break-all; margin-bottom: 16px;
    }
    .banner {
      border-radius: 12px; padding: 14px 16px; margin-bottom: 16px; line-height: 1.65; font-size: 13.5px;
    }
    .banner-title { font-weight: 700; font-size: 15px; margin-bottom: 6px; }
    .banner-ok { background: rgba(34,197,94,.13); border: 1px solid rgba(34,197,94,.4); color: #dcfce7; }
    .banner-warn { background: rgba(234,179,8,.12); border: 1px solid rgba(234,179,8,.4); color: #fef9c3; }
    .banner-err { background: rgba(239,68,68,.13); border: 1px solid rgba(239,68,68,.4); color: #fee2e2; }
    .step {
      background: #111622; border: 1px solid #222b3d; border-radius: 12px;
      padding: 12px 15px; margin-bottom: 10px;
    }
    .step-head { display: flex; justify-content: space-between; align-items: center; font-weight: 600; font-size: 14px; }
    .step-tip { margin-top: 8px; font-size: 13px; color: #94a3b8; line-height: 1.6; }
    .badge { padding: 3px 10px; border-radius: 999px; font-size: 12px; font-weight: 600; }
    .ok { background: rgba(34,197,94,.16); color: #4ade80; }
    .err { background: rgba(239,68,68,.16); color: #f87171; }
    label { display: block; font-size: 13px; color: #cbd5e1; margin: 16px 0 8px; }
    input {
      width: 100%; padding: 12px 14px; border-radius: 10px; border: 1px solid #2e3a52;
      background: #0d111a; color: #fff; font-size: 14px; margin-bottom: 12px;
    }
    button {
      width: 100%; padding: 13px 16px; border-radius: 10px; border: 0; cursor: pointer;
      background: linear-gradient(135deg, #22c55e, #16a34a); color: #fff;
      font-weight: 700; font-size: 15px; transition: all .2s;
    }
    button.loading { background: linear-gradient(135deg, #3b82f6, #2563eb); cursor: wait; }
    button.done { background: linear-gradient(135deg, #059669, #047857); }
    button:disabled { opacity: .65; cursor: not-allowed; }
    .result-box {
      margin-top: 16px; padding: 15px 16px; border-radius: 12px; font-size: 14px;
      line-height: 1.75; word-break: break-word;
    }
    .result-loading { background: rgba(59,130,246,.13); border: 1px solid rgba(59,130,246,.4); color: #dbeafe; }
    .result-ok { background: rgba(34,197,94,.14); border: 1px solid rgba(34,197,94,.45); color: #dcfce7; }
    .result-err { background: rgba(239,68,68,.14); border: 1px solid rgba(239,68,68,.45); color: #fee2e2; }
    .open-tg {
      display: inline-block; margin-top: 10px; padding: 10px 18px; border-radius: 9px;
      background: #7c3aed; color: #fff; text-decoration: none; font-weight: 600; font-size: 14px;
    }
    .open-tg:hover { background: #6d28d9; }
  </style>
</head>
<body>
  <div class="card">
    <div style="text-align:right;margin-bottom:10px"><a href="?lang=en" style="color:#a78bfa">English</a></div>
    <h1>🤖 Telegram 自动发消息机器人 · 控制台</h1>
    <p class="sub">本页面每次打开都会自动向 Telegram 官方服务器查询真实连接状态。</p>
    <div class="url-box">当前服务地址：${origin}</div>

    ${previewWarnHtml}
    ${liveBannerHtml}

    <div class="step">
      <div class="step-head">
        <span>1. D1 数据库绑定（变量名 DB）</span>
        <span class="badge ${live.hasDb ? "ok" : "err"}">${live.hasDb ? "✅ 已就绪" : "❌ 未绑定"}</span>
      </div>
      ${live.hasDb ? "" : `<div class="step-tip">请回到 Cloudflare Worker 页面 → 顶部 <b>设置 (Settings)</b> → <b>绑定 (Bindings)</b> → <b>添加</b> → <b>D1 数据库</b> → 变量名称填 <b>DB</b>，选择你创建的数据库并保存，然后刷新本页。</div>`}
    </div>

    <div class="step">
      <div class="step-head">
        <span>2. 主机器人密钥（变量名 BOT_TOKEN）</span>
        <span class="badge ${live.hasToken ? "ok" : "err"}">${live.hasToken ? "✅ 已就绪" : "❌ 未配置或格式有误"}</span>
      </div>
      ${live.hasToken ? "" : `<div class="step-tip">请回到 Cloudflare Worker 页面 → 顶部 <b>设置 (Settings)</b> → <b>变量和机密 (Variables and Secrets)</b> → <b>添加</b> → 名称填 <b>BOT_TOKEN</b>，粘贴从 @BotFather 获取的完整 Token 并保存，然后刷新本页。</div>`}
    </div>

    <div>
      <label for="tokenInput">${isRunning ? "如需重新初始化或同步子机器人，请在下方输入 BOT_TOKEN：" : "安全验证：请粘贴你配置的 BOT_TOKEN 以确认启动："}</label>
      <input id="tokenInput" type="password" placeholder="在此粘贴你的主机器人 BOT_TOKEN（如 123456789:AAH...）" ${allReady ? "" : "disabled"} />
      <button id="submitBtn" type="button" ${allReady ? "" : "disabled"}>
        ${!allReady ? "请先完成上方 Cloudflare 绑定后刷新页面" : (isRunning ? "✅ 机器人已启动（点此可重新初始化 / 同步）" : "🚀 一键初始化数据库 & 启动机器人")}
      </button>
    </div>

    <div id="res" style="display:none;"></div>
  </div>

  <script>
    (function() {
      const input = document.getElementById('tokenInput');
      const btn = document.getElementById('submitBtn');
      const resBox = document.getElementById('res');
      const liveBanner = document.getElementById('liveBanner');

      function showBox(type, htmlContent) {
        resBox.className = 'result-box ' + type;
        resBox.style.display = 'block';
        resBox.innerHTML = htmlContent;
        try { resBox.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } catch (_) {}
      }

      async function runSetup() {
        const val = (input.value || '').trim();
        if (!val) {
          showBox('result-err', '⚠️ <b>请先在上方输入框粘贴你的 BOT_TOKEN</b>，然后再点击启动按钮！');
          input.focus();
          return;
        }

        btn.disabled = true;
        btn.className = 'loading';
        btn.textContent = '⏳ 正在初始化数据库并连接 Telegram 服务器...';
        showBox(
          'result-loading',
          '⏳ <b>正在执行初始化，请稍候（约 1~3 秒）...</b><br/>' +
          '1. 正在创建并检查 D1 数据库 15 张核心表...<br/>' +
          '2. 正在向 Telegram 官方服务器注册 Webhook 回调与菜单指令...'
        );

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 20000);

        try {
          const resp = await fetch('/setup', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ token: val }),
            signal: controller.signal
          });
          clearTimeout(timer);

          const rawText = await resp.text();
          let data = null;
          try { data = JSON.parse(rawText); } catch (_) {
            throw new Error('服务器返回了非预期内容（HTTP ' + resp.status + '）：' + rawText.slice(0, 120));
          }

          if (!resp.ok || !data.ok) {
            throw new Error(data.error || ('请求失败 HTTP ' + resp.status));
          }

          if (!data.webhookConfirmed) throw new Error('数据库已初始化，但 Telegram Webhook 尚未确认，请检查配置后重试。');
          btn.disabled = false;
          btn.className = 'done';
          btn.textContent = '✅ 已成功启动 @' + data.botUsername + '！（点击可再次同步）';

          if (liveBanner) {
            liveBanner.className = 'banner banner-ok';
            liveBanner.innerHTML =
              '<div class="banner-title">🟢 当前状态：已成功启动并正常运行！</div>' +
              '<div class="banner-body">' +
              '• 主控制机器人：<b>@' + data.botUsername + '</b><br/>' +
              '• D1 数据库表：<b>✅ 已就绪（15/15 张核心表已创建）</b><br/>' +
              '• Telegram 回调：<b>✅ 已确认绑定成功</b>（' + data.webhookUrl + '）' +
              '</div>' +
              '<a class="open-tg" href="https://t.me/' + data.botUsername + '" target="_blank" rel="noopener">👉 直接打开 Telegram 进入 @' + data.botUsername + ' 发送 /start</a>';
          }

          showBox(
            'result-ok',
            '🎉 <b>恭喜！初始化与机器人启动全部成功！</b><br/>' +
            '✅ D1 数据库表：已创建完成（共 15 张核心表）<br/>' +
            '✅ 主控制机器人：<b>@' + data.botUsername + '</b><br/>' +
            '✅ Webhook 状态：<b>' + (data.webhookConfirmed ? 'Telegram 官方已确认生效' : '已绑定') + '</b><br/>' +
            '子机器人同步：<b>' + data.syncedChildBots + ' / ' + data.totalChildBots + ' 个</b>' + (data.syncedChildBots < data.totalChildBots ? ' ⚠️ 部分同步失败，请查看日志并重试' : '') + '<br/>' +
            '🕒 完成时间：' + new Date().toLocaleTimeString() + '<br/>' +
            '<a class="open-tg" href="https://t.me/' + data.botUsername + '" target="_blank" rel="noopener">👉 点击打开 Telegram 向 @' + data.botUsername + ' 发送 /start</a>'
          );
        } catch (err) {
          clearTimeout(timer);
          btn.disabled = false;
          btn.className = '';
          btn.textContent = '🔄 重新点击初始化数据库 & 启动机器人';
          const msg = err && err.name === 'AbortError'
            ? '请求超时（20 秒），请检查你的网络环境并刷新页面重试'
            : (err && err.message ? err.message : String(err));
          showBox('result-err', '❌ <b>启动失败：</b>' + msg);
        }
      }

      btn.addEventListener('click', runSetup);
      input.addEventListener('keydown', function(e) {
        if (e.key === 'Enter') {
          e.preventDefault();
          runSetup();
        }
      });
    })();
  </script>
</body>
</html>`;

  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store, no-cache, must-revalidate"
    }
  });
}

async function renderEnglishSetup(env, requestUrl) {
  const origin = String(env.BASE_URL || new URL(requestUrl).origin).replace(/\/$/, "");
  const status = await inspectLiveStatus(env, origin);
  const ready = status.hasDb && status.hasToken;
  const running = ready && status.dbTablesReady && status.webhookMatched;
  const preview = /\.cloudflareworkers\.com$/i.test(new URL(requestUrl).hostname);
  const esc = x => String(x ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Telegram Bot Setup</title><style>
  body{font-family:system-ui,sans-serif;background:#0d1017;color:#e6edf3;margin:0;padding:24px;display:flex;justify-content:center}.card{width:100%;max-width:640px;background:#161b26;padding:25px;border-radius:16px}a{color:#b6a0ff}input,button{box-sizing:border-box;width:100%;padding:14px;margin:8px 0;border-radius:8px;font-size:16px}button{background:#059669;color:white;border:0;cursor:pointer}button:disabled{opacity:.5;cursor:not-allowed}.box{padding:12px;background:#252e40;border-radius:8px;margin:12px 0}small{color:#afbacb}</style></head><body><main class="card">
  <div style="text-align:right"><a href="?lang=zh">中文</a></div><h1>Telegram bot setup</h1>
  <p>Initialize D1 and register the main bot webhook. Never share your bot token.</p>
  ${preview ? '<p class="box">Warning: deploy the Worker and open its public URL, not the editor preview.</p>' : ''}
  <div class="box"><b>${running ? "🟢 Database and webhook appear ready" : "🟡 Setup requires attention"}</b><br>
  D1 binding: ${status.hasDb ? "available" : "missing (bind as DB)"}<br>BOT_TOKEN: ${status.hasToken ? "configured" : "missing or invalid"}<br>
  Tables: ${status.tableCount}/15<br>Webhook: ${status.webhookMatched ? "matches this origin" : "not confirmed for this origin"}<br>
  ${status.botUsername ? `Bot: @${esc(status.botUsername)}<br>` : ''}${status.inspectError ? `Status check: ${esc(status.inspectError)}<br>` : ''}</div>
  <label for="token">Main bot token</label><input id="token" type="password" autocomplete="off" ${ready ? '' : 'disabled'}>
  <button id="go" type="button" ${ready ? '' : 'disabled'}>Initialize / synchronize bots</button><div id="result" class="box" role="status" aria-live="polite">Ready.</div>
  <small>Existing data is retained. Child webhook synchronization may fail for individual bots; check the result and the bot diagnostics.</small>
  <script>(()=>{const btn=document.getElementById('go'),input=document.getElementById('token'),out=document.getElementById('result');btn.addEventListener('click',async()=>{if(!input.value.trim()){out.textContent='Enter the main bot token first.';return}btn.disabled=true;out.textContent='Initializing; please wait…';const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),20000);try{const r=await fetch('/setup?lang=en',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:input.value.trim(),language:'en'}),signal:controller.signal});const data=await r.json();if(!r.ok||!data.ok)throw Error(data.error||'Setup failed');input.value='';out.textContent='Database initialized. Main webhook '+(data.webhookConfirmed?'confirmed':'NOT confirmed')+'. Child bots synchronized: '+data.syncedChildBots+'/'+data.totalChildBots+'. Open @'+data.botUsername+' in Telegram and send /start.'}catch(e){out.textContent='Setup failed: '+(e.name==='AbortError'?'request timed out; check status and retry':e.message)}finally{clearTimeout(timer);btn.disabled=false}})})();</script></main></body></html>`;
  return new Response(html,{headers:{"content-type":"text/html; charset=utf-8","cache-control":"no-store, no-cache, must-revalidate"}});
}

async function handleSetupPost(request, env) {
  const en = new URL(request.url).searchParams.get("lang") === "en";
  try {
    if (!env.DB) {
      return Response.json({ ok: false, error: en ? "D1 database is not bound as DB" : "尚未绑定 D1 数据库（变量名必须为 DB）" }, { status: 400 });
    }
    const mainToken = getMainToken(env);
    if (!mainToken) {
      return Response.json({ ok: false, error: en ? "BOT_TOKEN is not configured" : "尚未在环境变量中配置 BOT_TOKEN" }, { status: 400 });
    }
    const body = await request.json().catch(() => ({}));
    const input = String(body.token || body.secret || "").trim();
    const webhookSecret = await getWebhookSecret(env);

    const isTokenMatch = constantTimeEqual(input, mainToken);
    const isSecretMatch = Boolean(env.WEBHOOK_SECRET && constantTimeEqual(input, String(env.WEBHOOK_SECRET).trim()));
    if (!isTokenMatch && !isSecretMatch) {
      return Response.json({ ok: false, error: en ? "The token does not match the configured BOT_TOKEN" : "输入的 BOT_TOKEN 与 Cloudflare 后台配置的不一致，请检查是否填错或多复制了空格" }, { status: 401 });
    }

    await ensureSchema(env, true);

    const origin = String(env.BASE_URL || new URL(request.url).origin).replace(/\/$/, "");
    const webhookUrl = `${origin}/webhook/main`;

    const me = await tgApi(mainToken, "getMe");
    await tgApi(mainToken, "setWebhook", {
      url: webhookUrl,
      secret_token: webhookSecret,
      allowed_updates: ["message", "callback_query"],
      drop_pending_updates: false
    });
    await tgApi(mainToken, "setMyCommands", {
      commands: [
        { command: "start", description: "打开主控制面板" },
        { command: "menu", description: "打开快捷菜单" },
        { command: "help", description: "查看使用教程" },
        { command: "cancel", description: "取消当前输入" }
      ]
    });

    const whCheck = await tgApi(mainToken, "getWebhookInfo");

    const bots = await env.DB.prepare("SELECT * FROM bots WHERE active = 1").all();
    let syncedChildBots = 0;
    for (const bot of bots.results) {
      try {
        const childToken = await decryptToken(bot.token_encrypted, env);
        await tgApi(childToken, "setWebhook", {
          url: `${origin}/webhook/bot/${bot.id}`,
          secret_token: webhookSecret,
          allowed_updates: ["message", "channel_post", "my_chat_member", "guest_message"]
        });
        syncedChildBots++;
      } catch (err) {
        console.warn("同步子机器人失败:", bot.username, errorText(err));
      }
    }

    return Response.json({
      ok: true,
      botUsername: me.username || String(me.id),
      webhookUrl,
      webhookConfirmed: whCheck.url === webhookUrl,
      syncedChildBots,
      totalChildBots: bots.results.length
    });
  } catch (err) {
    return Response.json({ ok: false, error: errorText(err) }, { status: 500 });
  }
}

// ============================================================================
// 6. 主机器人交互界面渲染（1:1 对齐 @gtqnbbot 截图，已移除底部推广按钮）
// ============================================================================

function displayName(user) {
  return user.first_name || user.username || String(user.id);
}

function hasContent(script) {
  return Boolean(script && (script.content || script.media_file_id));
}

function intervalText(seconds) {
  if (seconds % 86400 === 0) return `${seconds / 86400} 天`;
  if (seconds % 3600 === 0) return `${seconds / 3600} 小时`;
  return `${Math.max(1, Math.round(seconds / 60))} 分钟`;
}

function groupModeLabel(mode) {
  if (mode === "off") return "群内关闭";
  if (mode === "all") return "全部消息(防刷屏)";
  return "关键词/欢迎/@或回复";
}

function targetModeLabel(mode) {
  if (mode === "groups") return "仅群组与频道";
  if (mode === "private") return "仅私聊访客";
  return "全部会话";
}

function mediaLabel(script) {
  if (!script.media_type) return "无";
  const map = {
    photo: "图片",
    video: "视频 (MP4)",
    audio: "音频",
    voice: "语音",
    animation: "动图 (GIF)",
    document: script.media_file_name ? `文件 (${script.media_file_name})` : "文件"
  };
  return map[script.media_type] || script.media_type;
}

function targetFilterSql(mode) {
  if (mode === "groups") return "AND chat_type IN ('group', 'supergroup', 'channel')";
  if (mode === "private") return "AND chat_type = 'private'";
  return "";
}

async function homeView(env, user) {
  const [defaultScript, bots] = await Promise.all([
    ensureDefaultScript(env, user.id),
    env.DB.prepare("SELECT id, username, active FROM bots WHERE owner_id = ? ORDER BY created_at ASC").bind(user.id).all()
  ]);
  const scripts = await env.DB.prepare(
    "SELECT id, content, media_file_id FROM scripts WHERE owner_id = ? ORDER BY is_default DESC, created_at ASC"
  ).bind(user.id).all();

  const configuredScript = scripts.results.find((s) => hasContent(s));
  const activeBots = bots.results.filter((b) => b.active === 1);
  const hasBot = bots.results.length > 0;
  const progress = (configuredScript ? 1 : 0) + (hasBot ? 1 : 0);

  const botStatus = !hasBot
    ? "未添加"
    : bots.results.length === 1
      ? `@${bots.results[0].username}`
      : `已添加 ${bots.results.length} 个（运行中 ${activeBots.length} 个）`;

  let nextText;
  let topButton;
  if (!configuredScript) {
    nextText = "设置机器人被触发后要回复的内容。";
    topButton = {
      text: "下一步: 设置回复内容",
      callback_data: `ed:${defaultScript.id}`,
      style: "success"
    };
  } else if (!hasBot) {
    nextText = "上传访客机器人密钥（Bot Token）。";
    topButton = {
      text: "下一步: 上传密钥",
      callback_data: "bot:add",
      style: "success"
    };
  } else {
    nextText = "配置已完成！可在「当前 BOT」开启定时自动发送或立即群发。";
    topButton = {
      text: "管理当前 BOT",
      callback_data: "bots",
      style: "success"
    };
  }

  const text =
    `你好, ${displayName(user)}!\n\n` +
    `账号状态: 正常\n` +
    `面板访问: ${String(env.ALLOWED_USER_IDS || "").trim() ? "仅授权用户" : "开放多用户（建议配置 ALLOWED_USER_IDS）"}\n` +
    `配置进度: ${progress}/2\n\n` +
    `1. 回复内容: ${configuredScript ? "已设置" : "未设置"}\n` +
    `2. 访客机器人: ${botStatus}\n\n` +
    `下一步: ${nextText}`;

  const rows = [
    [topButton],
    [
      { text: "话术设置", callback_data: "scripts" },
      { text: "当前 BOT", callback_data: "bots" }
    ],
    [{ text: "🔑 客服规则 / 话术列表", callback_data: "sl:0" }],
    [{ text: "上传密钥", callback_data: "bot:add" }],
    [{ text: "使用教程", callback_data: "help" }]
  ];
  if (isAdmin(env, user.id)) {
    rows.push([{ text: "⚙️ 系统管理统计", callback_data: "admin" }]);
  }

  return { text, markup: buttons(rows) };
}

function scriptsHomeView() {
  return {
    text:
      "话术设置\n\n" +
      "默认话术会用于未单独绑定话术的机器人；也可以创建多个话术并绑定给指定机器人。",
    markup: buttons([
      [
        { text: "新建话术", callback_data: "script:new", style: "primary" },
        { text: "话术列表", callback_data: "sl:0" }
      ],
      [{ text: "返回主页", callback_data: "home" }]
    ])
  };
}

async function editorView(env, ownerId, id) {
  const [script, keywordRow, opt] = await Promise.all([
    getScript(env, ownerId, id),
    env.DB.prepare("SELECT keywords FROM script_keywords WHERE script_id = ?").bind(id).first(),
    env.DB.prepare("SELECT * FROM rule_options WHERE script_id = ?").bind(id).first()
  ]);
  if (!script) return scriptsHomeView();
  const links = parseLinkButtons(script);
  const ruleMode = opt?.mode || "contains";
  const modeName = {contains:"包含",exact:"完全匹配",prefix:"前缀"}[ruleMode] || "包含";
  let keywords = [];
  try { keywords = JSON.parse(keywordRow?.keywords || "[]"); } catch {}
  const titleSuffix = script.is_default ? "" : `（${script.name}）`;
  const snippet = script.content
    ? script.content.replace(/\s+/g, " ").slice(0, 42) + (script.content.length > 42 ? "..." : "")
    : "";
  const textStatus = script.content
    ? `已设置（${script.content.length} 字符）\n内容预览: ${snippet}`
    : "未设置";

  const text =
    `✍️ 话术编辑器${titleSuffix}\n\n` +
    `文字: ${textStatus}\n` +
    `媒体: ${mediaLabel(script)}\n` +
    `触发词: ${keywords.length ? keywords.join("、").slice(0, 500) : "未设置"}\n` +
    `规则: ${opt?.enabled === 0 ? "停用" : "启用"} · ${modeName} · 优先级 ${opt?.priority || 0}\n` +
    `链接按钮: ${links.length} 个\n` +
    `按钮排版: 每行 ${script.columns} 个\n\n` +
    `直接发送文字或媒体即可更新内容；文字格式会原样保留。`;

  const rows = [
    [{ text: "🔑 设置 / 修改触发词", callback_data: `kw:${script.id}` }],
    [{ text: `规则: ${opt?.enabled === 0 ? "停用" : "启用"}`, callback_data: `re:${id}` }, { text: `匹配: ${modeName}`, callback_data: `rm:${id}` }, { text: `优先级 ${opt?.priority || 0}`, callback_data: `rp:${id}` }],
    [{ text: "添加链接按钮", callback_data: `ba:${script.id}`, style: "primary" }]
  ];

  if (links.length > 0) {
    rows.push([
      { text: `按钮排版: 每行 ${script.columns} 个`, callback_data: `bl:${script.id}` },
      { text: `管理按钮 (${links.length})`, callback_data: `bm:${script.id}` }
    ]);
  }

  if (script.media_type) {
    rows.push([
      { text: "更换媒体", callback_data: `ma:${script.id}`, style: "primary" },
      { text: "清除媒体", callback_data: `mc:${script.id}` }
    ]);
  } else {
    rows.push([{ text: "添加媒体", callback_data: `ma:${script.id}`, style: "primary" }]);
  }

  if (hasContent(script)) {
    rows.push([
      { text: "👁 预览效果", callback_data: `pv:${script.id}` },
      { text: "🔗 绑定机器人", callback_data: `sb:${script.id}` }
    ]);
  }

  const extraOps = [];
  if (script.content) {
    extraOps.push({ text: "清空文字", callback_data: `tc:${script.id}` });
  }
  if (!script.is_default) {
    extraOps.push({ text: "删除话术", callback_data: `sd:${script.id}`, style: "danger" });
  }
  if (extraOps.length) rows.push(extraOps);

  rows.push([
    { text: "完成", callback_data: `dn:${script.id}`, style: "success" },
    { text: "返回话术设置", callback_data: "scripts" }
  ]);

  return { text, markup: buttons(rows) };
}

async function listScriptsView(env, ownerId, page) {
  await ensureDefaultScript(env, ownerId);
  const pageSize = 5;
  const countRow = await env.DB.prepare("SELECT COUNT(*) AS n FROM scripts WHERE owner_id = ?")
    .bind(ownerId)
    .first();
  const total = Number(countRow?.n || 0);
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.max(0, Math.min(page, pages - 1));

  const scripts = await env.DB.prepare(
    "SELECT * FROM scripts WHERE owner_id = ? ORDER BY is_default DESC, created_at ASC LIMIT ? OFFSET ?"
  )
    .bind(ownerId, pageSize, safePage * pageSize)
    .all();

  const bots = await env.DB.prepare(
    "SELECT script_id, auto_script_id FROM bots WHERE owner_id = ?"
  )
    .bind(ownerId)
    .all();

  const counts = new Map();
  let defaultBoundCount = 0;
  for (const b of bots.results) {
    if (b.script_id) counts.set(b.script_id, (counts.get(b.script_id) || 0) + 1);
    else defaultBoundCount++;
    if (b.auto_script_id && b.auto_script_id !== b.script_id) {
      counts.set(b.auto_script_id, (counts.get(b.auto_script_id) || 0) + 1);
    }
  }

  const summaryLines = scripts.results.map((s) => {
    const configured = hasContent(s);
    const bindCount = s.is_default ? (counts.get(s.id) || 0) + defaultBoundCount : counts.get(s.id) || 0;
    const nameTag = configured ? s.name : `${s.name}（未设置）`;
    const detailTag = configured ? "已设置" : "空话术";
    return `${nameTag} （${detailTag}，绑定 ${bindCount} 个）`;
  });

  const rows = scripts.results.map((s) => [
    {
      text: hasContent(s) ? s.name : `${s.name}（未设置）`,
      callback_data: `ed:${s.id}`
    }
  ]);

  const nav = [];
  if (safePage > 0) nav.push({ text: "上一页", callback_data: `sl:${safePage - 1}` });
  if (safePage < pages - 1) nav.push({ text: "下一页", callback_data: `sl:${safePage + 1}` });
  if (nav.length) rows.push(nav);

  rows.push(
    [{ text: "🔎 搜索规则", callback_data: "rule:search" }, {text:"📤 导出文字规则", callback_data:"rule:export"}],
    [{ text: "📥 导入文字规则", callback_data:"rule:import" }],
    [{ text: "新建话术", callback_data: "script:new", style: "primary" }],
    [{ text: "返回话术设置", callback_data: "scripts" }]
  );

  const text =
    `话术列表\n\n` +
    `共 ${total} 个，第 ${safePage + 1}/${pages} 页\n\n` +
    summaryLines.join("\n");

  return { text, markup: buttons(rows) };
}

async function botsHomeView(env, ownerId) {
  const bots = await env.DB.prepare(
    "SELECT * FROM bots WHERE owner_id = ? ORDER BY created_at ASC"
  )
    .bind(ownerId)
    .all();

  const rows = bots.results.map((b) => {
    const statusIcon = b.active ? "🟢" : "🔴";
    const autoBadge = b.auto_enabled ? ` · ⏱${intervalText(b.auto_interval)}` : "";
    return [{ text: `${statusIcon} @${b.username}${autoBadge}`, callback_data: `bo:${b.id}` }];
  });

  rows.push(
    [{ text: "上传密钥（添加机器人）", callback_data: "bot:add", style: "primary" }],
    [{ text: "返回主页", callback_data: "home" }]
  );

  const desc = bots.results.length
    ? `共 ${bots.results.length} 个机器人。\n点击对应机器人可设置自动回复话术、定时自动发消息、管理频道/群组或一键群发。`
    : "暂未添加访客机器人。\n点击下方「上传密钥」添加你在 @BotFather 创建的机器人 Token。";

  return { text: `当前 BOT\n\n${desc}`, markup: buttons(rows) };
}

async function botDetailView(env, ownerId, botId) {
  const bot = await getBot(env, ownerId, botId);
  if (!bot) return botsHomeView(env, ownerId);

  const replyScript = await resolveReplyScript(env, bot);
  const autoScript = await resolveAutoScript(env, bot);
  const botOptions = await env.DB.prepare("SELECT guest_enabled FROM bot_options WHERE bot_id = ?").bind(bot.id).first();
  const guestEnabled = botOptions?.guest_enabled !== 0;

  const statRows = await env.DB.prepare(
    `SELECT
       SUM(CASE WHEN chat_type = 'private' AND active = 1 THEN 1 ELSE 0 END) AS priv,
       SUM(CASE WHEN chat_type IN ('group', 'supergroup', 'channel') AND active = 1 THEN 1 ELSE 0 END) AS grp
     FROM chats WHERE bot_id = ?`
  )
    .bind(bot.id)
    .first();

  const privCount = Number(statRows?.priv || 0);
  const grpCount = Number(statRows?.grp || 0);

  const replyName = replyScript
    ? `${replyScript.name}${bot.script_id ? "" : "（默认）"}${hasContent(replyScript) ? "" : " [未设置内容]"}`
    : "未设置";
  const autoName = bot.auto_script_id
    ? `${autoScript?.name || "默认话术"}`
    : `跟随回复话术（${replyScript?.name || "默认话术"}）`;

  const text =
    `🤖 @${bot.username}\n\n` +
    `运行状态: ${bot.active ? "🟢 正常" : "🔴 已停用"}\n` +
    `被动回复: ${bot.reply_enabled ? "已开启" : "已关闭"}\n` +
    `回复话术: ${replyName}\n` +
    `群聊回复: ${groupModeLabel(bot.group_mode)}\n` +
    `关键词话术: 对你所有子机器人共享，优先于绑定的默认回复\n` +
    `访客模式: ${guestEnabled ? "开启" : "关闭"}（还需在 BotFather 开启 Guest Mode）\n\n` +
    `定时发送: ${bot.auto_enabled ? `🟢 已开启（每 ${intervalText(bot.auto_interval)}）` : "⚪ 未开启"}\n` +
    `自动发送话术: ${autoName}\n` +
    `自动发送范围: ${targetModeLabel(bot.auto_target)}\n` +
    `活跃会话: 私聊 ${privCount} 个 · 群组/频道 ${grpCount} 个\n\n` +
    `提示: 将子机器人拉入群组或设为频道管理员即可自动收录；也可点击「群组/频道」手动添加。`;

  return {
    text,
    markup: buttons([
      [
        { text: `被动回复: ${bot.reply_enabled ? "开启" : "关闭"}`, callback_data: `br:${bot.id}` },
        { text: "绑定回复话术", callback_data: `bs:${bot.id}:reply` }
      ],
      [{ text: `群聊回复模式: ${groupModeLabel(bot.group_mode)}`, callback_data: `bg:${bot.id}` }],
      [{ text: `访客模式: ${guestEnabled ? "开启" : "关闭"}`, callback_data: `guest:${bot.id}` }, { text: "🔎 运行诊断", callback_data: `diag:${bot.id}` }],
      [
        {
          text: bot.auto_enabled ? "关闭定时自动发送" : "开启定时自动发送",
          callback_data: `ba_on:${bot.id}`,
          style: bot.auto_enabled ? undefined : "primary"
        }
      ],
      [
        { text: "设置自动发送话术", callback_data: `bs:${bot.id}:auto` },
        { text: `间隔: ${intervalText(bot.auto_interval)}`, callback_data: `bi:${bot.id}` }
      ],
      [
        { text: `范围: ${targetModeLabel(bot.auto_target)}`, callback_data: `btg:${bot.id}` },
        { text: `群组/频道 (${grpCount})`, callback_data: `bc:${bot.id}:0` }
      ],
      [
        { text: "📨 发送测试给我", callback_data: `btest:${bot.id}` },
        { text: "🚀 立即群发一次", callback_data: `bpush:${bot.id}`, style: "success" }
      ],
      [
        { text: bot.active ? "停用机器人" : "启用机器人", callback_data: `btog:${bot.id}` },
        { text: "删除机器人", callback_data: `bdel:${bot.id}`, style: "danger" }
      ],
      [{ text: "返回当前 BOT", callback_data: "bots" }]
    ])
  };
}

function intervalPickerView(botId, currentSeconds) {
  const presets = [
    { label: "5 分钟", min: 5 },
    { label: "15 分钟", min: 15 },
    { label: "30 分钟", min: 30 },
    { label: "1 小时", min: 60 },
    { label: "3 小时", min: 180 },
    { label: "6 小时", min: 360 },
    { label: "12 小时", min: 720 },
    { label: "24 小时", min: 1440 }
  ];
  const grid = [];
  for (let i = 0; i < presets.length; i += 2) {
    grid.push(
      presets.slice(i, i + 2).map((p) => ({
        text: currentSeconds === p.min * 60 ? `✅ ${p.label}` : p.label,
        callback_data: `bis:${botId}:${p.min}`
      }))
    );
  }
  grid.push([{ text: "⌨️ 手动输入分钟数", callback_data: `bic:${botId}`, style: "primary" }]);
  grid.push([{ text: "返回机器人设置", callback_data: `bo:${botId}` }]);

  return {
    text: `⏱ 设置定时自动发送间隔\n\n当前间隔: ${intervalText(currentSeconds)}\n请选择快捷时间间隔，或点击手动输入（支持 5 - 10080 分钟）：`,
    markup: buttons(grid)
  };
}

async function botChatsView(env, ownerId, botId, page) {
  const bot = await getBot(env, ownerId, botId);
  if (!bot) return botsHomeView(env, ownerId);

  const pageSize = 6;
  const countRow = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM chats WHERE bot_id = ? AND chat_type IN ('group', 'supergroup', 'channel') AND active = 1"
  )
    .bind(botId)
    .first();
  const total = Number(countRow?.n || 0);
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.max(0, Math.min(page, pages - 1));

  const chats = await env.DB.prepare(
    `SELECT * FROM chats
     WHERE bot_id = ? AND chat_type IN ('group', 'supergroup', 'channel') AND active = 1
     ORDER BY updated_at DESC LIMIT ? OFFSET ?`
  )
    .bind(botId, pageSize, safePage * pageSize)
    .all();

  const listText = chats.results.length
    ? chats.results
        .map(
          (c, idx) =>
            `${safePage * pageSize + idx + 1}. [${c.chat_type === "channel" ? "频道" : "群组"}] ${c.title || c.chat_id}${c.username ? ` (@${c.username})` : ""}`
        )
        .join("\n")
    : "暂未收录群组或频道。\n\n将机器人拉入群组或添加为频道管理员后会自动出现在这里；如果之前已拉入，可点击下方「手动添加频道/群组」立即录入。";

  const rows = chats.results.map((c) => [
    {
      text: `移除: ${String(c.title || c.chat_id).slice(0, 24)}`,
      callback_data: `brmc:${botId}:${c.chat_id}`
    }
  ]);

  const nav = [];
  if (safePage > 0) nav.push({ text: "上一页", callback_data: `bc:${botId}:${safePage - 1}` });
  if (safePage < pages - 1) nav.push({ text: "下一页", callback_data: `bc:${botId}:${safePage + 1}` });
  if (nav.length) rows.push(nav);

  rows.push(
    [{ text: "➕ 手动添加频道 / 群组", callback_data: `baddc:${botId}`, style: "primary" }],
    [{ text: "返回机器人设置", callback_data: `bo:${botId}` }]
  );

  return {
    text: `📢 @${bot.username} 的群组与频道（共 ${total} 个）\n\n${listText}`,
    markup: buttons(rows)
  };
}

function helpView(topic = "menu") {
  const pages = {
    menu: `📖 使用教程 · 目录

先认识两个机器人：
• 主控制机器人：你正在聊天的这个，只负责设置和管理。
• 子机器人：你在 @BotFather 另建并上传 Token 的机器人，负责对外客服和发送消息。

新手建议按「开始使用 → 设置客服规则 → 选择使用场景」依次操作。点击下方主题查看详细步骤。

任意输入步骤中可发送 /cancel 返回主页。Token 是密码，不要发到群里或分享给陌生人。`,
    start: `🚀 第一步：添加子机器人

1. 私聊官方 @BotFather，发送 /newbot；按提示设置名称和以 bot 结尾的用户名。
2. 复制 BotFather 给你的完整 Token，形如数字:一串字符。它不是机器人用户名。
3. 回到本主机器人，点击「上传密钥」，在私聊中粘贴该子机器人的 Token，等待添加成功。
4. 点击「当前 BOT」→ 选择刚添加的子机器人，检查运行状态正常、「被动回复」开启。
5. 打开子机器人私聊，点 Start；然后设置话术和触发词。

主机器人不能充当子机器人，也不会为群成员触发客服话术。子机器人 Token 泄露时，应通过 BotFather 重置；不要把密钥发给其他人。`,
    rules: `🔑 第二步：设置客服规则

例子：有人问营业时间时，回复「每天 9:00—18:00」。

1. 主面板点「话术设置」→「新建话术」，发名称：营业时间。
2. 进入编辑器后，直接发送回复文字：每天 9:00—18:00。
3. 点击「设置 / 修改触发词」，每行发送一个：
营业时间
几点开门
4. 自动保存后点「完成」。如需更多问题，重复新建。
5. 要修改：进入「客服规则 / 话术列表」，点对应名称。编辑器可切换启用/停用、包含/完全/前缀匹配和优先级。更新触发词时须发送完整新列表；发「清空」删除触发词。
6. 在「当前 BOT」→ 子机器人 →「绑定回复话术」，设置未命中关键词时的兜底回复。

关键词规则对你名下所有子机器人共享；优先级高的先匹配，相同优先级再比较词长。规则是固定词匹配，不是 AI。`,
    private: `💬 私聊与已加入的群组

【私聊】打开子机器人，点 Start，发送已设置的触发词。匹配后回复对应话术；未匹配时使用绑定的兜底话术。用户须先主动联系子机器人。

【已入群】
1. 将子机器人加入群，并允许它发消息及所需媒体。
2. 在主机器人「当前 BOT」→ 子机器人，开启被动回复，群聊模式选择「关键词/欢迎/@或回复」。
3. 若要识别普通群消息中的关键词，私聊 @BotFather 发送 /setprivacy，选择该子机器人并选择 Disable；再把机器人移出群并重新加入。也可用 Telegram 支持的管理员权限方案。
4. 群成员发送触发词，或 @子机器人 并提问进行测试。

不命中时：@机器人、回复它或新人入群等可触发兜底。欢迎和全部消息兜底有 15 秒群级冷却。群内关闭不影响访客模式。`,
    guest: `🌐 Guest Mode：不用加入群

1. 打开 BotFather 的 Mini App：t.me/BotFather?startapp，找到对外子机器人设置，打开 Guest Mode（访客模式）；每个子机器人分别开启。
2. 主面板「当前 BOT」→ 选择该子机器人：确认运行状态正常、「被动回复」开启、「访客模式」开启；还要设置客服规则或绑定兜底话术。
3. 找一个子机器人没有加入的普通群，发送：@子机器人用户名 营业时间。命中触发词则回复对应话术，否则使用兜底话术。
4. 已有部署升级代码后，打开 Worker 网址再点一次初始化，更新启用中子机器人的 Webhook；新增子机器人会自动订阅。

访客模式不用拉机器人进群，不用管理员权限，也不需要为它关闭群隐私模式。它不会读取群历史或自动收录群发目标。秘密聊天和开启内容保护的群组不支持；每次调用只回复一次。`,
    media: `🖼 媒体、链接与备份

【编辑话术】直接发文字，或点「添加媒体」发送图片、视频、语音、文件等（最大 10MB）。点「添加链接按钮」，按提示发送按钮文字和网址；可选择每行 1—4 个。点「预览效果」检查。

【访客模式媒体】先在子机器人普通私聊里触发该话术，成功发出媒体后才有该子机器人的缓存。访客调用时，配文不超过 1024 字可尝试发缓存媒体；无缓存或配文过长时退回文字，部分格式可能不被 Telegram 接受。每次访客调用只发送一条结果。

【文字规则备份】「客服规则 / 话术列表」可搜索、导出 JSON 或导入；导入先预览确认，只新增不覆盖。备份不含媒体、文字格式、链接按钮及机器人绑定，不是完整备份。`,
    send: `📣 定时发送与立即群发

1. Cloudflare Worker 需设置每分钟 Cron：* * * * *。
2. 让子机器人加入目标群组，或成为有发消息权限的频道管理员；私聊目标须先联系子机器人。访客模式提及过的群不会自动成为发送目标。
3. 主面板「当前 BOT」→ 子机器人 →「群组/频道」，检查目标；必要时手动添加。
4. 选择「设置自动发送话术」、发送范围和间隔，再点「开启定时自动发送」。
5. 点击「立即群发一次」可立即发送；该操作一次最多选取 40 个活跃目标，不是不限量全部发送。请勿重复点击。

定时任务每次最多处理 10 个到期目标，目标多时可能延迟；失败会退避重试。请仅向允许接收消息的目标发送。`,
    trouble: `🛠 不回复？按顺序检查

1. 主机器人正常吗？私聊 /start；若无响应，检查 Worker 的 DB、BOT_TOKEN 和初始化页面。
2. 「当前 BOT」→ 子机器人：运行和被动回复是否开启？点「运行诊断」查看 Webhook、访客能力和最近错误。
3. 关键词话术是否有内容、规则已启用？不命中时是否已绑定有内容的兜底话术？
4. 私聊：用户是否已对该子机器人点 Start？
5. 已入群：机器人是否能发消息？普通关键词需检查 BotFather 群隐私模式及重新入群；群聊模式不能为关闭。
6. 未入群访客：BotFather Guest Mode 和面板访客开关都开启了吗？是否重新初始化过？是否是普通、未开启内容保护的群？
7. 连续请求可能被限流；等待后重试。媒体未缓存或格式不支持时可能退回文字或失败。

Token 或 SECRET_KEY 不要直接更换；目前没有自动迁移。需要更完整的 Cloudflare 操作步骤，请查看随代码提供的《部署教程.md》。`
  };
  const rows = [
    [{text:"🚀 开始使用",callback_data:"help:start"},{text:"🔑 客服规则",callback_data:"help:rules"}],
    [{text:"💬 私聊 / 入群",callback_data:"help:private"},{text:"🌐 访客模式",callback_data:"help:guest"}],
    [{text:"🖼 媒体 / 备份",callback_data:"help:media"},{text:"📣 定时 / 群发",callback_data:"help:send"}],
    [{text:"🛠 常见问题",callback_data:"help:trouble"}]
  ];
  rows.push([{text:"🌐 English guide",callback_data:"help:en"}]);
  if (topic !== "menu") rows.push([{text:"📖 教程目录",callback_data:"help"}]);
  rows.push([{text:"返回主页",callback_data:"home"}]);
  return {text:pages[topic] || pages.menu,markup:buttons(rows)};
}
function englishHelpView(topic = "menu") {
  const pages = {
    menu: `📖 English guide\n\nThe main bot is the management panel; a separately created child bot replies to customers. Choose a topic below. The management interface is currently Chinese, so button labels are shown in Chinese with English explanations.`,
    start: `🚀 Create a child bot\n\n1. Open @BotFather and send /newbot. Save the new child bot token.\n2. In the main bot send /start, choose 上传密钥 (Upload token), and paste the child token in private.\n3. Choose 当前 BOT (Current bots), select the child bot, and check that it is active and 被动回复 (automatic replies) is enabled.\n4. Open the child bot and press Start. Never share a token publicly.`,
    rules: `🔑 Set up replies\n\nIn the main bot choose 话术设置 (Scripts) → 新建话术 (New script). Send a name, then the reply text. Select 设置 / 修改触发词 (Set trigger words) and send one word or phrase per line.\n\nIn 当前 BOT (Current bots), select the child bot and choose 绑定回复话术 (Bind reply) to set the fallback. Keywords are shared by all child bots owned by your control account. This is fixed keyword matching, not AI.`,
    guest: `🌐 Guest Mode\n\n1. Open t.me/BotFather?startapp and enable Guest Mode in the settings of the child bot.\n2. In 当前 BOT, select that bot and enable 访客模式 (Guest Mode), as well as automatic replies and the bot itself. Configure keywords and a fallback reply.\n3. If upgrading, reopen the public Worker setup page and initialize again to sync active child webhooks.\n4. In a regular group the bot has not joined, mention @your_child_bot and ask a question. The bot can answer without joining or admin rights.\n\nGuest calls do not provide group history or add a broadcast target. Secret chats and protected-content groups are excluded. One result per call; media requires a prior child-bot cache and may fall back to text.`,
    group: `💬 Private and group replies\n\nPrivate: users must start the child bot first.\n\nMember group: add the child bot and allow it to send messages. In @BotFather send /setprivacy, choose the child and Disable, then remove and re-add it to receive ordinary group messages. In 当前 BOT enable replies and select the keyword/welcome/mention group mode.\n\nGuest Mode is separate and does not require joining or disabling group privacy.`,
    send: `📣 Broadcasts and troubleshooting\n\nSet the Cloudflare Cron trigger to * * * * *. Add the child to a target group or make it a channel administrator with posting rights. Private recipients must contact it first. In 当前 BOT choose the auto-send script, interval and target range, then enable scheduling. Send-now selects up to 40 active targets; scheduled checks handle up to 10 per run.\n\nIf replies fail, use 运行诊断 (Diagnostics), check the webhook, permissions, bot switches and trigger words. For guest calls check both Guest Mode switches. Do not change BOT_TOKEN or SECRET_KEY without a migration plan.`,
  };
  const rows = [[{text:"Start",callback_data:"help:en:start"},{text:"Rules",callback_data:"help:en:rules"}],[{text:"Guest Mode",callback_data:"help:en:guest"},{text:"Private / group",callback_data:"help:en:group"}],[{text:"Sending / FAQ",callback_data:"help:en:send"}],[{text:"English guide home",callback_data:"help:en"},{text:"中文教程",callback_data:"help"}],[{text:"Main menu / 返回主页",callback_data:"home"}]];
  return {text:pages[topic] || pages.menu,markup:buttons(rows)};
}

async function adminView(env) {
  const [uCount, bCount, sCount, cCount, okLogs] = await Promise.all([
    env.DB.prepare("SELECT COUNT(*) AS n FROM users").first(),
    env.DB.prepare("SELECT COUNT(*) AS n FROM bots WHERE active = 1").first(),
    env.DB.prepare("SELECT COUNT(*) AS n FROM scripts").first(),
    env.DB.prepare("SELECT COUNT(*) AS n FROM chats WHERE active = 1").first(),
    env.DB.prepare("SELECT COUNT(*) AS n FROM broadcast_logs WHERE ok = 1 AND created_at >= ?")
      .bind(nowSec() - 86400)
      .first()
  ]);

  return {
    text:
      `⚙️ 系统全局运行统计\n\n` +
      `注册用户数: ${Number(uCount?.n || 0)}\n` +
      `运行中子机器人: ${Number(bCount?.n || 0)}\n` +
      `话术总数: ${Number(sCount?.n || 0)}\n` +
      `活跃目标会话: ${Number(cCount?.n || 0)}\n` +
      `近 24h 自动推送成功: ${Number(okLogs?.n || 0)} 条`,
    markup: buttons([[{text:"🔐 面板授权用户",callback_data:"access:list"}],[{ text: "返回主页", callback_data: "home" }]])
  };
}

async function accessView(env) {
  const rows=await env.DB.prepare("SELECT user_id FROM panel_access ORDER BY created_at DESC LIMIT 30").all();
  const restricted=Boolean(String(env.ALLOWED_USER_IDS || "").trim());
  const keyboard=rows.results.map(r=>[{text:`移除 ${r.user_id}`,callback_data:`access:del:${r.user_id}`}]);
  keyboard.push([{text:"➕ 添加授权用户",callback_data:"access:add"}],[{text:"返回系统管理",callback_data:"admin"}]);
  return {text:`🔐 面板授权用户\n\n当前模式：${restricted ? "仅管理员、环境变量名单及此处授权用户可访问" : "开放多用户；请先在 Cloudflare 设置 ALLOWED_USER_IDS 才能限制访问"}。\n此处最多显示最近 30 人；移除不影响环境变量中的授权，也不影响客服访客。\n设置 ADMIN_IDS 里的管理员无法在此删除。`,markup:buttons(keyboard)};
}

async function executeImmediateBroadcast(env, bot) {
  const script = await resolveAutoScript(env, bot);
  if (!script || !hasContent(script)) {
    throw new Error("当前绑定的话术还没有设置内容");
  }
  const token = await decryptToken(bot.token_encrypted, env);
  const sql = `SELECT chat_id FROM chats WHERE bot_id = ? AND active = 1 ${targetFilterSql(bot.auto_target)} ORDER BY updated_at DESC LIMIT 40`;
  const targets = await env.DB.prepare(sql).bind(bot.id).all();
  if (!targets.results.length) {
    throw new Error("当前发送范围内还没有活跃目标（请先向子机器人发 /start 或将子机器人拉入群组/频道）");
  }

  let sent = 0;
  let failed = 0;
  const ts = nowSec();
  for (const row of targets.results) {
    try {
      await sendScript({ env, token, botId: bot.id, chatId: row.chat_id, script });
      sent++;
      await env.DB.prepare("UPDATE chats SET last_sent_at = ?, updated_at = ? WHERE bot_id = ? AND chat_id = ?")
        .bind(ts, ts, bot.id, row.chat_id)
        .run();
    } catch (err) {
      failed++;
      const desc = errorText(err);
      if (/blocked|deactivated|kicked|not found|chat not found|have no rights/i.test(desc)) {
        await env.DB.prepare("UPDATE chats SET active = 0, updated_at = ? WHERE bot_id = ? AND chat_id = ?")
          .bind(ts, bot.id, row.chat_id)
          .run();
      }
    }
  }
  return { sent, failed };
}

// ============================================================================
// 7. 按钮回调路由与消息输入处理
// ============================================================================

async function renderCallback(env, user, data) {
  const uid = user.id;

  if (data === "home") {
    await setState(env, uid, null);
    return { view: await homeView(env, user) };
  }
  if (data === "scripts") {
    await setState(env, uid, null);
    return { view: scriptsHomeView() };
  }
  if (data === "help") return { view: helpView() };
  if (data === "help:en") return { view: englishHelpView() };
  if (data.startsWith("help:en:")) return { view: englishHelpView(data.slice(8)) };
  if (data.startsWith("help:")) return { view: helpView(data.slice(5)) };
  if (data === "admin") {
    if (!isAdmin(env, uid)) return { notice: "无管理员权限", alert: true };
    return { view: await adminView(env) };
  }
  if (data === "bots") {
    await setState(env, uid, null);
    return { view: await botsHomeView(env, uid) };
  }

  if (data === "rule:search") {
    await setState(env,uid,"rule_search");
    return {view:{text:"请输入话术名称或触发词搜索，最多显示 20 条结果。",markup:buttons([[{text:"返回列表",callback_data:"sl:0"}]])}};
  }
  if (data === "rule:export") {
    const result = await env.DB.prepare(`SELECT s.name,s.content,k.keywords,COALESCE(o.enabled,1) enabled,COALESCE(o.mode,'contains') mode,COALESCE(o.priority,0) priority
      FROM scripts s JOIN script_keywords k ON k.script_id=s.id LEFT JOIN rule_options o ON o.script_id=s.id
      WHERE s.owner_id=? ORDER BY s.created_at,s.id`).bind(uid).all();
    if (result.results.length > 100) return {notice:"规则超过100条，请先减少规则数量后导出",alert:true};
    const rules = result.results.map(r=>({name:r.name,content:r.content || "",keywords:JSON.parse(r.keywords || "[]"),enabled:r.enabled,mode:r.mode,priority:r.priority}));
    const content=JSON.stringify({format:"tg-auto-bot-text-rules",version:1,rules},null,2);
    if (new TextEncoder().encode(content).length>150000) return {notice:"导出内容超过150KB，暂无法导出",alert:true};
    const form=new FormData(); form.append("chat_id",String(uid)); form.append("document",new Blob([content],{type:"application/json"}),"客服文字规则.json");
    form.append("caption","文字规则备份：不含媒体、文字格式、链接按钮、机器人密钥或机器人绑定。请妥善保管。");
    await tgApiForm(getMainToken(env),"sendDocument",form);
    return {notice:`已导出 ${rules.length} 条文字规则`};
  }
  if (data === "rule:import") {
    await setState(env,uid,"rule_import");
    return {view:{text:"请发送从本机器人导出的 JSON 文件（最大 150KB，最多 100 条）。导入只新增，不覆盖旧规则；不包含媒体、格式、链接按钮或绑定。导入前会显示预览，需再次确认。",markup:buttons([[{text:"取消",callback_data:"sl:0"}]])}};
  }
  if (data === "rule:import:confirm") {
    const row=await getUser(env,uid); const pending=readStateData(row);
    if (row?.state !== "rule_import_confirm" || !Array.isArray(pending.rules)) return {notice:"导入预览已失效，请重新上传",alert:true};
    const ts=nowSec(), stmts=[];
    for (const r of pending.rules) {
      const id=shortId();
      stmts.push(env.DB.prepare("INSERT INTO scripts(id,owner_id,name,content,created_at,updated_at) VALUES(?,?,?,?,?,?)").bind(id,uid,r.name,r.content,ts,ts));
      stmts.push(env.DB.prepare("INSERT INTO script_keywords(script_id,keywords) VALUES(?,?)").bind(id,JSON.stringify(r.keywords)));
      stmts.push(env.DB.prepare("INSERT INTO rule_options(script_id,enabled,mode,priority) VALUES(?,?,?,?)").bind(id,r.enabled,r.mode,r.priority));
    }
    if (stmts.length) await env.DB.batch(stmts);
    await setState(env,uid,null);
    return {view:await listScriptsView(env,uid,0),notice:`已新增 ${pending.rules.length} 条规则`};
  }

  if (data === "access:list" || data === "access:add" || data.startsWith("access:del:")) {
    if (!isAdmin(env,uid)) return {notice:"仅 ADMIN_IDS 中的管理员可操作",alert:true};
    if (data === "access:add") {
      await setState(env,uid,"access_add");
      return {view:{text:"请输入要授权的 Telegram 数字用户 ID。只有配置了 ALLOWED_USER_IDS 时此名单才用于限制访问。",markup:buttons([[{text:"取消",callback_data:"access:list"}]])}};
    }
    if (data.startsWith("access:del:")) {
      const value=data.slice(11);
      if (!/^\d{1,16}$/.test(value) || !Number.isSafeInteger(Number(value))) return {notice:"用户 ID 无效"};
      await env.DB.prepare("DELETE FROM panel_access WHERE user_id=?").bind(Number(value)).run();
    }
    await setState(env,uid,null);
    return {view:await accessView(env),notice:data.startsWith("access:del:") ? "已移除此处的授权" : undefined};
  }

  if (data === "script:new") {
    await setState(env, uid, "new_script");
    return {
      view: {
        text:
          "请发送新话术名称（1-40 个字符）。\n\n" +
          "这里是给这条话术起一个备注名，方便你在话术列表里区分和绑定机器人。\n" +
          "不要在这里发送广告内容；广告文字、图片和按钮会在下一步编辑。",
        markup: buttons([[{ text: "取消", callback_data: "scripts" }]])
      }
    };
  }

  if (data.startsWith("sl:")) {
    await setState(env, uid, null);
    return { view: await listScriptsView(env, uid, Number(data.slice(3)) || 0) };
  }

  if (data.startsWith("ed:")) {
    const id = data.slice(3);
    if (!(await getScript(env, uid, id))) return { notice: "话术不存在" };
    await setState(env, uid, "editor", { scriptId: id });
    return { view: await editorView(env, uid, id) };
  }

  if (["re:","rm:","rp:"].some(prefix => data.startsWith(prefix))) {
    const id = data.slice(3); const script = await getScript(env,uid,id);
    if (!script) return {notice:"话术不存在"};
    if (data.startsWith("rp:")) {
      await setState(env,uid,"rule_priority",{scriptId:id});
      return {view:{text:"请输入规则优先级整数（-100 到 100），数字越大越优先。相同优先级再按触发词长度、创建时间排序。",markup:buttons([[{text:"返回编辑",callback_data:`ed:${id}`}]])}};
    }
    await env.DB.prepare("INSERT OR IGNORE INTO rule_options(script_id) VALUES(?)").bind(id).run();
    if (data.startsWith("re:")) await env.DB.prepare("UPDATE rule_options SET enabled=1-enabled WHERE script_id=?").bind(id).run();
    else await env.DB.prepare("UPDATE rule_options SET mode=CASE mode WHEN 'contains' THEN 'exact' WHEN 'exact' THEN 'prefix' ELSE 'contains' END WHERE script_id=?").bind(id).run();
    await setState(env,uid,"editor",{scriptId:id});
    return {view:await editorView(env,uid,id),notice:"规则已更新"};
  }

  if (data.startsWith("kw:")) {
    const id = data.slice(3);
    if (!(await getScript(env, uid, id))) return { notice: "话术不存在" };
    await setState(env, uid, "keywords", { scriptId: id });
    return { view: { text: "🔑 设置触发词\n\n请每行发送一个触发词，最多 30 个，每个最多 80 字。发送后会替换此话术的全部旧触发词；发送「清空」删除全部。\n\n不区分英文大小写，可在编辑器切换包含、完全或前缀匹配；先比较优先级，再比较触发词长度，同长度按创建时间排序。匹配规则对你名下所有子机器人生效。", markup: buttons([[{text: "返回编辑", callback_data: `ed:${id}`} ]]) } };
  }

  if (data.startsWith("dn:")) {
    const id = data.slice(3);
    const script = await getScript(env, uid, id);
    await setState(env, uid, null);
    return {
      view: await homeView(env, user),
      preview: script && hasContent(script) ? script : undefined,
      notice: "话术已保存"
    };
  }

  if (data.startsWith("pv:")) {
    const script = await getScript(env, uid, data.slice(3));
    if (!script || !hasContent(script)) return { notice: "请先发送文字或媒体内容" };
    return { preview: script, notice: "已发送预览" };
  }

  if (data.startsWith("ba:")) {
    const id = data.slice(3);
    if (!(await getScript(env, uid, id))) return { notice: "话术不存在" };
    await setState(env, uid, "button_name", { scriptId: id });
    return {
      view: {
        text: "请输入按钮名称（1-64 个字符）。",
        markup: buttons([[{ text: "返回编辑", callback_data: `ed:${id}` }]])
      }
    };
  }

  if (data.startsWith("bl:")) {
    const id = data.slice(3);
    const script = await getScript(env, uid, id);
    if (!script) return { notice: "话术不存在" };
    const nextCols = (Number(script.columns) % 4) + 1;
    await touchScript(env, id, { columns: nextCols });
    return {
      view: await editorView(env, uid, id),
      notice: `按钮排版已切换为：每行 ${nextCols} 个`
    };
  }

  if (data.startsWith("bm:")) {
    const id = data.slice(3);
    const script = await getScript(env, uid, id);
    if (!script) return { notice: "话术不存在" };
    const links = parseLinkButtons(script);
    const rows = links.map((b, i) => [
      { text: `🗑 删除: ${b.text}`, callback_data: `bd:${id}:${i}` }
    ]);
    if (links.length > 1) {
      rows.push([{ text: "清空全部按钮", callback_data: `bclr:${id}`, style: "danger" }]);
    }
    rows.push([{ text: "返回编辑", callback_data: `ed:${id}` }]);
    const detail = links.length
      ? links.map((b, i) => `${i + 1}. ${b.text} → ${b.url}`).join("\n")
      : "当前没有链接按钮。";
    return {
      view: {
        text: `🔗 管理链接按钮\n\n${detail}\n\n点击下方按钮即可删除对应项：`,
        markup: buttons(rows)
      }
    };
  }

  if (data.startsWith("bd:")) {
    const [, id, idxStr] = data.split(":");
    const script = await getScript(env, uid, id);
    if (!script) return { notice: "话术不存在" };
    const links = parseLinkButtons(script);
    links.splice(Number(idxStr), 1);
    await touchScript(env, id, { link_buttons: JSON.stringify(links) });
    await setState(env, uid, "editor", { scriptId: id });
    return { view: await editorView(env, uid, id), notice: "按钮已删除" };
  }

  if (data.startsWith("bclr:")) {
    const id = data.slice(5);
    if (!(await getScript(env, uid, id))) return { notice: "话术不存在" };
    await touchScript(env, id, { link_buttons: "[]" });
    await setState(env, uid, "editor", { scriptId: id });
    return { view: await editorView(env, uid, id), notice: "已清空全部链接按钮" };
  }

  if (data.startsWith("ma:")) {
    const id = data.slice(3);
    if (!(await getScript(env, uid, id))) return { notice: "话术不存在" };
    await setState(env, uid, "media", { scriptId: id });
    return {
      view: {
        text:
          "请发送新的图片或媒体文件。\n\n" +
          "支持图片、MP4、音频、语音、PDF/ZIP，最大 10MB。发送后会覆盖当前媒体；如果带 caption，会同步更新话术文字。",
        markup: buttons([[{ text: "返回编辑", callback_data: `ed:${id}` }]])
      }
    };
  }

  if (data.startsWith("mc:")) {
    const id = data.slice(3);
    if (!(await getScript(env, uid, id))) return { notice: "话术不存在" };
    await touchScript(env, id, {
      media_type: null,
      media_file_id: null,
      media_file_name: null,
      media_mime_type: null
    });
    return { view: await editorView(env, uid, id), notice: "媒体已清除" };
  }

  if (data.startsWith("tc:")) {
    const id = data.slice(3);
    if (!(await getScript(env, uid, id))) return { notice: "话术不存在" };
    await touchScript(env, id, { content: null, entities: null });
    return { view: await editorView(env, uid, id), notice: "文字已清空" };
  }

  if (data.startsWith("sd:")) {
    const id = data.slice(3);
    const script = await getScript(env, uid, id);
    if (!script) return { notice: "话术不存在" };
    if (script.is_default) return { notice: "默认话术不可删除，可直接修改内容", alert: true };
    return {
      view: {
        text: `确定删除话术「${script.name}」吗？\n删除后，绑定它的机器人将自动回退为默认话术。`,
        markup: buttons([
          [
            { text: "确认删除", callback_data: `sdok:${id}`, style: "danger" },
            { text: "返回编辑", callback_data: `ed:${id}` }
          ]
        ])
      }
    };
  }

  if (data.startsWith("sdok:")) {
    const id = data.slice(5);
    const script = await getScript(env, uid, id);
    if (!script || script.is_default) return { notice: "无法删除该话术" };
    await env.DB.prepare("UPDATE bots SET script_id = NULL WHERE owner_id = ? AND script_id = ?").bind(uid, id).run();
    await env.DB.prepare("UPDATE bots SET auto_script_id = NULL WHERE owner_id = ? AND auto_script_id = ?").bind(uid, id).run();
    await env.DB.prepare("DELETE FROM rule_options WHERE script_id = ?").bind(id).run();
    await env.DB.prepare("DELETE FROM script_keywords WHERE script_id = ?").bind(id).run();
    await env.DB.prepare("DELETE FROM scripts WHERE id = ? AND owner_id = ?").bind(id, uid).run();
    await setState(env, uid, null);
    return { view: await listScriptsView(env, uid, 0), notice: "话术已删除" };
  }

  if (data.startsWith("sb:")) {
    const id = data.slice(3);
    const script = await getScript(env, uid, id);
    if (!script) return { notice: "话术不存在" };
    const bots = await env.DB.prepare("SELECT * FROM bots WHERE owner_id = ? ORDER BY created_at ASC")
      .bind(uid)
      .all();
    if (!bots.results.length) {
      return {
        view: {
          text: "你还没有添加访客机器人，请先上传机器人密钥（Token）。",
          markup: buttons([
            [{ text: "上传密钥", callback_data: "bot:add", style: "primary" }],
            [{ text: "返回编辑", callback_data: `ed:${id}` }]
          ])
        }
      };
    }
    await setState(env, uid, "script_bind_bot", { scriptId: id });
    return {
      view: {
        text: `将话术「${script.name}」绑定到哪个机器人？（同时设为回复与自动发送话术）`,
        markup: buttons([
          ...bots.results.map((b) => [{ text: `@${b.username}`, callback_data: `sbb:${b.id}` }]),
          [{ text: "返回编辑", callback_data: `ed:${id}` }]
        ])
      }
    };
  }

  if (data.startsWith("sbb:")) {
    const botId = data.slice(4);
    const current = await getUser(env, uid);
    const { scriptId } = readStateData(current);
    if (!scriptId || !(await getScript(env, uid, scriptId)) || !(await getBot(env, uid, botId))) {
      return { notice: "绑定状态已过期，请重试" };
    }
    await env.DB.prepare(
      "UPDATE bots SET script_id = ?, auto_script_id = ?, updated_at = ? WHERE id = ? AND owner_id = ?"
    )
      .bind(scriptId, scriptId, nowSec(), botId, uid)
      .run();
    await setState(env, uid, "editor", { scriptId });
    return { view: await editorView(env, uid, scriptId), notice: "已成功绑定到机器人" };
  }

  if (data === "bot:add") {
    await setState(env, uid, "bot_token");
    return {
      view: {
        text:
          "🔑 请发送由 @BotFather 提供的机器人密钥（Bot Token）。\n\n" +
          "格式示例:\n123456789:AAHxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx\n\n" +
          "• 支持直接转发 @BotFather 的创建成功消息\n" +
          "• 支持一次发送多行 Token 批量添加多个机器人\n" +
          "• 密钥采用 AES-256-GCM 加密存储并自动完成 Webhook 绑定",
        markup: buttons([[{ text: "取消", callback_data: "home" }]])
      }
    };
  }

  if (data.startsWith("bo:")) {
    await setState(env, uid, null);
    return { view: await botDetailView(env, uid, data.slice(3)) };
  }

  if (data.startsWith("btog:")) {
    const botId = data.slice(5);
    const bot = await getBot(env, uid, botId);
    if (!bot) return { notice: "机器人不存在" };
    const next = bot.active ? 0 : 1;
    await env.DB.prepare("UPDATE bots SET active = ?, updated_at = ? WHERE id = ?").bind(next, nowSec(), botId).run();
    return { view: await botDetailView(env, uid, botId), notice: next ? "机器人已启用" : "机器人已停用" };
  }

  if (data.startsWith("br:")) {
    const botId = data.slice(3);
    const bot = await getBot(env, uid, botId);
    if (!bot) return { notice: "机器人不存在" };
    const next = bot.reply_enabled ? 0 : 1;
    await env.DB.prepare("UPDATE bots SET reply_enabled = ?, updated_at = ? WHERE id = ?").bind(next, nowSec(), botId).run();
    return {
      view: await botDetailView(env, uid, botId),
      notice: next ? "被动自动回复已开启" : "被动自动回复已关闭"
    };
  }

  if (data.startsWith("guest:")) {
    const id = data.slice(6); const bot = await getBot(env, uid, id);
    if (!bot) return {notice: "机器人不存在"};
    const row = await env.DB.prepare("SELECT guest_enabled FROM bot_options WHERE bot_id = ?").bind(id).first();
    const next = row?.guest_enabled === 0 ? 1 : 0;
    await env.DB.prepare("INSERT INTO bot_options(bot_id, guest_enabled) VALUES(?, ?) ON CONFLICT(bot_id) DO UPDATE SET guest_enabled=excluded.guest_enabled").bind(id,next).run();
    return {view: await botDetailView(env,uid,id), notice: next ? "访客模式已开启（还需在 BotFather 开启）" : "访客模式已关闭"};
  }
  if (data.startsWith("diag:")) {
    const id = data.slice(5); const bot = await getBot(env, uid, id);
    if (!bot) return {notice:"机器人不存在"};
    try {
      const token = await decryptToken(bot.token_encrypted,env);
      const [me, wh] = await Promise.all([tgApi(token,"getMe"), tgApi(token,"getWebhookInfo")]);
      const last = await env.DB.prepare("SELECT ok,error,created_at FROM broadcast_logs WHERE bot_id=? ORDER BY created_at DESC LIMIT 1").bind(id).first();
      const lastReplyError = await env.DB.prepare("SELECT kind,error,created_at FROM reply_errors WHERE bot_id=? ORDER BY created_at DESC LIMIT 1").bind(id).first();
      return { view: { text: `🔎 @${bot.username} 运行诊断\n\nWebhook: ${wh.url ? "已设置" : "未设置"}\n待处理更新: ${wh.pending_update_count || 0}\nTelegram 最近错误: ${wh.last_error_message || "无"}\nBotFather 访客能力: ${me.supports_guest_queries ? "已开启" : "未开启或 Telegram 未返回"}\n群隐私模式: ${me.can_read_all_group_messages ? "已关闭" : "开启或未返回"}\n最近定时发送: ${last ? (last.ok ? "成功" : `失败：${String(last.error || "未知").slice(0,200)}`) : "无记录"}\n最近客服错误: ${lastReplyError ? `${lastReplyError.kind}：${lastReplyError.error}` : "无记录"}\n\n注意：Webhook 已设置不代表地址一定正确；访客模式还需在面板中开启。`, markup: buttons([[{text:"返回机器人",callback_data:`bo:${id}`}]]) } };
    } catch(err) { return {notice:`诊断失败：${errorText(err).slice(0,120)}`,alert:true}; }
  }

  if (data.startsWith("bg:")) {
    const botId = data.slice(3);
    const bot = await getBot(env, uid, botId);
    if (!bot) return { notice: "机器人不存在" };
    const order = ["welcome", "all", "off"];
    const next = order[(order.indexOf(bot.group_mode) + 1) % order.length];
    await env.DB.prepare("UPDATE bots SET group_mode = ?, updated_at = ? WHERE id = ?").bind(next, nowSec(), botId).run();
    return { view: await botDetailView(env, uid, botId), notice: `群聊回复模式：${groupModeLabel(next)}` };
  }

  if (data.startsWith("btg:")) {
    const botId = data.slice(4);
    const bot = await getBot(env, uid, botId);
    if (!bot) return { notice: "机器人不存在" };
    const order = ["all", "groups", "private"];
    const next = order[(order.indexOf(bot.auto_target) + 1) % order.length];
    await env.DB.prepare("UPDATE bots SET auto_target = ?, updated_at = ? WHERE id = ?").bind(next, nowSec(), botId).run();
    return { view: await botDetailView(env, uid, botId), notice: `自动发送范围：${targetModeLabel(next)}` };
  }

  if (data.startsWith("ba_on:")) {
    const botId = data.slice(6);
    const bot = await getBot(env, uid, botId);
    if (!bot) return { notice: "机器人不存在" };
    if (!bot.auto_enabled) {
      const script = await resolveAutoScript(env, bot);
      if (!script || !hasContent(script)) {
        return { notice: "请先为话术设置文字或图片内容后再开启定时发送", alert: true };
      }
    }
    const next = bot.auto_enabled ? 0 : 1;
    await env.DB.prepare("UPDATE bots SET auto_enabled = ?, updated_at = ? WHERE id = ?").bind(next, nowSec(), botId).run();
    return {
      view: await botDetailView(env, uid, botId),
      notice: next ? `已开启定时发送！每 ${intervalText(bot.auto_interval)} 自动推送` : "已关闭定时自动发送"
    };
  }

  if (data.startsWith("bi:")) {
    const botId = data.slice(3);
    const bot = await getBot(env, uid, botId);
    if (!bot) return { notice: "机器人不存在" };
    return { view: intervalPickerView(botId, bot.auto_interval) };
  }

  if (data.startsWith("bis:")) {
    const [, botId, minStr] = data.split(":");
    const mins = Number(minStr);
    if (!mins || !(await getBot(env, uid, botId))) return { notice: "参数无效" };
    await env.DB.prepare("UPDATE bots SET auto_interval = ?, updated_at = ? WHERE id = ?")
      .bind(mins * 60, nowSec(), botId)
      .run();
    return { view: await botDetailView(env, uid, botId), notice: `发送间隔已设为 ${intervalText(mins * 60)}` };
  }

  if (data.startsWith("bic:")) {
    const botId = data.slice(4);
    if (!(await getBot(env, uid, botId))) return { notice: "机器人不存在" };
    await setState(env, uid, "interval", { botId });
    return {
      view: {
        text: "请发送自定义自动发送间隔（纯数字，单位：分钟，范围 5 - 10080）：\n\n例如发送 60 代表每 1 小时发送一次。",
        markup: buttons([[{ text: "取消", callback_data: `bo:${botId}` }]])
      }
    };
  }

  if (data.startsWith("bs:")) {
    const [, botId, kind] = data.split(":");
    const bot = await getBot(env, uid, botId);
    if (!bot) return { notice: "机器人不存在" };
    const mode = kind === "auto" ? "auto" : "reply";
    await setState(env, uid, "bot_bind_script", { botId, mode });
    const scripts = await env.DB.prepare(
      "SELECT * FROM scripts WHERE owner_id = ? ORDER BY is_default DESC, created_at ASC"
    )
      .bind(uid)
      .all();

    const rows = scripts.results.map((s) => [
      { text: `${s.name}${hasContent(s) ? "" : "（未设置）"}`, callback_data: `bss:${s.id}` }
    ]);
    if (mode === "auto") {
      rows.push([{ text: "🔄 跟随回复话术", callback_data: "bss:follow" }]);
    }
    rows.push([{ text: "返回机器人设置", callback_data: `bo:${botId}` }]);

    return {
      view: {
        text:
          mode === "auto"
            ? `请选择 @${bot.username} 定时自动发送 / 群发要使用的话术：`
            : `请选择 @${bot.username} 被动触发回复要使用的话术：`,
        markup: buttons(rows)
      }
    };
  }

  if (data.startsWith("bss:")) {
    const targetScript = data.slice(4);
    const current = await getUser(env, uid);
    const { botId, mode } = readStateData(current);
    if (!botId || !(await getBot(env, uid, botId))) return { notice: "状态已失效，请重新操作" };

    if (mode === "auto") {
      if (targetScript !== "follow" && !(await getScript(env, uid, targetScript))) {
        return { notice: "话术不存在" };
      }
      await env.DB.prepare("UPDATE bots SET auto_script_id = ?, updated_at = ? WHERE id = ?")
        .bind(targetScript === "follow" ? null : targetScript, nowSec(), botId)
        .run();
    } else {
      const chosen = await getScript(env, uid, targetScript);
      if (!chosen) return { notice: "话术不存在" };
      await env.DB.prepare("UPDATE bots SET script_id = ?, updated_at = ? WHERE id = ?")
        .bind(chosen.is_default ? null : chosen.id, nowSec(), botId)
        .run();
    }
    await setState(env, uid, null);
    return { view: await botDetailView(env, uid, botId), notice: "话术绑定已更新" };
  }

  if (data.startsWith("bc:")) {
    const [, botId, pageStr] = data.split(":");
    await setState(env, uid, null);
    return { view: await botChatsView(env, uid, botId, Number(pageStr) || 0) };
  }

  if (data.startsWith("baddc:")) {
    const botId = data.slice(6);
    const bot = await getBot(env, uid, botId);
    if (!bot) return { notice: "机器人不存在" };
    await setState(env, uid, "add_chat", { botId });
    return {
      view: {
        text:
          `请发送要加入 @${bot.username} 自动发送列表的频道或群组标识：\n\n` +
          `• 公开频道/群组：直接发 @username（例如 @mychannel）\n` +
          `• 私密频道/群组：发送以 -100 开头的数字 ID（例如 -1001234567890）\n\n` +
          `请先确保 @${bot.username} 已被拉入该群组或设为该频道管理员。`,
        markup: buttons([[{ text: "返回群组/频道列表", callback_data: `bc:${botId}:0` }]])
      }
    };
  }

  if (data.startsWith("brmc:")) {
    const [, botId, chatIdStr] = data.split(":");
    if (!(await getBot(env, uid, botId))) return { notice: "机器人不存在" };
    await env.DB.prepare("UPDATE chats SET active = 0, updated_at = ? WHERE bot_id = ? AND chat_id = ?")
      .bind(nowSec(), botId, Number(chatIdStr))
      .run();
    return { view: await botChatsView(env, uid, botId, 0), notice: "已从发送列表移除" };
  }

  if (data.startsWith("btest:")) {
    const botId = data.slice(6);
    const bot = await getBot(env, uid, botId);
    if (!bot) return { notice: "机器人不存在" };
    const script = await resolveReplyScript(env, bot);
    if (!script || !hasContent(script)) return { notice: "绑定的话术还没有内容", alert: true };
    try {
      const childToken = await decryptToken(bot.token_encrypted, env);
      await sendScript({ env, token: childToken, botId: bot.id, chatId: uid, script });
      return { view: await botDetailView(env, uid, botId), notice: `测试成功！@${bot.username} 已向你发送消息` };
    } catch (err) {
      const desc = errorText(err);
      if (/chat not found|bot can't initiate|forbidden/i.test(desc)) {
        return { notice: `请先在 Telegram 打开 @${bot.username} 点一次 /start，再点击测试！`, alert: true };
      }
      return { notice: `发送失败：${desc}`, alert: true };
    }
  }

  if (data.startsWith("bpush:")) {
    const botId = data.slice(6);
    const bot = await getBot(env, uid, botId);
    if (!bot) return { notice: "机器人不存在" };
    try {
      const res = await executeImmediateBroadcast(env, bot);
      return {
        view: await botDetailView(env, uid, botId),
        notice: `群发完成！成功 ${res.sent} 个，失败 ${res.failed} 个`,
        alert: true
      };
    } catch (err) {
      return { notice: errorText(err), alert: true };
    }
  }

  if (data.startsWith("bdel:")) {
    const botId = data.slice(5);
    const bot = await getBot(env, uid, botId);
    if (!bot) return { notice: "机器人不存在" };
    return {
      view: {
        text: `确定解绑并删除 @${bot.username} 吗？\n删除后将停止该机器人的自动回复与定时群发。`,
        markup: buttons([
          [
            { text: "确认删除", callback_data: `bdok:${botId}`, style: "danger" },
            { text: "取消", callback_data: `bo:${botId}` }
          ]
        ])
      }
    };
  }

  if (data.startsWith("bdok:")) {
    const botId = data.slice(5);
    const bot = await getBot(env, uid, botId);
    if (!bot) return { notice: "机器人不存在" };
    try {
      const childToken = await decryptToken(bot.token_encrypted, env);
      await tgApi(childToken, "deleteWebhook");
    } catch {
      // 忽略已失效 Token
    }
    for (const table of ["bot_options","schedule_leases","guest_rate","update_receipts","reply_errors"]) {
      const field = table === "update_receipts" ? "bot_key" : "bot_id";
      await env.DB.prepare(`DELETE FROM ${table} WHERE ${field} = ?`).bind(botId).run();
    }
    await env.DB.prepare("DELETE FROM media_cache WHERE bot_id = ?").bind(botId).run();
    await env.DB.prepare("DELETE FROM chats WHERE bot_id = ?").bind(botId).run();
    await env.DB.prepare("DELETE FROM bots WHERE id = ? AND owner_id = ?").bind(botId, uid).run();
    return { view: await botsHomeView(env, uid), notice: "机器人已解绑删除" };
  }

  return { notice: "未知操作，请发送 /start 返回主页" };
}

function extractMedia(message) {
  if (message.photo?.length) {
    const photo = message.photo[message.photo.length - 1];
    return {
      type: "photo",
      fileId: photo.file_id,
      size: photo.file_size,
      fileName: "photo.jpg",
      mimeType: "image/jpeg"
    };
  }
  for (const type of ["video", "animation", "audio", "voice", "document"]) {
    const media = message[type];
    if (media) {
      return {
        type,
        fileId: media.file_id,
        size: media.file_size,
        fileName: media.file_name,
        mimeType: media.mime_type
      };
    }
  }
  return null;
}

async function handleBotTokensUpload(env, user, chatId, rawText, request) {
  const mainToken = getMainToken(env);
  const matches = Array.from(String(rawText).matchAll(/\b(\d{6,14}:[A-Za-z0-9_-]{25,})\b/g)).map((m) => m[1]);
  const uniqueTokens = Array.from(new Set(matches));

  if (!uniqueTokens.length) {
    await sendText(
      mainToken,
      chatId,
      "未识别到有效的 Bot Token。\n请发送类似 123456789:AAHxxxxx 的完整密钥，或直接转发 @BotFather 的消息。",
      buttons([[{ text: "取消", callback_data: "home" }]])
    );
    return;
  }

  const origin = String(env.BASE_URL || new URL(request.url).origin).replace(/\/$/, "");
  const webhookSecret = await getWebhookSecret(env);
  const added = [];
  const errors = [];

  for (const token of uniqueTokens.slice(0, 10)) {
    try {
      const me = await tgApi(token, "getMe");
      if (!me.id || !me.username) throw new Error("无法读取机器人信息");
      if (mainToken.startsWith(`${me.id}:`)) {
        errors.push(`@${me.username}: 不能将主控制机器人作为访客子机器人添加`);
        continue;
      }
      const duplicate = await env.DB.prepare(
        "SELECT owner_id, username FROM bots WHERE telegram_bot_id = ?"
      )
        .bind(me.id)
        .first();
      if (duplicate) {
        errors.push(
          duplicate.owner_id === user.id
            ? `@${me.username}: 你已经添加过该机器人了`
            : `@${me.username}: 该机器人已被其他账号绑定`
        );
        continue;
      }

      const id = newUuid();
      const encrypted = await encryptToken(token, env);
      const ts = nowSec();
      await tgApi(token, "setWebhook", {
        url: `${origin}/webhook/bot/${id}`,
        secret_token: webhookSecret,
        allowed_updates: ["message", "channel_post", "my_chat_member", "guest_message"],
        drop_pending_updates: false
      });
      await env.DB.prepare(
        `INSERT INTO bots(id, owner_id, telegram_bot_id, username, first_name, token_encrypted, created_at, updated_at)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?)`
      )
        .bind(id, user.id, me.id, me.username, me.first_name || null, encrypted, ts, ts)
        .run();

      const row = await getBot(env, user.id, id);
      if (row) added.push(row);
    } catch (err) {
      errors.push(errorText(err));
    }
  }

  if (added.length > 0) {
    await setState(env, user.id, null);
    if (added.length === 1 && errors.length === 0) {
      const detail = await botDetailView(env, user.id, added[0].id);
      await sendText(mainToken, chatId, `✅ 成功添加访客机器人 @${added[0].username}！\n\n${detail.text}`, detail.markup);
      return;
    }
    const listView = await botsHomeView(env, user.id);
    const summary =
      `✅ 成功添加 ${added.length} 个机器人：${added.map((b) => `@${b.username}`).join("、")}` +
      (errors.length ? `\n⚠️ 部分失败：\n${errors.join("\n")}` : "");
    await sendText(mainToken, chatId, `${summary}\n\n${listView.text}`, listView.markup);
  } else {
    await sendText(
      mainToken,
      chatId,
      `❌ 添加失败：\n${errors.join("\n")}\n\n请检查 Token 是否正确且未被撤销。`,
      buttons([[{ text: "取消", callback_data: "home" }]])
    );
  }
}

async function handleMainMessage(env, message, request) {
  const user = message.from;
  if (!user || user.is_bot || message.chat.type !== "private") return;

  const token = getMainToken(env);
  if (!(await isUserAllowed(env, user.id))) {
    await sendText(token, message.chat.id, "⛔ 当前机器人仅限授权用户使用。");
    return;
  }

  const userRow = await upsertUser(env, user);
  if (userRow.status === "banned" && !isAdmin(env, user.id)) {
    await sendText(token, message.chat.id, "⛔ 你的账号已被限制使用。");
    return;
  }

  const text = message.text?.trim() || "";
  if (text === "/start" || text.startsWith("/start ") || text === "/menu") {
    await setState(env, user.id, null);
    const view = await homeView(env, user);
    await sendText(token, message.chat.id, view.text, view.markup);
    return;
  }
  if (text === "/cancel") {
    await setState(env, user.id, null);
    const view = await homeView(env, user);
    await sendText(token, message.chat.id, `已取消当前输入。\n\n${view.text}`, view.markup);
    return;
  }
  if (text === "/help_en") { const view = englishHelpView(); await sendText(token, message.chat.id, view.text, view.markup); return; }
  if (text === "/help") {
    const view = helpView();
    await sendText(token, message.chat.id, view.text, view.markup);
    return;
  }
  if (text === "/admin" && isAdmin(env, user.id)) {
    const view = await adminView(env);
    await sendText(token, message.chat.id, view.text, view.markup);
    return;
  }

  const data = readStateData(userRow);

  if (userRow.state === "access_add") {
    if (!isAdmin(env,user.id)) { await setState(env,user.id,null); return; }
    if (!/^\d{1,16}$/.test(text) || !Number.isSafeInteger(Number(text)) || Number(text)<=0) { await sendText(token,message.chat.id,"请输入有效的 Telegram 数字用户 ID。"); return; }
    await env.DB.prepare("INSERT OR IGNORE INTO panel_access(user_id,added_by,created_at) VALUES(?,?,?)").bind(Number(text),user.id,nowSec()).run();
    await setState(env,user.id,null); const view=await accessView(env); await sendText(token,message.chat.id,`✅ 已添加授权。\n\n${view.text}`,view.markup); return;
  }

  if (userRow.state === "rule_search") {
    if (!text || text.length > 80) { await sendText(token,message.chat.id,"请输入 1—80 字的搜索词。"); return; }
    const rows=await env.DB.prepare(`SELECT s.id,s.name,k.keywords FROM scripts s LEFT JOIN script_keywords k ON k.script_id=s.id WHERE s.owner_id=? AND (instr(lower(s.name),lower(?))>0 OR instr(lower(COALESCE(k.keywords,'')),lower(?))>0) ORDER BY s.created_at,s.id LIMIT 20`).bind(user.id,text,text).all();
    const opts=rows.results.map(r=>[{text:r.name,callback_data:`ed:${r.id}`}]); opts.push([{text:"重新搜索",callback_data:"rule:search"},{text:"返回列表",callback_data:"sl:0"}]);
    await setState(env,user.id,null); await sendText(token,message.chat.id,`🔎 搜索结果：${rows.results.length} 条（最多显示 20 条）`,buttons(opts)); return;
  }
  if (userRow.state === "rule_import") {
    const doc=message.document;
    if (!doc?.file_id || !doc.file_size || doc.file_size>150000) { await sendText(token,message.chat.id,"请发送不超过 150KB 的 JSON 文件（作为文件发送）。"); return; }
    try {
      const f=await tgApi(token,"getFile",{file_id:doc.file_id});
      if (!f.file_path || Number(f.file_size || 0)>150000) throw new Error("文件过大或无法读取");
      const response=await fetch(`https://api.telegram.org/file/bot${token}/${f.file_path}`);
      if (!response.ok) throw new Error("下载文件失败");
      const raw=await response.arrayBuffer(); if (raw.byteLength>150000) throw new Error("文件超过 150KB");
      const parsed=JSON.parse(new TextDecoder().decode(raw));
      if (parsed.format!=="tg-auto-bot-text-rules" || parsed.version!==1 || !Array.isArray(parsed.rules) || parsed.rules.length>100 || parsed.rules.length===0) throw new Error("不是支持的备份文件，或规则数不在 1—100 条");
      const rules=parsed.rules.map(r=>{
        if (!r || typeof r.name!=="string" || !r.name.trim() || r.name.length>40 || typeof r.content!=="string" || r.content.length>4096 || !Array.isArray(r.keywords) || r.keywords.length>30 || r.keywords.some(w=>typeof w!=="string" || !w.trim() || w.length>80) || !["contains","exact","prefix"].includes(r.mode) || ![0,1].includes(r.enabled) || !Number.isInteger(r.priority) || r.priority < -100 || r.priority>100) throw new Error("规则格式不合法，请使用本机器人导出的文件");
        return {name:r.name.trim(),content:r.content,keywords:[...new Set(r.keywords.map(w=>w.trim().toLowerCase()))],mode:r.mode,enabled:r.enabled,priority:r.priority};
      });
      await setState(env,user.id,"rule_import_confirm",{rules});
      await sendText(token,message.chat.id,`📥 导入预览：将新增 ${rules.length} 条文字规则，不覆盖现有内容。\n\n${rules.slice(0,10).map(r=>`• ${r.name}（${r.keywords.length} 个触发词）`).join("\n")}${rules.length>10?"\n…":""}\n\n不包含媒体、文字格式、按钮和机器人绑定。请确认。`,buttons([[{text:"确认新增",callback_data:"rule:import:confirm",style:"success"},{text:"取消",callback_data:"sl:0"}]]));
    } catch(err) { await sendText(token,message.chat.id,`❌ 导入失败：${errorText(err).slice(0,150)}`); }
    return;
  }

  if (userRow.state === "rule_priority") {
    const script = await getScript(env,user.id,data.scriptId);
    if (!script) { await setState(env,user.id,null); return; }
    if (!/^-?\d+$/.test(text) || Number(text)<-100 || Number(text)>100) { await sendText(token,message.chat.id,"请输入 -100 到 100 的整数。"); return; }
    await env.DB.prepare("INSERT INTO rule_options(script_id,priority) VALUES(?,?) ON CONFLICT(script_id) DO UPDATE SET priority=excluded.priority").bind(script.id,Number(text)).run();
    await setState(env,user.id,"editor",{scriptId:script.id});
    const view=await editorView(env,user.id,script.id); await sendText(token,message.chat.id,`✅ 优先级已保存。\n\n${view.text}`,view.markup); return;
  }

  if (userRow.state === "keywords") {
    const script = await getScript(env, user.id, data.scriptId);
    if (!script) { await setState(env, user.id, null); await sendText(token, message.chat.id, "话术不存在。"); return; }
    if (message.text === undefined || !text) { await sendText(token, message.chat.id, "请发送文字触发词，每行一个；或发送清空。"); return; }
    const words = text === "清空" ? [] : [...new Set(message.text.split(/\r?\n/).map(x => x.trim().toLowerCase()).filter(Boolean))];
    if (words.length > 30 || words.some(x => x.length > 80)) { await sendText(token, message.chat.id, "最多 30 个触发词，每个不超过 80 字，请重新发送。"); return; }
    await env.DB.prepare("INSERT INTO script_keywords(script_id, keywords) VALUES(?, ?) ON CONFLICT(script_id) DO UPDATE SET keywords = excluded.keywords").bind(script.id, JSON.stringify(words)).run();
    await setState(env, user.id, "editor", { scriptId: script.id });
    const view = await editorView(env, user.id, script.id);
    await sendText(token, message.chat.id, `✅ 触发词已保存（${words.length} 个）。\n\n${view.text}`, view.markup);
    return;
  }

  if (userRow.state === "new_script") {
    if (!text || text.length > 40 || text.startsWith("/")) {
      await sendText(
        token,
        message.chat.id,
        "请发送 1-40 个字符的话术名称（不要以 / 开头）：",
        buttons([[{ text: "取消", callback_data: "scripts" }]])
      );
      return;
    }
    const id = shortId();
    const ts = nowSec();
    await env.DB.prepare(
      "INSERT INTO scripts(id, owner_id, name, is_default, created_at, updated_at) VALUES(?, ?, ?, 0, ?, ?)"
    )
      .bind(id, user.id, text, ts, ts)
      .run();
    await setState(env, user.id, "editor", { scriptId: id });
    const view = await editorView(env, user.id, id);
    await sendText(token, message.chat.id, view.text, view.markup);
    return;
  }

  if (userRow.state === "button_name" && data.scriptId) {
    const script = await getScript(env, user.id, data.scriptId);
    if (!script) {
      await setState(env, user.id, null);
      return;
    }
    // 支持 "按钮名 | 链接" 批量添加
    if (text.includes("\n") || /\s+[|-]\s+(https?:\/\/|tg:\/\/|t\.me\/|@)/i.test(text)) {
      const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const existing = parseLinkButtons(script);
      let addedCount = 0;
      for (const line of lines) {
        const sep = line.match(/^(.+?)\s*[|\-—]\s*(\S+)$/);
        if (!sep) continue;
        const bName = sep[1].trim();
        const bUrl = normalizeButtonUrl(sep[2]);
        if (bName && bName.length <= 64 && bUrl && existing.length < 20) {
          existing.push({ text: bName, url: bUrl });
          addedCount++;
        }
      }
      if (addedCount > 0) {
        await touchScript(env, script.id, { link_buttons: JSON.stringify(existing) });
        await setState(env, user.id, "editor", { scriptId: script.id });
        const view = await editorView(env, user.id, script.id);
        await sendText(token, message.chat.id, `✅ 已批量添加 ${addedCount} 个链接按钮！\n\n${view.text}`, view.markup);
        return;
      }
    }

    if (!text || text.length > 64 || text.startsWith("/")) {
      await sendText(
        token,
        message.chat.id,
        "请输入按钮名称（1-64 个字符）。",
        buttons([[{ text: "返回编辑", callback_data: `ed:${script.id}` }]])
      );
      return;
    }
    await setState(env, user.id, "button_url", { scriptId: script.id, buttonName: text });
    await sendText(
      token,
      message.chat.id,
      `请输入按钮「${text}」的跳转链接。\n\n支持 https://、http://、tg:// 链接，也可直接发送 t.me/xxx 或 @用户名。`,
      buttons([[{ text: "返回编辑", callback_data: `ed:${script.id}` }]])
    );
    return;
  }

  if (userRow.state === "button_url" && data.scriptId && data.buttonName) {
    const script = await getScript(env, user.id, data.scriptId);
    if (!script) {
      await setState(env, user.id, null);
      return;
    }
    const normalized = normalizeButtonUrl(text);
    if (!normalized) {
      await sendText(
        token,
        message.chat.id,
        "链接格式不正确，请发送以 https://、http://、tg:// 开头的链接，或 t.me/xxx、@用户名：",
        buttons([[{ text: "返回编辑", callback_data: `ed:${script.id}` }]])
      );
      return;
    }
    const links = parseLinkButtons(script);
    if (links.length >= 20) {
      await sendText(token, message.chat.id, "每条话术最多支持 20 个链接按钮。");
      return;
    }
    links.push({ text: data.buttonName, url: normalized });
    await touchScript(env, script.id, { link_buttons: JSON.stringify(links) });
    await setState(env, user.id, "editor", { scriptId: script.id });
    const view = await editorView(env, user.id, script.id);
    await sendText(token, message.chat.id, view.text, view.markup);
    return;
  }

  if (userRow.state === "bot_token") {
    await handleBotTokensUpload(env, user, message.chat.id, text, request);
    return;
  }

  if (userRow.state === "interval" && data.botId) {
    const minutes = Number(text);
    if (!Number.isInteger(minutes) || minutes < 5 || minutes > 10080) {
      await sendText(
        token,
        message.chat.id,
        "请输入 5 到 10080 之间的整数（单位：分钟）：",
        buttons([[{ text: "取消", callback_data: `bo:${data.botId}` }]])
      );
      return;
    }
    if (await getBot(env, user.id, data.botId)) {
      await env.DB.prepare("UPDATE bots SET auto_interval = ?, updated_at = ? WHERE id = ?")
        .bind(minutes * 60, nowSec(), data.botId)
        .run();
    }
    await setState(env, user.id, null);
    const view = await botDetailView(env, user.id, data.botId);
    await sendText(token, message.chat.id, view.text, view.markup);
    return;
  }

  if (userRow.state === "add_chat" && data.botId) {
    const bot = await getBot(env, user.id, data.botId);
    if (!bot) {
      await setState(env, user.id, null);
      return;
    }
    const rawTarget = text.replace(/^https?:\/\/(t\.me|telegram\.me)\//i, "@");
    if (!/^(@[A-Za-z0-9_]{4,64}|-100\d{5,20}|-\d{5,20})$/.test(rawTarget)) {
      await sendText(
        token,
        message.chat.id,
        "格式不正确！请发送 @频道或群组用户名，或以 -100 开头的群组/频道数字 ID：",
        buttons([[{ text: "返回", callback_data: `bc:${bot.id}:0` }]])
      );
      return;
    }
    try {
      const childToken = await decryptToken(bot.token_encrypted, env);
      const chatInfo = await tgApi(childToken, "getChat", {
        chat_id: rawTarget.startsWith("-") ? Number(rawTarget) : rawTarget
      });
      await upsertChat(env, bot.id, chatInfo, 1);
      await setState(env, user.id, null);
      const view = await botChatsView(env, user.id, bot.id, 0);
      await sendText(
        token,
        message.chat.id,
        `✅ 已成功添加「${chatInfo.title || chatInfo.username || chatInfo.id}」！\n\n${view.text}`,
        view.markup
      );
    } catch (err) {
      await sendText(
        token,
        message.chat.id,
        `❌ 无法访问该群组或频道：${errorText(err)}\n\n请确认已将 @${bot.username} 拉入群组或添加为频道管理员。`,
        buttons([[{ text: "返回", callback_data: `bc:${bot.id}:0` }]])
      );
    }
    return;
  }

  if (userRow.state === "media" && data.scriptId) {
    const script = await getScript(env, user.id, data.scriptId);
    if (!script) {
      await setState(env, user.id, null);
      return;
    }
    const media = extractMedia(message);
    if (!media) {
      await sendText(
        token,
        message.chat.id,
        "请发送图片、MP4、音频、语音或 PDF/ZIP 文件（最大 10MB）：",
        buttons([[{ text: "返回编辑", callback_data: `ed:${script.id}` }]])
      );
      return;
    }
    if (media.size && media.size > 10 * 1024 * 1024) {
      await sendText(token, message.chat.id, "文件超过 10MB 限制，请压缩后重新发送。");
      return;
    }
    const fields = {
      media_type: media.type,
      media_file_id: media.fileId,
      media_file_name: media.fileName || null,
      media_mime_type: media.mimeType || null
    };
    if (message.caption !== undefined) {
      fields.content = message.caption;
      fields.entities = JSON.stringify(message.caption_entities || []);
    }
    await touchScript(env, script.id, fields);
    await setState(env, user.id, "editor", { scriptId: script.id });
    const view = await editorView(env, user.id, script.id);
    await sendText(token, message.chat.id, view.text, view.markup);
    return;
  }

  if (userRow.state === "editor" && data.scriptId) {
    const script = await getScript(env, user.id, data.scriptId);
    if (!script) {
      await setState(env, user.id, null);
      return;
    }
    const media = extractMedia(message);
    if (media) {
      if (media.size && media.size > 10 * 1024 * 1024) {
        await sendText(token, message.chat.id, "文件超过 10MB 限制，请压缩后重新发送。");
        return;
      }
      const fields = {
        media_type: media.type,
        media_file_id: media.fileId,
        media_file_name: media.fileName || null,
        media_mime_type: media.mimeType || null
      };
      if (message.caption !== undefined) {
        fields.content = message.caption;
        fields.entities = JSON.stringify(message.caption_entities || []);
      }
      await touchScript(env, script.id, fields);
    } else if (message.text !== undefined && !text.startsWith("/")) {
      if (message.text.length > 4096) {
        await sendText(token, message.chat.id, "文字长度不能超过 4096 个字符。");
        return;
      }
      await touchScript(env, script.id, {
        content: message.text,
        entities: JSON.stringify(message.entities || [])
      });
    } else {
      await sendText(token, message.chat.id, "直接发送文字或图片/媒体即可更新话术；发送 /cancel 返回主页。");
      return;
    }
    const view = await editorView(env, user.id, script.id);
    await sendText(token, message.chat.id, view.text, view.markup);
    return;
  }

  const view = await homeView(env, user);
  await sendText(token, message.chat.id, view.text, view.markup);
}

async function handleMainUpdate(env, update, request, earlyAck) {
  const mainToken = getMainToken(env);
  if (update.message) {
    await handleMainMessage(env, update.message, request);
    return;
  }
  const callback = update.callback_query;
  if (!callback?.data || !callback.message) return;
  // ACK 只控制客户端转圈，不代表操作成功；权限检查和具体处理仍会继续。
  await (earlyAck || answerCallback(mainToken, callback.id));
  if (callback.message.chat?.type !== "private" || callback.message.chat.id !== callback.from.id) return;

  if (!(await isUserAllowed(env, callback.from.id))) {
    await sendText(mainToken, callback.from.id, "⛔ 无使用权限。");
    return;
  }
  const userRow = await getUser(env, callback.from.id) || await upsertUser(env, callback.from);
  if (userRow.status === "banned" && !isAdmin(env, callback.from.id)) {
    await sendText(mainToken, callback.from.id, "⛔ 账号已受限。");
    return;
  }

  const slow = callback.data.startsWith("bpush:") || callback.data.startsWith("btest:") ||
    callback.data.startsWith("pv:") || callback.data === "rule:export" || callback.data.startsWith("diag:") ||
    callback.data === "rule:import:confirm";
  let progressId = null;
  if (slow) {
    try {
      const progress = await tgApi(mainToken, "sendMessage", {
        chat_id: callback.from.id,
        text: callback.data.startsWith("bpush:") ? "⏳ 正在群发，请勿重复点击；完成后会显示结果。" : "⏳ 正在处理，请稍候。"
      });
      progressId = progress?.message_id || null;
    } catch (err) { console.warn("进度提示发送失败", errorText(err)); }
  }
  try {
    const result = await renderCallback(env, callback.from, callback.data);
    // 先更新菜单，再发送可能需要跨机器人上传的大媒体。
    if (result.view) await editText(mainToken, callback.message.chat.id, callback.message.message_id, result.view.text, result.view.markup);
    if (result.preview) await sendScript({ env, token: mainToken, chatId: callback.from.id, script: result.preview });
    const notice = result.notice || (slow ? "✅ 操作已完成。" : "");
    if (progressId && notice) await editText(mainToken, callback.from.id, progressId, notice);
    else if (notice && (result.alert || !result.view)) await sendText(mainToken, callback.from.id, notice);
  } catch (err) {
    console.error("callback error:", err);
    const message = `❌ 操作失败：${errorText(err).slice(0, 300)}`;
    try {
      if (progressId) await editText(mainToken, callback.from.id, progressId, message);
      else await sendText(mainToken, callback.from.id, message);
    } catch (notifyError) { console.error("通知失败:", errorText(notifyError)); }
  }
}

// ============================================================================
// 8. 访客子机器人自动回复与会话收录引擎
// ============================================================================

// 缓存仅加速；每次读取 D1 版本，数据库触发器自动递增版本。隔离每个 DB 绑定。
const rulesCaches = new WeakMap();
async function loadKeywordRules(env, ownerId) {
  let cache=rulesCaches.get(env.DB);
  if (!cache) { cache=new Map(); rulesCaches.set(env.DB,cache); }
  const revision = Number((await env.DB.prepare("SELECT revision FROM rule_revision WHERE owner_id=?").bind(ownerId).first())?.revision || 0);
  const entry=cache.get(ownerId);
  if (entry && entry.revision === revision && entry.expires > Date.now()) return entry.rows;
  const data = await env.DB.prepare(
    `SELECT s.*, k.keywords, COALESCE(o.mode,'contains') AS rule_mode, COALESCE(o.priority,0) AS rule_priority FROM scripts s JOIN script_keywords k ON k.script_id = s.id
     LEFT JOIN rule_options o ON o.script_id=s.id
     WHERE s.owner_id = ? AND COALESCE(o.enabled,1)=1 ORDER BY s.created_at ASC, s.id ASC`
  ).bind(ownerId).all();
  const rows=data.results || [];
  const revisionAfter=Number((await env.DB.prepare("SELECT revision FROM rule_revision WHERE owner_id=?").bind(ownerId).first())?.revision || 0);
  if (revisionAfter === revision && rows.length <= 500 && JSON.stringify(rows).length <= 262144) {
    if (cache.size >= 16) cache.delete(cache.keys().next().value);
    cache.set(ownerId,{revision, rows, expires:Date.now()+60000});
  }
  return rows;
}

async function recordReplyError(env, botId, kind, err) {
  try {
    const message = err instanceof TelegramError ? err.description : "处理失败，请查看 Worker 日志";
    await env.DB.prepare("INSERT INTO reply_errors(id,bot_id,kind,error,created_at) VALUES(?,?,?,?,?)")
      .bind(newUuid(),botId,kind,String(message).slice(0,200),nowSec()).run();
  } catch (logError) { console.error("记录回复错误失败", errorText(logError)); }
}

async function matchKeywordScript(env, bot, message) {
  // 所有话术的触发词属于控制面板用户，自动对该用户的所有子机器人生效。
  const input = String(message.text || message.caption || "").toLowerCase();
  const rows = await loadKeywordRules(env, bot.owner_id);
  let script = null;
  let longest = 0;
  let priority = -Infinity;
  const normalized = input.replace(new RegExp(`@${bot.username}\\b`, "ig"), "").trim();
  for (const row of rows) {
    if (!hasContent(row)) continue;
    let words = [];
    try { words = JSON.parse(row.keywords); } catch {}
    if (!Array.isArray(words)) continue;
    for (const word of words) {
      if (typeof word !== "string" || !word) continue;
      const matched = row.rule_mode === "exact" ? normalized === word : row.rule_mode === "prefix" ? normalized.startsWith(word) : normalized.includes(word);
      const rank = Number(row.rule_priority || 0);
      if (matched && (rank > priority || (rank === priority && word.length > longest))) {
        priority = rank; longest = word.length; script = row;
      }
    }
  }
  return script;
}

// 按分钟做轻量限流；缺失调用者时统一归入匿名桶，不保存消息内容。
async function allowGuestRate(env, bot, message) {
  const user = message.guest_bot_caller_user?.id || message.guest_bot_caller_chat?.id || message.from?.id || "anonymous";
  const minute = Math.floor(nowSec()/60);
  const bounded = (v, fallback) => Number.isInteger(Number(v)) && Number(v) >= 1 && Number(v) <= 10000 ? Number(v) : fallback;
  for (const [scope,limit] of [[`caller:${user}`, bounded(env.GUEST_USER_LIMIT, 6)], ["bot", bounded(env.GUEST_BOT_LIMIT, 60)]]) {
    const row = await env.DB.prepare(`INSERT INTO guest_rate(bot_id,scope,window,count) VALUES(?,?,?,1)
      ON CONFLICT(bot_id,scope) DO UPDATE SET window=excluded.window,
      count=CASE WHEN guest_rate.window=excluded.window THEN guest_rate.count+1 ELSE 1 END RETURNING count`)
      .bind(bot.id,scope,minute).first();
    if (Number(row?.count || 0) > limit) return false;
  }
  return true;
}

// Guest 查询不是群成员会话：只通过 answerGuestQuery 回复一次，不收录到群发目标。
async function handleGuestMessage(env, bot, message) {
  if (!bot.active || !bot.reply_enabled || !message?.guest_query_id || message.from?.is_bot) return;
  const options = await env.DB.prepare("SELECT guest_enabled FROM bot_options WHERE bot_id = ?").bind(bot.id).first();
  if (options?.guest_enabled === 0) return;
  if (!(await allowGuestRate(env,bot,message))) return;
  const script = await matchKeywordScript(env, bot, message) || await resolveReplyScript(env, bot);
  const token = await decryptToken(bot.token_encrypted, env);
  let entities;
  try { entities = JSON.parse(script?.entities || "[]"); } catch { entities = []; }
  // 跨机器人 file_id 无法直接用于访客回复；此模式发送文字与链接按钮。
  const text = script?.content || (script?.media_type ? "此回复包含媒体，请私聊机器人查看完整内容。" : "管理员暂未设置回复内容，请稍后再试。");
  const keyboard = script ? layoutLinks(script) : [];
  let result = {
    type: "article", id: shortId(), title: "客服回复",
    input_message_content: { message_text: text, entities: entities.length && script?.content ? entities : undefined },
    reply_markup: keyboard.length ? { inline_keyboard: keyboard } : undefined
  };
  const guestMediaTypes = {
    photo: ["photo", "photo_file_id"], video: ["video", "video_file_id"],
    document: ["document", "document_file_id"], audio: ["audio", "audio_file_id"],
    voice: ["voice", "voice_file_id"], animation: ["mpeg4_gif", "mpeg4_file_id"]
  };
  const spec = guestMediaTypes[script?.media_type];
  if (spec && script.media_file_id && (!script.content || script.content.length <= 1024)) {
    const cached = await env.DB.prepare("SELECT cached_file_id FROM media_cache WHERE bot_id=? AND source_file_id=?").bind(bot.id,script.media_file_id).first();
    if (cached?.cached_file_id) result = {type:spec[0], id:shortId(), [spec[1]]:cached.cached_file_id,
      title:script.name || "客服回复", caption:script.content || undefined,
      caption_entities:script.content && entities.length ? entities : undefined,
      reply_markup:keyboard.length ? {inline_keyboard:keyboard} : undefined};
  }
  try {
    await tgApi(token, "answerGuestQuery", { guest_query_id: message.guest_query_id, result });
  } catch (err) {
    if (result.type !== "article" && err instanceof TelegramError && /wrong file identifier|file reference|invalid file id/i.test(err.description)) {
      await env.DB.prepare("DELETE FROM media_cache WHERE bot_id=? AND source_file_id=?").bind(bot.id,script.media_file_id).run();
      const fallback = {type:"article",id:shortId(),title:"客服回复",input_message_content:{message_text:text,entities:entities.length && script?.content ? entities : undefined},reply_markup:keyboard.length ? {inline_keyboard:keyboard} : undefined};
      await tgApi(token,"answerGuestQuery",{guest_query_id:message.guest_query_id,result:fallback});
      return;
    }
    console.error("访客模式回复失败:", errorText(err));
    await recordReplyError(env,bot.id,"访客回复",err);
    throw err;
  }
}

async function handleChildUpdate(env, botId, update) {
  const bot = await env.DB.prepare("SELECT * FROM bots WHERE id = ?").bind(botId).first();
  if (!bot) return;
  if (update.guest_message) {
    await handleGuestMessage(env, bot, update.guest_message);
    return;
  }

  if (update.my_chat_member) {
    const { chat, new_chat_member } = update.my_chat_member;
    const isInactive = ["left", "kicked"].includes(new_chat_member.status);
    await upsertChat(env, botId, chat, isInactive ? 0 : 1);
  }

  if (update.channel_post) {
    await upsertChat(env, botId, update.channel_post.chat, 1);
    return;
  }

  const message = update.message;
  if (!bot.active || !message || message.from?.is_bot) return;

  await upsertChat(env, botId, message.chat, 1);
  if (!bot.reply_enabled) return;

  const isPrivate = message.chat.type === "private";
  const isGroup = message.chat.type === "group" || message.chat.type === "supergroup";
  const ts = nowSec();

  if (!isPrivate && !isGroup) return;
  if (isGroup && bot.group_mode === "off") return;

  const input = String(message.text || message.caption || "").toLowerCase();
  let script = await matchKeywordScript(env, bot, message);
  const matchedKeyword = Boolean(script);
  if (isGroup) {
    const hasNewMember = Boolean(message.new_chat_members?.some(m => !m.is_bot || m.id === bot.telegram_bot_id));
    const directlyAddressed = Boolean(
      input.includes(`@${bot.username.toLowerCase()}`) ||
      /^\/start(?:@\w+)?(?:\s|$)/i.test(input) ||
      message.reply_to_message?.from?.id === bot.telegram_bot_id
    );
    if (bot.group_mode === "welcome" && !matchedKeyword && !hasNewMember && !directlyAddressed) return;
    // 匹配词或直接询问不受群级冷却影响，避免其他访客被误拦；仅全消息/欢迎兜底限流。
    if (!matchedKeyword && !directlyAddressed) {
      const chatState = await env.DB.prepare("SELECT last_reply_at FROM chats WHERE bot_id = ? AND chat_id = ?")
        .bind(botId, message.chat.id).first();
      if (chatState && ts - Number(chatState.last_reply_at || 0) < 15) return;
      await env.DB.prepare("UPDATE chats SET last_reply_at = ?, updated_at = ? WHERE bot_id = ? AND chat_id = ?")
        .bind(ts, ts, botId, message.chat.id).run();
    }
  }
  if (!script) script = await resolveReplyScript(env, bot);
  const childToken = await decryptToken(bot.token_encrypted, env);

  if (!script || !hasContent(script)) {
    if (isPrivate && message.text?.startsWith("/start")) {
      await sendText(childToken, message.chat.id, "机器人已连接，管理员暂未设置回复内容。");
    }
    return;
  }

  try {
    await sendScript({ env, token: childToken, botId: bot.id, chatId: message.chat.id, script });
  } catch (err) {
    await recordReplyError(env,bot.id,"普通回复",err);
    if (err instanceof TelegramError && /blocked|deactivated|kicked|not found|have no rights/i.test(err.description)) {
      await env.DB.prepare("UPDATE chats SET active = 0, updated_at = ? WHERE bot_id = ? AND chat_id = ?")
        .bind(ts, botId, message.chat.id)
        .run();
      return;
    }
    throw err;
  }
}

// ============================================================================
// 9. Cloudflare Cron 每分钟定时自动发消息调度器
// ============================================================================

async function runSchedule(env) {
  if (!env.DB || !getMainToken(env)) return { sent: 0, failed: 0 };
  await ensureSchema(env);
  const ts = nowSec();

  // 控制批量大小；媒体首次转存可能产生多个 Telegram 请求。
  const dueChats = await env.DB.prepare(
    `SELECT c.bot_id, c.chat_id
     FROM chats c
     JOIN bots b ON b.id = c.bot_id
     WHERE b.active = 1
       AND b.auto_enabled = 1
       AND c.active = 1
       AND (c.last_sent_at + b.auto_interval) <= ?
       AND NOT EXISTS (SELECT 1 FROM schedule_leases l WHERE l.bot_id=c.bot_id AND l.chat_id=c.chat_id AND (l.lease_until > ? OR l.retry_at > ?))
       AND (
         b.auto_target = 'all'
         OR (b.auto_target = 'groups' AND c.chat_type IN ('group', 'supergroup', 'channel'))
         OR (b.auto_target = 'private' AND c.chat_type = 'private')
       )
     ORDER BY c.last_sent_at ASC
     LIMIT 10`
  )
    .bind(ts, ts, ts)
    .all();

  const botCache = new Map();
  let sent = 0;
  let failed = 0;

  for (const item of dueChats.results) {
    let entry = botCache.get(item.bot_id);
    if (!entry) {
      const bot = await env.DB.prepare("SELECT * FROM bots WHERE id = ?").bind(item.bot_id).first();
      if (!bot) continue;
      const token = await decryptToken(bot.token_encrypted, env);
      const script = await resolveAutoScript(env, bot);
      entry = { bot, token, script };
      botCache.set(item.bot_id, entry);
    }

    if (!entry.script || !hasContent(entry.script)) {
      await env.DB.prepare("INSERT INTO schedule_leases(bot_id,chat_id,retry_at) VALUES(?,?,?) ON CONFLICT(bot_id,chat_id) DO UPDATE SET retry_at=excluded.retry_at").bind(item.bot_id,item.chat_id,ts+300).run();
      continue;
    }
    const claim = await env.DB.prepare(
      `INSERT INTO schedule_leases(bot_id,chat_id,lease_until,retry_at,failures) VALUES(?,?,?,0,0)
       ON CONFLICT(bot_id,chat_id) DO UPDATE SET lease_until=excluded.lease_until
       WHERE schedule_leases.lease_until <= ? AND schedule_leases.retry_at <= ? RETURNING failures`
    ).bind(item.bot_id,item.chat_id,ts+300,ts,ts).first();
    if (!claim) continue;
    const current = await env.DB.prepare("SELECT last_sent_at,active FROM chats WHERE bot_id=? AND chat_id=?").bind(item.bot_id,item.chat_id).first();
    if (!current?.active || Number(current.last_sent_at || 0) + Number(entry.bot.auto_interval) > nowSec()) {
      await env.DB.prepare("UPDATE schedule_leases SET lease_until=0 WHERE bot_id=? AND chat_id=?").bind(item.bot_id,item.chat_id).run();
      continue;
    }

    try {
      await sendScript({
        env,
        token: entry.token,
        botId: entry.bot.id,
        chatId: item.chat_id,
        script: entry.script
      });
      sent++;
      await env.DB.prepare("UPDATE chats SET last_sent_at = ?, updated_at = ? WHERE bot_id = ? AND chat_id = ?")
        .bind(nowSec(), nowSec(), item.bot_id, item.chat_id).run();
      await env.DB.prepare("UPDATE schedule_leases SET lease_until=0,retry_at=0,failures=0 WHERE bot_id=? AND chat_id=?")
        .bind(item.bot_id,item.chat_id).run();
      await env.DB.prepare("UPDATE bots SET last_auto_at = ?, updated_at = ? WHERE id = ?")
        .bind(ts, ts, entry.bot.id)
        .run();
      await env.DB.prepare(
        "INSERT INTO broadcast_logs(id, bot_id, chat_id, ok, created_at) VALUES(?, ?, ?, 1, ?)"
      )
        .bind(newUuid(), entry.bot.id, item.chat_id, ts)
        .run();
    } catch (err) {
      failed++;
      const desc = errorText(err).slice(0, 500);
      const failures = Math.min(Number(claim.failures || 0)+1, 10);
      const delay = Math.max(Number(err?.parameters?.retry_after || 0), Math.min(3600, 60 * (2 ** (failures - 1))));
      await env.DB.prepare("UPDATE schedule_leases SET lease_until=0,retry_at=?,failures=? WHERE bot_id=? AND chat_id=?")
        .bind(nowSec()+delay,failures,item.bot_id,item.chat_id).run();
      if (/blocked|deactivated|kicked|not found|have no rights/i.test(desc)) {
        await env.DB.prepare("UPDATE chats SET active = 0, updated_at = ? WHERE bot_id = ? AND chat_id = ?")
          .bind(ts, entry.bot.id, item.chat_id)
          .run();
      }
      await env.DB.prepare(
        "INSERT INTO broadcast_logs(id, bot_id, chat_id, ok, error, created_at) VALUES(?, ?, ?, 0, ?, ?)"
      )
        .bind(newUuid(), entry.bot.id, item.chat_id, desc, ts)
        .run();
    }
  }

  await env.DB.prepare("DELETE FROM broadcast_logs WHERE created_at < ?").bind(ts - 30 * 86400).run();
  await env.DB.prepare("DELETE FROM update_receipts WHERE updated_at < ? AND (state = 'done' OR lease_until < ?)").bind(ts - 7*86400,ts).run();
  await env.DB.prepare("DELETE FROM guest_rate WHERE window < ?").bind(Math.floor(ts/60)-1440).run();
  await env.DB.prepare("DELETE FROM reply_errors WHERE created_at < ?").bind(ts-7*86400).run();
  return { sent, failed };
}

// ============================================================================
// 10. Worker 入口导出
// ============================================================================

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // 直接在浏览器打开根路径 / 或 /setup 均进入可视化一键激活页面
    if (url.pathname === "/" || url.pathname === "/setup") {
      if (request.method === "GET") return url.searchParams.get("lang") === "en" ? renderEnglishSetup(env, request.url) : renderSetupPage(env, request.url);
      if (request.method === "POST") return handleSetupPost(request, env);
      return new Response("Method not allowed", { status: 405 });
    }

    if (request.method === "GET" && url.pathname === "/health") {
      return Response.json({ ok: true });
    }

    if (request.method !== "POST") {
      return new Response("Method not allowed", { status: 405 });
    }

    const isMain = url.pathname === "/webhook/main";
    const childMatch = url.pathname.match(/^\/webhook\/bot\/([0-9a-f-]{36})$/);
    if (!isMain && !childMatch) {
      return new Response("Not found", { status: 404 });
    }

    const expectedSecret = await getWebhookSecret(env);
    const headerSecret = request.headers.get("x-telegram-bot-api-secret-token") || "";
    if (!expectedSecret || !constantTimeEqual(headerSecret, expectedSecret)) {
      return new Response("Unauthorized", { status: 401 });
    }

    let key, update, earlyAck;
    try {
      update = await request.json();
      if (!Number.isSafeInteger(update.update_id)) return new Response("Invalid update", {status:400});
      if (isMain && update.callback_query?.id) earlyAck = answerCallback(getMainToken(env), update.callback_query.id);
      await ensureSchema(env);
      key = isMain ? "main" : childMatch[1];
      const ts = nowSec();
      const claim = await env.DB.prepare(
        `INSERT INTO update_receipts(bot_key,update_id,state,lease_until,updated_at) VALUES(?,?,'processing',?,?)
         ON CONFLICT(bot_key,update_id) DO UPDATE SET state='processing',lease_until=excluded.lease_until,updated_at=excluded.updated_at
         WHERE update_receipts.state != 'done' AND update_receipts.lease_until <= ? RETURNING state`
      ).bind(key,update.update_id,ts+120,ts,ts).first();
      if (!claim) {
        const receipt = await env.DB.prepare("SELECT state FROM update_receipts WHERE bot_key=? AND update_id=?").bind(key,update.update_id).first();
        return receipt?.state === "done" ? Response.json({ok:true}) : new Response("Processing",{status:503});
      }
      if (isMain) await handleMainUpdate(env, update, request, earlyAck);
      else await handleChildUpdate(env, childMatch[1], update);
      await env.DB.prepare("UPDATE update_receipts SET state='done',lease_until=0,updated_at=? WHERE bot_key=? AND update_id=?").bind(nowSec(),key,update.update_id).run();
      return Response.json({ok:true});
    } catch (err) {
      console.error("webhook processing error:", errorText(err));
      if (key && Number.isSafeInteger(update?.update_id)) {
        try { await env.DB.prepare("DELETE FROM update_receipts WHERE bot_key=? AND update_id=? AND state='processing'").bind(key,update.update_id).run(); } catch {}
      }
      return new Response("Temporary processing error", {status:503});
    }
  },

  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(runSchedule(env));
  }
};
