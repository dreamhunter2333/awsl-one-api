import { SETTLEMENT_GUARD } from "../billing";
import { Context } from "hono"
import { OpenAPIRoute } from 'chanfana';
import { z } from 'zod';

import { CommonErrorResponse, CommonSuccessfulResponse } from "../model";

import { tokenDataSchema } from "../schemas";

// Token 列表 API
export class TokenListEndpoint extends OpenAPIRoute {
    schema = {
        tags: ['Admin API'],
        summary: 'Get all tokens',
        responses: {
            ...CommonSuccessfulResponse(z.array(z.object({
                key: z.string(),
                value: z.string(),
                usage: z.number(),
                daily_usage: z.number().optional(),
                monthly_usage: z.number().optional(),
                created_at: z.string(),
                updated_at: z.string(),
            }))),
            ...CommonErrorResponse,
        },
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
        tags: ['Admin API'],
        summary: 'Create or update a token',
        request: {
            params: z.object({
                key: z.string().describe('Token key'),
            }),
            body: {
                content: {
                    'application/json': {
                        schema: tokenDataSchema,
                    },
                },
            },
        },
        responses: {
            ...CommonSuccessfulResponse(z.boolean()),
            ...CommonErrorResponse,
        },
    };

    async handle(c: Context<HonoCustomType>) {
        const { body } = await this.getValidatedData<typeof this.schema>();
        const { key } = c.req.param();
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

        // Upsert token directly using SQL with ON CONFLICT
        const result = await c.env.DB.prepare(
            `INSERT INTO api_token (key, value, billing_id)
             VALUES (?, ?, ?)
             ON CONFLICT(key) DO UPDATE SET
             value = excluded.value,
             updated_at = datetime('now')`
        ).bind(key, JSON.stringify(body), crypto.randomUUID()).run();

        if (!result.success) {
            return c.text('Failed to upsert token', 500);
        }

        return {
            success: true,
            data: true
        } as CommonResponse;
    }
}

// Token 重置额度 API
export class TokenResetUsageEndpoint extends OpenAPIRoute {
    schema = {
        tags: ['Admin API'],
        summary: 'Reset token usage to zero',
        request: {
            params: z.object({
                key: z.string().describe('Token key'),
            }),
        },
        responses: {
            ...CommonSuccessfulResponse(z.boolean()),
            ...CommonErrorResponse,
        },
    };

    async handle(c: Context<HonoCustomType>) {
        const { key } = c.req.param();

        try {
            const results = await c.env.DB.batch([
                c.env.DB.prepare(
                    `UPDATE billing_event SET settled_at = datetime('now') WHERE ${SETTLEMENT_GUARD}
                     AND token_id = (SELECT billing_id FROM api_token WHERE key = ?)`
                ).bind(key),
                c.env.DB.prepare(
                    `UPDATE api_token SET usage = 0, daily_usage = 0, monthly_usage = 0,
                         day_key = NULL, month_key = NULL, updated_at = datetime('now')
                     WHERE key = ? AND NOT EXISTS (
                         SELECT 1 FROM billing_event WHERE token_id = api_token.billing_id AND settled_at IS NULL
                     )`
                ).bind(key),
            ]);
            const result = results[1];

            if (!result.success) return c.text('Failed to reset token usage', 500);
            if (!result.meta.changes) {
                const token = await c.env.DB.prepare("SELECT 1 FROM api_token WHERE key = ?").bind(key).first();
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
    schema = {
        tags: ['Admin API'],
        summary: 'Delete token',
        request: {
            params: z.object({
                key: z.string().describe('Token key'),
            }),
        },
        responses: {
            ...CommonSuccessfulResponse(z.boolean()),
            ...CommonErrorResponse,
        },
    };

    async handle(c: Context<HonoCustomType>) {
        const { key } = c.req.param();

        try {
            const result = await c.env.DB.prepare("DELETE FROM api_token WHERE key = ?").bind(key).run();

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
