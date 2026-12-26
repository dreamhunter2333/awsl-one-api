import { CONSTANTS } from "../constants";
import { SETTLEMENT_GUARD } from "../billing";
import { Context } from "hono"
import { OpenAPIRoute } from 'chanfana';
import { z } from 'zod';

import { adminOperation, adminResponses, badRequest, jsonBody, textError } from "../model";

import { newTokenDataSchema, tokenDataSchema } from "../schemas";

// Token 列表 API
export class TokenListEndpoint extends OpenAPIRoute {
    schema = {
        ...adminOperation,
        summary: 'Get all tokens',
        responses: adminResponses({
            data: z.array(z.object({
                key: z.string(),
                value: z.string().nullable().describe("Serialized configuration JSON"),
                usage: z.number(),
                daily_usage: z.number(),
                monthly_usage: z.number(),
                created_at: z.string(),
                updated_at: z.string(),
            })),
        }),
    };

    async handle(c: Context<HonoCustomType>) {
        const result = await c.env.DB.prepare(
            `SELECT key, value, usage, daily_usage, monthly_usage, created_at, updated_at
             FROM token_quota ORDER BY created_at DESC`
        ).all<ApiTokenRow>();

        return {
            success: true,
            data: result.results
        } as CommonResponse;
    }
}

// Token 创建/更新 API (Upsert)
export class TokenUpsertEndpoint extends OpenAPIRoute {
    schema = {
        ...adminOperation,
        summary: 'Create or update a token',
        request: {
            params: z.object({
                key: z.string(),
            }),
            body: jsonBody(tokenDataSchema),
        },
        responses: {
            ...adminResponses({ data: z.boolean() }),
            400: badRequest, 409: textError("Database upgrade required"),
        },
    };

    async handle(c: Context<HonoCustomType>) {
        const { body } = await this.getValidatedData<typeof this.schema>();
        const { key } = c.req.param();
        return writeToken(c, body, { mode: "upsert", key });
    }
}

const writeSchema = z.union([
    z.object({ key: z.string().min(1), config: newTokenDataSchema }).strict(),
    z.object({ id: z.string().min(1), config: tokenDataSchema }).strict(),
]);

export class TokenWriteEndpoint extends OpenAPIRoute {
    schema = {
        ...adminOperation, summary: "Create a token or update by stable ID",
        request: { body: jsonBody(writeSchema) },
        responses: {
            ...adminResponses({ data: z.boolean() }),
            400: badRequest, 404: textError("Token not found"),
            409: textError("Token already exists or database upgrade required"),
        },
    };

    async handle(c: Context<HonoCustomType>) {
        const { body } = await this.getValidatedData<typeof this.schema>();
        return writeToken(c, body.config, "id" in body ? { mode: "update", id: body.id } : { mode: "create", key: body.key });
    }
}

async function accountingReady(db: D1Database) {
    return db.prepare(`SELECT 1 FROM settings WHERE key = ? AND value = ? AND EXISTS (
        SELECT 1 FROM sqlite_schema WHERE type = 'trigger' AND name = 'change_billing_cycle' AND tbl_name = 'api_token'
    )`).bind(CONSTANTS.DB_VERSION_KEY, CONSTANTS.DB_VERSION).first();
}

async function writeToken(c: Context<HonoCustomType>, body: z.infer<typeof tokenDataSchema>,
    operation: { mode: "create" | "upsert"; key: string } | { mode: "update"; id: string }) {
    // Validate channels exist using batch query (if channel_keys is not empty)
    if (body.channel_keys && body.channel_keys.length > 0) {
        const existingChannels = await c.env.DB.prepare(
            `SELECT key FROM channel_config WHERE key IN (SELECT value FROM json_each(?))`
        ).bind(JSON.stringify(body.channel_keys)).all<{ key: string }>();

        if (!existingChannels.results || existingChannels.results.length !== body.channel_keys.length) {
            const existingKeys = new Set(existingChannels.results.map(row => row.key));
            const missingKeys = body.channel_keys.filter(key => !existingKeys.has(key));
            return c.text(`Channels not found: ${missingKeys.join(', ')}`, 400);
        }
    }

    const value = JSON.stringify(body);
    const db = c.env.DB;
    if (!await accountingReady(db)) return c.text("请先在数据库页面执行初始化，更新计费结构", 409);
    const day = body.monthly_reset_day;
    if (day === 29 || day === 30) {
        const byId = operation.mode === "update";
        const previous = await db.prepare(`SELECT CASE WHEN json_valid(value) THEN json_extract(value, '$.monthly_reset_day') END AS day
            FROM api_token WHERE ${byId ? "billing_id" : "key"} = ?`).bind(byId ? operation.id : operation.key).first<number>("day");
        if (previous !== day) return c.text("请选择 1 至 28 日或每月最后一天", 400);
    }
    if (operation.mode === "update") {
        const result = await db.prepare("UPDATE api_token SET value = ?, updated_at = datetime('now') WHERE billing_id = ?")
            .bind(value, operation.id).run();
        if (!result.meta.changes) return c.text("Token not found", 404);
        return { success: true, data: true };
    }
    const conflict = operation.mode === "create" ? "DO NOTHING" : "DO UPDATE SET value = excluded.value, updated_at = datetime('now')";
    const result = await db.prepare(`INSERT INTO api_token (key, value, billing_id) VALUES (?, ?, ?) ON CONFLICT(key) ${conflict}`)
        .bind(operation.key, value, crypto.randomUUID()).run();
    if (!result.success) return c.text("Failed to upsert token", 500);
    if (!result.meta.changes) return c.text("令牌标识已存在", 409);
    return { success: true, data: true };
}

