import { Context } from "hono"
import { getApiKeyFromHeaders, fetchRoutingData } from "./auth"
import { RouteId, getRoutePolicy } from "./route-policy"
import {
    findDeploymentMapping,
    findSupportedModel,
    getSupportedModels,
    getJsonObjectValue,
} from "../../utils"
import { channelConfigSchema, proxyRequestSchema } from "../../schemas"

export type ChannelResolution = {
    tokenId: string
    model: string
    pricing: string | null
    requestBody: Record<string, any>
    candidates: Array<{
        channel: { key: string; config: ChannelConfig }
        deployment: string
    }>
}

export const orderChannels = <T extends ChannelResolution["candidates"][number]>(candidates: T[]): T[] =>
    candidates.map(candidate => ({
        candidate,
        priority: candidate.channel.config.priority ?? 0,
        rank: -Math.log1p(-Math.random()) / (candidate.channel.config.weight ?? 1),
    })).sort((a, b) => b.priority - a.priority || a.rank - b.rank).map(({ candidate }) => candidate);

export const parseChannel = (row: Pick<ChannelConfigRow, "value">): ChannelConfig | null => {
    const parsed = channelConfigSchema.safeParse(getJsonObjectValue(row.value));
    return parsed.success ? parsed.data : null;
};

export const matchDeployment = (config: ChannelConfig, model: string): string | null => {
    if (!findSupportedModel(getSupportedModels(config), model)) return null;
    return findDeploymentMapping(config.deployment_mapper, model)?.deployment ?? model;
};

export const resolveChannel = async (
    c: Context<HonoCustomType>,
    routeId: RouteId
): Promise<ChannelResolution | Response> => {
    const apiKey = getApiKeyFromHeaders(c);
    if (!apiKey) {
        return c.text("Authorization header or x-api-key not found", 401);
    }

    const tokenInfo = await fetchRoutingData(c, apiKey, getRoutePolicy(routeId).allowedTypes).catch(error => {
        console.error("Token accounting unavailable", error);
        return c.text("Routing data unavailable. Initialize the database.", 503);
    });
    if (tokenInfo instanceof Response) return tokenInfo;
    if (!tokenInfo) {
        return c.text("Invalid API key", 401);
    }

    const { tokenId, tokenData, usage, dailyUsage, monthlyUsage } = tokenInfo;

    if (usage >= tokenData.total_quota) {
        return c.text("Quota exceeded", 402);
    }

    if (tokenData.daily_quota != null && tokenData.daily_quota > 0 && dailyUsage >= tokenData.daily_quota) {
        return c.text("Daily quota exceeded", 402);
    }

    if (tokenData.monthly_quota != null && tokenData.monthly_quota > 0 && monthlyUsage >= tokenData.monthly_quota) {
        return c.text("Monthly quota exceeded", 402);
    }

    let requestBody: Record<string, any>;
    try {
        requestBody = await c.req.json();
    } catch (error) {
        return c.text("Invalid JSON body", 400);
    }

    const parsed = proxyRequestSchema.safeParse(requestBody);
    if (!parsed.success) {
        return c.text("Request body must be an object with a non-empty model and an optional boolean stream", 400);
    }
    requestBody = parsed.data;
    const model = requestBody.model;

    const candidates: ChannelResolution["candidates"] = [];

    for (const row of tokenInfo.channels) {
        const config = parseChannel(row);
        if (!config) continue;
        const deployment = matchDeployment(config, model);
        if (deployment) candidates.push({ channel: { key: row.key, config }, deployment });
    }

    if (candidates.length === 0) {
        return c.text(`Model not supported: ${model}. Please configure supported_models or deployment_mapper.`, 400);
    }

    return {
        tokenId, model, requestBody, pricing: tokenInfo.pricing,
        candidates,
    };
}
