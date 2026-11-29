const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { buildSync } = require('esbuild');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const output = mkdtempSync(path.join(tmpdir(), 'awsl-regression-'));
buildSync({
  stdin: {
    contents: `export {default as app} from './src/index';
      export {createUsageTracker, resolvePricing, settlePendingBilling} from './src/billing';
      export {fetchUpstream} from './src/providers/shared/transport';
      export {apiClient} from './frontend/src/api/client';`,
    resolveDir: root, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'cjs', outfile: path.join(output, 'app.cjs'),
  define: { 'import.meta.env.VITE_API_BASE_URL': '""' }, logLevel: 'silent',
});
const { app, createUsageTracker, resolvePricing, settlePendingBilling, fetchUpstream, apiClient } = require(path.join(output, 'app.cjs'));
const originalFetch = global.fetch;
after(() => { global.fetch = originalFetch; rmSync(output, { recursive: true, force: true }); });
beforeEach(t => {
  t.mock.method(console, 'error', () => {});
  t.mock.method(console, 'warn', () => {});
  global.fetch = async () => { throw new Error('Unexpected external request'); };
});
const admin = { 'x-admin-token': 'test-admin' };
const auth = { Authorization: 'Bearer test-token' };
const price = { input: 1, output: 2, cache: 0.1 };
const config = (type = 'openai', extra = {}) => ({
  name: 'test', type, endpoint: 'https://mock.invalid/', api_key: 'upstream-secret',
  supported_models: ['test-model'], deployment_mapper: {}, ...extra,
});
const chatResponse = () => Response.json({
  choices: [{ message: { content: 'hello' }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
});
function database(t) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  const stats = { failSql: null, beforeRun: null, afterRun: null };
  const DB = {
    prepare(sql) {
      let values = [];
      const run = () => {
        if (stats.failSql?.(sql, values)) throw new Error('Injected DB failure');
        const result = sqlite.prepare(sql).run(...values);
        return { success: true, meta: { changes: Number(result.changes) } };
      };
      const statement = {
        bind(...args) { values = args; return statement; },
        async first(column) { const row = sqlite.prepare(sql).get(...values); return column ? row?.[column] ?? null : row ?? null; },
        async all() { return { success: true, results: sqlite.prepare(sql).all(...values) }; },
        async run() {
          await stats.beforeRun?.(sql, values);
          const result = run();
          stats.afterRun?.(sql, values);
          return result;
        },
        runSync: run,
      };
      return statement;
    },
    async exec(sql) { sqlite.exec(sql); },
    async batch(statements) {
      sqlite.exec('BEGIN');
      try { const result = statements.map(s => s.runSync()); sqlite.exec('COMMIT'); return result; }
      catch (error) { sqlite.exec('ROLLBACK'); throw error; }
    },
  };
  return { DB, ADMIN_TOKEN: 'test-admin', sqlite, stats };
}
async function request(env, url, body, headers = {}, wait = true) {
  const pending = [];
  const response = await app.request(url, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }, env, { waitUntil(p) { pending.push(p); }, passThroughOnException() {} });
  if (!wait) return { response, pending };
  const text = await response.text();
  await Promise.all(pending);
  return { status: response.status, text, headers: response.headers };
}
async function fixture(t, channels = [config()], pricing = { 'test-model': price }) {
  const env = database(t);
  assert.equal((await request(env, '/api/admin/db_initialize', {}, admin)).status, 200);
  assert.equal((await request(env, '/api/admin/token/test-token', {
    name: 'test', channel_keys: [], total_quota: 1000000,
  }, admin)).status, 200);
  for (let i = 0; i < channels.length; i++) {
    assert.equal((await request(env, `/api/admin/channel/test-${i}`, channels[i], admin)).status, 200);
  }
  assert.equal((await request(env, '/api/admin/pricing', pricing, admin)).status, 200);
  return env;
}
const usage = env => env.sqlite.prepare('SELECT usage FROM api_token').get().usage;
const proxy = (env, body = { model: 'test-model' }, route = '/v1/chat/completions', headers = auth) => request(env, route, body, headers);
const sse = events => events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n';

test('reject invalid channel configuration, conversion channels and negative prices', async t => {
  const env = await fixture(t);
  for (const body of [{}, config('unknown'), config('claude-to-openai'), config('openai', { endpoint: 'file:///etc/passwd' })]) {
    assert.equal((await request(env, '/api/admin/channel/invalid', body, admin)).status, 400);
  }
  assert.equal((await request(env, '/api/admin/pricing', { 'test-model': { input: -5, output: 0 } }, admin)).status, 400);
  assert.equal((await request(env, '/api/admin/token/bad', null, admin)).status, 400);
  assert.equal(env.sqlite.prepare('SELECT COUNT(*) AS n FROM channel_config').get().n, 1);
});

test('proxy validates JSON object, model and stream types', async t => {
  const env = await fixture(t);
  for (const body of [null, [], {}, { model: 5 }, { model: ' ' }, { model: 'test-model', stream: 'false' }]) {
    assert.equal((await proxy(env, body)).status, 400);
  }
});

test('protocol routing excludes native channels with incompatible endpoints', async t => {
  const env = await fixture(t, [config('claude')]);
  assert.equal((await proxy(env)).status, 400);
  env.sqlite.prepare('UPDATE channel_config SET value = ?').run(JSON.stringify(config('openai')));
  assert.equal((await proxy(env, { model: 'test-model' }, '/v1/messages')).status, 400);
});

test('legacy conversion channels remain inspectable but cannot proxy or list models', async t => {
  const env = await fixture(t);
  env.sqlite.prepare('UPDATE channel_config SET value = ?').run(JSON.stringify(config('claude-to-openai')));
  const result = await proxy(env, { model: 'test-model' }, '/v1/messages');
  assert.equal(result.status, 400);
  assert.match(result.text, /Model not supported/);
  assert.deepEqual(JSON.parse((await request(env, '/v1/models', undefined, auth)).text).data, []);
});

test('mapped deployment bills public model; channel prices take precedence', async t => {
  const env = await fixture(t, [config('openai', { deployment_mapper: { 'test-model': 'deployment' } })]);
  global.fetch = async req => { assert.equal((await req.json()).model, 'deployment'); return chatResponse(); };
  assert.equal((await proxy(env)).status, 200);
  assert.equal(usage(env), 14);
  assert.deepEqual(resolvePricing(config('openai', { model_pricing: { 'test-*': { input: 3, output: 4 } } }), { 'test-model': price }, 'test-model', 'deployment'), { input: 3, output: 4 });
  assert.deepEqual(resolvePricing(config(), { deployment: price }, 'test-model', 'deployment'), price);
});

test('unconfigured pricing fails before upstream; explicit free price works', async t => {
  const env = await fixture(t, [config()], {});
  assert.equal((await proxy(env)).status, 503);
  await request(env, '/api/admin/pricing', { 'test-model': { input: 0, output: 0 } }, admin);
  global.fetch = async () => chatResponse();
  assert.equal((await proxy(env)).status, 200);
  assert.equal(usage(env), 0);
});

test('chat cached inputs use cache price and default to input price when absent', async t => {
  const env = await fixture(t);
  global.fetch = async () => Response.json({ usage: { prompt_tokens: 100, completion_tokens: 0, prompt_tokens_details: { cached_tokens: 80 } } });
  await proxy(env);
  assert.equal(usage(env), 28);
  await request(env, '/api/admin/pricing', { 'test-model': { input: 1, output: 2 } }, admin);
  await proxy(env);
  assert.equal(usage(env), 128);
});

test('failed streaming Responses request is never charged', async t => {
  const env = await fixture(t, [config('openai-responses')], { 'test-model': { ...price, request: 50 } });
  global.fetch = async () => Response.json({ error: 'rate limited' }, { status: 429 });
  assert.equal((await proxy(env, { model: 'test-model', stream: true }, '/v1/responses')).status, 429);
  assert.equal(usage(env), 0);
});

test('HTTP failures switch channels with three attempts maximum; client errors do not retry', async t => {
  const env = await fixture(t, [config(), config(), config(), config()]);
  let calls = 0;
  global.fetch = async () => ++calls === 1 ? new Response('busy', { status: 503 }) : chatResponse();
  assert.equal((await proxy(env)).status, 200);
  assert.equal(calls, 2);
  assert.equal(usage(env), 14);
  calls = 0;
  global.fetch = async () => { calls++; return new Response('busy', { status: 429, headers: { 'retry-after': '2' } }); };
  const failed = await proxy(env);
  assert.equal(calls, 3);
  assert.equal(failed.status, 429);
  assert.equal(failed.headers.get('retry-after'), '2');
  calls = 0;
  global.fetch = async () => { calls++; return new Response('bad request', { status: 400 }); };
  assert.equal((await proxy(env)).status, 400);
  assert.equal(calls, 1);
});

test('ambiguous network failure does not replay a potentially executed request', async t => {
  const env = await fixture(t, [config(), config()]);
  let calls = 0;
  global.fetch = async () => { calls++; throw new Error('connection lost'); };
  assert.equal((await proxy(env)).status, 502);
  assert.equal(calls, 1);
  assert.equal(usage(env), 0);
});

test('SSE handles split UTF-8, CRLF, multiline data and independent final usage without rewriting bytes', async t => {
  const env = await fixture(t);
  const payload = 'data:{"choices":[{"delta":{"content":"你好"}}]}\r\n\r\n'
    + 'data: {"choices":[],\r\ndata: "usage":{"prompt_tokens":10,"completion_tokens":2}}\r\n\r\ndata: [DONE]\r\n\r\n';
  const bytes = new TextEncoder().encode(payload);
  global.fetch = async () => new Response(new ReadableStream({ start(c) { for (const byte of bytes) c.enqueue(Uint8Array.of(byte)); c.close(); } }), { headers: { 'content-type': 'text/event-stream' } });
  const result = await proxy(env, { model: 'test-model', stream: true });
  assert.equal(result.text, payload);
  assert.equal(usage(env), 14);
});

test('native Claude stream tracks cache usage and passes through thinking/tool blocks', async t => {
  const env = await fixture(t, [config('claude')]);
  const payload = sse([
    { type: 'message_start', message: { usage: { input_tokens: 10, cache_creation_input_tokens: 2, cache_read_input_tokens: 20 } } },
    { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'opaque native payload' } },
    { type: 'message_delta', usage: { output_tokens: 3 } }, { type: 'message_stop' },
  ]);
  global.fetch = async () => new Response(payload, { headers: { 'content-type': 'text/event-stream' } });
  const result = await proxy(env, { model: 'test-model', stream: true }, '/v1/messages');
  assert.equal(result.text, payload);
  assert.equal(usage(env), 20);
});