// Token 重置额度 API
export class TokenResetUsageEndpoint extends OpenAPIRoute {
    protected get column(): "key" | "billing_id" { return "key"; }
    schema = {
        ...adminOperation,
        summary: 'Reset token usage to zero',
        request: {
            params: z.object({
                key: z.string().describe(this.column === "billing_id" ? "Stable token ID" : "API token key"),
            }),
        },
        responses: {
            ...adminResponses({ data: z.boolean() }),
            404: textError("Token not found"), 409: textError("Database upgrade required"),
            503: textError("Pending billing could not be settled"),
        },
    };

    async handle(c: Context<HonoCustomType>) {
        const { key } = c.req.param();
        const { column } = this;

        try {
            if (!await accountingReady(c.env.DB)) return c.text("请先在数据库页面执行初始化，更新计费结构", 409);
            const results = await c.env.DB.batch([
                c.env.DB.prepare(
                    `UPDATE billing_event SET settled_at = datetime('now') WHERE ${SETTLEMENT_GUARD}
                     AND token_id = (SELECT billing_id FROM api_token WHERE ${column} = ?)`
                ).bind(key),
                c.env.DB.prepare(
                    `UPDATE api_token SET usage = 0, daily_usage = 0, monthly_usage = 0,
                         day_key = NULL, month_key = NULL, reset_at = julianday('now'), updated_at = datetime('now')
                     WHERE ${column} = ? AND NOT EXISTS (
                         SELECT 1 FROM billing_event WHERE token_id = api_token.billing_id AND settled_at IS NULL
                     )`
                ).bind(key),
            ]);
            const result = results[1];

            if (!result.success) return c.text('Failed to reset token usage', 500);
            if (!result.meta.changes) {
                const token = await c.env.DB.prepare(`SELECT 1 FROM api_token WHERE ${column} = ?`).bind(key).first();
                return token ? c.text("Pending billing could not be settled", 503) : c.text("Token not found", 404);
            }

            return {
                success: true,
                data: result.success
            } as CommonResponse;
        } catch (error) {
            console.error('Error resetting token usage:', error);
            return c.text('Failed to reset token usage', 500);
        }
    }
}

// Token 删除 API
export class TokenDeleteEndpoint extends OpenAPIRoute {
    protected get column(): "key" | "billing_id" { return "key"; }
    schema = {
        ...adminOperation,
        summary: 'Delete token',
        request: {
            params: z.object({
                key: z.string().describe(this.column === "billing_id" ? "Stable token ID" : "API token key"),
            }),
        },
        responses: { ...adminResponses({ data: z.boolean() }), 404: textError("Token not found") },
    };

    async handle(c: Context<HonoCustomType>) {
        const { key } = c.req.param();
        const { column } = this;

        try {
            const result = await c.env.DB.prepare(`DELETE FROM api_token WHERE ${column} = ?`).bind(key).run();

            if (!result.success) return c.text('Failed to delete token', 500);
            if (!result.meta.changes) return c.text('Token not found', 404);

            return {
                success: true,
                data: result.success
            } as CommonResponse;
        } catch (error) {
            console.error('Error deleting token:', error);
            return c.text('Failed to delete token', 500);
        }
    }
}

export class TokenResetByIdEndpoint extends TokenResetUsageEndpoint {
    protected override get column() { return "billing_id" as const; }
}

export class TokenDeleteByIdEndpoint extends TokenDeleteEndpoint {
    protected override get column() { return "billing_id" as const; }
}
