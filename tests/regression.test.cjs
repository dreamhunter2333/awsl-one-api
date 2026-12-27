const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const {
  createUsageTracker, resolvePricing, settlePendingBilling, fetchUpstream, adminApi, testApi,
  database, fixture, request, proxy, config, price, chatResponse, sse, auth, admin, usage,
} = require('./fixture.cjs');

beforeEach(t => {
  t.mock.method(console, 'error', () => {});
  t.mock.method(console, 'warn', () => {});
  global.fetch = async () => { throw new Error('Unexpected external request'); };
});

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
  const { items } = JSON.parse((await request(env, '/api/admin/usage/events', undefined, admin)).text).data;
  assert.equal(items.length, 1);
  assert.equal(items[0].metrics.retries, 1);
  assert.equal(items[0].metrics.first_token_ms, undefined);
  assert.equal(items[0].metrics.tokens_per_second, undefined);
  assert.deepEqual(console.warn.mock.calls.map(call => call.arguments[1].status), [503, 429, 429, 429, 400]);
  assert.equal(calls, 1);
});

test('retry selects the top three eligible channels by priority and skips missing prices', async t => {
  const env = await fixture(t, [1, 3, 2, 5, 4, 6].map(priority => config('openai', {
    priority, endpoint: `https://c${priority}.invalid/`,
    deployment_mapper: { 'test-*': priority === 6 ? 'missing' : 'priced' },
  })), { priced: price });
  const calls = [];
  global.fetch = async req => {
    calls.push(new URL(req.url).hostname);
    return new Response('busy', { status: 503 });
  };
  assert.equal((await proxy(env)).status, 503);
  assert.deepEqual(calls, ['c5.invalid', 'c4.invalid', 'c3.invalid']);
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
  const dashboard = JSON.parse((await request(env, '/api/admin/dashboard', undefined, admin)).text).data;
  assert.equal(dashboard.usage, 24);
  assert.equal(dashboard.tokens[0].usage, 24);
  const page = JSON.parse((await request(env, '/api/admin/tokens/search', {}, admin)).text).data;
  assert.equal(page.items[0].usage, dashboard.tokens[0].usage);
  assert.equal(page.items[0].id, dashboard.tokens[0].id);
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
    ['azure-openai-responses', 'https://mock.invalid/openai/responses', '/v1/responses', '/openai/v1/responses'],
    ['azure-openai-responses', 'https://mock.invalid/gateway/openai/v1/responses/', '/v1/responses', '/gateway/openai/v1/responses'],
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
  await assert.rejects(() => testApi('/v1/chat/completions', 'bad', {}));
  assert.equal(values.get('adminToken'), 'admin-secret');
  await assert.rejects(() => adminApi.channels({}, new AbortController().signal));
  assert.equal(values.has('adminToken'), false);
});

test('a manual reset excludes delayed pending and settled charges even after changing cycle', async t => {
  const env = await fixture(t);
  const db = env.sqlite;
  assert.equal((await request(env, '/api/admin/token/test-token/reset', {}, admin)).status, 200);
  const late = db.prepare(`INSERT INTO billing_event (id, token_id, channel, model, cost, estimated, occurred_at, settled_at)
      SELECT ?, billing_id, 'test', 'test-model', 8, 0, datetime('now', '-1 minute'), ? FROM api_token`);
  late.run('settled', 'done');
  late.run('pending', null);
  const totals = () => Object.values(db.prepare('SELECT usage, daily_usage, monthly_usage FROM token_quota').get());
  assert.deepEqual(totals(), [0, 0, 0]);
  await settlePendingBilling(env.DB);
  assert.deepEqual(totals(), [0, 0, 0]);
  db.exec(`INSERT INTO billing_event (id, token_id, channel, model, cost, estimated, occurred_at, settled_at)
    SELECT 'after', billing_id, 'test', 'test-model', 3, 0, strftime('%Y-%m-%dT%H:%M:%fZ','now'), 'done' FROM api_token`);
  const plan = { name: 'test', channel_keys: [], quota_mode: 'monthly', total_quota: 0, monthly_quota: 30, monthly_reset_day: 15 };
  assert.equal((await request(env, '/api/admin/token/test-token', plan, admin)).status, 200);
  assert.deepEqual(totals(), [3, 3, 3]);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM billing_event WHERE settled_at IS NOT NULL').get().n, 3);
});

test('an absent cycle trigger cannot silently change custom subscriptions back to the first', async t => {
  const env = await fixture(t);
  const plan = { name: 'test', channel_keys: [], quota_mode: 'monthly', total_quota: 0, monthly_quota: 20 };
  const save = config => request(env, '/api/admin/token/test-token', config, admin);
  assert.equal((await save({ ...plan, monthly_reset_day: 15 })).status, 200);
  env.sqlite.exec('DROP TRIGGER change_billing_cycle');
  assert.equal((await save(plan)).status, 409);
  assert.equal(JSON.parse(env.sqlite.prepare('SELECT value FROM api_token').get().value).monthly_reset_day, 15);
});

