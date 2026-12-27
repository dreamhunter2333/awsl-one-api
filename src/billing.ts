import type { RequestMetrics } from "./usage";
import { calculateCost } from "./cost";
import { Context } from "hono";
import { CONSTANTS } from "./constants";
import { pricingSchema } from "./schemas";
import { matchRecord } from "./utils";

export const loadPricing = async (c: Context<HonoCustomType>): Promise<Record<string, ModelPricing>> => {
    const value = await c.env.DB.prepare("SELECT value FROM settings WHERE key = ?")
        .bind(CONSTANTS.MODEL_PRICING_KEY).first<string>("value");
    return parsePricing(value);
};

let lastPricing: { value: string | null; prices: Record<string, ModelPricing> } | undefined;

export const parsePricing = (value: string | null): Record<string, ModelPricing> => {
    if (lastPricing?.value === value) return lastPricing.prices;
    const prices = pricingSchema.parse(value ? JSON.parse(value) : {});
    lastPricing = !value || value.length <= 512 * 1024 ? { value, prices } : undefined;
    return prices;
};

export const resolvePricing = (
    config: ChannelConfig, global: Record<string, ModelPricing> | (() => Record<string, ModelPricing>),
    model: string, deployment: string
): ModelPricing | null =>
    matchRecord(config.model_pricing, model, deployment) ??
    matchRecord(typeof global === "function" ? global() : global, model, deployment);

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
    c: Context<HonoCustomType>, tokenId: string, channel: string, model: string, pricing: ModelPricing,
    request?: { started: number; routed: number; status: number; retries: number },
): UsageTracker => {
    const id = crypto.randomUUID();
    let recorded: Usage | undefined;
    let estimated = false;
    let completion: Promise<void> | undefined;
    let failed = false;
    const headersAt = Date.now();
    let outputPending = false;
    let firstOutput: number | undefined;
    let lastOutput: number | undefined;

    const metrics = (end: number): RequestMetrics | undefined => {
        if (!request) return;
        const { started, routed, status, retries } = request;
        const tokens = recorded?.completion_tokens ?? 0;
        const cached = (recorded?.cached_tokens ?? 0) + (recorded?.image_cached_tokens ?? 0);
        const input = cached + (recorded?.prompt_tokens ?? 0) + (recorded?.cache_write_tokens ?? 0) + (recorded?.image_input_tokens ?? 0);
        const span = firstOutput !== undefined && lastOutput !== undefined ? lastOutput - firstOutput : 0;
        return {
            routing_ms: routed - started, headers_ms: headersAt - started, duration_ms: end - started,
            first_token_ms: firstOutput === undefined ? undefined : firstOutput - started,
            tokens_per_second: !failed && !estimated && tokens > 1 && span > 0
                ? Math.round((tokens - 1) * 10000 / span) / 10 : undefined,
            cache_hit_percent: !estimated && input > 0 ? Math.round(cached * 1000 / input) / 10 : undefined,
            status, retries, failed,
        };
    };

    const commit = async () => {
        if (!recorded && !failed) console.warn("Upstream usage unavailable", { id, channel, model });
        const cost = calculateCost(failed ? { ...pricing, request: 0 } : pricing, recorded ?? {});

        const db = c.env.DB;
        const now = Date.now();
        const occurredAt = new Date(now).toISOString();
        const details = recorded || request ? JSON.stringify({ ...recorded, _metrics: metrics(now) }) : null;
        const insert = (settle: boolean) => db.prepare(`
            INSERT INTO billing_event (id, token_id, channel, model, cost, usage, estimated, occurred_at, settled_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, CASE WHEN ? AND EXISTS (
                SELECT 1 FROM sqlite_schema WHERE type = 'trigger' AND name = 'insert_billing_event' AND tbl_name = 'billing_event'
            ) THEN datetime('now') END)
            ON CONFLICT(id) DO NOTHING`
        ).bind(id, tokenId, channel, model, cost, details, Number(estimated), occurredAt, Number(settle));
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
        output: () => { outputPending = true; },
        flushChunk: () => {
            if (!outputPending) return;
            outputPending = false;
            lastOutput = Date.now();
            firstOutput ??= lastOutput;
        },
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
