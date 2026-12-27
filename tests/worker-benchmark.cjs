const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { setImmediate, setTimeout } = require('node:timers/promises');
const createRuntime = require('./runtime.cjs');

test('workerd + D1 concurrent Responses over loopback HTTP', { timeout: 60000 }, async t => {
  const directory = mkdtempSync(join(tmpdir(), 'awsl-bench-'));
  const delta = 'data: {"type":"response.output_text.delta","delta":"hello"}\n\n';
  const tail = 'data: {"type":"response.completed","response":{"usage":{"input_tokens":10,"output_tokens":256}}}\n\n';
  const upstream = http.createServer(async (req, res) => {
    req.resume();
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (let i = 0; i < 256; i++) {
      res.write(delta);
      await setImmediate();
    }
    res.end(tail);
  });
  const runtime = createRuntime(directory, 'bench', { scheduled: true });
  t.after(async () => {
    upstream.closeAllConnections();
    upstream.close();
    await runtime.dispose();
    rmSync(directory, { recursive: true, force: true });
  });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  await runtime.ready;
  const base = (await runtime.unsafeGetDirectURL()).origin;
  async function call(path, body) {
    const res = await fetch(base + path, {
      method: body ? 'POST' : 'GET',
      headers: path.startsWith('/api/') ? { 'x-admin-token': 'bench', 'content-type': 'application/json' }
        : { authorization: 'Bearer local', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    assert.equal(res.status, 200);
    return res;
  }
  const seed = async (path, data) => (await call('/api/admin/' + path, data)).json();
  await seed('db_initialize', {});
  await seed('channel/test', { name: 'bench', endpoint: 'http://127.0.0.1:' + upstream.address().port,
    type: 'openai-responses', api_key: 'mock', supported_models: ['test'] });
  await seed('token/local', { name: 'bench', channel_keys: ['test'], total_quota: 1000000 });
  await seed('pricing', { test: { input: 1, output: 2 } });
  const expected = delta.repeat(256) + tail;
  const first = [], total = [];
  async function one() {
    const start = performance.now();
    const res = await call('/v1/responses', { model: 'test', input: 'hi', stream: true, store: false });
    let text = '';
    for await (const bytes of res.body) {
      if (!text) first.push(performance.now() - start);
      text += Buffer.from(bytes).toString();
    }
    total.push(performance.now() - start);
    assert.equal(text, expected);
  }
  const batch = () => Promise.all(Array.from({ length: 8 }, one));
  for (let i = 0; i < 5; i++) await batch();
  first.length = total.length = 0;
  const started = performance.now();
  for (let i = 0; i < 50; i++) await batch();
  const rate = total.length * 1000 / (performance.now() - started);
  const stats = values => {
    values.sort((a, b) => a - b);
    return [0.5, 0.95].map(p => values[Math.ceil(values.length * p) - 1].toFixed(2)).join('/');
  };
  console.log('workerd 8 并发 × 256 事件', rate.toFixed(1), 'req/s, first p50/p95 ms', stats(first), 'total p50/p95 ms', stats(total));
  for (let i = 0; i < 60; i++) {
    const { data } = await seed('usage/events?channel=test');
    if (data.count === 440) {
      assert.equal(data.cost, 440 * (10 + 2 * 256));
      return;
    }
    await setTimeout(50);
  }
  assert.fail('Missing or duplicate billing events');
});
