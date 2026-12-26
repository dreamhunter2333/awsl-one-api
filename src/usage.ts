import { z } from "zod";

const rank = z.object({ label: z.string(), cost: z.number(), count: z.number() });
const bucket = rank.extend({ tokens: z.number(), estimated: z.number(), pending: z.number() });
export const report = z.object({
    series: z.array(bucket),
    channels: z.array(rank),
    models: z.array(rank),
});

const event = z.object({
    id: z.string(), occurred_at: z.string(), settled_at: z.string().nullable(),
    channel: z.string(), model: z.string(), token_id: z.string(), name: z.string().nullable(),
    cost: z.number(), estimated: z.number(), usage: z.record(z.string(), z.number()).nullable(),
});
export const logs = z.object({
    count: z.number(), cost: z.number(), pageSize: z.number(), items: z.array(event),
});

export type UsageReport = z.infer<typeof report>;
export type UsageLogs = z.infer<typeof logs>;