test('failed Responses streams never estimate usage or charge a success fee', async t => {
  const env = await fixture(t, [config('openai-responses')], { 'test-model': { ...price, request: 5 } });
  global.fetch = async () => new Response(sse([{ type: 'response.failed', response: { error: { message: 'failed' } } }]), { headers: { 'content-type': 'text/event-stream' } });
  await proxy(env, { model: 'test-model', stream: true }, '/v1/responses');
  assert.equal(usage(env), 0);
});

test('billing keeps failed settlements pending, counts them against quota, and replays exactly once', async t => {
  const env = await fixture(t);
  const id = env.sqlite.prepare('SELECT billing_id FROM api_token').get().billing_id;
  const tracker = createUsageTracker({ env }, id, 'channel', 'test-model', price);
  await tracker.save({ prompt_tokens: 10, completion_tokens: 2 });
  assert.equal(usage(env), 0);
  await Promise.all([tracker.complete(), tracker.complete()]);
  assert.equal(usage(env), 14);
  assert.deepEqual(Object.values(env.sqlite.prepare('SELECT daily_usage, monthly_usage FROM api_token').get()), [14, 14]);

  env.stats.failSql = (sql, args) => sql.includes('INSERT INTO billing_event') && args.at(-1) === 1;
  const failing = createUsageTracker({ env }, id, 'channel', 'test-model', price);
  await failing.save({ prompt_tokens: 10 });
  await failing.complete();
  assert.equal(usage(env), 14);
  assert.equal(env.sqlite.prepare('SELECT cost FROM billing_event WHERE settled_at IS NULL').get().cost, 10);
  assert.equal(env.sqlite.prepare('SELECT usage FROM token_quota').get().usage, 24);
  await request(env, '/api/admin/token/test-token', { name: 'test', channel_keys: [], total_quota: 24 }, admin);
  assert.equal((await proxy(env)).status, 402);
  env.stats.failSql = null;
  await settlePendingBilling(env.DB);
  await settlePendingBilling(env.DB);
  assert.equal(usage(env), 24);
  assert.deepEqual(Object.values(env.sqlite.prepare('SELECT daily_usage, monthly_usage FROM api_token').get()), [24, 24]);
});
test('postpaid concurrent requests accumulate without losing updates; subsequent requests respect quota', async t => {
  const env = await fixture(t);
  await request(env, '/api/admin/token/test-token', { name: 'test', channel_keys: [], total_quota: 10 }, admin);
  let calls = 0, release;
  const barrier = new Promise(resolve => { release = resolve; });
  global.fetch = async () => { if (++calls === 3) release(); await barrier; return chatResponse(); };
  const results = await Promise.all([proxy(env), proxy(env), proxy(env)]);
  assert.deepEqual(results.map(r => r.status), [200, 200, 200]);
  assert.equal(usage(env), 42);
  assert.equal((await proxy(env)).status, 402);
});

