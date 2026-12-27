const { test } = require('node:test');
const assert = require('node:assert/strict');
const Ajv = require('ajv/dist/2020');
const { app, admin, auth, config, database, fixture, price, request, chatResponse, sse } = require('./fixture.cjs');

const json = 'application/json';
const ajv = new Ajv({ strict: false });
ajv.addFormat('uri', value => URL.canParse(value));
const contract = app.request('/api/openapi.json').then(response => response.json());
const bodyOf = operation => operation.requestBody.content[json].schema;

async function checkResponse(operation, response) {
  const { responses } = operation;
  const { status } = response;
  const entry = responses[status] ?? responses[Math.floor(status / 100) + 'XX'] ?? responses.default;
  assert.ok(entry, `${operation.operationId} missing ${status}`);
  if (!entry.content) {
    assert.equal(response instanceof Response ? await response.text() : response.text, '');
    return;
  }
  const media = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  const schema = (entry.content[media] ?? entry.content[media?.split('/')[0] + '/*'] ?? entry.content['*/*'])?.schema;
  assert.ok(schema, `${operation.operationId} missing ${response.status} ${media}`);
  if (schema.format === 'binary') {
    assert.ok(response instanceof Response);
    return response.arrayBuffer();
  }
  const text = response instanceof Response ? await response.text() : response.text;
  const data = media === json || media?.endsWith('+json') ? JSON.parse(text) : text;
  assert.ok(ajv.validate(schema, data), `${operation.operationId}: ${ajv.errorsText()}`);
  return data;
}

test('OpenAPI covers every admin operation, its authentication and its actual success payload', async t => {
  const env = database(t);
  const spec = await contract;
  assert.equal(spec.openapi, '3.1.0');
  assert.deepEqual(spec.components.securitySchemes.AdminToken, { type: 'apiKey', in: 'header', name: 'x-admin-token' });
  const operations = new Set();
  for (const [path, methods] of Object.entries(spec.paths)) {
    for (const [method, operation] of Object.entries(methods)) {
      assert.ok(operation.operationId && !operations.has(operation.operationId));
      operations.add(operation.operationId);
      if (!path.startsWith('/api/admin/')) continue;
      assert.deepEqual(operation.security, [{ AdminToken: [] }]);
      const response = await app.request(path.replace(/\{\w+\}/g, 'demo'), { method: method.toUpperCase() }, env);
      assert.equal(response.status, 401);
      await checkResponse(operation, response);
    }
  }
  const covered = new Set();
  async function run(method, route, body, key) {
    const path = '/api/admin/' + route;
    const operation = spec.paths[path][method];
    if (body) assert.ok(ajv.validate(bodyOf(operation), body), ajv.errorsText());
    const url = path.replace('{key}', key).replace('{resource}/{id}', 'channels/test');
    const response = await app.request(url, {
      method: method.toUpperCase(), headers: { ...admin, 'content-type': json }, body: JSON.stringify(body),
    }, env);
    assert.equal(response.status, 200, path);
    covered.add(operation.operationId);
    return (await checkResponse(operation, response)).data;
  }
  await run('get', 'auth');
  await run('get', 'db_status');
  await run('post', 'db_initialize');
  await run('post', 'pricing', { demo: price });
  await run('post', 'channel/{key}', config(), 'test');
  const fixed = { name: 'test', total_quota: 1, channel_keys: ['test'] };
  await run('post', 'token/{key}', fixed, 'first');
  await run('post', 'tokens', { key: 'second', config: fixed });
  for (const path of ['db_status', 'channel', 'channel_keys', 'token', 'dashboard', 'pricing', 'usage', 'usage/events', 'usage/trends', 'usage/options', 'catalog/{resource}/{id}']) {
    await run('get', path);
  }
  await run('post', 'channels/search', {});
  const { items } = await run('post', 'tokens/search', { term: 'second' });
  for (const [type, key] of [['tokens', items[0].id], ['token', 'first']]) {
    await run('post', type + '/{key}/reset', undefined, key);
    await run('delete', type + '/{key}', undefined, key);
  }
  await run('delete', 'channel/{key}', undefined, 'test');
  for (const [path, methods] of Object.entries(spec.paths)) {
    if (path.startsWith('/api/admin/')) {
      for (const operation of Object.values(methods)) assert.ok(covered.has(operation.operationId), path);
    }
  }
});

