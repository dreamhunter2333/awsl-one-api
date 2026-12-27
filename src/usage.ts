import { z } from "zod";

const rank = z.object({ label: z.string(), cost: z.number(), count: z.number() });
const bucket = rank.extend({ tokens: z.number(), estimated: z.number(), pending: z.number() });
export const report = z.object({
    series: z.array(bucket),
    channels: z.array(rank),
    models: z.array(rank),
});

const metrics = z.object({
    routing_ms: z.number(), headers_ms: z.number(), duration_ms: z.number(),
    first_token_ms: z.number().optional(), tokens_per_second: z.number().optional(),
    cache_hit_percent: z.number().optional(),
    status: z.number(), retries: z.number(), failed: z.boolean(),
});
export type RequestMetrics = z.infer<typeof metrics>;

const event = z.object({
    metrics: metrics.nullable(),
    id: z.string(), occurred_at: z.string(), settled_at: z.string().nullable(),
    channel: z.string(), model: z.string(), token_id: z.string(), name: z.string().nullable(),
    cost: z.number(), estimated: z.number(), usage: z.record(z.string(), z.number()).nullable(),
});
export const logs = z.object({
    count: z.number(), cost: z.number(), pageSize: z.number(), items: z.array(event),
});

export type UsageReport = z.infer<typeof report>;
export type UsageLogs = z.infer<typeof logs>;

const trendValues = z.object({
    count: z.number(), cost: z.number(), tokens: z.number(),
    duration_ms: z.number().nullable(), first_token_ms: z.number().nullable(),
    tokens_per_second: z.number().nullable(), cache_hit_percent: z.number().nullable(),
    routing_ms: z.number().nullable(), headers_ms: z.number().nullable(),
});
export const trends = z.object({
    summary: trendValues,
    series: z.array(trendValues.extend({ label: z.string() })),
});
export const options = z.object({
    tokens: z.array(z.object({ id: z.string(), name: z.string().nullable() })),
    channels: z.array(z.string()),
    models: z.array(z.string()),
});
export type UsageTrends = z.infer<typeof trends>;
export type UsageOptions = z.infer<typeof options>;
