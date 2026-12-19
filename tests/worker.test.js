import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../worker.js', import.meta.url), 'utf8');
const moduleUrl = 'data:text/javascript;base64,' + Buffer.from(source + '\nexport { helpView, englishHelpView, renderCallback, getWebhookSecret, matchKeywordScript };').toString('base64');
const { default: worker, helpView, englishHelpView, renderCallback, getWebhookSecret } = await import(moduleUrl);
const ctx = { waitUntil() {} };

test('health endpoint is available without bindings', async () => {
  const res = await worker.fetch(new Request('https://example.workers.dev/health'), {}, ctx);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {ok: true});
});

test('setup pages render both languages without dependencies', async () => {
  for (const [suffix, expected] of [['', '初始化'], ['?lang=en', 'Telegram bot setup']]) {
    const response = await worker.fetch(new Request('https://example.workers.dev/' + suffix), {}, ctx);
    assert.equal(response.status, 200);
    assert.match(await response.text(), new RegExp(expected));
    assert.match(response.headers.get('cache-control'), /no-store/);
  }
});

test('English setup returns a useful missing-binding error', async () => {
  const response = await worker.fetch(new Request('https://example.workers.dev/setup?lang=en', {method:'POST', headers:{'content-type':'application/json'}, body:'{}'}), {}, ctx);
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /not bound/);
});

test('webhook rejects absent or invalid secret', async () => {
  const request = new Request('https://example.workers.dev/webhook/main', { method:'POST', body:'{}' });
  const response = await worker.fetch(request, {BOT_TOKEN:'123456:example-token'}, ctx);
  assert.equal(response.status, 401);
  assert.ok((await getWebhookSecret({BOT_TOKEN:'123456:example-token'})).length > 0);
});

test('help pages and navigation fit Telegram limits and route correctly', async () => {
  for (const topic of ['menu','start','rules','private','guest','media','send','trouble']) {
    const view = helpView(topic);
    assert.ok(view.text.length <= 4096);
    for (const button of view.markup.inline_keyboard.flat()) assert.ok(Buffer.byteLength(button.callback_data) <= 64);
  }
  for (const topic of ['menu','start','rules','guest','group','send']) assert.ok(englishHelpView(topic).text.length <= 4096);
  const result = await renderCallback({}, {id:1}, 'help:en:guest');
  assert.match(result.view.text, /Guest Mode/);
});