test('usage event schema covers measured requests and legacy rows', async t => {
  const env = await fixture(t);
  t.mock.method(global, 'fetch', chatResponse);
  await request(env, '/v1/chat/completions', { model: 'test-model' }, auth);
  env.sqlite.exec(`INSERT INTO billing_event (id, token_id, channel, model, cost, usage, estimated, occurred_at, settled_at)
    VALUES ('old', 'legacy', 'ch', 'm', 0, 'null', 0, datetime('now'), datetime('now'))`);
  const path = '/api/admin/usage/events';
  const { data } = await checkResponse((await contract).paths[path].get, await request(env, path, undefined, admin));
  assert.deepEqual(data.items.map(row => row.metrics?.status ?? null).sort(), [200, null]);
});

test('OpenAPI validates subscription boundaries, channel rules and both admin error formats', async t => {
  const env = await fixture(t);
  const { paths } = await contract;
  const url = '/api/admin/tokens';
  const operation = paths[url].post;
  const monthly = { name: 'test', quota_mode: 'monthly', channel_keys: [], monthly_quota: 1, total_quota: 0 };
  for (const day of [0, 1, 28, 29, 30, 31, 32]) {
    const body = { key: 'day-' + day, config: { ...monthly, monthly_reset_day: day } };
    const valid = [1, 28, 31].includes(day);
    assert.equal(ajv.validate(bodyOf(operation), body), valid);
    const result = await request(env, url, body, admin);
    assert.equal(result.status, valid ? 200 : 400);
    await checkResponse(operation, result);
  }
  for (const extra of [{ monthly_quota: 0 }, { total_quota: 1 }, { quota_mode: 'fixed', monthly_reset_day: 2 }]) {
    const body = { key: 'invalid', config: { ...monthly, ...extra } };
    assert.equal(ajv.validate(bodyOf(operation), body), false);
    assert.equal((await request(env, url, body, admin)).status, 400);
  }
  const legacy = { ...monthly, monthly_reset_day: 29 };
  const upsert = paths['/api/admin/token/{key}'].post;
  assert.ok(ajv.validate(bodyOf(upsert), legacy));
  assert.equal((await request(env, '/api/admin/token/new-key', legacy, admin)).status, 400);
  env.sqlite.prepare("UPDATE api_token SET value = ? WHERE key = 'test-token'").run(JSON.stringify(legacy));
  assert.equal((await request(env, '/api/admin/token/test-token', legacy, admin)).status, 200);
  const noModels = config('openai', { supported_models: [] });
  assert.equal(ajv.validate(bodyOf(paths['/api/admin/channel/{key}'].post), noModels), false);
  const missing = await request(env, url, { key: 'missing', config: { ...monthly, channel_keys: ['absent'] } }, admin);
  assert.equal(missing.status, 400);
  await checkResponse(operation, missing);
  const conflict = await request(env, url, { key: 'day-1', config: monthly }, admin);
  assert.equal(conflict.status, 409);
  await checkResponse(operation, conflict);
});

test('invalid JSON cannot clear prices and explicit empty pricing still works', async t => {
  const env = await fixture(t);
  const path = '/api/admin/pricing';
  const operation = (await contract).paths[path].post;
  assert.equal(operation.requestBody.required, true);
  for (const body of ['', '{', 'null', '{"demo":{"input":-1,"output":2}}']) {
    const response = await app.request(path, { method: 'POST', headers: { ...admin, 'content-type': json }, body }, env);
    assert.equal(response.status, 400);
    await checkResponse(operation, response);
  }
  const read = async () => JSON.parse((await request(env, path, undefined, admin)).text).data;
  assert.deepEqual(await read(), { 'test-model': price });
  assert.equal((await request(env, path, {}, admin)).status, 200);
  assert.deepEqual(await read(), {});
});

