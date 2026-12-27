const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fixture, request, proxy, config, price, chatResponse, sse, auth, admin } = require('./fixture.cjs');

async function measure(label, count, run) {
  const times = [];
  for (let i = 0; i < count + 5; i++) {
    const start = performance.now();
    const response = await run();
    const elapsed = performance.now() - start;
    assert.equal(response.status, 200);
    if (i >= 5) times.push(elapsed);
  }
  times.sort((a, b) => a - b);
  const percentile = p => times[Math.ceil(count * p) - 1].toFixed(3);
  console.log(`${label} (n=${count})  p50 ${percentile(0.5)} ms  p95 ${percentile(0.95)} ms`);
}

test('local Hono and SQLite benchmark', async t => {
  const prices = Object.fromEntries(Array.from({ length: 500 }, (_, i) => ['model-' + i, price]));
  prices['test-*'] = price;
  global.fetch = async () => chatResponse();
  const small = await fixture(t);
  const large = await fixture(t, Array.from({ length: 250 }, (_, i) => config('openai', { name: 'channel-' + i, api_key: 'mock-' + i, supported_models: ['test-*'] })), prices);
  const models = await fixture(t, [config('openai', {
    supported_models: Array.from({ length: 3000 }, (_, i) => 'test-' + i),
  })], prices);

  await measure('单频道', 300, () => proxy(small));
  await measure('250 个候选频道', 60, () => proxy(large));
  const list = () => request(models, '/v1/models', undefined, auth);
  assert.equal(JSON.parse((await list()).text).data.length, 3000);
  await measure('3000 个模型', 30, list);

  const body = sse([...Array(5000).fill({ choices: [{ delta: { content: 'hello' } }] }), { usage: { prompt_tokens: 1 } }]);
  global.fetch = async () => new Response(body, { headers: { 'content-type': 'text/event-stream' } });
  await measure('5000 个 SSE 增量', 50, () => proxy(small, { model: 'test-model', stream: true }));

  large.sqlite.exec(`WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i<1000)
    INSERT INTO api_token(key,value,billing_id) SELECT 'biz'||i,(SELECT value FROM api_token LIMIT 1),'user'||i FROM seq`);
  const overview = () => request(large, '/api/admin/dashboard', undefined, admin);
  const { text } = await overview();
  assert.equal(JSON.parse(text).data.tokenCount, 1001);
  console.log('总览响应字节数', Buffer.byteLength(text));
  await measure('总览', 50, overview);
  for (const resource of ['channel', 'token']) {
    const path = '/api/admin/' + resource;
    const all = () => request(large, path, undefined, admin);
    const page = () => request(large, path + 's/search', { size: 20 }, admin);
    const full = await all();
    const first = await page();
    const { total, items } = JSON.parse(first.text).data;
    assert.equal(total, JSON.parse(full.text).data.length);
    assert.equal(items.length, 20);
    console.log(resource, total, '条，全量 / 首屏响应字节数', Buffer.byteLength(full.text), Buffer.byteLength(first.text));
    await measure(resource + ' 全量', 50, all);
    await measure(resource + ' 首屏', 50, page);
  }
});

test('local billing report and filtered first page with 10,000 events', async t => {
  const env = await fixture(t);
  env.sqlite.exec(`WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i<10000)
    INSERT INTO billing_event SELECT 'event-' || i, 'historical', 'test-' || (i%20), 'm-' || (i%37),
      100, '{"prompt_tokens":15,"completion_tokens":3}', 0,
      strftime('%Y-%m-%dT%H:%M:%fZ','now', '-'||(i%30)||' days'), datetime('now') FROM seq`);
  const report = () => request(env, '/api/admin/usage?days=7', undefined, admin);
  const events = () => request(env, '/api/admin/usage/events?channel=test-0', undefined, admin);
  assert.equal(JSON.parse((await events()).text).data.items.length, 20);
  await measure('7 天统计', 25, report);
  await measure('单频道明细 · 有索引', 50, events);
  env.sqlite.exec('DROP INDEX billing_event_channel; DROP INDEX billing_event_time');
  await measure('单频道明细 · 无索引', 50, events);
});

test('concurrent streams with separate upstream chunks', async t => {
  const concurrency = 8;
  const chunks = 256;
  for (const responses of [false, true]) {
    const env = await fixture(t, [config(responses ? 'openai-responses' : 'openai')]);
    const path = responses ? '/v1/responses' : '/v1/chat/completions';
    const delta = responses ? { type: 'response.output_text.delta', delta: 'hello' } : { choices: [{ delta: { content: 'hello' } }] };
    const usage = { prompt_tokens: 10, completion_tokens: chunks };
    const terminal = responses ? { type: 'response.completed', response: { id: 'bench', usage } } : { usage };
    const part = new TextEncoder().encode('data: ' + JSON.stringify(delta) + '\n\n');
    const tail = new TextEncoder().encode(sse([terminal]));
    const expected = new TextDecoder().decode(part).repeat(chunks) + new TextDecoder().decode(tail);
    global.fetch = async () => {
      let i = 0;
      return new Response(new ReadableStream({
        pull(controller) {
          if (i++ < chunks) return controller.enqueue(part);
          controller.enqueue(tail);
          controller.close();
        },
      }), { headers: { 'content-type': 'text/event-stream' } });
    };
    const one = async () => {
      const response = await proxy(env, { model: 'test-model', stream: true }, path);
      assert.equal(response.status, 200);
      assert.equal(response.text, expected);
    };
    const batch = () => Promise.all(Array.from({ length: concurrency }, one));
    for (let i = 0; i < 5; i++) await batch();
    const times = [];
    const begin = performance.now();
    for (let i = 0; i < 50; i++) {
      const start = performance.now();
      await batch();
      times.push(performance.now() - start);
    }
    const rate = concurrency * times.length * 1000 / (performance.now() - begin);
    times.sort((a, b) => a - b);
    console.log(path, '8 并发 × 256 块', rate.toFixed(1), 'req/s, batch p50/p95 ms', times[24].toFixed(2), times[47].toFixed(2));
    assert.equal(env.sqlite.prepare('SELECT usage FROM api_token').get().usage, 55 * concurrency * (10 + 2 * chunks));
  }
});