test('URL prefixes and API-version paths are retained without duplicate v1', async t => {
  for (const [type, endpoint, route, expected] of [
    ['openai', 'https://mock.invalid/gateway/v1/', '/v1/chat/completions', '/gateway/v1/chat/completions'],
    ['openai', 'https://mock.invalid/exact#', '/v1/chat/completions', '/exact'],
    ['azure-openai-responses', 'https://mock.invalid/gateway/openai/v1/', '/v1/responses', '/gateway/openai/v1/responses'],
  ]) {
    const env = await fixture(t, [config(type, { endpoint })]);
    global.fetch = async req => { assert.equal(new URL(req.url).pathname, expected); return chatResponse(); };
    assert.equal((await proxy(env, { model: 'test-model' }, route)).status, 200);
  }
});

test('business API 401 does not clear admin login; admin 401 does', async t => {
  const values = new Map([['adminToken', 'admin-secret']]);
  const descriptor = Object.getOwnPropertyDescriptor(global, 'localStorage');
  Object.defineProperty(global, 'localStorage', { configurable: true, value: { getItem: key => values.get(key), removeItem: key => values.delete(key) } });
  t.after(() => descriptor ? Object.defineProperty(global, 'localStorage', descriptor) : delete global.localStorage);
  global.fetch = async () => new Response('Invalid API key', { status: 401 });
  await assert.rejects(() => apiClient.testApi('/v1/chat/completions', 'bad', {}));
  assert.equal(values.get('adminToken'), 'admin-secret');
  await assert.rejects(() => apiClient.getChannels());
  assert.equal(values.has('adminToken'), false);
});

test('existing daily and monthly quotas still block requests after postpaid updates', async t => {
  const env = await fixture(t);
  await request(env, '/api/admin/token/test-token', { name: 'test', channel_keys: [], total_quota: 1000000, daily_quota: 10 }, admin);
  global.fetch = async () => chatResponse();
  assert.equal((await proxy(env)).status, 200);
  assert.equal((await proxy(env)).status, 402);
  await request(env, '/api/admin/token/test-token', { name: 'test', channel_keys: [], total_quota: 1000000, monthly_quota: 10 }, admin);
  assert.equal((await proxy(env)).status, 402);
});

test('usage parsing failures preserve the successful native upstream response', async t => {
  const env = await fixture(t);
  global.fetch = async () => new Response('not-json', { headers: { 'content-type': 'application/json' } });
  const result = await proxy(env);
  assert.equal(result.status, 200);
  assert.equal(result.text, 'not-json');
  assert.equal(usage(env), 0);
});

test('HTTP 200 error envelopes do not charge fixed request fees', async t => {
  for (const [type, route] of [
    ['openai', '/v1/chat/completions'], ['claude', '/v1/messages'],
    ['openai-responses', '/v1/responses'], ['openai-image', '/v1/images/generations'],
    ['openai-audio', '/v1/audio/speech'],
  ]) {
    const env = await fixture(t, [config(type)], { 'test-model': { ...price, request: 50 } });
    global.fetch = async () => Response.json({ error: { message: 'native error' } });
    const result = await proxy(env, { model: 'test-model' }, route);
    assert.equal(result.status, 200);
    assert.equal(JSON.parse(result.text).error.message, 'native error');
    assert.equal(usage(env), 0);
  }
});

