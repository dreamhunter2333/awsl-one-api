import { Context } from "hono";
import { CONSTANTS } from "../constants";

const resetDay = (value: string) =>
    `COALESCE(CASE WHEN json_valid(${value}) THEN json_extract(${value}, '$.monthly_reset_day') END, 1)`;

// The key names the starting month. The last UTC day always belongs to the new cycle.
const cycleKey = (at: string, value: string) => `strftime('%Y-%m', ${at}, 'start of month',
    CASE WHEN CAST(strftime('%d', ${at}) AS INTEGER) < ${resetDay(value)}
        AND strftime('%d', ${at}, '+1 day') <> '01' THEN '-1 month' ELSE '+0 months' END)`;

const eventCycle = cycleKey("NEW.occurred_at", "api_token.value");
const currentCycle = cycleKey("'now'", "t.value");
const updatedCycle = cycleKey("'now'", "NEW.value");

const APPLY_USAGE = `
    UPDATE api_token SET
        usage = usage + NEW.cost,
        daily_usage = CASE
            WHEN day_key = date(NEW.occurred_at) THEN daily_usage + NEW.cost
            WHEN day_key IS NULL OR day_key < date(NEW.occurred_at) THEN NEW.cost ELSE daily_usage END,
        monthly_usage = CASE
            WHEN month_key = ${eventCycle} THEN monthly_usage + NEW.cost
            WHEN month_key IS NULL OR month_key < ${eventCycle} THEN NEW.cost ELSE monthly_usage END,
        day_key = max(COALESCE(day_key, ''), date(NEW.occurred_at)),
        month_key = max(COALESCE(month_key, ''), ${eventCycle}),
        updated_at = datetime('now')
    WHERE billing_id = NEW.token_id AND NEW.cost > 0
        AND (reset_at IS NULL OR julianday(NEW.occurred_at) >= reset_at);
`;

const pendingCost = (condition: string) => `(
    SELECT COALESCE(SUM(p.cost), 0) FROM billing_event p
    WHERE p.token_id = t.billing_id AND p.settled_at IS NULL
      AND (t.reset_at IS NULL OR julianday(p.occurred_at) >= t.reset_at)
      AND ${condition}
)`;

const tokenQuota = `
    SELECT t.key, t.value, t.billing_id, t.created_at, t.updated_at,
        t.usage + ${pendingCost("1")} AS usage,
        CASE WHEN t.day_key = date('now') THEN t.daily_usage ELSE 0 END +
            ${pendingCost("date(p.occurred_at) = date('now')")} AS daily_usage,
        CASE WHEN t.month_key = ${currentCycle} THEN t.monthly_usage ELSE 0 END +
            ${pendingCost(`${cycleKey("p.occurred_at", "t.value")} = ${currentCycle}`)} AS monthly_usage
    FROM api_token AS t`;

const schema = (legacy: boolean) => [
    `CREATE TABLE IF NOT EXISTS channel_config (
        key TEXT PRIMARY KEY, value TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS api_token (
        key TEXT PRIMARY KEY, value TEXT, billing_id TEXT NOT NULL UNIQUE,
        usage REAL NOT NULL DEFAULT 0, reset_at REAL,
        day_key TEXT, daily_usage REAL NOT NULL DEFAULT 0,
        month_key TEXT, monthly_usage REAL NOT NULL DEFAULT 0,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY, value TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS billing_event (
        id TEXT PRIMARY KEY, token_id TEXT NOT NULL, channel TEXT NOT NULL, model TEXT NOT NULL,
        cost REAL NOT NULL CHECK (cost >= 0), usage TEXT, estimated INTEGER NOT NULL,
        occurred_at TEXT NOT NULL CHECK (date(occurred_at) IS NOT NULL), settled_at TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS billing_event_channel ON billing_event (channel, occurred_at, cost)`,
    `CREATE INDEX IF NOT EXISTS billing_event_time ON billing_event (occurred_at DESC, id DESC)`,
    `CREATE INDEX IF NOT EXISTS billing_event_token_time ON billing_event (token_id, occurred_at)`,
    `CREATE INDEX IF NOT EXISTS billing_event_pending ON billing_event (token_id, occurred_at)
        WHERE settled_at IS NULL`,
    `CREATE VIEW IF NOT EXISTS token_quota AS ${tokenQuota}`,
    `CREATE TABLE IF NOT EXISTS response_route (
        token_id TEXT NOT NULL, response_id TEXT NOT NULL, channel_key TEXT NOT NULL,
        route_signature TEXT NOT NULL, created_at TEXT NOT NULL,
        PRIMARY KEY (token_id, response_id)
    )`,
    `CREATE INDEX IF NOT EXISTS response_route_created ON response_route (created_at)`,
    // Older databases have no cutoff for past resets, so also cap at the lifetime counter.
    `CREATE TRIGGER IF NOT EXISTS change_billing_cycle AFTER UPDATE OF value ON api_token
        WHEN NEW.usage > 0 AND ${resetDay("OLD.value")} <> ${resetDay("NEW.value")} BEGIN
        UPDATE api_token SET month_key = ${updatedCycle}, monthly_usage = MIN(NEW.usage, (
            SELECT COALESCE(SUM(cost), 0) FROM billing_event
            WHERE token_id = NEW.billing_id AND settled_at IS NOT NULL
              AND occurred_at >= date('now', 'start of month', '-1 month')
              AND (NEW.reset_at IS NULL OR julianday(occurred_at) >= NEW.reset_at)
              AND ${cycleKey("occurred_at", "NEW.value")} = ${updatedCycle}
        )${legacy ? ` + CASE WHEN NEW.reset_at IS NULL THEN (
            SELECT COALESCE(SUM(p.usage), 0) FROM api_token_usage_period p
            WHERE p.token_key = NEW.key AND p.billing_id = NEW.billing_id AND p.period_type = 'day'
              AND p.period_key >= date('now','start of month','-1 month')
              AND ${cycleKey("p.period_key", "NEW.value")} = ${updatedCycle}
        ) ELSE 0 END` : ""}) WHERE billing_id = NEW.billing_id;
    END`,
    `CREATE TRIGGER IF NOT EXISTS insert_billing_event AFTER INSERT ON billing_event
        WHEN NEW.settled_at IS NOT NULL BEGIN ${APPLY_USAGE} END`,
    `CREATE TRIGGER IF NOT EXISTS settle_billing_event AFTER UPDATE OF settled_at ON billing_event
        WHEN OLD.settled_at IS NULL AND NEW.settled_at IS NOT NULL BEGIN ${APPLY_USAGE} END`,
];

