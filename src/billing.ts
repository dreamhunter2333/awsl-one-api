import { Context } from "hono";
import { CONSTANTS } from "./constants";
import { pricingSchema } from "./schemas";
import { findSupportedModel } from "./utils";

export const loadPricing = async (c: Context<HonoCustomType>): Promise<Record<string, ModelPricing>> => {
    const value = await c.env.DB.prepare("SELECT value FROM settings WHERE key = ?")
        .bind(CONSTANTS.MODEL_PRICING_KEY).first<string>("value");
    return parsePricing(value);
};

export const parsePricing = (value: string | null): Record<string, ModelPricing> =>
    pricingSchema.parse(value ? JSON.parse(value) : {});

export const resolvePricing = (
    config: ChannelConfig, global: Record<string, ModelPricing>, model: string, deployment: string
): ModelPricing | null => {
    for (const prices of [config.model_pricing, global]) {
        if (!prices) continue;
        for (const name of [model, deployment]) {
            if (Object.hasOwn(prices, name)) return prices[name];
        }
        const patterns = Object.keys(prices);
        const pattern = findSupportedModel(patterns, model) ?? findSupportedModel(patterns, deployment);
        if (pattern) return prices[pattern];
    }
    return null;
};

const calculateCost = (pricing: ModelPricing, usage: Usage): number => {
    for (const value of Object.values(usage)) {
        if (value != null && (!Number.isFinite(value) || value < 0)) throw new Error("Invalid usage");
    }
    const imageInput = usage.image_input_tokens ?? 0;
    const imageOutput = usage.image_output_tokens ?? 0;
    const imageCached = usage.image_cached_tokens ?? 0;
    const cacheWrite = usage.cache_write_tokens ?? 0;
    const cacheWrite1h = usage.cache_write_1h_tokens ?? 0;
    const cached = pricing.cache ?? pricing.input;
    const write = pricing.cache_write ?? pricing.input;
    const cost = (
        (usage.prompt_tokens ?? 0) * pricing.input
        + (usage.completion_tokens ?? 0) * pricing.output
        + (usage.cached_tokens ?? 0) * cached
        + imageInput * (pricing.image_input ?? pricing.input)
        + imageOutput * (pricing.image_output ?? pricing.output)
        + imageCached * (pricing.image_cache ?? cached)
        + (cacheWrite - cacheWrite1h) * write
        + cacheWrite1h * (pricing.cache_write_1h ?? write)
        + (pricing.request ?? 0)
    );
    if (cacheWrite1h > cacheWrite || !Number.isFinite(cost) || cost < 0 || cost > Number.MAX_SAFE_INTEGER) {
        throw new Error("Invalid usage cost");
    }
    return cost;
};

export const SETTLEMENT_GUARD = `settled_at IS NULL AND EXISTS (
    SELECT 1 FROM sqlite_schema WHERE type = 'trigger' AND name = 'settle_billing_event' AND tbl_name = 'billing_event'
)`;

export const settlePendingBilling = async (db: D1Database): Promise<void> => {
    await db.prepare(`UPDATE billing_event SET settled_at = datetime('now')
        WHERE ${SETTLEMENT_GUARD} AND id IN (
            SELECT id FROM billing_event WHERE settled_at IS NULL ORDER BY occurred_at, id LIMIT 100
        )`).run();
};

export const createUsageTracker = (
    c: Context<HonoCustomType>, tokenId: string, channel: string, model: string, pricing: ModelPricing
): UsageTracker => {
    const id = crypto.randomUUID();
    let recorded: Usage | undefined;
    let estimated = false;
    let completion: Promise<void> | undefined;
    let failed = false;

    const commit = async () => {
        if (!recorded && !failed) console.warn("Upstream usage unavailable", { id, channel, model });
        const cost = calculateCost(failed ? { ...pricing, request: 0 } : pricing, recorded ?? {});

        const db = c.env.DB;
        const occurredAt = new Date().toISOString();
        const insert = (settle: boolean) => db.prepare(`
            INSERT INTO billing_event (id, token_id, channel, model, cost, usage, estimated, occurred_at, settled_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, CASE WHEN ? AND EXISTS (
                SELECT 1 FROM sqlite_schema WHERE type = 'trigger' AND name = 'insert_billing_event' AND tbl_name = 'billing_event'
            ) THEN datetime('now') END)
            ON CONFLICT(id) DO NOTHING`
        ).bind(id, tokenId, channel, model, cost, recorded ? JSON.stringify(recorded) : null, Number(estimated), occurredAt, Number(settle));
        try {
            await insert(true).run();
        } catch (error) {
            console.warn("Immediate billing settlement failed; recording for replay", { id, channel, model, error });
            const pending = insert(false);
            for (const delay of [100, 300, 0]) {
                try {
                    await pending.run();
                    return;
                } catch (error) {
                    if (!delay) throw error;
                    await new Promise(resolve => setTimeout(resolve, delay));
                }
            }
        }
    };

    return {
        save: async (usage, isEstimated = false) => {
            calculateCost(pricing, usage);
            recorded = usage;
            estimated = isEstimated;
        },
        complete: () => completion ??= commit().catch(error => {
            console.error("Billing event could not be recorded or settled", { id, channel, model, error });
        }),
        fail: () => { failed = true; },
    };
};
