import { CONSTANTS } from "../../constants"
import { Context } from "hono"
import { tokenDataSchema } from "../../schemas"
import { getJsonObjectValue } from "../../utils"

const getApiKeyFromHeaders = (c: Context<HonoCustomType>): string | null => {
    const authHeader = c.req.raw.headers.get('Authorization');
    const xApiKey = c.req.raw.headers.get('x-api-key');

    if (authHeader) {
        return authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : authHeader.trim();
    }
    if (xApiKey) {
        return xApiKey.trim();
    }
    return null;
}

type RoutingRow = {
    kind: "token" | "channel" | "pricing";
    key: string;
    value: string;
    billing_id: string | null;
    usage: number | null;
    daily_usage: number | null;
    monthly_usage: number | null;
};

const fetchRoutingData = async (c: Context<HonoCustomType>, apiKey: string, types?: readonly ChannelType[]) => {
    const bindings = [apiKey, CONSTANTS.MODEL_PRICING_KEY];
    if (types) bindings.push(JSON.stringify(types));
    const typeFilter = types
        ? "WHERE CASE WHEN json_valid(value) THEN json_extract(value, '$.type') END IN (SELECT value FROM json_each(?))"
        : "";
    const result = await c.env.DB.prepare(`
        WITH authorized AS MATERIALIZED (
            SELECT key, value, billing_id, usage, daily_usage, monthly_usage FROM token_quota WHERE key = ?
        ), channel_scope AS (
            SELECT CASE WHEN json_valid(value) THEN CASE WHEN json_type(value, '$.channel_keys') = 'array'
                THEN json_extract(value, '$.channel_keys') END END AS keys FROM authorized
        ), visible_channels AS (
            SELECT c.key, c.value FROM channel_scope AS scope CROSS JOIN channel_config AS c
            WHERE json_array_length(scope.keys) = 0
            UNION ALL
            SELECT c.key, c.value FROM channel_config AS c
            WHERE c.key IN (SELECT j.value FROM channel_scope AS scope, json_each(scope.keys) AS j WHERE j.type = 'text')
        )
        SELECT 'token' AS kind, key, value, billing_id, usage, daily_usage, monthly_usage FROM authorized
        UNION ALL
        SELECT 'pricing', key, value, NULL, NULL, NULL, NULL FROM settings WHERE key = ? AND EXISTS (SELECT 1 FROM authorized)
        UNION ALL
        SELECT 'channel', key, value, NULL, NULL, NULL, NULL FROM visible_channels ${typeFilter}
    `).bind(...bindings).all<RoutingRow>();

    const token = result.results.find(row => row.kind === "token");
    if (!token?.billing_id) return null;
    const parsed = tokenDataSchema.safeParse(getJsonObjectValue(token.value));
    if (!parsed.success) return null;
    return {
        tokenId: token.billing_id,
        tokenData: parsed.data,
        usage: token.usage ?? 0,
        dailyUsage: token.daily_usage ?? 0,
        monthlyUsage: token.monthly_usage ?? 0,
        pricing: result.results.find(row => row.kind === "pricing")?.value ?? null,
        channels: result.results.filter(row => row.kind === "channel"),
    };
};

export const authenticate = async (c: Context<HonoCustomType>, types?: readonly ChannelType[]) => {
    const apiKey = getApiKeyFromHeaders(c);
    if (!apiKey) return types
        ? c.text("Authorization header or x-api-key not found", 401)
        : c.json({ object: "list", data: [] });

    try {
        return await fetchRoutingData(c, apiKey, types) ?? c.text("Invalid API key", 401);
    } catch (error) {
        console.error("Token accounting unavailable", error);
        return c.text("Routing data unavailable. Initialize the database.", 503);
    }
};
