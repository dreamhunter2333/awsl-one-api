const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { mkdtempSync, rmSync } = require('node:fs');
const createRuntime = require('./runtime.cjs');
const { Log } = require('miniflare');
const { getReDocUI, getSwaggerUI } = require('chanfana');
const { tmpdir } = require('node:os');
const path = require('node:path');

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
const sse = events => events.map(event => `data: ${JSON.stringify(event)}\r\n\r\n`).join('');
const price = { input: 1, output: 2, cache: 0.1, request: 3 };
const chat = { choices: [{ message: { content: '原生转发' } }], usage: { prompt_tokens: 10, completion_tokens: 2 } };

test('isolated local Workers runtime and D1 integration', { timeout: 180_000 }, async t => {
  const directory = mkdtempSync(path.join(tmpdir(), 'awsl-worker-test-'));
  let behavior = (_request, response) => response.end(JSON.stringify(chat));
  const received = [];
  const upstream = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    received.push({ url: request.url, headers: request.headers, body });
    response.setHeader('content-type', 'application/json');
    response.setHeader('x-upstream-marker', 'native');
    behavior({ ...received.at(-1) }, response);
  });
  let logs = '';
  class CapturedLog extends Log {
    log(message) { logs = (logs + message + '\n').slice(-3000); }
  }
  const runtime = createRuntime(directory, 'local-admin', { log: new CapturedLog() });
  t.after(async () => {
    try { await runtime.dispose(); }
    finally {
      upstream.closeAllConnections();
      await new Promise(resolve => upstream.close(resolve));
      rmSync(directory, { recursive: true, force: true });
    }
  });
  const upstreamPort = await listen(upstream);
  const assetBase = (await runtime.ready).origin;
  const base = (await runtime.unsafeGetDirectURL()).origin;
  async function call(route, body, options = {}) {
    const response = await fetch((route.startsWith('/api/') || route.startsWith('/v1/') ? base : assetBase) + route, {
      method: body === undefined ? 'GET' : 'POST',
      ...options, headers: { 'content-type': 'application/json', ...options.headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(15_000),
    });
    return response;
  }
  async function admin(route, body, method) {
    const response = await call('/api/admin/' + route, body, {
      headers: { 'x-admin-token': 'local-admin' }, ...(method ? { method } : {}),
    });
    const text = await response.text();
    assert.equal(response.status, 200, text);
    return JSON.parse(text);
  }
  const tokenData = (keys, extra = {}) => ({ name: 'local test', channel_keys: keys, total_quota: 100000, ...extra });
  const config = type => ({ name: type, type, endpoint: `http://127.0.0.1:${upstreamPort}/prefix`,
    api_key: 'upstream-secret', supported_models: ['public-model'], deployment_mapper: { 'public-model': 'deployment' },
    ...(type.startsWith('azure') && !type.endsWith('responses') ? { api_version: 'local-version' } : {}),
  });
  const proxy = (type, route, body = {}) => call(route, { model: 'public-model', custom: { native: true }, ...body }, {
    headers: { ...(type === 'claude' ? { 'x-api-key': `token-${type}` }
        : { Authorization: `Bearer token-${type}`, 'x-api-key': 'client-key' }), 'api-key': 'client-key',
      'x-admin-token': 'do-not-forward', Cookie: 'private=1', 'Proxy-Authorization': 'private', 'anthropic-beta': 'native-feature' },
  });
  const token = async type => (await admin('token')).data.find(row => row.key === `token-${type}`);
  const reset = type => admin(`token/token-${type}/reset`, {});
  async function waitUsage(type, expected) {
    for (let i = 0; i < 60; i++) {
      const row = await token(type);
      if (Math.abs(row.usage - expected) < 1e-8) {
        assert.equal(row.daily_usage, row.usage);
        assert.equal(row.monthly_usage, row.usage);
        return;
      }
      await delay(50);
    }
    assert.fail(`Usage did not reach ${expected}: ${JSON.stringify(await token(type))}\n${logs.slice(-3000)}`);
  }
  await t.test('fresh database authentication, initialization, assets and API docs', async () => {
    assert.equal((await call('/api/admin/auth')).status, 401);
    await admin('auth');
    for (const route of ['dashboard', 'channel_keys']) {
      assert.equal((await call('/api/admin/' + route)).status, 401);
    }
    const empty = (await admin('db_status')).data;
    assert.equal(empty.isCurrent, false);
    assert.equal(empty.counts.tokens, null);
    assert.deepEqual(await (await call('/v1/models')).json(), { object: 'list', data: [] });
    await admin('db_initialize', {});
    await admin('db_initialize', {});
    assert.deepEqual((await admin('dashboard')).data, { channelCount: 0, tokenCount: 0, usage: 0, channels: [], tokens: [] });
    const status = (await admin('db_status')).data;
    assert.ok(status.isCurrent);
    assert.equal(status.tables.filter(table => table.exists).length, 5);
    const page = await call('/channels');
    assert.equal(page.status, 200);
    assert.match(await page.text(), /<div id="root">/);
    assert.equal(await (await call('/api/docs')).text(), getSwaggerUI('/api/openapi.json'));
    assert.equal(await (await call('/api/redocs')).text(), getReDocUI('/api/openapi.json'));
    const spec = await (await call('/api/openapi.json')).json();
    assert.ok(spec.paths['/v1/messages']);
    assert.ok(spec.paths['/v1/embeddings']);
  });

  await t.test('v0.0.3 in-place upgrade preserves quotas, accepts late legacy updates and retains daily history', async () => {
    const db = await runtime.getD1Database('DB');
    await db.batch([
      'DROP VIEW token_quota', 'DROP TABLE billing_event', 'DROP TABLE api_token',
      "UPDATE settings SET value = 'v0.0.3' WHERE key = 'db_version'",
      'CREATE TABLE api_token (key TEXT PRIMARY KEY, value TEXT, usage REAL DEFAULT 0, created_at DATETIME DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP)',
      'CREATE TABLE api_token_usage_period (token_key TEXT NOT NULL, period_type TEXT NOT NULL, period_key TEXT NOT NULL, usage REAL DEFAULT 0, PRIMARY KEY (token_key,period_type,period_key))',
      "INSERT INTO api_token_usage_period VALUES ('v3','day',date('now'),7), ('v3','month',strftime('%Y-%m','now'),7), ('v3','month','2020-02',9)",
    ].map(sql => db.prepare(sql)));
    await db.prepare("INSERT INTO api_token (key, value, usage) VALUES ('v3', ?, 16)").bind(JSON.stringify(tokenData([]))).run();
    await admin('db_initialize', {});
    const read = async () => (await admin('tokens/search', {})).data.items[0];
    const before = await read();
    assert.deepEqual([before.usage, before.daily_usage, before.monthly_usage], [16,7,7]);
    await db.prepare(`INSERT INTO billing_event (id, token_id, channel, model, cost, estimated, occurred_at, settled_at)
        VALUES ('new-worker', ?, 'ch', 'm', 2, 0, datetime('now'), datetime('now'))`).bind(before.id).run();
    await db.batch([
      "UPDATE api_token SET usage = usage + 3 WHERE key = 'v3'",
      "UPDATE api_token_usage_period SET usage = usage + 3 WHERE token_key = 'v3' AND period_key <> '2020-02'",
    ].map(sql => db.prepare(sql)));
    const mixed = await read();
    assert.deepEqual([mixed.usage, mixed.daily_usage, mixed.monthly_usage], [21,12,12]);
    await admin('db_initialize', {});
    const plan = tokenData([], { quota_mode: 'monthly', monthly_reset_day: 31, monthly_quota: 10, total_quota: 0 });
    await admin('tokens', { id: before.id, config: plan });
    const current = await read();
    assert.deepEqual([current.usage, current.daily_usage, current.monthly_usage], [21,12,12]);
    assert.equal((await call('/v1/chat/completions', { model: 'm' }, { headers: { Authorization: 'Bearer v3' } })).status, 402);
    await admin('token/v3/reset', {});
    await admin('token/v3', { ...plan, monthly_reset_day: 1 });
    assert.equal((await read()).monthly_usage, 0);
    await admin('token/v3', undefined, 'DELETE');
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM api_token_usage_period").first()).n, 0);
    await db.batch(['DROP TABLE api_token_usage_period','DROP TABLE api_token','DROP TABLE billing_event','DROP VIEW token_quota'].map(sql => db.prepare(sql)));
    await admin('db_initialize', {});
  });

  await t.test('upgrading v0.0.5 retains old reset days and pending bills, and repairs missing indexes', async () => {
    const db = await runtime.getD1Database('DB');
    const config = tokenData([], { quota_mode: 'monthly', total_quota: 0, monthly_quota: 100, monthly_reset_day: 29 });
    await db.batch([
      'DROP VIEW token_quota', 'DROP TRIGGER change_billing_cycle', 'DROP TRIGGER settle_billing_event',
      'DROP TRIGGER insert_billing_event', 'ALTER TABLE api_token DROP COLUMN reset_at',
      'DROP INDEX billing_event_token_time', "UPDATE settings SET value = 'v0.0.5' WHERE key = 'db_version'",
      "INSERT INTO billing_event (id, token_id, channel, model, cost, estimated, occurred_at) VALUES ('legacy-charge','legacy','ch','m',8,0,datetime('now'))",
    ].map(sql => db.prepare(sql)));
    await db.prepare("INSERT INTO api_token (key, value, billing_id) VALUES ('legacy-key', ?, 'legacy')").bind(JSON.stringify(config)).run();
    assert.equal((await admin('db_status')).data.isCurrent, false);
    await admin('db_initialize', {});
    await admin('db_initialize', {});
    const status = (await admin('db_status')).data;
    assert.equal(status.version, 'v0.0.6');
    assert.ok(status.isCurrent && status.usageIndexes.every(index => index.exists));
    await admin('tokens', { id: 'legacy', config: { ...config, name: 'renamed' } });
    const legacy = (await admin('tokens/search', { term: 'renamed' })).data.items[0];
    assert.equal(legacy.monthly_reset_day, 29);
    assert.equal(legacy.monthly_usage, 8);
    await admin('tokens/legacy/reset', {});
    await db.prepare(`INSERT INTO billing_event (id, token_id, channel, model, cost, estimated, occurred_at)
      VALUES ('late-charge','legacy','ch','m',12,0,datetime('now','-1 minute'))`).run();
    await db.prepare("UPDATE billing_event SET settled_at = datetime('now') WHERE token_id = 'legacy'").run();
    const row = (await admin('tokens/search', { term: 'renamed' })).data.items[0];
    assert.equal(row.usage, 0);
    assert.equal(row.monthly_usage, 0);
    await admin('token/legacy-key', undefined, 'DELETE');
    await db.prepare("DELETE FROM billing_event WHERE token_id = 'legacy'").run();
  });

  const routes = [
    ['openai', '/v1/chat/completions'], ['azure-openai', '/v1/chat/completions'], ['claude', '/v1/messages'],
    ['openai-responses', '/v1/responses'], ['azure-openai-responses', '/v1/responses'],
    ['openai-image', '/v1/images/generations'], ['azure-openai-image', '/v1/images/generations'],
    ['openai-audio', '/v1/audio/speech'], ['azure-openai-audio', '/v1/audio/speech'],
  ];
  await admin('pricing', { 'public-model': price });
  for (const [type] of routes) {
    await admin(`channel/${type}`, config(type));
    await admin(`token/token-${type}`, tokenData([type]));
  }

  await t.test('dashboard and channel selector return bounded previews without credentials', async () => {
    const data = (await admin('dashboard')).data;
    assert.equal(data.channelCount, routes.length);
    assert.equal(data.tokenCount, routes.length);
    assert.equal(data.channels.length, 5);
    assert.equal(data.tokens.length, 5);
    assert.equal(data.tokens[0].total_quota, 100000);
    assert.doesNotMatch(JSON.stringify(data), /upstream-secret|token-|api_key|billing_id/);
    assert.deepEqual((await admin('channel_keys')).data, routes.map(([type]) => type).sort());
  });

  await t.test('D1 paged search isolates secrets and ID-based changes preserve other tokens', async () => {
    const first = (await admin('channels/search', { size: 3 })).data;
    const second = (await admin('channels/search', { page: 2, size: 3 })).data;
    assert.equal(first.total, routes.length);
    assert.equal(new Set([...first.items,...second.items].map(row => row.id)).size, 6);
    assert.doesNotMatch(JSON.stringify(first), /upstream-secret|api_key/);
    const config = tokenData(['claude'], { name: 'Unique Test' });
    await admin('tokens', { key: 'temporary-token-value', config });
    const result = (await admin('tokens/search', { term: 'unique', scope: 'restricted' })).data;
    assert.equal(result.total, 1);
    assert.doesNotMatch(JSON.stringify(result), /temporary-token-value/);
    const [{ id }] = result.items;
    const detail = (await admin('catalog/tokens/' + id)).data;
    assert.equal(detail.key, 'temporary-token-value');
    await admin('tokens', { id, config: { ...config, name: 'renamed' } });
    assert.equal(JSON.parse((await admin('catalog/tokens/' + id)).data.value).name, 'renamed');
    await admin('tokens/' + id + '/reset', {});
    await admin('tokens/' + id, undefined, 'DELETE');
    assert.equal((await admin('tokens/search', {})).data.total, routes.length);
  });

  for (const [type, route] of routes) await t.test(`${type} native forwarding, credential isolation and postpaid D1 update`, async () => {
    let expected = 17;
    let payload = JSON.stringify(chat);
    let contentType = 'application/json';
    if (type === 'claude') {
      payload = JSON.stringify({ type: 'message', content: [{ type: 'thinking', thinking: 'opaque' }],
        usage: { input_tokens: 10, output_tokens: 2, cache_read_input_tokens: 20, cache_creation_input_tokens: 2 } });
      expected = 21;
    } else if (type.endsWith('responses')) {
      payload = JSON.stringify({ status: 'completed', output: [{ type: 'function_call', arguments: '{}' }], usage: { input_tokens: 10, output_tokens: 2 } });
    } else if (type.endsWith('image')) {
      payload = JSON.stringify({ data: [{ b64_json: 'AA==' }] });
      expected = 3;
    } else if (type.endsWith('audio')) {
      payload = Buffer.from([0, 255, 10, 200]);
      contentType = 'audio/mpeg';
      expected = 47;
    }
    behavior = (_req, res) => { res.setHeader('content-type', contentType); res.end(payload); };
    const result = await proxy(type, route, { input: 'hello' });
    assert.equal(result.status, 200, await result.clone().text());
    assert.equal(result.headers.get('x-upstream-marker'), 'native');
    assert.deepEqual(Buffer.from(await result.arrayBuffer()), Buffer.from(payload));
    const forwarded = received.at(-1);
    const header = type.startsWith('azure') ? 'api-key' : type === 'claude' ? 'x-api-key' : 'authorization';
    for (const key of ['authorization', 'api-key', 'x-api-key', 'cookie', 'x-admin-token', 'proxy-authorization']) {
      assert.equal(forwarded.headers[key], key === header ? (header === 'authorization' ? 'Bearer upstream-secret' : 'upstream-secret') : undefined);
    }
    assert.equal(forwarded.headers['anthropic-beta'], 'native-feature');
    assert.deepEqual(forwarded.body.custom, { native: true });
    if (type !== 'azure-openai-image') assert.equal(forwarded.body.model, 'deployment');
    assert.ok(forwarded.url.startsWith('/prefix/'));
    if (type.startsWith('azure') && !type.endsWith('responses')) assert.match(forwarded.url, /api-version=local-version/);
    await waitUsage(type, expected);
  });

  for (const type of ['openai', 'azure-openai']) await t.test(`${type} embeddings and model permissions`, async () => {
    await reset(type);
    const payload = { object: 'list', data: [{ embedding: [0.1, 0.2] }], usage: { prompt_tokens: 10, total_tokens: 10 } };
    behavior = (_req, res) => res.end(JSON.stringify(payload));
    const result = await proxy(type, '/v1/embeddings', { input: ['hello', 'world'] });
    assert.deepEqual(await result.json(), payload);
    assert.match(received.at(-1).url, /embeddings/);
    await waitUsage(type, 13);
    const models = await call('/v1/models', undefined, { headers: { Authorization: `Bearer token-${type}` } });
    assert.deepEqual((await models.json()).data.map(model => model.id), ['public-model']);
    assert.equal((await proxy(type, '/v1/messages')).status, 400);
  });

  await t.test('mixed Azure channels reject wrong endpoints before fetch and isolate other token scopes', async () => {
    const type = 'azure-openai';
    await reset(type);
    await admin('channel/' + type, {
      ...config(type), supported_models: ['public-model', 'vector'], embedding_models: ['vector'],
      model_pricing: { vector: { input: 0.02, output: 0 } },
    });
    try {
      const before = received.length;
      assert.equal((await proxy(type, '/v1/chat/completions', { model: 'vector' })).status, 400);
      assert.equal((await proxy(type, '/v1/embeddings')).status, 400);
      assert.equal((await proxy('openai', '/v1/embeddings', { model: 'vector' })).status, 400);
      assert.equal(received.length, before);
      behavior = (_req, res) => res.end(JSON.stringify({ usage: { prompt_tokens: 10 } }));
      const response = await proxy(type, '/v1/embeddings', { model: 'vector' });
      assert.equal(response.status, 200);
      await response.text();
      assert.match(received.at(-1).url, /deployments\/vector\/embeddings/);
      await waitUsage(type, 0.2);
    } finally {
      await admin('channel/' + type, config(type));
    }
  });

  for (const [type, route] of routes.slice(0, 5)) await t.test(`${type} byte-preserving SSE and billing only after stream closes`, async () => {
    await reset(type);
    let finish;
    const first = ': keepalive\r\n\r\n';
    const events = type === 'claude' ? [
      { type: 'message_start', message: { usage: { input_tokens: 10 } } },
      { type: 'content_block_delta', delta: { type: 'text_delta', text: '你好' } },
      { type: 'message_delta', usage: { output_tokens: 2 } }, { type: 'message_stop' },
    ] : type.endsWith('responses') ? [
      { type: 'response.output_text.delta', delta: '你好' },
      { type: 'response.completed', response: { usage: { input_tokens: 10, output_tokens: 2 } } },
    ] : [{ choices: [{ delta: { content: '你好' } }] }, { usage: { prompt_tokens: 10, completion_tokens: 2 } }];
    const ending = sse(events) + 'data: [DONE]\r\n\r\n';
    behavior = (_req, res) => {
      res.setHeader('content-type', 'text/event-stream');
      res.write(first);
      finish = () => res.end(ending);
    };
    const response = await proxy(type, route, { stream: true, input: 'hi' });
    assert.equal(response.status, 200);
    assert.equal((await token(type)).usage, 0);
    finish();
    assert.equal(await response.text(), first + ending);
    await waitUsage(type, 17);
    const [row] = (await admin('usage/events?channel=' + type)).data.items;
    assert.equal(row.metrics.status, 200);
    assert.ok(row.metrics.first_token_ms >= row.metrics.headers_ms);
    assert.ok(row.metrics.duration_ms >= row.metrics.first_token_ms);
    assert.equal(row.metrics.tokens_per_second, undefined);
    assert.equal(row.usage.completion_tokens, 2);
  });

  await t.test('usage charts and logs use the same token, model and channel on D1', async () => {
    const options = (await admin('usage/options?days=7')).data;
    const refs = options.tokens.filter(row => row.name === 'local test');
    assert.ok(refs.length > 1);
    assert.equal(new Set(refs.map(row => row.id)).size, refs.length);
    assert.doesNotMatch(JSON.stringify(options), /token-openai|upstream-secret|api_key/);
    const row = (await admin('usage/events?channel=openai')).data.items[0];
    const filter = '?days=7&channel=openai&model=public-model&status=settled&token=' + row.token_id;
    const logs = (await admin('usage/events' + filter)).data;
    const { summary, series } = (await admin('usage/trends' + filter)).data;
    assert.equal(series.length, 7);
    assert.equal(summary.count, logs.count);
    assert.equal(summary.cost, logs.cost);
    assert.ok(summary.first_token_ms >= 0 && summary.first_token_ms !== null);
    assert.ok(options.tokens.some(item => item.id === row.token_id));
  });

  for (const type of ['openai-audio', 'azure-openai-audio']) await t.test(`${type} binary streams remain unbilled until body completion`, async () => {
    await reset(type);
    let finish;
    behavior = (_req, res) => {
      res.setHeader('content-type', 'application/octet-stream');
      res.write(Buffer.from([0, 255]));
      finish = () => res.end(Buffer.from([1, 2]));
    };
    const response = await proxy(type, '/v1/audio/speech', { input: 'hello' });
    assert.equal(response.status, 200);
    assert.equal((await token(type)).usage, 0);
    finish();
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), Buffer.from([0, 255, 1, 2]));
    await waitUsage(type, 47);
  });

  for (const type of ['openai-responses', 'azure-openai-responses']) await t.test(`${type} rejects unsupported background and conversations before contacting upstream`, async () => {
    await reset(type);
    const previousCalls = received.length;
    for (const options of [{ background: true }, { conversation: 'conv-test' }]) {
      const response = await proxy(type, '/v1/responses', { ...options, input: 'hello' });
      assert.equal(response.status, 400);
      assert.equal((await response.json()).error.type, 'invalid_request_error');
    }
    assert.equal(received.length, previousCalls);
    await waitUsage(type, 0);
  });

  await t.test('Responses keeps continuations on their recorded channel and disallows cross-token references', async () => {
    const key = 'responses-affinity';
    await admin('channel/' + key, { ...config('openai-responses'), endpoint: `http://127.0.0.1:${upstreamPort}/affinity`, priority: 10 });
    await admin('token/token-openai-responses', tokenData([key, 'openai-responses']));
    behavior = (_req, res) => {
      res.setHeader('content-type', 'text/event-stream');
      res.end(sse([
        { type: 'response.created', response: { id: 'resp-affinity' } },
        { type: 'response.completed', response: { id: 'resp-affinity', usage: { input_tokens: 2, output_tokens: 2 } } },
      ]));
    };
    try {
      const first = await proxy('openai-responses', '/v1/responses', { stream: true });
      assert.match(await first.text(), /resp-affinity/);
      assert.equal(received.at(-1).url, '/affinity/v1/responses');
      await admin('channel/openai-responses', { ...config('openai-responses'), priority: 20 });
      const follow = await proxy('openai-responses', '/v1/responses', { previous_response_id: 'resp-affinity' });
      assert.equal(follow.status, 200);
      await follow.text();
      assert.equal(received.at(-1).url, '/affinity/v1/responses');
      const callCount = received.length;
      const foreign = await proxy('azure-openai-responses', '/v1/responses', { previous_response_id: 'resp-affinity' });
      assert.equal(foreign.status, 400);
      assert.equal(received.length, callCount);
    } finally {
      await admin('token/token-openai-responses', tokenData(['openai-responses']));
      await admin('channel/openai-responses', config('openai-responses'));
      await admin('channel/' + key, undefined, 'DELETE');
    }
  });

  for (const type of ['openai-image', 'azure-openai-image', 'openai-audio', 'azure-openai-audio']) {
    await t.test(`${type} native media SSE reads usage and excludes failed or partial request fees`, async () => {
      const image = type.endsWith('image');
      const route = image ? '/v1/images/generations' : '/v1/audio/speech';
      const partial = { type: image ? 'image_generation.partial_image' : 'speech.audio.delta', b64_json: 'AA==' };
      const done = { type: image ? 'image_generation.completed' : 'speech.audio.done', usage: { input_tokens: 10, output_tokens: 2 } };
      for (const events of [[partial, done], [partial, { type: 'error', error: { message: 'upstream failed' } }], [partial]]) {
        await reset(type);
        const payload = events.map(event => `event: ${event.type}\r\ndata: ${JSON.stringify(event)}\r\n\r\n`).join('');
        behavior = (_req, res) => { res.setHeader('content-type', 'text/event-stream'); res.end(payload); };
        const result = await proxy(type, route, image ? { stream: true } : { input: 'hello', stream_format: 'sse' });
        assert.equal(await result.text(), payload);
        await waitUsage(type, events.includes(done) ? 17 : 0);
      }
    });
  }

  await t.test('a malformed SSE event does not drop later usage or settle before forwarding ends', async () => {
    await reset('openai');
    let finish;
    const first = 'data: {"usage":{"prompt_tokens":10,"completion_tokens":2}}\n\ndata: malformed\n\n';
    behavior = (_req, res) => {
      res.setHeader('content-type', 'text/event-stream');
      res.write(first);
      finish = () => res.end('data: [DONE]\n\n');
    };
    const result = await proxy('openai', '/v1/chat/completions', { stream: true });
    await delay(100);
    assert.equal((await token('openai')).usage, 0);
    finish();
    assert.equal(await result.text(), first + 'data: [DONE]\n\n');
    await waitUsage('openai', 17);
  });

  await t.test('upstream HTTP errors retain status/body and do not charge; retries are capped', async () => {
    await reset('openai');
    for (const key of ['retry-a', 'retry-b', 'retry-c']) await admin(`channel/${key}`, config('openai'));
    await admin('token/token-openai', tokenData(['openai', 'retry-a', 'retry-b', 'retry-c']));
    let attempts = 0;
    behavior = (_req, res) => { attempts++; res.statusCode = 429; res.setHeader('retry-after', '5'); res.end('{"error":"busy"}'); };
    const response = await proxy('openai', '/v1/chat/completions');
    assert.equal(response.status, 429);
    assert.equal(response.headers.get('retry-after'), '5');
    assert.equal(await response.text(), '{"error":"busy"}');
    assert.equal(attempts, 3);
    assert.equal((await token('openai')).usage, 0);
    await admin('token/token-openai', tokenData(['openai']));
    for (const key of ['retry-a', 'retry-b', 'retry-c']) await admin(`channel/${key}`, undefined, 'DELETE');
  });

  await t.test('redirects cannot forward upstream credentials or trigger client redirects', async () => {
    await reset('openai');
    const before = received.length;
    behavior = (_req, res) => { res.statusCode = 307; res.setHeader('location', `http://127.0.0.1:${upstreamPort}/redirected`); res.end(); };
    const response = await proxy('openai', '/v1/chat/completions');
    assert.equal(response.status, 502);
    assert.equal(response.headers.get('location'), null);
    assert.equal(received.length, before + 1);
    assert.equal((await token('openai')).usage, 0);
  });

  for (const [type, route] of [['openai-audio', '/v1/audio/speech'], ['openai', '/v1/chat/completions']]) {
    await t.test(`${type} aborts its upstream when the client cancels an unfinished response`, async () => {
      await reset(type);
      let closed;
      const upstreamClosed = new Promise(resolve => { closed = resolve; });
      const audio = type === 'openai-audio';
      const fragment = audio ? Buffer.from([1, 2]) : sse([{ choices: [{ delta: { content: 'partial' } }] }]);
      behavior = (_req, res) => {
        res.setHeader('content-type', audio ? 'audio/mpeg' : 'text/event-stream');
        res.write(fragment);
        const heartbeat = setInterval(() => res.write(fragment), 50);
        res.on('close', () => { clearInterval(heartbeat); closed(); });
      };
      await new Promise((resolve, reject) => {
        const payload = JSON.stringify({ model: 'public-model', input: 'hello', ...(!audio && { stream: true }) });
        const client = http.request(base + route, {
          agent: false, method: 'POST', timeout: 5000,
          headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload),
            'accept-encoding': 'identity', Authorization: `Bearer token-${type}` },
        }, response => response.once('data', fragment => {
          assert.equal(response.statusCode, 200);
          assert.ok(fragment.length);
          response.socket.resetAndDestroy();
          resolve();
        }));
        client.once('error', reject);
        client.once('timeout', () => client.destroy(new Error('No upstream data')));
        client.end(payload);
      });
      await Promise.race([upstreamClosed, delay(3000).then(() => { throw new Error('Upstream was not cancelled'); })]);
      assert.equal((await token(type)).usage, 0);
    });
  }

  await t.test('monthly subscription enforces the UTC month, daily limits and pending charges without a lifetime cap', async () => {
    const db = await runtime.getD1Database('DB');
    const plan = tokenData(['azure-openai'], { quota_mode: 'monthly', total_quota: 0, monthly_quota: 17 });
    const route = 'token/token-subscription';
    const chatRequest = () => proxy('subscription', '/v1/chat/completions');
    for (const invalid of [{ monthly_quota: 0 }, { monthly_quota: undefined }, { total_quota: 1 }, { quota_mode: 'other' }]) {
      const response = await call('/api/admin/' + route, { ...plan, ...invalid }, { headers: { 'x-admin-token': 'local-admin' } });
      assert.equal(response.status, 400);
    }
    await admin(route, plan);
    behavior = (_req, res) => res.end(JSON.stringify(chat));
    const first = await chatRequest();
    assert.deepEqual(await first.json(), chat);
    await waitUsage('subscription', 17);
    const before = received.length;
    assert.equal((await chatRequest()).status, 402);
    assert.equal(received.length, before);
    await db.prepare("UPDATE api_token SET month_key = strftime('%Y-%m','now','start of month','-1 day'), day_key = NULL WHERE key = 'token-subscription'").run();
    const row = (await admin('tokens/search', { term: 'token-subscription' })).data.items[0];
    assert.equal(row.quota_mode, 'monthly');
    assert.equal(row.monthly_usage, 0);
    assert.equal(row.usage, 17);
    assert.deepEqual(await (await chatRequest()).json(), chat);
    for (let i = 0; i < 60 && (await token('subscription')).usage !== 34; i++) await delay(50);
    const renewed = await token('subscription');
    assert.equal(renewed.usage, 34);
    assert.equal(renewed.monthly_usage, 17);
    await admin(route, { ...plan, monthly_quota: 34, daily_quota: 17 });
    assert.match(await (await chatRequest()).text(), /Daily quota/);
    await admin(route, { ...plan, monthly_quota: 34 });
    await db.prepare("INSERT INTO billing_event (id, token_id, channel, model, cost, estimated, occurred_at) VALUES ('sub-pending', ?, 'azure-openai', 'public-model', 17, 0, datetime('now'))").bind(row.id).run();
    assert.match(await (await chatRequest()).text(), /Monthly quota/);
    await admin(route, tokenData(['azure-openai'], { total_quota: 34 }));
    assert.equal((await chatRequest()).status, 402);
    await admin(route, undefined, 'DELETE');
  });

  await t.test('custom subscription day aligns enforcement, pending charges, summaries and plan edits', async () => {
    const db = await runtime.getD1Database('DB');
    const key = 'token-custom-cycle';
    const plan = tokenData(['azure-openai'], { quota_mode: 'monthly', total_quota: 0, monthly_quota: 17 });
    for (const day of [0, 29, 30, 32, 1.5, '15', null]) {
      const response = await call('/api/admin/tokens', { key, config: { ...plan, monthly_reset_day: day } },
        { headers: { 'x-admin-token': 'local-admin' } });
      assert.equal(response.status, 400);
    }
    const today = new Date();
    const day = today.getUTCDate() === 1 ? 15 : Math.min(today.getUTCDate(), 28);
    const start = Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - Number(today.getUTCDate() < day), day);
    await admin('tokens', { key, config: { ...plan, monthly_reset_day: day } });
    const summary = async () => (await admin('tokens/search', { term: key })).data.items[0];
    const { id, monthly_reset_day } = await summary();
    assert.equal(monthly_reset_day, day);
    const add = (name, time, amount, settled) => db.prepare(`
      INSERT INTO billing_event (id, token_id, channel, model, cost, estimated, occurred_at, settled_at)
        VALUES (?, ?, 'azure-openai', 'public-model', ?, 0, ?, ?)`)
      .bind(name, id, amount, new Date(time).toISOString(), settled ? new Date().toISOString() : null).run();
    await add('before-reset', start - 1, 40, true);
    await add('at-reset', start, 10, true);
    await add('pending-previous', start - 2, 20, false);
    await add('pending-current', start + 1, 7, false);
    assert.equal((await summary()).monthly_usage, 17);
    const dashboard = (await admin('dashboard')).data.tokens.find(row => row.id === id);
    assert.equal(dashboard.monthly_reset_day, day);
    assert.equal(dashboard.monthly_usage, 17);
    const before = received.length;
    assert.match(await (await proxy('custom-cycle', '/v1/chat/completions')).text(), /Monthly quota/);
    assert.equal(received.length, before);
    await admin('tokens', { id, config: plan });
    assert.equal((await summary()).monthly_usage, today.getUTCDate() === 1 ? 0 : 77);
    await admin('tokens', { id, config: { ...plan, monthly_reset_day: day } });
    assert.equal((await summary()).monthly_usage, 17);
    await admin('token/' + key, undefined, 'DELETE');
  });

  await t.test('concurrent postpaid increments, quota rejection, reset and token deletion', async () => {
    await reset('openai');
    behavior = (_req, res) => res.end(JSON.stringify(chat));
    await Promise.all(Array.from({ length: 5 }, async () => {
      const response = await proxy('openai', '/v1/chat/completions');
      assert.equal(response.status, 200, await response.text());
    }));
    await waitUsage('openai', 85);
    await admin('token/token-openai', tokenData(['openai'], { total_quota: 85 }));
    assert.equal((await proxy('openai', '/v1/chat/completions')).status, 402);
    await reset('openai');
    await waitUsage('openai', 0);
    await admin('token/token-openai', undefined, 'DELETE');
    assert.equal((await proxy('openai', '/v1/chat/completions')).status, 401);
    await admin('token/token-openai', tokenData(['openai']));
    await waitUsage('openai', 0);
  });

  await t.test('channel update/delete, pricing validation and restricted model access', async () => {
    await admin('channel/openai', { ...config('openai'), supported_models: ['changed-model'], deployment_mapper: {} });
    assert.equal((await proxy('openai', '/v1/chat/completions')).status, 400);
    const channels = (await admin('channel')).data;
    assert.deepEqual(JSON.parse(channels.find(row => row.key === 'openai').value).supported_models, ['changed-model']);
    await admin('channel/openai', undefined, 'DELETE');
    assert.equal((await call('/v1/models', undefined, { headers: { Authorization: 'Bearer token-openai' } }).then(r => r.json())).data.length, 0);
    const invalid = await call('/api/admin/pricing', { invalid: { input: -1, output: 0 } }, { headers: { 'x-admin-token': 'local-admin' } });
    assert.equal(invalid.status, 400);
    assert.deepEqual((await admin('pricing')).data, { 'public-model': price });
  });
  await t.test('D1 validates and resolves tokens bound to more than 100 channels', async () => {
    const db = await runtime.getD1Database('DB');
    const keys = Array.from({ length: 105 }, (_, i) => `wide-${i}`);
    await db.prepare(`INSERT INTO channel_config (key, value)
      SELECT value, ? FROM json_each(?)`).bind(JSON.stringify(config('openai')), JSON.stringify(keys)).run();
    await admin('token/token-wide', tokenData(keys));
    behavior = (_req, res) => res.end(JSON.stringify(chat));
    const response = await proxy('wide', '/v1/chat/completions');
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), chat);
    await waitUsage('wide', 17);
  });

});

