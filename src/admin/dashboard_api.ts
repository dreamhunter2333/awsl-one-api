import { Context } from "hono";
import { OpenAPIRoute } from "chanfana";
import { adminOperation, adminResponses, textError } from "../model";
import { channelConfigSchema, dashboardSchema, DashboardData, tokenDataSchema } from "../schemas";
import { getJsonObjectValue } from "../utils";

export class DashboardEndpoint extends OpenAPIRoute {
    schema = {
        ...adminOperation,
        summary: "Get usage totals and dashboard previews",
        responses: { ...adminResponses({ data: dashboardSchema }), 503: textError("Dashboard unavailable") },
    };

    async handle(c: Context<HonoCustomType>) {
        const { results } = await c.env.DB.prepare(`
            SELECT 'summary' AS kind, (SELECT COUNT(*) FROM channel_config) AS channelCount,
                COUNT(*) AS tokenCount, COALESCE(SUM(usage), 0) AS usage, NULL AS key, NULL AS value, NULL AS monthly_usage
            FROM token_quota
            UNION ALL
            SELECT 'channel', NULL, NULL, NULL, key, value, NULL FROM (SELECT key, value FROM channel_config ORDER BY rowid DESC LIMIT 5)
            UNION ALL
            SELECT 'token', NULL, NULL, usage, billing_id, value, monthly_usage FROM (
                SELECT q.usage, q.billing_id, q.value, q.monthly_usage
                FROM (SELECT rowid AS position, key FROM api_token ORDER BY rowid DESC LIMIT 5) t
                JOIN token_quota q ON q.key = t.key ORDER BY t.position DESC
            )
        `).all<
            | { kind: "summary"; channelCount: number; tokenCount: number; usage: number }
            | { kind: "channel"; key: string; value: string }
            | { kind: "token"; key: string; usage: number; monthly_usage: number; value: string }
        >();
        const summary = results.find(row => row.kind === "summary");
        if (!summary) return c.text("Dashboard unavailable", 503);
        const { channelCount, tokenCount, usage } = summary;
        const data: DashboardData = { channelCount, tokenCount, usage, channels: [], tokens: [] };
        for (const row of results) {
            if (row.kind === "channel") {
                const config = channelConfigSchema.safeParse(getJsonObjectValue(row.value)).data;
                data.channels.push({
                    key: row.key, name: config?.name ?? null, endpoint: config?.endpoint ?? null, type: config?.type ?? null,
                });
            }
            if (row.kind === "token") {
                const config = tokenDataSchema.safeParse(getJsonObjectValue(row.value)).data;
                data.tokens.push({
                    id: row.key, name: config?.name ?? null, quota_mode: config?.quota_mode ?? "fixed", monthly_reset_day: config?.monthly_reset_day ?? 1,
                    usage: row.usage, total_quota: config?.total_quota ?? 0,
                    monthly_usage: row.monthly_usage, monthly_quota: config?.monthly_quota ?? 0,
                });
            }
        }
        return { success: true, data };
    }
}
