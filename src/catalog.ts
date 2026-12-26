import { z } from "zod";
import { channelConfigSchema, monthlyResetDay, quotaMode } from "./schemas";

const search = z.object({
    page: z.number().int().min(1).max(1_000_000).default(1),
    size: z.number().int().min(1).max(100).default(20),
    term: z.string().trim().max(512).default(""),
});
export const channelSearch = search.extend({ type: channelConfigSchema.shape.type.optional() });
export const tokenSearch = search.extend({ scope: z.enum(["all", "restricted"]).optional() });
const summary = z.object({ id: z.string(), name: z.string().nullable(), displayKey: z.string() });
export const channel = summary.extend({
    type: z.string().nullable(), endpoint: z.string().nullable(), models: z.number(), modelPreview: z.array(z.string()),
    embeddingPreview: z.array(z.string()).optional(),
    week: z.array(z.number()), records: z.number(),
    priority: z.number(), weight: z.number(),
});
export const token = summary.extend({
    usage: z.number(), daily_usage: z.number(), monthly_usage: z.number(), channels: z.number(),
    monthly_reset_day: monthlyResetDay, quota_mode: quotaMode, total_quota: z.number(), daily_quota: z.number(), monthly_quota: z.number(),
});
export type ChannelSummary = z.infer<typeof channel>;
export type TokenSummary = z.infer<typeof token>;
export type ChannelSearch = z.input<typeof channelSearch>;
export type TokenSearch = z.input<typeof tokenSearch>;