test('images combine detailed text/image usage and cached inputs', async t => {
  const env = await fixture(t, [config('openai-image')]);
  global.fetch = async () => Response.json({ data: [], usage: {
    input_tokens_details: { text_tokens: 10, image_tokens: 20, cached_tokens: 15 },
    output_tokens_details: { image_tokens: 4 },
  } });
  await proxy(env, { model: 'test-model' }, '/v1/images/generations');
  assert.equal(usage(env), 24.5);
});

test('invalid upstream usage cannot decrease or overflow quotas', async t => {
  const env = await fixture(t);
  for (const prompt_tokens of [-1, '100', Number.MAX_VALUE]) {
    global.fetch = async () => Response.json({ usage: { prompt_tokens } });
    assert.equal((await proxy(env)).status, 200);
    assert.equal(usage(env), 0);
  }
});

test('malformed stored pricing prevents unpriced upstream calls', async t => {
  const env = await fixture(t);
  env.sqlite.prepare("UPDATE settings SET value = 'invalid-json' WHERE key = 'MODEL_PRICING_CONFIG'").run();
  assert.equal((await proxy(env)).status, 503);
});

test('missing quota view fails closed', async t => {
  const env = await fixture(t);
  await request(env, '/api/admin/token/test-token', { name: 'test', channel_keys: [], total_quota: 1000000, daily_quota: 10 }, admin);
  env.sqlite.exec('DROP VIEW token_quota');
  assert.equal((await proxy(env)).status, 503);
  assert.equal((await request(env, '/api/admin/db_initialize', {}, admin)).status, 200);
  global.fetch = async () => chatResponse();
  assert.equal((await proxy(env)).status, 200);
});

test('wildcard model forwarding ignores inherited mapping properties', async t => {
  const env = await fixture(t, [config('openai', { supported_models: ['*'] })], { '*': price });
  global.fetch = async req => { assert.equal((await req.json()).model, 'toString'); return chatResponse(); };
  assert.equal((await proxy(env, { model: 'toString' })).status, 200);
  assert.equal(usage(env), 14);
});

test('token channel restrictions and duplicate channel keys are enforced', async t => {
  const env = await fixture(t, [config(), config('openai', { supported_models: ['hidden'] })]);
  assert.equal((await request(env, '/api/admin/token/test-token', { name: 'test', channel_keys: ['test-0', 'test-0'], total_quota: 10000 }, admin)).status, 200);
  const models = JSON.parse((await request(env, '/v1/models', undefined, auth)).text).data;
  assert.deepEqual(models.map(row => row.id), ['test-model']);
  assert.equal((await proxy(env, { model: 'hidden' })).status, 400);
  assert.equal((await proxy(env, undefined, undefined, {})).status, 401);
});

test('response-header deadline and client cancellation abort upstream fetch', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  global.fetch = (_req, options) => new Promise((_resolve, reject) => {
    if (options.signal.aborted) { reject(options.signal.reason); return; }
    options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true });
  });
  const controller = new AbortController();
  const timed = fetchUpstream(new Request('https://mock.invalid'), controller.signal);
  t.mock.timers.tick(60_000);
  await assert.rejects(timed, /Upstream response timeout/);
  const cancelled = fetchUpstream(new Request('https://mock.invalid'), controller.signal);
  controller.abort(new Error('Client cancelled'));
  await assert.rejects(cancelled, /Client cancelled/);
});

test('API test client preserves actual statuses, text, SSE, binary audio and image previews', async () => {
  global.fetch = async () => Response.json({ native: true }, { status: 201 });
  assert.deepEqual(await apiClient.testApi('/v1/responses', 'local', {}), { status: 201, data: { native: true } });
  const payload = 'data: {"native":true}\n\n';
  global.fetch = async () => new Response(payload, { headers: { 'content-type': 'text/event-stream' } });
  assert.deepEqual(await apiClient.testApi('/v1/chat/completions', 'local', {}), { status: 200, data: payload });
  global.fetch = async () => new Response(Uint8Array.of(0, 255), { headers: { 'content-type': 'application/octet-stream' } });
  const audio = await apiClient.testApi('/v1/audio/speech', 'local', {});
  assert.equal(audio.data.object, 'audio');
  assert.equal(audio.data.size, 2);
  URL.revokeObjectURL(audio.data.url);
  global.fetch = async () => Response.json({ data: [{ b64_json: 'AA==' }] });
  const image = await apiClient.testApi('/v1/images/generations', 'local', {});
  assert.equal(image.data.object, 'image');
  assert.equal(image.data.count, 1);
  URL.revokeObjectURL(image.data.url);
  global.fetch = async () => new Response('No pricing configured for this model', { status: 503 });
  await assert.rejects(() => apiClient.testApi('/v1/responses', 'local', {}), /No pricing configured/);
});

test('cancelling a response stops both consumers without estimating unfinished audio', async t => {
  const env = await fixture(t, [config('openai-audio')], { 'test-model': { ...price, request: 50 } });
  let cancelled = false;
  global.fetch = async () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(Uint8Array.of(0, 255)); },
    cancel() { cancelled = true; },
  }), { headers: { 'content-type': 'audio/mpeg' } });
  const { response, pending } = await request(env, '/v1/audio/speech', { model: 'test-model', input: 'hello' }, auth, false);
  const reader = response.body.getReader();
  await reader.read();
  await reader.cancel();
  await Promise.all(pending);
  assert.equal(cancelled, true);
  assert.equal(usage(env), 0);
});

