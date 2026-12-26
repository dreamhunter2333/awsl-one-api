type InputTokensDetails = {
    cached_tokens?: number;
    cache_write_tokens?: number;
    cache_write_tokens_details?: { ttl_30m_tokens?: number; ttl_12h_tokens?: number };
}

export type OpenAIResponsesUsage = {
    input_tokens?: number;
    output_tokens?: number;
    total_tokens?: number;
    prompt_tokens?: number;
    completion_tokens?: number;
    input_tokens_details?: InputTokensDetails;
    prompt_tokens_details?: InputTokensDetails;
}

export type OpenAIResponsesResponse = {
    usage?: OpenAIResponsesUsage;
    input_tokens?: number;
    output_tokens?: number;
    total_tokens?: number;
    prompt_tokens?: number;
    completion_tokens?: number;
    input_tokens_details?: InputTokensDetails;
    prompt_tokens_details?: InputTokensDetails;
}

export const normalizeUsage = (raw?: OpenAIResponsesUsage, requested12h = false): Usage | null => {
    if (!raw || typeof raw !== "object") return null
    const counts = [raw.prompt_tokens, raw.input_tokens, raw.completion_tokens, raw.output_tokens, raw.total_tokens]
    if (counts.every(value => value == null)) return null
    if (counts.some(value => value != null && (!Number.isSafeInteger(value) || value < 0))) return null

    const cachedTokens = raw.input_tokens_details?.cached_tokens ?? raw.prompt_tokens_details?.cached_tokens ?? 0
    const breakdown = raw.input_tokens_details?.cache_write_tokens_details ?? raw.prompt_tokens_details?.cache_write_tokens_details
    const short = breakdown?.ttl_30m_tokens
    const extended = breakdown?.ttl_12h_tokens
    const writes = raw.input_tokens_details?.cache_write_tokens ?? raw.prompt_tokens_details?.cache_write_tokens ??
        ((short ?? 0) + (extended ?? 0))
    const rawInputTokens = raw.prompt_tokens ?? raw.input_tokens ?? 0
    if ([cachedTokens, writes, short, extended].some(value => value != null && (!Number.isSafeInteger(value) || value < 0))) return null
    if (cachedTokens + writes > rawInputTokens || (short ?? 0) + (extended ?? 0) > writes) return null
    if (short != null && extended != null && short + extended !== writes) return null
    const writes12h = extended ?? (short != null ? writes - short : requested12h ? writes : 0)

    const completionTokens = raw.completion_tokens ?? raw.output_tokens
    const totalTokens = raw.total_tokens ?? (rawInputTokens + (completionTokens ?? 0))

    return {
        prompt_tokens: rawInputTokens - cachedTokens - writes,
        completion_tokens: completionTokens,
        total_tokens: totalTokens,
        cached_tokens: cachedTokens > 0 ? cachedTokens : undefined,
        cache_write_tokens: writes > 0 ? writes : undefined,
        cache_write_12h_tokens: writes12h > 0 ? writes12h : undefined,
    }
}

export const extractUsageFromResponse = (res: OpenAIResponsesResponse | undefined, request: unknown): Usage | null => {
    if (!res) return null

    const usageData: OpenAIResponsesUsage = {
        input_tokens: res.usage?.input_tokens ?? res.input_tokens,
        output_tokens: res.usage?.output_tokens ?? res.output_tokens,
        total_tokens: res.usage?.total_tokens ?? res.total_tokens,
        prompt_tokens: res.usage?.prompt_tokens ?? res.prompt_tokens,
        completion_tokens: res.usage?.completion_tokens ?? res.completion_tokens,
        input_tokens_details: res.usage?.input_tokens_details ?? res.input_tokens_details,
        prompt_tokens_details: res.usage?.prompt_tokens_details ?? res.prompt_tokens_details,
    }

    const options = (request as { prompt_cache_options?: { ttl?: unknown } })?.prompt_cache_options
    return normalizeUsage(usageData, options?.ttl === "12h")
}

const estimateTokensFromText = (text: string): number => {
    if (!text) return 0
    const bytes = new TextEncoder().encode(text).length
    return Math.ceil(bytes / 4)
}

export const estimateUsageFromBodies = (
    requestBody: any,
    responseBody?: any,
    streamedOutputText?: string
): Usage | null => {
    const promptText = requestBody ? JSON.stringify(requestBody) : ""
    const completionText = streamedOutputText
        ? streamedOutputText
        : (responseBody ? JSON.stringify(responseBody) : "")
    const promptTokens = estimateTokensFromText(promptText)
    const completionTokens = estimateTokensFromText(completionText)
    if (!promptTokens && !completionTokens) return null
    return {
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        total_tokens: promptTokens + completionTokens,
    }
}
