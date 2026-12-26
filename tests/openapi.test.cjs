const { test } = require('node:test');
const assert = require('node:assert/strict');
const Ajv = require('ajv/dist/2020');
const { app, admin, auth, config, database, fixture, price, request } = require('./fixture.cjs');

const json = 'application/json';
const ajv = new Ajv({ strict: false });
ajv.addFormat('uri', value => URL.canParse(value));
const contract = app.request('/api/openapi.json').then(response => response.json());
const bodyOf = operation => operation.requestBody.content[json].schema;

async function checkResponse(operation, response) {
  const media = response.headers.get('content-type').split(';')[0];
  const schema = operation.responses[response.status]?.content[media]?.schema;
  assert.ok(schema, `${operation.operationId} missing ${response.status} ${media}`);
  const text = response instanceof Response ? await response.text() : response.text;
  const data = media === json ? JSON.parse(text) : text;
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
  for (const path of ['db_status', 'channel', 'channel_keys', 'token', 'dashboard', 'pricing', 'usage', 'usage/events', 'catalog/{resource}/{id}']) {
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
  for (const headers of [{}, auth, { 'x-api-key': 'test-token' }]) {
    await checkResponse(models, await request(env, '/v1/models', undefined, headers));
  }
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
    for (const status of [401, 402, 502, 503, 'default']) assert.ok(op.responses[status]);
  }
  const responses = paths['/v1/responses'].post;
  for (const extra of [{ background: true }, { conversation: 'id' }, { previous_response_id: '' }]) {
    assert.equal(ajv.validate(bodyOf(responses), { model: 'a', ...extra }), false);
  }
  assert.ok(responses.responses[200].content['text/event-stream']);
  assert.equal(paths['/v1/audio/speech'].post.responses[200].content['audio/*'].schema.format, 'binary');
});
