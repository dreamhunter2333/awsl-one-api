const http = require('node:http');
const { mkdtempSync, rmSync, cpSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { buildSync } = require('esbuild');
const { Miniflare } = require('miniflare');

const directory = mkdtempSync(path.join(tmpdir(), 'awsl-e2e-'));
let runtime;
let gateway;
let upstream;
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  for (const server of [gateway, upstream]) { server?.closeAllConnections(); server?.close(); }
  try { await runtime?.dispose(); } finally { rmSync(directory, { recursive: true, force: true }); }
}
process.on('SIGTERM', () => void stop());
process.on('SIGINT', () => void stop());

async function main() {
  upstream = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    if (request.headers.authorization !== 'Bearer e2e-upstream-key') {
      response.writeHead(401).end('Wrong upstream credentials');
      return;
    }
    const result = { id: 'e2e-response', model: body.model, choices: [{ message: { role: 'assistant', content: '本地代理测试成功' } }], usage: { prompt_tokens: 10, completion_tokens: 5 }, native_field: body.native_field };
    if (body.stream && body.test_slow) {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      const send = () => response.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '等待后续数据' } }] })}\n\n`);
      send();
      const timer = setInterval(send, 100);
      response.on('close', () => clearInterval(timer));
      return;
    }
    if (body.stream) {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(`data: ${JSON.stringify({ choices: [{ delta: { content: '本地流式测试成功' } }], usage: result.usage })}\n\ndata: [DONE]\n\n`);
      return;
    }
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(result));
  });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  const endpoint = `http://127.0.0.1:${upstream.address().port}`;
  buildSync({ entryPoints: ['src/index.ts'], bundle: true, format: 'esm', platform: 'browser', target: 'es2022', outfile: path.join(directory, 'worker.js'), logLevel: 'silent' });
  cpSync('public', path.join(directory, 'public'), { recursive: true });
  runtime = new Miniflare({
    name: 'awsl-e2e', rootPath: directory, modulesRoot: directory, modules: true,
    scriptPath: path.join(directory, 'worker.js'), compatibilityDate: '2025-04-28', compatibilityFlags: ['enable_request_signal'],
    unsafeDirectSockets: [{ host: '127.0.0.1', port: 0 }],
    bindings: { ADMIN_TOKEN: 'e2e-admin' }, d1Databases: { DB: 'e2e-local' }, d1Persist: path.join(directory, 'state'), cf: false,
    assets: { directory: path.join(directory, 'public'), routerConfig: { has_user_worker: true, static_routing: { user_worker: ['/api/*', '/v1/*'] } }, assetConfig: { not_found_handling: 'single-page-application' } },
  });
  const assets = (await runtime.ready).origin;
  const worker = (await runtime.unsafeGetDirectURL()).origin;
  async function seed(route, data) {
    const response = await fetch(worker + '/api/admin/' + route, { method: 'POST', headers: { 'x-admin-token': 'e2e-admin', 'content-type': 'application/json' }, body: JSON.stringify(data) });
    if (!response.ok) throw new Error(`Seed ${route}: ${response.status} ${await response.text()}`);
  }
  await seed('db_initialize', {});
  await seed('channel/e2e-upstream', { name: '本地测试频道', type: 'openai', endpoint, api_key: 'e2e-upstream-key', supported_models: ['e2e-chat'], deployment_mapper: {} });
  await seed('token/e2e-business', { name: '本地测试令牌', channel_keys: ['e2e-upstream'], total_quota: 1000000 });
  await seed('pricing', { 'e2e-chat': { input: 1, output: 2 } });
  gateway = http.createServer((request, response) => {
    const base = /^\/(api|v1)(\/|$)/.test(request.url) ? worker : assets;
    const target = new URL(request.url, base);
    const forward = http.request(target, { method: request.method, headers: { ...request.headers, host: target.host } }, result => {
      response.writeHead(result.statusCode, result.headers);
      result.pipe(response);
    });
    forward.on('error', () => { if (!response.headersSent) response.writeHead(502); response.end(); });
    response.on('close', () => forward.destroy());
    request.pipe(forward);
  });
  await new Promise(resolve => gateway.listen(8793, '127.0.0.1', resolve));
  console.log('Isolated E2E gateway ready at http://127.0.0.1:8793');
}
main().catch(async error => { console.error(error); await stop(); process.exitCode = 1; });