test('non-JSON success bodies finish before the configured request fee is charged', async t => {
  const env = await fixture(t, [config()], { 'test-model': { input: 0, output: 0, request: 5 } });
  let controller;
  global.fetch = async () => new Response(new ReadableStream({ start(c) { controller = c; } }), { headers: { 'content-type': 'text/plain' } });
  const { response, pending } = await request(env, '/v1/chat/completions', { model: 'test-model' }, auth, false);
  assert.equal(usage(env), 0);
  controller.enqueue(new TextEncoder().encode('native text'));
  controller.close();
  assert.equal(await response.text(), 'native text');
  await Promise.all(pending);
  assert.equal(usage(env), 5);
});

for (const type of ['openai-audio', 'azure-openai-audio']) test(`${type} preserves backpressure and bills after the client drains audio`, async t => {
  const env = await fixture(t, [config(type)], { 'test-model': { ...price, request: 5 } });
  const chunks = 128;
  const chunkSize = 64 * 1024;
  let produced = 0;
  global.fetch = async () => new Response(new ReadableStream({
    pull(controller) {
      if (produced === chunks) { controller.close(); return; }
      controller.enqueue(new Uint8Array(chunkSize).fill(produced++));
    },
  }), { headers: { 'content-type': 'audio/mpeg', 'x-native-audio': 'yes' } });
  const { response, pending } = await request(env, '/v1/audio/speech', { model: 'test-model', input: 'hello' }, auth, false);
  t.after(async () => { if (!response.body.locked) await response.body.cancel(); });
  const idle = () => new Promise(resolve => setImmediate(resolve));
  await idle();
  assert.ok(produced <= 2, `Read ${produced} chunks before client consumption`);
  assert.equal(usage(env), 0);
  const reader = response.body.getReader();
  t.after(() => reader.cancel());
  const first = await reader.read();
  assert.equal(first.value[0], 0);
  await idle();
  assert.ok(produced <= 3, `Read ${produced} chunks while client paused`);
  assert.equal(usage(env), 0);
  let count = 1;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    assert.equal(value.byteLength, chunkSize);
    assert.ok(value.every(byte => byte === count));
    count++;
  }
  assert.equal(count, chunks);
  assert.equal(response.headers.get('x-native-audio'), 'yes');
  await Promise.all(pending);
  assert.equal(usage(env), 49);
});

for (const type of ['openai-responses', 'azure-openai-responses']) test(`${type} estimates missing usage only for completed Responses`, async t => {
  const env = await fixture(t, [config(type)], { 'test-model': { ...price, request: 5 } });
  for (const status of ['queued', 'in_progress', 'cancelled', 'incomplete', 'failed', undefined]) {
    const payload = { id: 'native-response', status, usage: null, output: [] };
    global.fetch = async () => Response.json(payload);
    const result = await proxy(env, { model: 'test-model', input: 'hello' }, '/v1/responses');
    assert.equal(result.status, 200);
    assert.deepEqual(JSON.parse(result.text), JSON.parse(JSON.stringify(payload)));
    assert.equal(usage(env), 0, `${status} must not create estimated charges`);
  }
  global.fetch = async () => Response.json({ status: 'incomplete', usage: { input_tokens: 10, output_tokens: 2 } });
  await proxy(env, { model: 'test-model' }, '/v1/responses');
  assert.equal(usage(env), 19);
  global.fetch = async () => Response.json({ status: 'completed', usage: null, output: [{ text: 'hello' }] });
  await proxy(env, { model: 'test-model', input: 'hello' }, '/v1/responses');
  assert.ok(usage(env) > 19);
});

test('incomplete Responses streams use actual usage without inventing missing usage', async t => {
  const env = await fixture(t, [config('openai-responses')], { 'test-model': { ...price, request: 5 } });
  for (const usage of [null, { input_tokens: 10, output_tokens: 2 }]) {
    const payload = sse([{ type: 'response.incomplete', response: { status: 'incomplete', usage } }]);
    global.fetch = async () => new Response(payload, { headers: { 'content-type': 'text/event-stream' } });
    const result = await proxy(env, { model: 'test-model', stream: true }, '/v1/responses');
    assert.equal(result.text, payload);
    assert.equal(env.sqlite.prepare('SELECT usage FROM api_token').get().usage, usage ? 19 : 0);
  }
});

for (const type of ['openai-image', 'azure-openai-image', 'openai-audio', 'azure-openai-audio']) {
  test(`${type} observes native SSE usage, completion, errors and truncation`, async t => {
    const image = type.endsWith('image');
    const route = image ? '/v1/images/generations' : '/v1/audio/speech';
    const partial = image ? { type: 'image_generation.partial_image', b64_json: 'AA==' }
      : { type: 'speech.audio.delta', audio: 'AA==' };
    const completed = { type: image ? 'image_generation.completed' : 'speech.audio.done',
      usage: { input_tokens: 10, output_tokens: 2 } };
    const scenarios = [
      [[partial, completed], 19],
      [[partial], 0],
      [[partial, { type: 'error', error: { message: 'native failure' } }], 0],
      [[partial, { type: completed.type }], image ? 5 : 49],
      [[partial, completed, { type: 'error', error: { message: 'late failure' } }], 14],
    ];
    for (const [events, expected] of scenarios) {
      const env = await fixture(t, [config(type)], { 'test-model': { ...price, request: 5 } });
      const payload = events.map(event => `event: ${event.type}\r\ndata: ${JSON.stringify(event)}\r\n\r\n`).join('');
      global.fetch = async () => new Response(payload, { headers: { 'content-type': 'Text/Event-Stream; charset=utf-8' } });
      const result = await proxy(env, { model: 'test-model', input: 'hello', ...(image ? { stream: true } : { stream_format: 'sse' }) }, route);
      assert.equal(result.status, 200);
      assert.equal(result.text, payload);
      assert.equal(usage(env), expected);
    }
  });
}

