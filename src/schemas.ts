import { z } from "zod";

const modelPricingSchema = z.object({
    input: z.number().finite().nonnegative(),
    output: z.number().finite().nonnegative(),
    cache: z.number().finite().nonnegative().optional(),
    cache_write: z.number().finite().nonnegative().optional(),
    cache_write_1h: z.number().finite().nonnegative().optional(),
    image_input: z.number().finite().nonnegative().optional(),
    image_cache: z.number().finite().nonnegative().optional(),
    image_output: z.number().finite().nonnegative().optional(),
    request: z.number().finite().nonnegative().optional(),
});

export const pricingSchema = z.record(z.string(), modelPricingSchema);

export const channelConfigSchema = z.object({
    name: z.string().trim().min(1),
    type: z.enum([
        "openai", "azure-openai", "claude",
        "openai-responses", "azure-openai-responses",
        "openai-audio", "azure-openai-audio",
        "openai-image", "azure-openai-image",
    ]),
    endpoint: z.string().url().refine(value => /^https?:\/\//.test(value), "Endpoint must use HTTP or HTTPS"),
    api_key: z.string().trim().min(1),
    api_version: z.string().optional(),
    priority: z.number().int().min(-1000).max(1000).optional(),
    weight: z.number().int().min(1).max(1000).optional(),
    supported_models: z.array(z.string().trim().min(1)).optional().default([]),
    deployment_mapper: z.record(z.string(), z.string().trim().min(1)).optional().default({}),
    model_pricing: pricingSchema.optional(),
}).refine(config => config.supported_models.length > 0 || Object.keys(config.deployment_mapper).length > 0,
    "At least one supported model or deployment mapping is required");

export const monthlyResetDay = z.number().int().min(1).max(31);
export const quotaMode = z.enum(["fixed", "monthly"]);

export const tokenDataSchema = z.object({
    name: z.string().trim().min(1),
    channel_keys: z.array(z.string().min(1)).transform(keys => [...new Set(keys)]),
    quota_mode: quotaMode.optional(),
    monthly_reset_day: monthlyResetDay.optional(),
    total_quota: z.number().finite().nonnegative(),
    daily_quota: z.number().finite().nonnegative().optional(),
    monthly_quota: z.number().finite().nonnegative().optional(),
}).refine(token => token.quota_mode !== "monthly" || (token.total_quota === 0 && (token.monthly_quota ?? 0) > 0),
    "Monthly subscriptions require a positive monthly_quota and total_quota set to zero")
    .refine(token => token.monthly_reset_day === undefined || token.quota_mode === "monthly",
        "monthly_reset_day is only available for monthly subscriptions");

export const proxyRequestSchema = z.object({
    model: z.string().trim().min(1),
    stream: z.boolean().optional(),
}).passthrough();

export type ChannelConfig = z.infer<typeof channelConfigSchema>;
export type TokenConfig = z.infer<typeof tokenDataSchema>;
export type ModelPricing = z.infer<typeof modelPricingSchema>;
export type ProxyRequest = z.infer<typeof proxyRequestSchema>;

export const dashboardSchema = z.object({
    channelCount: z.number(),
    tokenCount: z.number(),
    usage: z.number(),
    channels: z.array(z.object({
        key: z.string(), name: z.string().nullable(), endpoint: z.string().nullable(), type: z.string().nullable(),
    })),
    tokens: z.array(z.object({
        id: z.string(), name: z.string().nullable(), quota_mode: quotaMode, monthly_quota: z.number(), monthly_usage: z.number(),
        monthly_reset_day: monthlyResetDay, total_quota: z.number(), usage: z.number(),
    })),
});

export type DashboardData = z.infer<typeof dashboardSchema>;
