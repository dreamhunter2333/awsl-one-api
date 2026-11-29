const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { mkdtempSync, rmSync, cpSync } = require('node:fs');
const { buildSync } = require('esbuild');
const { Miniflare, Log } = require('miniflare');
const { tmpdir } = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
const sse = events => events.map(event => `data: ${JSON.stringify(event)}\r\n\r\n`).join('');
const price = { input: 1, output: 2, cache: 0.1, request: 3 };
const chat = { choices: [{ message: { content: '原生转发' } }], usage: { prompt_tokens: 10, completion_tokens: 2 } };

test('isolated local Workers runtime and D1 integration', { timeout: 180_000 }, async t => {
  const directory = mkdtempSync(path.join(tmpdir(), 'awsl-worker-test-'));
  buildSync({ entryPoints: [path.join(root, 'src/index.ts')], bundle: true, format: 'esm',
    platform: 'browser', target: 'es2022', outfile: path.join(directory, 'worker.js'), logLevel: 'silent' });
  cpSync(path.join(root, 'public'), path.join(directory, 'public'), { recursive: true });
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
  const upstreamPort = await listen(upstream);
  let logs = '';
  class CapturedLog extends Log {
    log(message) { logs = (logs + message + '\n').slice(-3000); }
  }
  const runtime = new Miniflare({
    name: 'awsl-local-integration', rootPath: directory, modulesRoot: directory,
    modules: true, scriptPath: path.join(directory, 'worker.js'),
    compatibilityDate: '2025-04-28', compatibilityFlags: ['enable_request_signal'],
    unsafeDirectSockets: [{ host: '127.0.0.1', port: 0 }],
    bindings: { ADMIN_TOKEN: 'local-admin' },
    d1Databases: { DB: '00000000-0000-0000-0000-000000000001' },
    d1Persist: path.join(directory, 'state'), log: new CapturedLog(), cf: false,
    assets: {
      directory: path.join(directory, 'public'),
      routerConfig: { has_user_worker: true, static_routing: { user_worker: ['/api/*', '/v1/*'] } },
      assetConfig: { not_found_handling: 'single-page-application' },
    },
  });
  t.after(async () => {
    try { await runtime.dispose(); }
    finally {
      upstream.closeAllConnections();
      await new Promise(resolve => upstream.close(resolve));
      rmSync(directory, { recursive: true, force: true });
    }
  });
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
    assert.deepEqual(await (await call('/v1/models')).json(), { object: 'list', data: [] });
    await admin('db_initialize', {});
    await admin('db_initialize', {});
    const status = (await admin('db_status')).data;
    assert.ok(status.isCurrent);
    assert.equal(status.tables.filter(table => table.exists).length, 5);
    const page = await call('/channels');
    assert.equal(page.status, 200);
    assert.match(await page.text(), /<div id="root">/);
    const spec = await (await call('/api/openapi.json')).json();
    assert.ok(spec.paths['/v1/messages']);
    assert.ok(spec.paths['/v1/embeddings']);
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
  buildSync({ entryPoints: [path.join(root, 'src/index.ts')], bundle: true, format: 'esm', platform: 'browser',
    target: 'es2022', outfile: path.join(directory, 'worker.js'), logLevel: 'silent' });
  const cron = new Miniflare({
    modules: true, scriptPath: path.join(directory, 'worker.js'), modulesRoot: directory,
    compatibilityDate: '2025-04-28', unsafeTriggerHandlers: true, cf: false,
    d1Databases: ['DB'], bindings: { ADMIN_TOKEN: 'local-admin' },
  });
  t.after(async () => {
    try { await cron.dispose(); }
    finally { rmSync(directory, { recursive: true, force: true }); }
  });
  const init = await cron.dispatchFetch('http://local.test/api/admin/db_initialize', {
    method: 'POST', headers: { 'x-admin-token': 'local-admin' },
  });
  assert.equal(init.status, 200);
  const db = await cron.getD1Database('DB');
  await db.prepare("INSERT INTO api_token (key, billing_id) VALUES ('cron-token', 'cron-id')").run();
  await db.prepare(`INSERT INTO billing_event (id, token_id, channel, model, cost, estimated, occurred_at)
    VALUES ('queued-billing-test', 'cron-id', 'openai', 'public-model', 7, 0, '2025-01-31T23:59:00Z')`).run();
  assert.equal((await db.prepare("SELECT usage FROM token_quota WHERE key = 'cron-token'").first()).usage, 7);
  for (let i = 0; i < 2; i++) {
    const schedule = await cron.dispatchFetch('http://local.test/cdn-cgi/handler/scheduled?cron=' + encodeURIComponent('*/5 * * * *'));
    assert.equal(schedule.status, 200, await schedule.text());
  }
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
  const url = 'http://local.test/cdn-cgi/handler/scheduled?cron=' + encodeURIComponent('*/5 * * * *');
  const results = await Promise.all([cron.dispatchFetch(url), cron.dispatchFetch(url)]);
  for (const result of results) assert.equal(result.status, 200, await result.text());
  assert.deepEqual(await db.prepare("SELECT usage, daily_usage, monthly_usage FROM token_quota WHERE key = 'cron-token'").first(),
    { usage: 16, daily_usage: 5, monthly_usage: 5 });

});
