import { Context } from "hono";
import { authenticate } from "./auth";
import { getJsonObjectValue, matchRecord, matchWildcard } from "../../utils";
import { channelConfigSchema, proxyRequestFor, ProxyRequest } from "../../schemas";
import { invalidResponseRequest } from "./response-affinity";
import { parsePricing, resolvePricing } from "../../billing";

export type Candidate = { key: string; config: ChannelConfig; deployment: string };

export function isEmbeddingModel(config: ChannelConfig, model: string): boolean | undefined {
    const patterns = config.embedding_models;
    if (!patterns || (config.type !== "openai" && config.type !== "azure-openai")) return undefined;
    return patterns.includes(model) || !!matchWildcard(patterns, model);
}

// Only memoize parsed snapshots. Authorization and the raw config still come from D1 on every request.
const channels = new Map<string, ChannelConfig>();
let cachedChars = 0;
const maxChars = 512 * 1024;

export const parseChannel = ({ value }: Pick<ChannelConfigRow, "value">): ChannelConfig | null => {
    const cached = channels.get(value);
    if (cached) return cached;
    const parsed = channelConfigSchema.safeParse(getJsonObjectValue(value));
    if (!parsed.success) return null;
    if (value.length > maxChars) return parsed.data;
    while (channels.size >= 512 || cachedChars + value.length > maxChars) {
        const oldest = channels.keys().next().value!;
        cachedChars -= oldest.length;
        channels.delete(oldest);
    }
    channels.set(value, parsed.data);
    cachedChars += value.length;
    return parsed.data;
};

const MAX_ATTEMPTS = 3;

export const selectChannels = (
    candidates: Candidate[], model: string, pricing: string | null
) => {
    const selected: Array<Candidate & { price: ModelPricing; rank: number }> = [];
    let global: Record<string, ModelPricing> | undefined;
    let invalidPricing = false;
    const getGlobal = () => {
        if (global) return global;
        try {
            global = parsePricing(pricing);
        } catch (error) {
            console.error("Global pricing unavailable", error);
            invalidPricing = true;
            global = {};
        }
        return global;
    };

    for (const candidate of candidates) {
        const { config, deployment } = candidate;
        const priority = config.priority ?? 0;
        if (selected.length === MAX_ATTEMPTS && priority < (selected[MAX_ATTEMPTS - 1].config.priority ?? 0)) continue;
        const price = resolvePricing(config, getGlobal, model, deployment);
        if (!price) continue;

        const rank = -Math.log1p(-Math.random()) / (config.weight ?? 1);
        const index = selected.findIndex(other => {
            const otherPriority = other.config.priority ?? 0;
            return priority > otherPriority || (priority === otherPriority && rank < other.rank);
        });
        if (index < 0 && selected.length === MAX_ATTEMPTS) continue;
        selected.splice(index < 0 ? selected.length : index, 0, { ...candidate, price, rank });
        if (selected.length > MAX_ATTEMPTS) selected.pop();
    }
    return { selected, invalidPricing };
};

export const resolveChannel = async (c: Context<HonoCustomType>, types: readonly ChannelType[]) => {
    const tokenInfo = await authenticate(c, types);
    if (tokenInfo instanceof Response) return tokenInfo;
    const { tokenId, tokenData, usage, dailyUsage, monthlyUsage, pricing } = tokenInfo;

    if (tokenData.quota_mode !== "monthly" && usage >= tokenData.total_quota) return c.text("Quota exceeded", 402);
    if (tokenData.daily_quota && dailyUsage >= tokenData.daily_quota) return c.text("Daily quota exceeded", 402);
    if (tokenData.monthly_quota && monthlyUsage >= tokenData.monthly_quota) return c.text("Monthly quota exceeded", 402);

    let body: unknown;
    try {
        body = await c.req.json();
    } catch {
        return c.text("Invalid JSON body", 400);
    }
    const parsed = proxyRequestFor(c.req.path).safeParse(body);
    if (!parsed.success) {
        const [field] = parsed.error.issues[0].path;
        if (field === "background" || field === "conversation") {
            return invalidResponseRequest(c, "Background Responses and conversation IDs are not supported");
        }
        if (field === "previous_response_id" || field === "store") return invalidResponseRequest(c, `Invalid ${field}`);
        if (field === "stream_options") return c.text("Invalid stream_options", 400);
        return c.text("Request body must be an object with a non-empty model and an optional boolean stream", 400);
    }
    const requestBody: ProxyRequest = parsed.data;
    const { model } = requestBody;
    const candidates: Candidate[] = [];
    for (const row of tokenInfo.channels) {
        const config = parseChannel(row);
        if (!config) continue;
        const supported = config.supported_models;
        if (supported.length && !supported.includes(model) && !matchWildcard(supported, model)) continue;
        const mapped = matchRecord(config.deployment_mapper, model);
        if (!supported.length && !mapped) continue;
        const embedding = isEmbeddingModel(config, model);
        if (embedding !== undefined && embedding !== (c.req.path === "/v1/embeddings")) continue;
        candidates.push({ key: row.key, config, deployment: mapped ?? model });
    }
    if (!candidates.length) {
        return c.text(`Model not supported: ${model}. Please configure supported_models or deployment_mapper.`, 400);
    }
    return { tokenId, model, requestBody, pricing, candidates };
};
