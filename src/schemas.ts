import { z } from "zod";

const modelPricingSchema = z.object({
    input: z.number().finite().nonnegative(),
    output: z.number().finite().nonnegative(),
    cache: z.number().finite().nonnegative().optional(),
    cache_write: z.number().finite().nonnegative().optional(),
    cache_write_1h: z.number().finite().nonnegative().optional(),
    cache_write_12h: z.number().finite().nonnegative().optional(),
    long_context_threshold: z.number().int().positive().optional()
        .describe("Apply long rates to the whole request above this many input tokens, including cache reads and writes."),
    long_input_multiplier: z.number().finite().nonnegative().optional().describe("Multiplier for input, cache reads and writes."),
    long_output_multiplier: z.number().finite().nonnegative().optional().describe("Multiplier for output."),
    image_input: z.number().finite().nonnegative().optional(),
    image_cache: z.number().finite().nonnegative().optional(),
    image_output: z.number().finite().nonnegative().optional(),
    request: z.number().finite().nonnegative().optional(),
});

export const pricingSchema = z.record(z.string(), modelPricingSchema)
    .describe("Model prices in USD per million tokens. request is a fixed charge in quota units (1,000,000 = USD 1).");

const nonBlank = z.string().trim().min(1).meta({ pattern: "\\S" });

export const channelConfigSchema = z.object({
    name: nonBlank,
    type: z.enum([
        "openai", "azure-openai", "claude",
        "openai-responses", "azure-openai-responses",
        "openai-audio", "azure-openai-audio",
        "openai-image", "azure-openai-image",
    ]),
    endpoint: z.string().url().regex(/^https?:\/\//, "Endpoint must use HTTP or HTTPS").meta({ format: "uri" })
        .describe("Base URL. Azure Responses accepts the resource host or a path ending in /openai/responses or /openai/v1/responses and uses v1. End with # to keep an exact path."),
    api_key: nonBlank,
    api_version: z.string().optional(),
    priority: z.number().int().min(-1000).max(1000).optional(),
    weight: z.number().int().min(1).max(1000).optional(),
    supported_models: z.array(nonBlank).optional().default([]),
    embedding_models: z.array(nonBlank).optional().describe(
        "OpenAI and Azure OpenAI only. When set, matching public models are embeddings-only and the rest are chat-only. Does not grant access to additional models. Omit to allow both endpoints."
    ),
    deployment_mapper: z.record(z.string(), nonBlank).optional().default({}),
    model_pricing: pricingSchema.optional(),
}).refine(config => config.supported_models.length > 0 || Object.keys(config.deployment_mapper).length > 0,
    "At least one supported model or deployment mapping is required").meta({
    description: "Configure at least one supported model or deployment mapping.",
    anyOf: [
        { required: ["supported_models"], properties: { supported_models: { minItems: 1 } } },
        { required: ["deployment_mapper"], properties: { deployment_mapper: { minProperties: 1 } } },
    ],
});

const resetDay = z.union([z.number().int().min(1).max(28), z.literal(31)])
    .describe("UTC reset day, 1–28 or 31 for the last day of the month. Defaults to 1.");
export const monthlyResetDay = z.union([resetDay, z.literal(29), z.literal(30)])
    .describe("UTC reset day, 1–28 or 31 for month end. Legacy 29 and 30 can only be retained unchanged.");
export const quotaMode = z.enum(["fixed", "monthly"]);

const tokenConfig = z.object({
    name: nonBlank,
    channel_keys: z.array(z.string().min(1)).transform(keys => [...new Set(keys)]).describe("Empty grants access to all channels."),
    quota_mode: quotaMode.optional(),
    monthly_reset_day: monthlyResetDay.optional(),
    total_quota: z.number().finite().nonnegative(),
    daily_quota: z.number().finite().nonnegative().optional(),
    monthly_quota: z.number().finite().nonnegative().optional(),
}).refine(token => token.quota_mode !== "monthly" || (token.total_quota === 0 && (token.monthly_quota ?? 0) > 0),
    "Monthly subscriptions require a positive monthly_quota and total_quota set to zero")
    .refine(token => token.monthly_reset_day === undefined || token.quota_mode === "monthly",
        "monthly_reset_day is only available for monthly subscriptions");

const planRules = {
    description: "Monthly plans require total_quota = 0 and monthly_quota > 0. Only monthly plans accept monthly_reset_day.",
    oneOf: [
        { properties: { quota_mode: { const: "fixed" } }, not: { required: ["monthly_reset_day"] } },
        {
            required: ["quota_mode", "monthly_quota"],
            properties: { quota_mode: { const: "monthly" }, total_quota: { const: 0 }, monthly_quota: { exclusiveMinimum: 0 } },
        },
    ],
};
export const tokenDataSchema = tokenConfig.meta(planRules);
export const newTokenDataSchema = tokenConfig.safeExtend({ monthly_reset_day: resetDay.optional() }).meta(planRules);

const proxyRequestSchema = z.object({
    model: nonBlank.describe("Public model name. The gateway trims whitespace and applies the channel deployment mapping."),
    stream: z.boolean().optional().describe("Forwarded to the provider. The upstream Content-Type determines the response format."),
}).passthrough();

const chatRequest = proxyRequestSchema.extend({
    stream_options: z.object({ include_usage: z.boolean().optional() }).passthrough().nullish()
        .describe("For streaming chat the gateway sets include_usage to true and preserves other options."),
});

const responseRequest = proxyRequestSchema.extend({
    previous_response_id: z.string().min(1).max(256).nullish()
        .describe("Requires a response recorded within 30 days for this token and an eligible original channel."),
    background: z.union([z.literal(false), z.null()]).optional().describe("Background execution is unsupported."),
    conversation: z.null().optional().describe("Use previous_response_id instead of a conversation ID."),
    store: z.boolean().nullish().describe("False disables gateway routing records for this response."),
});

export function proxyRequestFor(path: string) {
    if (path === "/v1/chat/completions") return chatRequest;
    if (path === "/v1/responses") return responseRequest;
    return proxyRequestSchema;
}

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