test('isolated scheduled Worker replays pending charges once for the original UTC period', async t => {
  const directory = mkdtempSync(path.join(tmpdir(), 'awsl-cron-test-'));
  const cron = createRuntime(directory, 'local-admin', { scheduled: true });
  t.after(async () => {
    try { await cron.dispose(); }
    finally { rmSync(directory, { recursive: true, force: true }); }
  });
  const base = (await cron.ready).origin;
  const init = await fetch(base + '/api/admin/db_initialize', {
    method: 'POST', headers: { 'x-admin-token': 'local-admin' },
  });
  assert.equal(init.status, 200);
  const db = await cron.getD1Database('DB');
  await db.prepare("INSERT INTO api_token (key, billing_id) VALUES ('cron-token', 'cron-id')").run();
  await db.prepare(`INSERT INTO billing_event (id, token_id, channel, model, cost, estimated, occurred_at)
    VALUES ('queued-billing-test', 'cron-id', 'openai', 'public-model', 7, 0, '2025-01-31T23:59:00Z')`).run();
  assert.equal((await db.prepare("SELECT usage FROM token_quota WHERE key = 'cron-token'").first()).usage, 7);
  const worker = await cron.getWorker();
  const trigger = async () => {
    const result = await worker.scheduled({ cron: '*/5 * * * *' });
    assert.equal(result.outcome, 'ok');
  };
  await trigger();
  await trigger();
  const ledger = await db.prepare("SELECT settled_at FROM billing_event WHERE id = 'queued-billing-test'").first();
  assert.ok(ledger.settled_at);
  assert.equal((await db.prepare("SELECT usage FROM api_token WHERE key = 'cron-token'").first()).usage, 7);
  assert.deepEqual(await db.prepare("SELECT day_key, month_key FROM api_token WHERE key = 'cron-token'").first(),
    { day_key: '2025-01-31', month_key: '2025-01' });
  assert.deepEqual(await db.prepare("SELECT daily_usage, monthly_usage FROM token_quota WHERE key = 'cron-token'").first(),
    { daily_usage: 0, monthly_usage: 0 });
  await db.prepare(`INSERT INTO billing_event (id, token_id, channel, model, cost, estimated, occurred_at, settled_at)
    VALUES ('current-charge', 'cron-id', 'openai', 'public-model', 5, 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), datetime('now'))`).run();
  await db.prepare(`INSERT INTO billing_event (id, token_id, channel, model, cost, estimated, occurred_at)
    VALUES ('second-late-charge', 'cron-id', 'openai', 'public-model', 4, 0, '2025-01-31T23:59:10Z')`).run();
  await Promise.all([trigger(), trigger()]);
  assert.deepEqual(await db.prepare("SELECT usage, daily_usage, monthly_usage FROM token_quota WHERE key = 'cron-token'").first(),
    { usage: 16, daily_usage: 5, monthly_usage: 5 });

});