test('proxy schemas require a model, allow native fields and describe authentication and media types', async t => {
  const env = await fixture(t);
  const { components, paths } = await contract;
  assert.equal(components.securitySchemes.BearerAuth.scheme, 'bearer');
  assert.equal(components.securitySchemes.ApiKey.name, 'x-api-key');
  const security = [{ BearerAuth: [] }, { ApiKey: [] }];
  const models = paths['/v1/models'].get;
  assert.deepEqual(models.security, [...security, {}]);
  for (const headers of [{}, auth, { 'x-api-key': 'test-token' }, { Authorization: 'bearer test-token' }]) {
    const result = await request(env, '/v1/models', undefined, headers);
    assert.equal(result.status, 200);
    const { data } = await checkResponse(models, result);
    assert.deepEqual(data.map(item => item.id), headers.Authorization || headers['x-api-key'] ? ['test-model'] : []);
  }
  const invalid = await request(env, '/v1/models', undefined, { Authorization: 'Bearer invalid', 'x-api-key': 'test-token' });
  assert.equal(invalid.status, 401);
  await checkResponse(models, invalid);
  for (const path of ['chat/completions', 'messages', 'responses', 'embeddings', 'audio/speech', 'images/generations']) {
    const url = '/v1/' + path;
    const op = paths[url].post;
    assert.deepEqual(op.security, security);
    assert.equal(op.requestBody.required, true);
    const schema = bodyOf(op);
    assert.ok(ajv.validate(schema, { ...schema.example, custom: true, stream: true }));
    for (const body of [{}, { model: ' ' }, { model: 'test-model', stream: 'false' }]) {
      assert.equal(ajv.validate(schema, body), false);
      const result = await request(env, url, body, auth);
      assert.equal(result.status, 400);
      await checkResponse(op, result);
    }
    const anonymous = await request(env, url, {});
    assert.equal(anonymous.status, 401);
    await checkResponse(op, anonymous);
    for (const status of [200, '2XX', 400, 401, 402, 429, 500, 502, 503, 504, 'default']) assert.ok(op.responses[status]);
  }
  const responses = paths['/v1/responses'].post;
  assert.ok(responses.responses[200].content['text/event-stream']);
  assert.equal(paths['/v1/audio/speech'].post.responses[200].content['audio/*'].schema.format, 'binary');
});

test('catalog searches distinguish an omitted body from malformed filters', async t => {
  const env = await fixture(t);
  const { paths } = await contract;
  for (const url of ['/api/admin/channels/search', '/api/admin/tokens/search']) {
    const op = paths[url].post;
    assert.ok(!op.requestBody.required);
    for (const body of [undefined, '{}', '{', 'null', 'false']) {
      const result = await app.request(url, { method: 'POST', headers: { ...admin, 'content-type': json }, body }, env);
      assert.equal(result.status, !body || body === '{}' ? 200 : 400);
      await checkResponse(op, result);
    }
  }
});

test('invalid proxy options match the published schemas and never reach the upstream', async t => {
  const env = await fixture(t, [config(), config('openai-responses')]);
  const { paths } = await contract;
  const upstream = t.mock.method(global, 'fetch', chatResponse);
  for (const [url, options] of [
    ['/v1/chat/completions', ['abc', [], 1, { include_usage: 'false' }].map(stream_options => ({ stream_options }))],
    ['/v1/responses', [
      { background: true }, { background: 'true' }, { conversation: 'id' }, { conversation: {} },
      { previous_response_id: '' }, { previous_response_id: 'x'.repeat(257) }, { previous_response_id: 0 }, { store: 'false' },
    ]],
  ]) {
    const op = paths[url].post;
    for (const extra of options) {
      const body = { model: 'test-model', stream: true, ...extra };
      assert.equal(ajv.validate(bodyOf(op), body), false);
      const result = await request(env, url, body, auth);
      assert.equal(result.status, 400);
      const error = await checkResponse(op, result);
      if (url === '/v1/responses') {
        assert.equal(error.error.type, 'invalid_request_error');
        assert.equal(typeof error.error.message, 'string');
      } else assert.match(error, /stream_options/);
    }
  }
  assert.equal(upstream.mock.callCount(), 0);
});

