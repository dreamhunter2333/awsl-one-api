import { z } from "zod";

export const modelPricingSchema = z.object({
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

export const tokenDataSchema = z.object({
    name: z.string().trim().min(1),
    channel_keys: z.array(z.string().min(1)).transform(keys => [...new Set(keys)]),
    total_quota: z.number().finite().nonnegative(),
    daily_quota: z.number().finite().nonnegative().optional(),
    monthly_quota: z.number().finite().nonnegative().optional(),
});

export const proxyRequestSchema = z.object({
    model: z.string().trim().min(1),
    stream: z.boolean().optional(),
}).passthrough();
