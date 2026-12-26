import type { ModelPricing } from "./schemas";

export type Usage = {
    prompt_tokens?: number,
    completion_tokens?: number,
    total_tokens?: number,
    cached_tokens?: number,
    cache_write_tokens?: number,
    cache_write_1h_tokens?: number,
    cache_write_12h_tokens?: number,
    image_input_tokens?: number,
    image_cached_tokens?: number,
    image_output_tokens?: number,
}

export const calculateCost = (pricing: ModelPricing, usage: Usage): number => {
    for (const value of Object.values(usage)) {
        if (value != null && (!Number.isFinite(value) || value < 0)) throw new Error("Invalid usage");
    }
    const imageInput = usage.image_input_tokens ?? 0;
    const imageOutput = usage.image_output_tokens ?? 0;
    const imageCached = usage.image_cached_tokens ?? 0;
    const cacheWrite = usage.cache_write_tokens ?? 0;
    const cacheWrite1h = usage.cache_write_1h_tokens ?? 0;
    const cacheWrite12h = usage.cache_write_12h_tokens ?? 0;
    if (cacheWrite1h + cacheWrite12h > cacheWrite) throw new Error("Invalid cache write usage");
    const inputTokens = (usage.prompt_tokens ?? 0) + (usage.cached_tokens ?? 0) + cacheWrite + imageInput + imageCached;
    const long = pricing.long_context_threshold !== undefined && inputTokens > pricing.long_context_threshold;
    const cached = pricing.cache ?? pricing.input;
    const write = pricing.cache_write ?? pricing.input;
    const inputCost = (
        (usage.prompt_tokens ?? 0) * pricing.input
        + (usage.cached_tokens ?? 0) * cached
        + imageInput * (pricing.image_input ?? pricing.input)
        + imageCached * (pricing.image_cache ?? cached)
        + (cacheWrite - cacheWrite1h - cacheWrite12h) * write
        + cacheWrite1h * (pricing.cache_write_1h ?? write)
        + cacheWrite12h * (pricing.cache_write_12h ?? write)
    );
    const outputCost = (usage.completion_tokens ?? 0) * pricing.output + imageOutput * (pricing.image_output ?? pricing.output);
    const cost = inputCost * (long ? pricing.long_input_multiplier ?? 1 : 1)
        + outputCost * (long ? pricing.long_output_multiplier ?? 1 : 1)
        + (pricing.request ?? 0);
    if (!Number.isFinite(cost) || cost < 0 || cost > Number.MAX_SAFE_INTEGER) {
        throw new Error("Invalid usage cost");
    }
    return cost;
};
