const { after } = require('node:test');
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
      export {admin as adminApi} from './frontend/src/api/admin';
      export {testApi} from './frontend/src/api/native';`,
    resolveDir: root, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'cjs', outfile: path.join(output, 'app.cjs'),
  define: { 'import.meta.env.VITE_API_BASE_URL': '""' }, logLevel: 'silent',
});
const bundle = require(path.join(output, 'app.cjs'));
const originalFetch = global.fetch;
after(() => { global.fetch = originalFetch; rmSync(output, { recursive: true, force: true }); });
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
  const response = await bundle.app.request(url, {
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

module.exports = { ...bundle, database, fixture, request, proxy, config, price, chatResponse, sse, auth, admin, usage };
