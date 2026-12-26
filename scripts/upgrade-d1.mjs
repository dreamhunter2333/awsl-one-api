import { execFileSync } from 'node:child_process'
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildSync } from 'esbuild'

const [config, mode, state] = process.argv.slice(2)
if (
  !config ||
  !((mode === '--local' && state) || (mode === '--remote' && process.env.CLOUDFLARE_API_TOKEN))
) {
  throw new Error(
    'Expected a Wrangler config and either --remote with a token or --local with a state directory',
  )
}

function run(...args) {
  return execFileSync('wrangler', ['d1', ...args, '--config', config, '--json'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  })
}
const target = mode === '--local' ? [mode, '--persist-to', state] : [mode]
function query(sql) {
  const [reply] = JSON.parse(run('execute', 'DB', ...target, '--command', sql))
  if (!reply?.success) throw new Error('D1 query failed')
  return reply.results
}
const columns = (table) => new Set(query('PRAGMA table_info(' + table + ')').map((row) => row.name))
const version = () => query("SELECT value FROM settings WHERE key = 'db_version'")[0]?.value

const dir = mkdtempSync(join(tmpdir(), 'one-api-upgrade-'))
try {
  const outfile = join(dir, 'schema.mjs')
  buildSync({
    stdin: {
      contents: "export {migrationSQL} from './src/db'; export {CONSTANTS} from './src/constants'",
      resolveDir: process.cwd(),
    },
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile,
  })
  const { migrationSQL, CONSTANTS } = await import(outfile)
  const tables = new Set(query("SELECT name FROM sqlite_schema WHERE type = 'table'").map((row) => row.name))
  const current = tables.has('settings') ? version() : null
  if (
    !current &&
    ['settings', 'api_token', 'billing_event', 'channel_config'].some((name) => tables.has(name))
  ) {
    throw new Error('Unversioned D1 database. Check the DB binding before deploying.')
  }
  if (current !== CONSTANTS.DB_VERSION) {
    const sql = migrationSQL(
      current,
      columns('api_token'),
      columns('billing_event'),
      columns('api_token_usage_period'),
    )
    if (!sql || (current && (!tables.has('api_token') || !tables.has('channel_config'))))
      throw new Error('Unsupported D1 schema')
    if (mode === '--remote') {
      const { bookmark } = JSON.parse(run('time-travel', 'info', 'DB'))
      if (!bookmark) throw new Error('D1 recovery bookmark unavailable')
      console.log('Verified D1 recovery point before upgrade', new Date().toISOString())
    }
    const file = join(dir, 'upgrade.sql')
    writeFileSync(file, sql.join(';\n') + ';\n')
    run('execute', 'DB', ...target, '--file', file, '--yes')
  }
  if (version() !== CONSTANTS.DB_VERSION) throw new Error('Unexpected database version')
  const [check] = query(`SELECT (SELECT COUNT(*) FROM api_token) AS tokens,
    (SELECT COUNT(DISTINCT billing_id) FROM token_quota WHERE usage >= 0 AND daily_usage >= 0 AND monthly_usage >= 0) AS accounted,
    (SELECT COUNT(*) FROM sqlite_schema WHERE type = 'trigger' AND name IN
      ('change_billing_cycle','insert_billing_event','settle_billing_event')) AS triggers`)
  if (check.triggers !== 3 || check.tokens !== check.accounted) throw new Error('D1 billing checks failed')
  console.log('D1 billing checks passed', CONSTANTS.DB_VERSION)
} finally {
  rmSync(dir, { recursive: true, force: true })
}