// The old Worker may finish requests between the D1 upgrade and the Worker rollout.
const upgradeV3 = [
    "ALTER TABLE api_token ADD COLUMN billing_id TEXT",
    "ALTER TABLE api_token ADD COLUMN day_key TEXT",
    "ALTER TABLE api_token ADD COLUMN daily_usage REAL NOT NULL DEFAULT 0",
    "ALTER TABLE api_token ADD COLUMN month_key TEXT",
    "ALTER TABLE api_token ADD COLUMN monthly_usage REAL NOT NULL DEFAULT 0",
    "ALTER TABLE api_token_usage_period ADD COLUMN billing_id TEXT",
    `UPDATE api_token SET billing_id = lower(hex(randomblob(16))), usage = COALESCE(usage, 0),
        day_key = date('now'), month_key = strftime('%Y-%m','now'),
        daily_usage = COALESCE((SELECT usage FROM api_token_usage_period
            WHERE token_key = api_token.key AND period_type = 'day' AND period_key = date('now')), 0),
        monthly_usage = COALESCE((SELECT usage FROM api_token_usage_period
            WHERE token_key = api_token.key AND period_type = 'month' AND period_key = strftime('%Y-%m','now')), 0)`,
    "CREATE UNIQUE INDEX api_token_billing_id ON api_token (billing_id)",
    "UPDATE api_token_usage_period SET billing_id = (SELECT billing_id FROM api_token WHERE key = token_key)",
    `CREATE TRIGGER legacy_token_insert AFTER INSERT ON api_token WHEN NEW.billing_id IS NULL BEGIN
        UPDATE api_token SET billing_id = lower(hex(randomblob(16))) WHERE key = NEW.key;
    END`,
    `CREATE TRIGGER legacy_token_delete AFTER DELETE ON api_token BEGIN
        DELETE FROM api_token_usage_period WHERE token_key = OLD.key;
    END`,
    // The old Worker writes day and month together. Count only the daily delta alongside new events.
    ...["INSERT", "UPDATE OF usage"].map((operation, i) => {
        const delta = i ? "(NEW.usage - COALESCE(OLD.usage, 0))" : "NEW.usage";
        const cycle = cycleKey("NEW.period_key", "api_token.value");
        return `CREATE TRIGGER legacy_period_${i} AFTER ${operation} ON api_token_usage_period
            WHEN NEW.period_type = 'day' AND NEW.period_key = date('now') AND NEW.usage IS NOT NULL BEGIN
            UPDATE api_token_usage_period SET billing_id = (SELECT billing_id FROM api_token WHERE key = NEW.token_key)
                WHERE rowid = NEW.rowid AND NEW.billing_id IS NULL;
            UPDATE api_token SET day_key = NEW.period_key, month_key = ${cycle},
                daily_usage = (CASE WHEN day_key = NEW.period_key THEN daily_usage ELSE 0 END) + ${delta},
                monthly_usage = (CASE WHEN month_key = ${cycle} THEN monthly_usage ELSE 0 END) + ${delta}
                WHERE key = NEW.token_key;
        END`;
    }),
    `CREATE TRIGGER legacy_period_delete AFTER DELETE ON api_token_usage_period BEGIN
        UPDATE api_token SET day_key = NULL, month_key = NULL, daily_usage = 0, monthly_usage = 0
            WHERE billing_id = OLD.billing_id AND usage = 0;
    END`,
];

