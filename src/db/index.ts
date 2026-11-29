import { Context } from "hono";
import { CONSTANTS } from "../constants";

const APPLY_USAGE = `
    UPDATE api_token SET
        usage = usage + NEW.cost,
        daily_usage = CASE
            WHEN day_key = date(NEW.occurred_at) THEN daily_usage + NEW.cost
            WHEN day_key IS NULL OR day_key < date(NEW.occurred_at) THEN NEW.cost ELSE daily_usage END,
        monthly_usage = CASE
            WHEN month_key = substr(NEW.occurred_at, 1, 7) THEN monthly_usage + NEW.cost
            WHEN month_key IS NULL OR month_key < substr(NEW.occurred_at, 1, 7) THEN NEW.cost ELSE monthly_usage END,
        day_key = max(COALESCE(day_key, ''), date(NEW.occurred_at)),
        month_key = max(COALESCE(month_key, ''), substr(NEW.occurred_at, 1, 7)),
        updated_at = datetime('now')
    WHERE billing_id = NEW.token_id AND NEW.cost > 0;
`;

const SCHEMA = [
    `CREATE TABLE IF NOT EXISTS channel_config (
        key TEXT PRIMARY KEY, value TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS api_token (
        key TEXT PRIMARY KEY, value TEXT, billing_id TEXT NOT NULL UNIQUE,
        usage REAL NOT NULL DEFAULT 0,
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
    `CREATE INDEX IF NOT EXISTS billing_event_pending ON billing_event (token_id, occurred_at)
        WHERE settled_at IS NULL`,
    `CREATE VIEW IF NOT EXISTS token_quota AS
        SELECT t.key, t.value, t.billing_id, t.created_at, t.updated_at,
            t.usage + COALESCE(SUM(p.cost), 0) AS usage,
            CASE WHEN t.day_key = date('now') THEN t.daily_usage ELSE 0 END +
                COALESCE(SUM(p.cost) FILTER (WHERE p.occurred_at >= date('now') AND p.occurred_at < date('now', '+1 day')), 0) AS daily_usage,
            CASE WHEN t.month_key = strftime('%Y-%m', 'now') THEN t.monthly_usage ELSE 0 END +
                COALESCE(SUM(p.cost) FILTER (WHERE p.occurred_at >= date('now','start of month')
                    AND p.occurred_at < date('now','start of month','+1 month')), 0) AS monthly_usage
        FROM api_token AS t
        LEFT JOIN billing_event AS p ON p.token_id = t.billing_id AND p.settled_at IS NULL
        GROUP BY t.key`,
    `CREATE TABLE IF NOT EXISTS response_route (
        token_id TEXT NOT NULL, response_id TEXT NOT NULL, channel_key TEXT NOT NULL,
        route_signature TEXT NOT NULL, created_at TEXT NOT NULL,
        PRIMARY KEY (token_id, response_id)
    )`,
    `CREATE INDEX IF NOT EXISTS response_route_created ON response_route (created_at)`,
    `CREATE TRIGGER IF NOT EXISTS insert_billing_event AFTER INSERT ON billing_event
        WHEN NEW.settled_at IS NOT NULL BEGIN ${APPLY_USAGE} END`,
    `CREATE TRIGGER IF NOT EXISTS settle_billing_event AFTER UPDATE OF settled_at ON billing_event
        WHEN OLD.settled_at IS NULL AND NEW.settled_at IS NOT NULL BEGIN ${APPLY_USAGE} END`,
];

const REQUIRED_TABLES = ["channel_config", "api_token", "settings", "billing_event", "response_route"];
const readVersion = (db: D1Database) => db.prepare("SELECT value FROM settings WHERE key = ?")
    .bind(CONSTANTS.DB_VERSION_KEY).first<string>("value");

const dbOperations = {
    initialize: async (c: Context<HonoCustomType>) => {
        const db = c.env.DB;
        const settings = await db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'settings'").first();
        if (settings && await readVersion(db) !== CONSTANTS.DB_VERSION) return null;
        const columns = await db.prepare("PRAGMA table_info(api_token)").all<{ name: string }>();
        if (columns.results.length && !columns.results.some(column => column.name === "month_key")) return null;

        await db.batch([
            ...SCHEMA.map(sql => db.prepare(sql)),
            db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING")
                .bind(CONSTANTS.DB_VERSION_KEY, CONSTANTS.DB_VERSION),
        ]);
        return CONSTANTS.DB_VERSION;
    },
    getStatus: async (c: Context<HonoCustomType>) => {
        const objects = await c.env.DB.prepare(
            "SELECT name FROM sqlite_schema WHERE type IN ('table', 'view', 'trigger')",
        ).all<{ name: string }>();
        const names = new Set(objects.results.map(row => row.name));
        const tables = REQUIRED_TABLES.map(name => ({ name, exists: names.has(name) }));
        const count = (name: string, where = "") => names.has(name)
            ? c.env.DB.prepare(`SELECT COUNT(*) AS total FROM ${name}${where}`).first<number>("total")
            : Promise.resolve(null);
        const [version, channels, tokens, settings, pendingBilling] = await Promise.all([
            names.has("settings") ? readVersion(c.env.DB) : null,
            count("channel_config"),
            count("api_token"),
            count("settings"),
            count("billing_event", " WHERE settled_at IS NULL"),
        ]);

        return {
            version,
            expectedVersion: CONSTANTS.DB_VERSION,
            isCurrent: version === CONSTANTS.DB_VERSION && tables.every(table => table.exists)
                && ["token_quota", "insert_billing_event", "settle_billing_event"].every(name => names.has(name)),
            tables,
            counts: { channels, tokens, settings, pendingBilling },
        };
    },
};

export default dbOperations;