for (const [type, route] of [['openai', '/v1/chat/completions'], ['azure-openai', '/v1/chat/completions'], ['claude', '/v1/messages']]) {
  test(`${type} detects actual SSE and does not charge a success fee for a truncated stream`, async t => {
    for (const complete of [false, true]) {
      const env = await fixture(t, [config(type)], { 'test-model': { ...price, request: 5 } });
      let payload = type === 'claude'
        ? 'data: {"type":"message_start","message":{"usage":{"input_tokens":10}}}\n\n'
          + 'data: {"type":"message_delta","usage":{"output_tokens":2}}\n\n'
        : 'data: {"usage":{"prompt_tokens":10,"completion_tokens":2}}\n\n';
      if (complete) payload += type === 'claude' ? 'data: {"type":"message_stop"}\n\n' : 'data: [DONE]\n\n';
      global.fetch = async () => new Response(payload, { headers: { 'content-type': 'text/event-stream' } });
      const result = await proxy(env, { model: 'test-model' }, route);
      assert.equal(result.text, payload);
      assert.equal(usage(env), complete ? 19 : 14);
    }
  });
}

test('malformed SSE does not hide later usage or settle before forwarding ends', async t => {
  const env = await fixture(t, [config()], { 'test-model': { ...price, request: 5 } });
  let upstream;
  global.fetch = async () => new Response(new ReadableStream({ start(controller) { upstream = controller; } }),
    { headers: { 'content-type': 'text/event-stream' } });
  const { response, pending } = await request(env, '/v1/chat/completions', { model: 'test-model', stream: true }, auth, false);
  const reader = response.body.getReader();
  const head = 'data: invalid-json\n\n';
  upstream.enqueue(new TextEncoder().encode(head));
  assert.equal(new TextDecoder().decode((await reader.read()).value), head);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(usage(env), 0);
  const tail = sse([{ usage: { prompt_tokens: 10, completion_tokens: 2 } }]);
  upstream.enqueue(new TextEncoder().encode(tail));
  assert.equal(new TextDecoder().decode((await reader.read()).value), tail);
  upstream.close();
  assert.equal((await reader.read()).done, true);
  await Promise.all(pending);
  assert.equal(usage(env), 19);
});

test('Azure endpoints share correct deployment/v1 paths, queries, model rules and exact URL handling', async t => {
  for (const [type, endpoint, route, expected, hasModel] of [
    ['azure-openai', 'https://mock.invalid/prefix/openai/?custom=1', '/v1/chat/completions', '/prefix/openai/deployments/deploy%20name/chat/completions', true],
    ['azure-openai', 'https://mock.invalid/prefix/openai/v1/?custom=1', '/v1/embeddings', '/prefix/openai/v1/embeddings', true],
    ['azure-openai-audio', 'https://mock.invalid/prefix/openai/?custom=1', '/v1/audio/speech', '/prefix/openai/deployments/deploy%20name/audio/speech', true],
    ['azure-openai-image', 'https://mock.invalid/prefix/openai/?custom=1', '/v1/images/generations', '/prefix/openai/deployments/deploy%20name/images/generations', false],
    ['azure-openai-image', 'https://mock.invalid/prefix/openai/v1/?custom=1', '/v1/images/generations', '/prefix/openai/v1/images/generations', true],
    ['azure-openai-image', 'https://mock.invalid/exact?custom=1#', '/v1/images/generations', '/exact', true],
    ['azure-openai-responses', 'https://mock.invalid/prefix/openai/?custom=1', '/v1/responses', '/prefix/openai/v1/responses', true],
  ]) {
    const env = await fixture(t, [config(type, { endpoint, api_version: 'test-version', deployment_mapper: { 'test-model': 'deploy name' } })]);
    global.fetch = async req => {
      const url = new URL(req.url);
      assert.equal(url.pathname, expected);
      assert.equal(url.searchParams.get('custom'), '1');
      assert.equal(url.searchParams.get('api-version'), 'test-version');
      const body = await req.json();
      assert.equal(body.model, hasModel ? 'deploy name' : undefined);
      assert.deepEqual(body.native, { unchanged: true });
      return chatResponse();
    };
    assert.equal((await proxy(env, { model: 'test-model', native: { unchanged: true } }, route)).status, 200);
  }
});

test('invalid Claude and image usage components cannot offset each other into positive charges', async t => {
  for (const [type, route, raw] of [
    ['claude', '/v1/messages', { input_tokens: -5, cache_creation_input_tokens: 10, output_tokens: 1 }],
    ['openai-image', '/v1/images/generations', { input_tokens: 10, input_tokens_details: { cached_tokens: -5 }, output_tokens: 1 }],
    ['azure-openai-image', '/v1/images/generations', { input_tokens_details: { text_tokens: '10', image_tokens: 20 }, output_tokens: 1 }],
  ]) {
    const env = await fixture(t, [config(type)]);
    const payload = JSON.stringify({ usage: raw });
    global.fetch = async () => new Response(payload, { headers: { 'content-type': 'application/json' } });
    assert.equal((await proxy(env, { model: 'test-model' }, route)).text, payload);
    assert.equal(usage(env), 0);
  }
});