export function migrationSQL(version: string | null, tokens: Set<string>, events: Set<string>, periods: Set<string>) {
    const v3 = version === "v0.0.3";
    if (version !== null && !v3 && !["v0.0.4", "v0.0.5", CONSTANTS.DB_VERSION].includes(version)) return null;
    if (v3 && (tokens.has("billing_id") || !tokens.size || events.size ||
        ["token_key", "period_type", "period_key", "usage"].some(name => !periods.has(name)))) return null;
    if (tokens.size && ["key", "value", "usage", "created_at", "updated_at"].some(name => !tokens.has(name))) return null;
    if (tokens.size && !v3 && ["billing_id", "daily_usage", "day_key", "monthly_usage", "month_key"]
        .some(name => !tokens.has(name))) return null;
    if (events.size && ["id", "token_id", "channel", "model", "cost", "usage", "estimated", "occurred_at",
        "settled_at"].some(name => !events.has(name))) return null;

    return [
        "DROP VIEW IF EXISTS token_quota",
        "DROP TRIGGER IF EXISTS change_billing_cycle",
        "DROP TRIGGER IF EXISTS insert_billing_event",
        "DROP TRIGGER IF EXISTS settle_billing_event",
        ...(v3 ? upgradeV3 : []),
        ...(tokens.size && !tokens.has("reset_at") ? ["ALTER TABLE api_token ADD COLUMN reset_at REAL"] : []),
        ...schema(v3 || periods.has("billing_id")),
        `INSERT INTO settings (key, value) VALUES ('${CONSTANTS.DB_VERSION_KEY}', '${CONSTANTS.DB_VERSION}')
            ON CONFLICT(key) DO UPDATE SET value = excluded.value WHERE settings.value IN ('v0.0.3', 'v0.0.4', 'v0.0.5')`,
    ];
}

const REQUIRED_TABLES = ["channel_config", "api_token", "settings", "billing_event", "response_route"];
const readVersion = (db: D1Database) => db.prepare("SELECT value FROM settings WHERE key = ?")
    .bind(CONSTANTS.DB_VERSION_KEY).first<string>("value");

const dbOperations = {
    initialize: async (c: Context<HonoCustomType>) => {
        const db = c.env.DB;
        const settings = await db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'settings'").first();
        const version = settings ? await readVersion(db) : null;
        if (settings && !version) return null;
        const columns = async (table: string) => new Set((await db.prepare(`PRAGMA table_info(${table})`)
            .all<{ name: string }>()).results.map(column => column.name));
        const statements = migrationSQL(version, await columns("api_token"), await columns("billing_event"),
            await columns("api_token_usage_period"));
        if (!statements) return null;
        try {
            await db.batch(statements.map(sql => db.prepare(sql)));
        } catch (error) {
            if (!/duplicate column name: (reset_at|billing_id)/.test(String(error))
                || await readVersion(db) !== CONSTANTS.DB_VERSION) throw error;
        }
        return CONSTANTS.DB_VERSION;
    },
    getStatus: async (c: Context<HonoCustomType>) => {
        const objects = await c.env.DB.prepare(
            "SELECT name FROM sqlite_schema WHERE type IN ('table', 'view', 'trigger', 'index')",
        ).all<{ name: string }>();
        const names = new Set(objects.results.map(row => row.name));
        const tables = REQUIRED_TABLES.map(name => ({ name, exists: names.has(name) }));
        const count = (name: string, where = "") => names.has(name)
            ? `(SELECT COUNT(*) FROM ${name}${where})` : "NULL";
        const versionQuery = names.has("settings") ? "(SELECT value FROM settings WHERE key = ?)" : "NULL";
        const query = c.env.DB.prepare(`SELECT ${versionQuery} AS version,
            ${count("channel_config")} AS channels,
            ${count("api_token")} AS tokens,
            ${count("settings")} AS settings,
            ${count("billing_event", " WHERE settled_at IS NULL")} AS pendingBilling`);
        const statement = names.has("settings") ? query.bind(CONSTANTS.DB_VERSION_KEY) : query;
        const status = await statement.first<{
            version: string | null; channels: number | null; tokens: number | null;
            settings: number | null; pendingBilling: number | null;
        }>();
        if (!status) throw new Error("Database status unavailable");
        const { version, ...counts } = status;

        return {
            version,
            expectedVersion: CONSTANTS.DB_VERSION,
            isCurrent: version === CONSTANTS.DB_VERSION && tables.every(table => table.exists)
                && ["token_quota", "insert_billing_event", "settle_billing_event", "change_billing_cycle"].every(name => names.has(name)),
            tables,
            usageIndexes: ["billing_event_channel", "billing_event_time", "billing_event_token_time", "billing_event_pending"].map(name => ({ name, exists: names.has(name) })),
            counts,
        };
    },
};

export default dbOperations;