test('rejects partial legacy accounting tables before changing the version', async t => {
  const env = database(t);
  env.sqlite.exec(`CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
    INSERT INTO settings VALUES ('db_version', 'v0.0.4');
    CREATE TABLE api_token (key TEXT PRIMARY KEY, value TEXT, month_key TEXT, usage REAL);`);
  assert.equal((await request(env, '/api/admin/db_initialize', {}, admin)).status, 409);
  assert.equal(env.sqlite.prepare('SELECT value FROM settings').get().value, 'v0.0.4');
});

test('invalid cached counts cannot generate more charges than the input', async t => {
  const env = await fixture(t);
  for (const cached_tokens of [5000, 0.5]) {
    global.fetch = async () => Response.json({ usage: { prompt_tokens: 3, prompt_tokens_details: { cached_tokens } } });
    await proxy(env);
    assert.equal(usage(env), 0);
  }
});

test('custom UTC cycles clamp to month end, recover the selected day and replay in the original cycle', async t => {
  const env = await fixture(t);
  const db = env.sqlite;
  const plan = { name: 'test', channel_keys: [], quota_mode: 'monthly', total_quota: 0, monthly_quota: 100, monthly_reset_day: 31 };
  assert.equal((await request(env, '/api/admin/token/test-token', plan, admin)).status, 200);
  const { sql } = db.prepare("SELECT sql FROM sqlite_schema WHERE name = 'token_quota'").get();
  let now;
  db.function('test_time', () => now);
  db.exec(sql.replace('token_quota', 'test_quota').replaceAll("'now'", 'test_time()'));
  const check = (date, expected) => {
    now = date;
    assert.equal(db.prepare('SELECT monthly_usage FROM test_quota').get().monthly_usage, expected, date);
  };
  const charge = (date, cost, pending = false) => db.prepare(`
    INSERT INTO billing_event (id, token_id, channel, model, cost, estimated, occurred_at, settled_at)
      SELECT ?, billing_id, 'ch', 'test-model', ?, 0, ?, ? FROM api_token
  `).run(date, cost, date, pending ? null : date);
  charge('2024-12-31T00:00:00Z', 9);
  check('2025-01-30T23:59:59.999Z', 9);
  check('2025-01-31T00:00:00Z', 0);
  charge('2025-01-31T00:00:00Z', 10);
  charge('2025-02-27T23:59:59.999Z', 12, true);
  check('2025-02-27T23:59:59.999Z', 22);
  check('2025-02-28T00:00:00Z', 0);
  charge('2025-02-28T00:00:00Z', 7, true);
  charge('2025-03-01T12:00:00Z', 5);
  check('2025-03-30', 12);
  await settlePendingBilling(env.DB);
  check('2025-03-30', 12);
  check('2025-03-31', 0);
  charge('2025-04-30', 8);
  check('2025-05-30', 8);
  check('2025-05-31', 0);
  charge('2028-02-28', 4);
  check('2028-02-28', 4);
  check('2028-02-29', 0);
  assert.equal(usage(env), 55);
});