test('local pricing survives malformed globals; discovery and routing agree on priced models', async t => {
  const env = await fixture(t, [
    config('openai', { priority: 8, supported_models: ['test-model', 'unpriced'], model_pricing: { 'test-model': price } }),
    config('openai', { priority: 1, endpoint: 'https://second.invalid/', supported_models: ['test-model'] }),
  ]);
  env.sqlite.prepare("UPDATE settings SET value = '{' WHERE key = 'MODEL_PRICING_CONFIG'").run();
  global.fetch = async request => {
    assert.equal(new URL(request.url).hostname, 'mock.invalid');
    return chatResponse();
  };
  assert.equal((await proxy(env)).status, 200);
  assert.deepEqual(JSON.parse((await request(env, '/v1/models', undefined, auth)).text).data.map(item => item.id), ['test-model']);
  assert.equal((await proxy(env, { model: 'unpriced' })).status, 503);
  assert.equal(resolvePricing(config(), { 'test-*': price, deployment: { input: 5, output: 6 } }, 'test-model', 'deployment').input, 5);
});

test('Claude distinct cache-write rates and large native image payloads settle correctly', async t => {
  const rates = { input: 1, output: 2, cache: 0.5, cache_write: 3, cache_write_1h: 5,
    image_input: 4, image_cache: 2, image_output: 10 };
  const env = await fixture(t, [config('claude'), config('openai-image')], { 'test-model': rates });
  global.fetch = async () => Response.json({ usage: { input_tokens: 1, output_tokens: 2, cache_read_input_tokens: 2,
    cache_creation_input_tokens: 5, cache_creation: { ephemeral_5m_input_tokens: 3, ephemeral_1h_input_tokens: 2 } } });
  await proxy(env, undefined, '/v1/messages');
  assert.equal(usage(env), 25);
  const imageUsage = { input_tokens: 10, output_tokens: 2, input_tokens_details: { text_tokens: 3, image_tokens: 7,
    cached_tokens: 3, cached_tokens_details: { cached_image_tokens: 2, cached_text_tokens: 1 } } };
  const data = 'A'.repeat(5 * 1024 * 1024);
  for (const stream of [false, true]) {
    const body = stream
      ? sse([{ type: 'image_generation.completed', b64_json: data, usage: imageUsage }])
      : JSON.stringify({ data: [{ b64_json: data }], usage: imageUsage });
    let offset = 0;
    const encoder = new TextEncoder();
    global.fetch = async () => new Response(new ReadableStream({
      pull(controller) {
        if (offset === body.length) { controller.close(); return; }
        const chunk = body.slice(offset, offset + 65536);
        offset += chunk.length;
        controller.enqueue(encoder.encode(chunk));
      },
    }), { headers: { 'content-type': stream ? 'text/event-stream' : 'application/json' } });
    assert.equal((await proxy(env, { model: 'test-model', stream }, '/v1/images/generations')).text, body);
  }
  assert.equal(usage(env), 25 + 2 * 46.5);
});

test('API test emits split UTF-8 before SSE closes', async () => {
  const encoder = new TextEncoder();
  const bytes = encoder.encode('data: 你好\n\n');
  let upstream;
  global.fetch = async () => new Response(new ReadableStream({ start(controller) { upstream = controller; } }),
    { status: 202, headers: { 'content-type': 'text/event-stream' } });
  let onPreview;
  const firstPreview = new Promise(resolve => { onPreview = resolve; });
  const preview = [];
  const pending = apiClient.testApi('/v1/responses', 'test-token', {}, {
    onHeaders(status) { assert.equal(status, 202); },
    onStream(text) { preview.push(text); if (text.includes('你好')) onPreview(); },
  });
  upstream.enqueue(bytes.slice(0, 8));
  upstream.enqueue(bytes.slice(8));
  await firstPreview;
  assert.equal(preview.at(-1), 'data: 你好\n\n');
  upstream.close();
  assert.deepEqual(await pending, { status: 202, data: 'data: 你好\n\n' });
});

