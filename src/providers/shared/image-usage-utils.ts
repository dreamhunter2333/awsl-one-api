import { readObservedJson } from "./json-observer"
import { mediaType, drainResponse, isEventStream } from "./transport"
import { readSse } from "./sse"
import { normalizeUsage } from "./usage-utils"

type ImageTokensDetails = {
    cached_tokens?: number;
    cached_tokens_details?: { cached_image_tokens?: number; cached_text_tokens?: number };
    text_tokens?: number;
    image_tokens?: number;
}

type ImageUsage = {
    input_tokens?: number;
    output_tokens?: number;
    total_tokens?: number;
    prompt_tokens?: number;
    completion_tokens?: number;
    input_tokens_details?: ImageTokensDetails;
    prompt_tokens_details?: ImageTokensDetails;
    output_tokens_details?: ImageTokensDetails;
}

type ImageResponse = {
    error?: unknown;
    usage?: ImageUsage;
}

const normalizeImageUsage = (raw?: ImageUsage): Usage | null => {
    if (!raw) {
        return null
    }

    const inputDetails = raw.input_tokens_details ?? raw.prompt_tokens_details
    const counts = [raw.input_tokens, raw.output_tokens, raw.prompt_tokens, raw.completion_tokens,
        raw.total_tokens, inputDetails?.text_tokens, inputDetails?.image_tokens, inputDetails?.cached_tokens,
        raw.output_tokens_details?.text_tokens, raw.output_tokens_details?.image_tokens,
        inputDetails?.cached_tokens_details?.cached_image_tokens, inputDetails?.cached_tokens_details?.cached_text_tokens]
    if (counts.some(value => value != null && (!Number.isSafeInteger(value) || value < 0))) return null
    const inputDetailsTokens = (inputDetails?.text_tokens ?? 0) + (inputDetails?.image_tokens ?? 0)
    const outputDetailsTokens = (
        (raw.output_tokens_details?.text_tokens ?? 0) +
        (raw.output_tokens_details?.image_tokens ?? 0)
    )
    const rawInputTokens = raw.prompt_tokens ?? raw.input_tokens ?? (
        inputDetailsTokens > 0 ? inputDetailsTokens : undefined
    )
    const outputTokens = raw.completion_tokens ?? raw.output_tokens ?? (
        outputDetailsTokens > 0 ? outputDetailsTokens : undefined
    )
    const cacheDetails = inputDetails?.cached_tokens_details
    const cached = inputDetails?.cached_tokens ?? ((cacheDetails?.cached_image_tokens ?? 0) + (cacheDetails?.cached_text_tokens ?? 0))
    const normalized = normalizeUsage({ input_tokens: rawInputTokens, output_tokens: outputTokens,
        total_tokens: raw.total_tokens, input_tokens_details: { cached_tokens: cached } })
    if (!normalized) return null

    const imageInput = inputDetails?.image_tokens ?? 0
    const cachedText = cacheDetails?.cached_text_tokens
    const knownImageCache = cacheDetails?.cached_image_tokens ?? (cachedText == null ? undefined : cached - cachedText)
    if (inputDetailsTokens > (rawInputTokens ?? 0) || outputDetailsTokens > (outputTokens ?? 0)) return null
    if (cachedText != null && knownImageCache !== undefined && cachedText + knownImageCache !== cached) return null
    // Without a breakdown, use image rates only for tokens that must belong to that modality.
    const imageCached = knownImageCache ?? Math.max(0, cached - ((rawInputTokens ?? 0) - imageInput))
    const imageUncached = imageInput - (knownImageCache ?? Math.min(cached, imageInput))
    const imageOutput = raw.output_tokens_details?.image_tokens ?? ((outputTokens ?? 0) - (raw.output_tokens_details?.text_tokens ?? 0))
    if (imageCached < 0 || imageCached > cached ||
        imageUncached < 0 || imageUncached > (normalized.prompt_tokens ?? 0) || imageOutput > (outputTokens ?? 0)) return null
    return {
        ...normalized,
        prompt_tokens: (normalized.prompt_tokens ?? 0) - imageUncached,
        cached_tokens: cached - imageCached,
        completion_tokens: (normalized.completion_tokens ?? 0) - imageOutput,
        image_input_tokens: imageUncached,
        image_cached_tokens: imageCached,
        image_output_tokens: imageOutput,
    }
}

export const checkoutImageUsage = async (
    tracker: UsageTracker,
    response: Response,
): Promise<void> => {
    try {
        if (isEventStream(response)) {
            let completed = false
            let usage: Usage | null = null
            try {
                await readSse(response.body ?? undefined, event => {
                    if (event.type === "error" || event.error) tracker.fail()
                    if (event.type === "image_generation.completed") completed = true
                    const next = normalizeImageUsage(event.usage)
                    if (next) usage = next
                }, ["type", "error", "usage"])
            } finally {
                if (!completed) tracker.fail()
                if (usage) await tracker.save(usage)
            }
            return
        }
        const contentType = mediaType(response)
        if (contentType !== "application/json") {
            return drainResponse(response)
        }

        const resJson = await readObservedJson<ImageResponse>(response, ["error", "usage"])
        if (resJson.error) { tracker.fail(); return }
        const usage = normalizeImageUsage(resJson.usage)
        if (!usage) {
            return
        }

        await tracker.save(usage)
    } catch (error) {
        tracker.fail()
        console.error("Error logging image usage data:", error)
    }
}