test('v0.0.4 upgrade replaces calendar billing atomically without clearing usage', async t => {
  const env = await fixture(t);
  const db = env.sqlite;
  db.exec(`UPDATE settings SET value = 'v0.0.4' WHERE key = 'db_version';
    INSERT INTO billing_event (id, token_id, channel, model, cost, estimated, occurred_at, settled_at)
      SELECT 'before', billing_id, 'ch', 'test-model', 8, 0, datetime('now'), datetime('now') FROM api_token;
    DROP TRIGGER change_billing_cycle;
    DROP TRIGGER insert_billing_event;
    DROP TRIGGER settle_billing_event;
    DROP VIEW token_quota;
    ALTER TABLE api_token DROP COLUMN reset_at;
    CREATE VIEW token_quota AS SELECT * FROM api_token;`);
  const plan = { name: 'test', channel_keys: [], quota_mode: 'monthly', total_quota: 0, monthly_quota: 9, monthly_reset_day: 15 };
  const save = () => request(env, '/api/admin/token/test-token', plan, admin);
  assert.equal((await save()).status, 409);
  env.stats.failSql = sql => sql.includes('CREATE TRIGGER IF NOT EXISTS settle_billing_event');
  assert.equal((await request(env, '/api/admin/db_initialize', {}, admin)).status, 500);
  assert.equal(db.prepare('SELECT usage FROM token_quota').get().usage, 8);
  assert.equal(db.prepare("SELECT value FROM settings WHERE key = 'db_version'").get().value, 'v0.0.4');
  assert.equal(db.prepare('PRAGMA table_info(api_token)').all().some(col => col.name === 'reset_at'), false);
  assert.equal((await save()).status, 409);
  env.stats.failSql = null;
  const upgraded = await Promise.all([1, 2].map(() => request(env, '/api/admin/db_initialize', {}, admin)));
  assert.deepEqual(upgraded.map(reply => reply.status), [200, 200]);
  assert.equal((await save()).status, 200);
  assert.equal(db.prepare('SELECT monthly_usage FROM token_quota').get().monthly_usage, 8);
  assert.equal((await request(env, '/api/admin/token/test-token/reset', {}, admin)).status, 200);
  plan.monthly_reset_day = 21;
  assert.equal((await save()).status, 200);
  assert.equal(db.prepare('SELECT monthly_usage FROM token_quota').get().monthly_usage, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM billing_event').get().n, 1);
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
  assert.deepEqual(await testApi('/v1/responses', 'local', {}), { status: 201, data: { native: true } });
  const payload = 'data: {"native":true}\n\n';
  global.fetch = async () => new Response(payload, { headers: { 'content-type': 'text/event-stream' } });
  assert.deepEqual(await testApi('/v1/chat/completions', 'local', {}), { status: 200, data: payload });
  global.fetch = async () => new Response(Uint8Array.of(0, 255), { headers: { 'content-type': 'application/octet-stream' } });
  const audio = await testApi('/v1/audio/speech', 'local', {});
  assert.equal(audio.data.object, 'audio');
  assert.equal(audio.data.size, 2);
  URL.revokeObjectURL(audio.data.url);
  global.fetch = async () => Response.json({ data: [{ b64_json: 'AA==' }] });
  const image = await testApi('/v1/images/generations', 'local', {});
  assert.equal(image.data.object, 'image');
  assert.equal(image.data.count, 1);
  URL.revokeObjectURL(image.data.url);
  global.fetch = async () => new Response('No pricing configured for this model', { status: 503 });
  await assert.rejects(() => testApi('/v1/responses', 'local', {}), /No pricing configured/);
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
    ['azure-openai-responses', 'https://mock.invalid/prefix/openai/responses?custom=1', '/v1/responses', '/prefix/openai/v1/responses', true],
    ['azure-openai-responses', 'https://mock.invalid/prefix/openai/responses?custom=1#', '/v1/responses', '/prefix/openai/responses', true],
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
  const pending = testApi('/v1/responses', 'test-token', {}, {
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

test('catalog limits rows, masks credentials and isolates malformed configurations', async t => {
  const env = await fixture(t, [config('openai', {name:'Alpha'}), config('claude', {name:'Beta'})]);
  const search = (resource, body) => request(env, '/api/admin/' + resource + '/search', body, admin);
  assert.equal((await request(env, '/api/admin/tokens/search', {})).status, 401);
  assert.ok((await search('channels', {size:101})).status >= 400);
  env.sqlite.exec("INSERT INTO channel_config(key,value) VALUES('broken', 'invalid')");
  const first = await search('channels', {size:1});
  assert.equal(first.status, 200);
  const {items,total} = JSON.parse(first.text).data;
  assert.equal(total, 3);
  assert.equal(items.length,1);
  assert.equal(items[0].name,null);
  const second = await search('channels', {page:2,size:1});
  assert.doesNotMatch(second.text, /upstream-secret|api_key/);
  assert.equal(JSON.parse(second.text).data.items[0].name,'Beta');
  const filtered = await search('channels',{type:'openai',term:'ALP'});
  assert.equal(JSON.parse(filtered.text).data.total,1);
  assert.deepEqual(JSON.parse((await search('channels',{page:4,size:1})).text).data,{total:3,items:[]});
  assert.equal(JSON.parse((await search('channels',{term:'%'})).text).data.total,0);
  const tokens = await search('tokens',{scope:'all'});
  assert.doesNotMatch(tokens.text,/test-token/);
  const [{id}] = JSON.parse(tokens.text).data.items;
  const detail = '/api/admin/catalog/tokens/' + id;
  assert.equal((await request(env, detail)).status,401);
  assert.equal(JSON.parse((await request(env,detail,undefined,admin)).text).data.key,'test-token');
  assert.equal((await request(env, '/api/admin/catalog/channels/test-0',undefined,admin)).status,200);
});

test('token ID operations do not overwrite a newly created token with the same key', async t => {
  const env = await fixture(t);
  const path = '/api/admin/tokens';
  const config = {name:'restricted',channel_keys:['test-0'],total_quota:55};
  const create = () => request(env,path,{key:'new-secret-key',config},admin);
  assert.equal((await create()).status,200);
  assert.equal((await create()).status,409);
  const page = await request(env,path+'/search',{scope:'restricted'},admin);
  const {total,items:[{id}]} = JSON.parse(page.text).data;
  assert.equal(total,1);
  assert.doesNotMatch(page.text,/new-secret-key/);
  env.sqlite.prepare("UPDATE api_token SET usage=11 WHERE billing_id=?").run(id);
  assert.equal((await request(env,path+'/'+id+'/reset',{},admin)).status,200);
  assert.equal(env.sqlite.prepare("SELECT usage FROM api_token WHERE billing_id=?").get(id).usage,0);
  assert.equal((await request(env,path,{id,config:{...config,name:'changed'}},admin)).status,200);
  env.sqlite.prepare("DELETE FROM api_token WHERE billing_id=?").run(id);
  assert.equal((await create()).status,200);
  assert.equal((await request(env,path,{id,config},admin)).status,404);
  assert.equal((await request(env,path+'/'+id+'/reset',{},admin)).status,404);
});

test('usage reports isolate UTC periods, billing identities, pending and estimated costs', async t => {
  const env = await fixture(t);
  const { billing_id, key } = env.sqlite.prepare('SELECT billing_id, key FROM api_token').get();
  const insert = env.sqlite.prepare('INSERT INTO billing_event VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const now = new Date().toISOString();
  for (let i = 0; i < 21; i++) {
    insert.run(String(i), billing_id, 'abc', 'test-model', 10, '{"prompt_tokens":5,"cache_write_tokens":3,"cache_write_1h_tokens":2}', 1, now, null);
  }
  insert.run('old', billing_id, 'other', 'old', 300, null, 0, '2000-01-01T00:00:00.000Z', null);
  const url = '/api/admin/usage';
  const read = async path => {
    const response = await request(env, url + path, undefined, admin);
    assert.equal(response.status, 200, response.text);
    assert.ok(!response.text.includes('"'+key+'"'));
    return JSON.parse(response.text).data;
  };
  assert.equal((await request(env, url)).status, 401);
  assert.equal((await request(env, url + '?days=60', undefined, admin)).status, 400);
  const report = await read('?days=1');
  assert.equal(report.series.length, 24);
  assert.deepEqual(report.series.at(-1), { label: now.slice(0, 13), cost: 210, count: 21, estimated: 21, pending: 21, tokens: 168 });
  assert.deepEqual(report.channels, [{ label: 'abc', cost: 210, count: 21 }]);
  const page = await read('/events?days=7&channel=abc&model=test-model&token=' + billing_id + '&page=2&status=pending&bucket=' + now.slice(0, 10));
  assert.equal(page.count, 21);
  assert.equal(page.items.length, 1);
  assert.equal(page.items[0].usage.prompt_tokens, 5);
  assert.equal(page.items[0].metrics, null);
  assert.equal((await read('/events?status=settled')).count, 0);
  assert.equal((await read('/events?channel=other')).cost, 0);
});

test('large embeddings retain trailing usage without buffering the vector payload', async t => {
  const env = await fixture(t);
  const body = JSON.stringify({ data: [{ embedding: 'A'.repeat(8 * 1024 * 1024) }], usage: { prompt_tokens: 23 } });
  global.fetch = async () => new Response(body, { headers: { 'content-type': 'application/json' } });
  const result = await proxy(env, { model: 'test-model', encoding_format: 'base64', input: ['hello'] }, '/v1/embeddings');
  assert.equal(result.text, body);
  assert.equal(usage(env), 23);
});

test('mixed-case media types preserve usage, including binary speech estimates', async t => {
  const env = await fixture(t, [config(), config('openai-audio')]);
  global.fetch = async () => new Response('{"usage":{"prompt_tokens":12}}', {
    headers: { 'content-type': 'Application/JSON; charset=utf-8' },
  });
  await proxy(env);
  assert.equal(usage(env), 12);
  global.fetch = async () => new Response('mp3', { headers: { 'content-type': 'Audio/MPEG' } });
  assert.equal((await proxy(env, { model: 'test-model', input: 'hi' }, '/v1/audio/speech')).text, 'mp3');
  assert.equal(usage(env), 12 + 1 + 21 * 2);
});

test('Responses stream errors suppress estimates even when followed by a completion marker', async t => {
  const env = await fixture(t, [config('openai-responses')], { 'test-model': { ...price, request: 5 } });
  const payload = sse([{ type: 'error', error: { message: 'failed' } },
    { type: 'response.completed', response: { usage: null } }]);
  global.fetch = async () => new Response(payload, { headers: { 'content-type': 'text/event-stream' } });
  assert.equal((await proxy(env, { model: 'test-model', input: 'hi', stream: true }, '/v1/responses')).text, payload);
  assert.equal(usage(env), 0);
});

test('Chat and Responses bill cache writes once and switch the entire request above the long input threshold', async t => {
  const rate = { input: 1, output: 5, cache: 0.05, cache_write: 1.25, cache_write_12h: 2.5,
    long_context_threshold: 272000, long_input_multiplier: 2, long_output_multiplier: 1.5, request: 7 };
  const env = await fixture(t, [config('azure-openai'), config('azure-openai-responses')], { 'test-model': rate });
  await request(env, '/api/admin/token/test-token', { name: 'test', channel_keys: [], total_quota: 5000000 }, admin);
  for (const chat of [true, false]) {
    for (const stream of [false, true]) {
      for (const input of [272000, 272001]) {
        const details = { cached_tokens: 1000, cache_write_tokens: 400 };
        const usageData = chat
          ? { prompt_tokens: input, completion_tokens: 6, prompt_tokens_details: details }
          : { input_tokens: input, output_tokens: 6, input_tokens_details: details };
        const body = { status: 'completed', usage: usageData };
        const event = chat ? body : { type: 'response.completed', response: body };
        global.fetch = async () => stream ? new Response(sse([event]), { headers: { 'content-type': 'text/event-stream' } }) : Response.json(body);
        const long = input > 272000;
        const before = usage(env);
        const extra = chat ? {} : { prompt_cache_options: { ttl: '12h' } };
        const response = await proxy(env, { model: 'test-model', stream, ...extra }, chat ? '/v1/chat/completions' : '/v1/responses');
        assert.equal(response.status, 200);
        const inputCost = input - 1400 + 50 + (chat ? 500 : 1000);
        assert.equal(usage(env) - before, inputCost * (long ? 2 : 1) + (long ? 45 : 30) + 7);
        const data = JSON.parse(env.sqlite.prepare('SELECT usage FROM billing_event ORDER BY rowid DESC LIMIT 1').get().usage);
        assert.equal(data.total_tokens, input + 6);
        assert.equal(data.prompt_tokens, input - 1400);
        assert.equal(data.cache_write_12h_tokens, chat ? undefined : 400);
      }
    }
  }
});

test('invalid OpenAI cache writes cannot create negative or overlapping billed input', async t => {
  const env = await fixture(t);
  for (const writes of [-1, 0.5, 7]) {
    global.fetch = async () => Response.json({ usage: {
      prompt_tokens: 10, completion_tokens: 1, prompt_tokens_details: { cached_tokens: 4, cache_write_tokens: writes },
    } });
    assert.equal((await proxy(env)).status, 200);
    assert.equal(usage(env), 0);
  }
});

test('reported cache lifetimes take precedence over the requested TTL without double charging', async t => {
  const env = await fixture(t, [config('azure-openai-responses')], {
    'test-model': { input: 1, output: 5, cache_write: 1.25, cache_write_12h: 2.5 },
  });
  for (const [ttl, short, extended] of [['30m', 0, 100], ['12h', 100, 0], ['12h', 80, 20]]) {
    global.fetch = async () => Response.json({ status: 'completed', usage: {
      input_tokens: 105, output_tokens: 2, input_tokens_details: {
        cache_write_tokens: 100, cache_write_tokens_details: { ttl_30m_tokens: short, ttl_12h_tokens: extended },
      },
    } });
    const before = usage(env);
    const response = await proxy(env, { model: 'test-model', prompt_cache_options: { ttl } }, '/v1/responses');
    assert.equal(response.status, 200);
    assert.equal(usage(env) - before, 15 + short * 1.25 + extended * 2.5);
  }
});

test('public model routing separates mixed Azure endpoints, aliases and similarly named Responses models', async t => {
  const env = await fixture(t, [
    config('azure-openai', {
      endpoint: 'https://ca.invalid/openai/v1', supported_models: ['chat', 'vec-*'],
      deployment_mapper: { chat: 'text-deploy', 'vec-small': 'vector-deploy', hidden: 'text-deploy' },
      embedding_models: ['vec-*', 'hidden'],
    }),
    config('azure-openai-responses', { endpoint: 'https://se.invalid', supported_models: ['chat'] }),
  ], { 'text-deploy': price, 'vector-deploy': price, chat: price });
  const calls = [];
  global.fetch = async req => {
    calls.push([req.url, (await req.json()).model]);
    return chatResponse();
  };
  assert.deepEqual(JSON.parse((await request(env, '/v1/models', undefined, auth)).text).data.map(x => x.id), ['chat', 'vec-small']);
  const catalog = await request(env, '/api/admin/channels/search', { type: 'azure-openai' }, admin);
  const [entry] = JSON.parse(catalog.text).data.items;
  assert.deepEqual(entry.modelPreview, ['chat', 'vec-*', 'vec-small']);
  assert.deepEqual(entry.embeddingPreview, ['vec-*', 'vec-small']);
  for (const [route, model] of [['chat/completions', 'vec-small'], ['embeddings', 'chat'], ['embeddings', 'hidden'], ['responses', 'vec-small']]) {
    assert.equal((await proxy(env, { model }, '/v1/' + route)).status, 400);
  }
  assert.deepEqual(calls, []);
  for (const [route, model] of [['chat/completions', 'chat'], ['embeddings', 'vec-small'], ['responses', 'chat']]) {
    assert.equal((await proxy(env, { model }, '/v1/' + route)).status, 200);
  }
  assert.deepEqual(calls, [
    ['https://ca.invalid/openai/v1/chat/completions', 'text-deploy'],
    ['https://ca.invalid/openai/v1/embeddings', 'vector-deploy'],
    ['https://se.invalid/openai/v1/responses', 'chat'],
  ]);
});

test('malformed Responses cache usage does not trigger fallback estimates or request fees', async t => {
  const env = await fixture(t, [config('openai-responses')], { 'test-model': { ...price, request: 7 } });
  for (const details of [
    { cached_tokens: 11 }, { cached_tokens: 6, cache_write_tokens: 5 },
    { cache_write_tokens: 9, cache_write_tokens_details: { ttl_30m_tokens: 3, ttl_12h_tokens: 2 } },
  ]) {
    const body = { status: 'completed', usage: { input_tokens: 10, input_tokens_details: details, output_tokens: 5 } };
    for (const stream of [false, true]) {
      global.fetch = async () => stream ? new Response(sse([{ type: 'response.completed', response: body }]),
        { headers: { 'content-type': 'text/event-stream' } }) : Response.json(body);
      assert.equal((await proxy(env, { model: 'test-model', stream }, '/v1/responses')).status, 200);
    }
  }
  assert.equal(usage(env), 0);
  assert.equal(env.sqlite.prepare('SELECT sum(estimated) AS total FROM billing_event').get().total, 0);
});

test('large JSON and fragmented SSE retain trailing long-context usage and response affinity', async t => {
  const rates = { input: 1, output: 5, cache: 0.05, cache_write: 1.25, cache_write_12h: 2.5,
    long_context_threshold: 272000, long_input_multiplier: 2, long_output_multiplier: 1.5 };
  const env = await fixture(t, [config('openai-responses'), config()], { 'test-model': rates });
  await request(env, '/api/admin/token/test-token', { name: 'test', channel_keys: [], total_quota: 5000000 }, admin);
  const output = ['x'.repeat(9 * 1024 * 1024) + '"}', { nested: { usage: { input_tokens: 1 } } }];
  const counts = { input_tokens: 272001, output_tokens: 6, input_tokens_details: {
    cached_tokens: 1000, cache_write_tokens: 400, cache_write_tokens_details: { ttl_30m_tokens: 120, ttl_12h_tokens: 280 },
  } };
  for (const mode of ['json', 'sse', 'chat']) {
    const body = { id: mode, output, status: 'completed', usage: counts };
    const stream = mode !== 'json';
    const payload = stream ? sse([mode === 'chat' ? body : { type: 'response.completed', response: body }]) : JSON.stringify(body);
    const chunks = Buffer.from(payload);
    let offset = 0;
    global.fetch = async () => new Response(new ReadableStream({
      pull(controller) {
        if (offset >= chunks.length) return controller.close();
        const length = offset < 80 || offset > chunks.length - 65536 ? 3 : 65536;
        controller.enqueue(chunks.subarray(offset, offset + length));
        offset += length;
      },
    }), { headers: { 'content-type': stream ? 'text/event-stream' : 'application/json' } });
    const before = usage(env);
    const result = await proxy(env, { model: 'test-model', stream }, mode === 'chat' ? '/v1/chat/completions' : '/v1/responses');
    assert.equal(result.text === payload, true);
    assert.equal(usage(env) - before, 2 * (270601 + 50 + 150 + 700) + 45);
  }
  assert.equal(env.sqlite.prepare('SELECT count(*) AS n FROM response_route').get().n, 2);
});

test('partial modality breakdowns correctly separate image, text and Claude cache usage', async t => {
  const env = await fixture(t, [config('openai-image'), config('claude')], {
    'test-model': { input: 1, output: 2, cache: 0.5, image_input: 4, image_cache: 2, image_output: 10, cache_write: 3, cache_write_1h: 5 },
  });
  global.fetch = async () => Response.json({ usage: {
    input_tokens: 10, input_tokens_details: { text_tokens: 3, image_tokens: 7, cached_tokens: 3, cached_tokens_details: { cached_text_tokens: 1 } },
    output_tokens: 4, output_tokens_details: { text_tokens: 1 },
  } });
  await proxy(env, undefined, '/v1/images/generations');
  assert.equal(usage(env), 2 + 5 * 4 + 0.5 + 2 * 2 + 2 + 3 * 10);
  const before = usage(env);
  global.fetch = async () => Response.json({ usage: { cache_creation_input_tokens: 5, cache_creation: { ephemeral_5m_input_tokens: 3 } } });
  await proxy(env, undefined, '/v1/messages');
  assert.equal(usage(env) - before, 3 * 3 + 2 * 5);
});

test('SSE fast path respects split error labels and terminal markers', async t => {
  const env = await fixture(t, [config()], { 'test-model': { ...price, request: 20 } });
  const parts = ['data: {"choices":[]}\n\neve', 'nt: error\r', '\ndata: [DONE]\n\n'];
  global.fetch = async () => new Response(new ReadableStream({
    start(controller) {
      for (const part of parts) controller.enqueue(new TextEncoder().encode(part));
      controller.close();
    },
  }), { headers: { 'content-type': 'text/event-stream' } });
  const result = await proxy(env, { model: 'test-model', stream: true });
  assert.equal(result.text, parts.join(''));
  assert.equal(usage(env), 0);
});

test('stream metrics ignore heartbeats, roles and usage trailers and count cached input only once', async t => {
  const env = await fixture(t);
  let now = Date.now() - 1000;
  t.mock.method(Date, 'now', () => now);
  let stream;
  global.fetch = async () => {
    now += 25;
    return new Response(new ReadableStream({ start(controller) { stream = controller; } }),
      { headers: { 'content-type': 'text/event-stream' } });
  };
  const { response, pending } = await request(env, '/v1/chat/completions', { model: 'test-model', stream: true }, auth, false);
  const reader = response.body.getReader();
  const send = async (text, delay) => {
    now += delay;
    stream.enqueue(new TextEncoder().encode(text));
    assert.equal(new TextDecoder().decode((await reader.read()).value), text);
  };
  await send(': ping\n\ndata: {"choices":[{"delta":{"role":"assistant","content":""}}]}\n\n', 10);
  const tool = { function: { arguments: 'a'.repeat(70000) } };
  const choices = [{ delta: {} }, { delta: { tool_calls: [{}, tool] } }];
  await send('data: ' + JSON.stringify({ choices }) + '\n\n', 15);
  await send('data: {"choices":[{"delta":{"content":"b"}}]}\n\n', 100);
  await send(sse([{ usage: { prompt_tokens: 100, completion_tokens: 11,
    prompt_tokens_details: { cached_tokens: 25, cache_write_tokens: 15 } } }]), 50);
  stream.close();
  await reader.read();
  await Promise.all(pending);
  const [row] = JSON.parse((await request(env, '/api/admin/usage/events', undefined, admin)).text).data.items;
  assert.deepEqual(row.metrics, { routing_ms: 0, headers_ms: 25, duration_ms: 200, first_token_ms: 50,
    tokens_per_second: 100, cache_hit_percent: 25, status: 200, retries: 0, failed: false });
  assert.equal(row.usage.prompt_tokens, 60);
  assert.ok(!('_metrics' in row.usage));
  assert.equal(row.cost, 99.5);
});

test('cached routing snapshots refresh immediately on price, credential, deployment and permission changes', async t => {
  const env = await fixture(t);
  const seen = [];
  global.fetch = async req => {
    seen.push([req.headers.get('authorization'), (await req.json()).model]);
    return chatResponse();
  };
  await proxy(env);
  await proxy(env);
  assert.equal(usage(env), 28);
  await request(env, '/api/admin/pricing', { 'test-model': { input: 3, output: 0 } }, admin);
  await request(env, '/api/admin/channel/test-0', config('openai', {
    api_key: 'rotated', deployment_mapper: { 'test-model': 'next' },
  }), admin);
  await proxy(env);
  assert.deepEqual(seen.at(-1), ['Bearer rotated', 'next']);
  assert.equal(usage(env), 58);
  await request(env, '/api/admin/token/test-token', { name: 'test', channel_keys: [], total_quota: 58 }, admin);
  assert.equal((await proxy(env)).status, 402);
  env.sqlite.exec("DELETE FROM api_token");
  assert.equal((await proxy(env)).status, 401);
  assert.equal(seen.length, 3);
});

test('slow readers and cancellation retain backpressure and settle incomplete SSE once', async t => {
  const env = await fixture(t, [config()], { 'test-model': { ...price, request: 20 } });
  let produced = 0;
  let cancelled = false;
  const delta = new TextEncoder().encode('data: {"choices":[{"delta":{"content":"hello"}}]}\n\n');
  global.fetch = async () => new Response(new ReadableStream({
    pull(controller) { produced++; controller.enqueue(delta); },
    cancel() { cancelled = true; },
  }), { headers: { 'content-type': 'text/event-stream' } });
  const { response, pending } = await request(env, '/v1/chat/completions', { model: 'test-model', stream: true }, auth, false);
  const reader = response.body.getReader();
  await reader.read();
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(produced <= 2);
  await reader.cancel();
  await Promise.all(pending);
  assert.ok(cancelled);
  const { items } = JSON.parse((await request(env, '/api/admin/usage/events', undefined, admin)).text).data;
  assert.equal(items.length, 1);
  assert.equal(items[0].cost, 0);
  assert.equal(items[0].usage, null);
  assert.equal(items[0].metrics.failed, true);
  assert.equal(items[0].metrics.tokens_per_second, undefined);
});

test('cancelling during a Responses binding preserves reported usage later in the same chunk', async t => {
  const env = await fixture(t, [config('openai-responses')], { 'test-model': { ...price, request: 20 } });
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  env.stats.beforeRun = sql => {
    if (!sql.includes('INSERT INTO response_route')) return;
    started.resolve();
    return release.promise;
  };
  global.fetch = async () => new Response(sse([
    { type: 'response.created', response: { id: 'same-chunk' } },
    { type: 'response.completed', response: { id: 'same-chunk', usage: { input_tokens: 10, output_tokens: 2 } } },
  ]), { headers: { 'content-type': 'text/event-stream' } });
  const { response, pending } = await request(env, '/v1/responses', { model: 'test-model', stream: true }, auth, false);
  const reader = response.body.getReader();
  const read = reader.read();
  await started.promise;
  const cancel = reader.cancel();
  await new Promise(resolve => setImmediate(resolve));
  release.resolve();
  await Promise.all([read, cancel, ...pending]);
  const { items } = JSON.parse((await request(env, '/api/admin/usage/events', undefined, admin)).text).data;
  assert.equal(items.length, 1);
  assert.equal(items[0].cost, 14);
  assert.equal(items[0].metrics.failed, true);
});

test('UTC hour filters include SQLite and ISO timestamps at the same boundaries', async t => {
  const env = await fixture(t);
  t.mock.method(Date, 'now', () => Date.parse('2026-11-01T00:30:00Z'));
  const insert = env.sqlite.prepare("INSERT INTO billing_event VALUES (?, 'id', 'ch', ?, 1, NULL, 0, ?, NULL)");
  for (const separator of [' ', 'T']) {
    insert.run('old' + separator, 'outside', '2026-10-31' + separator + '00:59:59');
    insert.run('first' + separator, 'first', '2026-10-31' + separator + '01:00:00');
    insert.run('last' + separator, 'last', '2026-11-01' + separator + '00:10:00');
    insert.run('next' + separator, 'outside', '2026-11-01' + separator + '01:00:00');
  }
  const read = async (path, query = '') => {
    const response = await request(env, '/api/admin/usage' + path + '?days=1' + query, undefined, admin);
    assert.equal(response.status, 200, response.text);
    return JSON.parse(response.text).data;
  };
  const { summary, series } = await read('/trends');
  assert.equal(summary.count, 4);
  assert.equal(series[0].count, 2);
  assert.equal(series.at(-1).count, 2);
  assert.deepEqual((await read('')).series.map(row => row.count), series.map(row => row.count));
  assert.deepEqual((await read('/options')).models, ['first', 'last']);
  assert.equal((await read('/events')).count, 4);
  assert.equal((await read('/events', '&bucket=2026-10-31T01')).count, 2);
  assert.equal((await read('/events', '&bucket=2026-11-01T00')).count, 2);
});

test('usage trends share event filters, average actual samples and ignore pagination', async t => {
  const env = await fixture(t);
  const { billing_id } = env.sqlite.prepare('SELECT billing_id FROM api_token').get();
  const insert = env.sqlite.prepare('INSERT INTO billing_event VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const time = hours => new Date(now - hours * 3600000).toISOString();
  const put = (id, hours, metrics, token = billing_id, channel = 'abc', model = 'm', settled = null) =>
    insert.run(id, token, channel, model, 5, JSON.stringify({ prompt_tokens: 10, cached_tokens: 2, _metrics: metrics }),
      0, time(hours), settled);
  put('earlier', 3, { duration_ms: 900, first_token_ms: 200, cache_hit_percent: 0 });
  put('later', 0, { duration_ms: 300, tokens_per_second: 34, cache_hit_percent: 80 });
  put('last', 0, { duration_ms: 0, first_token_ms: 100 });
  for (let i = 0; i < 20; i++) put('legacy' + i, 1);
  put('other-token', 1, {}, 'deleted');
  put('other-channel', 1, {}, billing_id, 'def');
  put('other-model', 1, {}, billing_id, 'abc', 'm2');
  put('other-status', 1, {}, billing_id, 'abc', 'm', time(1));
  put('old', 25, {}, 'old-token', 'old-channel', 'old-model');
  const get = async path => {
    const response = await request(env, '/api/admin/usage/' + path, undefined, admin);
    assert.equal(response.status, 200, response.text);
    assert.doesNotMatch(response.text, /test-token|upstream-secret/);
    return JSON.parse(response.text).data;
  };
  const options = await get('options?days=1');
  assert.deepEqual(options.tokens, [{ id: 'deleted', name: null }, { id: billing_id, name: 'test' }]);
  assert.deepEqual(options.channels, ['abc', 'def']);
  assert.deepEqual(options.models, ['m', 'm2']);
  const filter = '?days=1&model=m&channel=abc&status=pending&token=' + billing_id;
  const page = await get('events' + filter + '&page=2');
  const { summary, series } = await get('trends' + filter + '&page=2&bucket=' + time(3).slice(0, 13));
  assert.equal(page.items.length, 3);
  assert.equal(summary.count, page.count);
  assert.equal(summary.cost, page.cost);
  assert.equal(summary.tokens, 23 * 12);
  assert.equal(summary.duration_ms, 400);
  assert.equal(summary.first_token_ms, 150);
  assert.equal(summary.cache_hit_percent, 40);
  assert.equal(summary.tokens_per_second, 34);
  assert.equal(series.length, 24);
  assert.equal(series.at(-1).duration_ms, 150);
  assert.equal(series.at(-2).duration_ms, null);
  assert.equal(series.at(-3).count, 0);
  assert.equal(series.at(-3).first_token_ms, null);
  assert.equal(series.at(-4).label, time(3).slice(0, 13));
  const day = await get('trends?days=30&channel=old-channel');
  assert.equal(day.series.length, 30);
  assert.equal(day.summary.count, 1);
  assert.equal(day.summary.duration_ms, null);
  const empty = await get('trends?status=estimated');
  assert.equal(empty.series.length, 7);
  assert.equal(empty.summary.count, 0);
  assert.equal(empty.summary.cost, 0);
});
