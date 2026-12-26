import { OpenAPIRoute } from "chanfana";
import type { Context } from "hono";
import { z } from "zod";
import { adminOperation, adminResponses, validationError, textError } from "../model";
import { channelConfigSchema, tokenDataSchema } from "../schemas";
import { getJsonObjectValue, matchWildcard } from "../utils";
import { isEmbeddingModel } from "../providers/shared/channel-resolver";
import { channel, token, channelSearch, tokenSearch, type ChannelSummary, type TokenSummary } from "../catalog";

function searchSchema<T extends z.ZodType>(title: string, input: T, item: z.ZodType) {
    return {
        ...adminOperation, summary: title,
        request: { body: { content: { "application/json": { schema: input } } } },
        responses: { ...adminResponses({ data: z.object({ total: z.number(), items: z.array(item) }) }), 400: validationError },
    };
}

type Filter = z.infer<typeof channelSearch> & z.infer<typeof tokenSearch>;
type ChannelActivity = { amounts: string | null; records: number | null };
type Row = { key: string; value: string; total: number };

async function page<T extends Row>(db: D1Database, table: "channel_config" | "api_token", filter: Filter) {
    const conditions: string[] = [];
    const args: string[] = [];
    const config = "CASE WHEN json_valid(value) THEN value ELSE '{}' END";
    if (filter.term) {
        conditions.push(`(instr(lower(key), lower(?)) OR instr(lower(json_extract(${config}, '$.name')), lower(?)))`);
        args.push(filter.term, filter.term);
    }
    if (filter.type) {
        conditions.push(`json_extract(${config}, '$.type') = ?`);
        args.push(filter.type);
    }
    if (filter.scope) {
        conditions.push(`json_array_length(${config}, '$.channel_keys') ${filter.scope === "all" ? "=" : ">"} 0`);
    }
    const where = conditions.length ? "WHERE " + conditions.join(" AND ") : "";
    const rows = table === "api_token" ? `
        SELECT s.position, q.* FROM selected s JOIN token_quota q ON q.key = s.key
    ` : `
        WITH daily AS (
            SELECT channel, date(occurred_at) AS day, SUM(cost) AS cost, COUNT(*) AS records
            FROM billing_event WHERE channel IN (SELECT key FROM selected)
                AND occurred_at >= date('now', '-6 days') AND occurred_at < date('now', '+1 day')
            GROUP BY channel, day
        ), activity AS (
            SELECT channel, SUM(records) AS records, json_group_object(day, cost) AS amounts
            FROM daily GROUP BY channel
        )
        SELECT s.position, s.key, s.value, a.amounts, a.records FROM selected s
        LEFT JOIN activity a ON a.channel = s.key
    `;
    const { results } = await db.prepare(`
        WITH selected AS (
            SELECT rowid AS position, * FROM ${table} ${where} ORDER BY rowid DESC LIMIT ? OFFSET ?
        ), details AS (${rows})
        SELECT n.total, d.* FROM (SELECT COUNT(*) AS total FROM ${table} ${where}) n
        LEFT JOIN details d ON 1 ORDER BY d.position DESC
    `).bind(...args, filter.size, (filter.page - 1) * filter.size, ...args).all<T>();
    return { total: results[0]?.total ?? 0, rows: results.filter(row => row.key != null) };
}

abstract class SearchEndpoint extends OpenAPIRoute<[Context<HonoCustomType>]> {
    async getUnvalidatedData() {
        const text = await this.args[0].req.text();
        // Chanfana treats malformed JSON as {}, which would silently remove all filters.
        try {
            return { body: text ? JSON.parse(text) : {} };
        } catch {
            return { body: null };
        }
    }
}

export class ChannelSearchEndpoint extends SearchEndpoint {
    schema = searchSchema("Search channel summaries", channelSearch, channel);

    async handle(c: Context<HonoCustomType>) {
        const { body } = await this.getValidatedData<typeof this.schema>();
        const { total, rows } = await page<Row & ChannelActivity>(c.env.DB, "channel_config", body);
        const now = Date.now();
        const days = Array.from({ length: 7 }, (_, i) => new Date(now - (6 - i) * 86400000).toISOString().slice(0, 10));
        const items = rows.map(({ key, value, amounts, records }): ChannelSummary => {
            const daily = amounts ? JSON.parse(amounts) : {};
            const config = channelConfigSchema.safeParse(getJsonObjectValue(value)).data;
            const models = new Set(config?.supported_models);
            for (const name of Object.keys(config?.deployment_mapper ?? {})) {
                if (!config?.supported_models.length || matchWildcard(config.supported_models, name)) models.add(name);
            }
            const modelPreview = [...models].slice(0, 3);
            return {
                id: key, displayKey: key, name: config?.name ?? null,
                endpoint: config?.endpoint ?? null, type: config?.type ?? null,
                week: days.map(day => daily[day] ?? 0), records: records ?? 0,
                models: models.size, modelPreview,
                embeddingPreview: config?.embedding_models ? modelPreview.filter(model => isEmbeddingModel(config, model)) : undefined,
                priority: config?.priority ?? 0, weight: config?.weight ?? 1,
            };
        });
        return { success: true, data: { total, items } };
    }
}

export class TokenSearchEndpoint extends SearchEndpoint {
    schema = searchSchema("Search masked token summaries", tokenSearch, token);

    async handle(c: Context<HonoCustomType>) {
        const { body } = await this.getValidatedData<typeof this.schema>();
        const { total, rows } = await page<Row & ApiTokenRow>(c.env.DB, "api_token", body);
        const items = rows.map((row): TokenSummary => {
            const config = tokenDataSchema.safeParse(getJsonObjectValue(row.value)).data;
            return {
                id: row.billing_id, displayKey: row.key.length > 12 ? row.key.slice(0, 4) + "••••" + row.key.slice(-4) : "••••",
                name: config?.name ?? null, channels: config?.channel_keys.length ?? 0,
                usage: row.usage, daily_usage: row.daily_usage ?? 0, monthly_usage: row.monthly_usage ?? 0,
                quota_mode: config?.quota_mode ?? "fixed", monthly_reset_day: config?.monthly_reset_day ?? 1,
                total_quota: config?.total_quota ?? 0, daily_quota: config?.daily_quota ?? 0, monthly_quota: config?.monthly_quota ?? 0,
            };
        });
        return { success: true, data: { total, items } };
    }
}

export class ResourceDetailEndpoint extends OpenAPIRoute {
    schema = {
        ...adminOperation, summary: "Read one configuration for editing",
        request: { params: z.object({ resource: z.enum(["channels", "tokens"]), id: z.string().describe("Channel key or stable token ID") }) },
        responses: {
            ...adminResponses({ data: z.object({ key: z.string(), value: z.string().nullable() }) }),
            400: validationError, 404: textError("Configuration not found"),
        },
    };

    async handle(c: Context<HonoCustomType>) {
        const { params } = await this.getValidatedData<typeof this.schema>();
        const sql = params.resource === "channels"
            ? "SELECT key, value FROM channel_config WHERE key = ?"
            : "SELECT key, value FROM api_token WHERE billing_id = ?";
        const data = await c.env.DB.prepare(sql).bind(params.id).first();
        if (!data) return c.text("Configuration not found", 404);
        return { success: true, data };
    }
}
