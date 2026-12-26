const { buildSync } = require('esbuild');
const { Miniflare } = require('miniflare');
const path = require('node:path');

module.exports = function createRuntime(directory, adminToken, { log, scheduled = false } = {}) {
  const { outputFiles } = buildSync({
    entryPoints: [path.resolve(__dirname, '../src/index.ts')], bundle: true, format: 'esm',
    platform: 'browser', target: 'es2022', write: false,
  });
  return new Miniflare({
    cf: false, log, resourcePersistencePath: directory,
    workers: [{
      config: {
        name: 'awsl-local', compatibilityDate: '2025-04-28', compatibilityFlags: ['enable_request_signal'],
        manifest: {
          mainModule: 'worker.js', modulesRoot: directory,
          modules: { 'worker.js': { type: 'esm', contents: outputFiles[0].text } },
        },
        env: { ADMIN_TOKEN: { type: 'text', value: adminToken }, DB: { type: 'd1', id: 'local' } },
        assets: scheduled ? undefined : {
          directory: path.resolve(__dirname, '../public'), hasUserWorker: true,
          runWorkerFirst: ['/api/*', '/v1/*'], notFoundHandling: 'single-page-application',
        },
      },
      dev: { rootPath: directory, unsafeDirectSockets: [{ host: '127.0.0.1', port: 0 }] },
    }],
  });
};