test('proxy examples preserve native fields and only streaming chat overrides include_usage', async t => {
  const env = await fixture(t, ['azure-openai', 'claude', 'openai-responses', 'openai-audio', 'azure-openai-image'].map(type => config(type)));
  const { paths } = await contract;
  const events = sse([{ choices: [], usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 } }]);
  let forwarded;
  let upstream;
  t.mock.method(global, 'fetch', async req => {
    forwarded = await req.json();
    return upstream;
  });
  for (const [path, options, response] of [
    ['chat/completions', { stream: true, stream_options: { include_usage: false, extra: 1 } },
      new Response(events, { headers: { 'content-type': 'text/event-stream; charset=utf-8' } })],
    ['chat/completions', { stream_options: null }, chatResponse()],
    ['embeddings', { stream: true }, Response.json({ data: [], usage: { prompt_tokens: 1, total_tokens: 1 } }, { status: 201 })],
    ['messages', { stream_options: 'native' }, Response.json({ content: [], usage: { input_tokens: 1, output_tokens: 2 } })],
    ['responses', { store: false, background: false, conversation: null, previous_response_id: null },
      Response.json({ id: 'unstored', status: 'completed', usage: { input_tokens: 1, output_tokens: 1 } })],
    ['responses', { store: null, background: null }, Response.json({ status: 'queued' }, { status: 202 })],
    ['images/generations', {}, new Response(null, { status: 204 })],
    ['audio/speech', {}, new Response(Uint8Array.of(0, 255, 1), { headers: { 'content-type': 'audio/wav' } })],
  ]) {
    const url = '/v1/' + path;
    const op = paths[url].post;
    const input = { ...bodyOf(op).example, model: 'test-model', custom: { enabled: true }, ...options };
    assert.ok(ajv.validate(bodyOf(op), input), ajv.errorsText());
    upstream = response;
    const expected = await response.clone().arrayBuffer();
    const { response: result, pending } = await request(env, url, input, auth, false);
    assert.equal(result.status, response.status);
    assert.equal(result.headers.get('content-type'), response.headers.get('content-type'));
    assert.deepEqual(await result.clone().arrayBuffer(), expected);
    await checkResponse(op, result);
    await Promise.all(pending);
    if (path === 'chat/completions' && input.stream) input.stream_options.include_usage = true;
    if (path === 'images/generations') delete input.model;
    assert.deepEqual(forwarded, input, path);
  }
  assert.equal(env.sqlite.prepare('SELECT COUNT(*) AS n FROM response_route').get().n, 0);
});

test('proxy errors distinguish gateway failures from native status, media and retry headers', async t => {
  const env = await fixture(t);
  const url = '/v1/chat/completions';
  const op = (await contract).paths[url].post;
  const body = { model: 'test-model' };
  let upstream;
  t.mock.method(global, 'fetch', async () => upstream);
  for (const status of [403, 404, 418, 422, 429, 500, 502, 503, 504]) {
    upstream = Response.json({ code: status }, { status, headers: { 'content-type': 'application/problem+json', 'retry-after': '3' } });
    const result = await request(env, url, body, auth);
    assert.equal(result.status, status);
    if (status === 429 || status === 503) assert.ok(op.responses[status].headers['Retry-After']);
    assert.equal(result.headers.get('retry-after'), '3');
    assert.deepEqual(await checkResponse(op, result), { code: status });
  }
  upstream = Response.redirect('https://example.invalid/', 307);
  const redirect = await request(env, url, body, auth);
  assert.equal(redirect.status, 502);
  assert.equal(await checkResponse(op, redirect), 'Upstream channel request failed');
  for (const [input, expected] of [[{ model: 'unknown' }, 400], [body, 503], [body, 402]]) {
    if (expected === 503) await request(env, '/api/admin/pricing', {}, admin);
    if (expected === 402) await request(env, '/api/admin/token/test-token', { name: 'test', channel_keys: [], total_quota: 0 }, admin);
    const result = await request(env, url, input, auth);
    assert.equal(result.status, expected);
    assert.equal(typeof await checkResponse(op, result), 'string');
  }
});