test('initializes the new schema atomically, repairs missing objects and refuses legacy databases', async t => {
  const env = database(t);
  env.stats.failSql = sql => sql.includes('INSERT INTO settings');
  assert.equal((await request(env, '/api/admin/db_initialize', {}, admin)).status, 500);
  assert.equal(env.sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'billing_event'").get(), undefined);
  env.stats.failSql = null;
  const repeated = await Promise.all(Array.from({ length: 3 }, () => request(env, '/api/admin/db_initialize', {}, admin)));
  assert.ok(repeated.every(result => result.status === 200));
  env.sqlite.exec("DROP VIEW token_quota");
  assert.equal((await request(env, '/api/admin/db_initialize', {}, admin)).status, 200);
  assert.ok(env.sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'token_quota'").get());

  const old = database(t);
  old.sqlite.exec(`CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE api_token (key TEXT PRIMARY KEY, value TEXT, usage REAL);
    INSERT INTO settings (key, value) VALUES ('db_version', 'v0.0.3');
    INSERT INTO api_token (key, value, usage) VALUES ('old-token', '{}', 12);`);
  assert.equal((await request(old, '/api/admin/db_initialize', {}, admin)).status, 409);
  assert.equal(old.sqlite.prepare('SELECT usage FROM api_token').get().usage, 12);
  assert.equal(old.sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'billing_event'").get(), undefined);
});

test('billing retries an ambiguous insert once and replays after repairing missing triggers', async t => {
  const env = await fixture(t);
  const db = env.sqlite;
  const { billing_id } = db.prepare('SELECT billing_id FROM api_token').get();
  db.exec("DROP TRIGGER insert_billing_event; DROP TRIGGER settle_billing_event;");
  let insertCalls = 0;
  env.stats.afterRun = sql => {
    if (sql.includes('INSERT INTO billing_event') && ++insertCalls === 1) throw new Error('lost committed response');
  };
  const tracker = createUsageTracker({ env }, billing_id, 'channel', 'test-model', price);
  await tracker.save({ prompt_tokens: 7 });
  await Promise.all([tracker.complete(), tracker.complete(), settlePendingBilling(env.DB)]);
  assert.equal(insertCalls, 2);
  assert.deepEqual(db.prepare('SELECT cost, settled_at FROM billing_event').all().map(row => ({ ...row })), [{ cost: 7, settled_at: null }]);
  assert.equal(db.prepare('SELECT usage FROM token_quota').get().usage, 7);
  assert.equal((await request(env, '/api/admin/token/test-token/reset', {}, admin)).status, 503);
  assert.equal((await request(env, '/api/admin/db_initialize', {}, admin)).status, 200);
  await Promise.all([settlePendingBilling(env.DB), settlePendingBilling(env.DB)]);
  assert.equal(usage(env), 7);
  assert.deepEqual(Object.values(db.prepare('SELECT daily_usage, monthly_usage FROM api_token').get()), [7, 7]);
  assert.ok(db.prepare('SELECT settled_at FROM billing_event').get().settled_at);
});

test('Responses waits for a terminal SSE binding before exposing it even while upstream remains open', async t => {
  const env = await fixture(t, [config('openai-responses')]);
  let releaseBinding;
  const canBind = new Promise(resolve => { releaseBinding = resolve; });
  let bindingStarted;
  const writingBinding = new Promise(resolve => { bindingStarted = resolve; });
  env.stats.beforeRun = sql => {
    if (!sql.includes('INSERT INTO response_route')) return;
    bindingStarted();
    return canBind;
  };

  let upstream;
  global.fetch = async request => {
    const body = await request.json();
    assert.equal(new URL(request.url).hostname, 'mock.invalid');
    if (body.previous_response_id) return Response.json({ id: 'follow-up', status: 'completed' });
    return new Response(new ReadableStream({ start(controller) { upstream = controller; } }),
      { headers: { 'content-type': 'text/event-stream' } });
  };
  const { response, pending } = await request(env, '/v1/responses', { model: 'test-model', stream: true }, auth, false);
  const reader = response.body.getReader();
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const delta = 'data: {"type":"response.output_text.delta","delta":"测试"}\n\n';
  const deltaBytes = encoder.encode(delta);
  const boundary = delta.indexOf('测') + 1;
  upstream.enqueue(deltaBytes.slice(0, boundary));
  upstream.enqueue(deltaBytes.slice(boundary));
  assert.equal(decoder.decode((await reader.read()).value, { stream: true })
      + decoder.decode((await reader.read()).value), delta);

  try {
    const terminal = 'data: {"type":"response.completed","response":{"id":"stream-id","usage":{"input_tokens":1}}}\n\n';
    upstream.enqueue(encoder.encode(terminal));
    let delivered = false;
    const terminalRead = reader.read().then(chunk => { delivered = true; return chunk; });
    await writingBinding;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(delivered, false);
    releaseBinding();
    assert.equal(decoder.decode((await terminalRead).value), terminal);
    const follow = await proxy(env, { model: 'test-model', previous_response_id: 'stream-id' }, '/v1/responses');
    assert.equal(follow.status, 200);
  } finally {
    releaseBinding();
    upstream.close();
    assert.equal((await reader.read()).done, true);
    await Promise.all(pending);
  }
});

test('Responses keeps original expiry, rejects an ambiguous ID and honors upstream store false', async t => {
  const routes = [config('openai-responses', { priority: 1 }), config('openai-responses', { endpoint: 'https://second.invalid/' })];
  const env = await fixture(t, routes);
  const db = env.sqlite;
  let id = 'shared-response';
  global.fetch = async () => Response.json({ id, status: 'completed', usage: { input_tokens: 1 }, store: id !== 'unstored' });
  const call = () => proxy(env, { model: 'test-model' }, '/v1/responses');
  assert.equal((await call()).status, 200);
  db.exec("UPDATE response_route SET created_at = datetime('now', '-10 days')");
  const first = db.prepare('SELECT created_at, route_signature FROM response_route').get();
  assert.equal((await call()).status, 200);
  assert.deepEqual(db.prepare('SELECT created_at, route_signature FROM response_route').get(), first);
  await request(env, '/api/admin/channel/test-1', { ...routes[1], priority: 2 }, admin);
  assert.equal((await call()).status, 200);
  assert.equal(db.prepare('SELECT route_signature FROM response_route').get().route_signature, '');
  assert.equal((await proxy(env, { model: 'test-model', previous_response_id: id }, '/v1/responses')).status, 400);
  id = 'unstored';
  assert.equal((await call()).status, 200);
  assert.equal(db.prepare('SELECT response_id FROM response_route WHERE response_id = ?').get(id), undefined);
});

test('ordinary calls read one routing snapshot and write one usage entry each, including free usage', async t => {
  const env = await fixture(t, [config()], { 'test-model': price, free: { input: 0, output: 0 } });
  await request(env, '/api/admin/channel/free', config('openai', { supported_models: ['free'] }), admin);
  const prepare = env.DB.prepare;
  const operations = [];
  env.DB.prepare = sql => {
    operations.push(sql);
    return prepare(sql);
  };
  global.fetch = async () => chatResponse();
  for (const model of ['test-model', 'free']) {
    const response = await proxy(env, { model });
    assert.equal(response.status, 200);
  }
  assert.equal(operations.length, 4);
  assert.equal(operations.filter(sql => sql.includes('WITH authorized')).length, 2);
  assert.equal(operations.filter(sql => sql.includes('INSERT INTO billing_event')).length, 2);
  assert.deepEqual(env.sqlite.prepare('SELECT cost FROM billing_event ORDER BY rowid').all().map(row => row.cost), [14, 0]);
  assert.equal(usage(env), 14);
});
