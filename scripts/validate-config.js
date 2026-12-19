import { readFile } from 'node:fs/promises';

const raw = await readFile(new URL('../wrangler.jsonc', import.meta.url), 'utf8');
let config;
try { config = JSON.parse(raw.replace(/^\s*\/\/.*$/gm, '')); }
catch { console.error('Invalid wrangler.jsonc. Fix its JSON syntax and retry.'); process.exit(1); }
const db = config.d1_databases?.find(item => item.binding === 'DB');
if (!config.name || !db?.database_name || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(db.database_id || '')) {
  console.error('Configure the Worker name and the real D1 name and UUID in wrangler.jsonc before deployment. Keep the DB binding.');
  process.exit(1);
}
console.log(`Configuration looks valid: Worker ${config.name}, D1 ${db.database_name}. Verify these match the intended Cloudflare account and production resources.`);
