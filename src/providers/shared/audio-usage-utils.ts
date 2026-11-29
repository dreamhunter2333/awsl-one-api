import { checkoutUsageData } from "./openai-stream-utils"
import { drainResponse, isEventStream } from "./transport"
import { readSse } from "./sse"
import { normalizeUsage } from "./usage-utils"

const AUDIO_OUTPUT_TOKENS_PER_MINUTE = 1250
const TEXT_TOKENS_PER_CHAR = 0.25
const SPEECH_CHARS_PER_MINUTE = 750

const collectInputText = (input: unknown): string => {
    if (typeof input === "string") {
        return input
    }

    if (Array.isArray(input)) {
        return input
            .map((item) => collectInputText(item))
            .filter((text) => text.length > 0)
            .join(" ")
    }

    if (!input || typeof input !== "object") {
        return ""
    }

    if ("text" in input && typeof input.text === "string") {
        return input.text
    }

    if ("content" in input) {
        return collectInputText(input.content)
    }

    return ""
}

const estimateAudioSpeechUsage = (requestBody: any): Usage | null => {
    const inputText = collectInputText(requestBody?.input).trim()
    if (!inputText) {
        return null
    }

    const characterCount = Array.from(inputText).length
    const promptTokens = Math.max(1, Math.ceil(characterCount * TEXT_TOKENS_PER_CHAR))
    const estimatedMinutes = Math.max(1 / 60, characterCount / SPEECH_CHARS_PER_MINUTE)
    const completionTokens = Math.max(1, Math.ceil(estimatedMinutes * AUDIO_OUTPUT_TOKENS_PER_MINUTE))

    return {
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        total_tokens: promptTokens + completionTokens,
    }
}

export const checkoutAudioSpeechUsage = async (
    tracker: UsageTracker,
    response: Response,
    requestBody: any,
): Promise<void> => {
    try {
        if (isEventStream(response)) {
            let completed = false
            let failed = false
            let usage: Usage | null = null
            let estimated = false
            try {
                await readSse(response.body ?? undefined, async event => {
                    if (event.type === "error" || event.error) { failed = true; tracker.fail() }
                    const actual = normalizeUsage(event.usage)
                    if (actual) usage = actual
                    if (event.type === "speech.audio.done") completed = true
                })
                if (completed && !failed && !usage) {
                    usage = estimateAudioSpeechUsage(requestBody)
                    estimated = usage != null
                }
            } finally {
                if (!completed) tracker.fail()
                if (usage) await tracker.save(usage, estimated)
            }
            return
        }
        const contentType = response.headers.get("content-type") || ""
        if (contentType.includes("application/json")) {
            await checkoutUsageData(tracker, response)
            return
        }

        await drainResponse(response)
        if (!contentType.startsWith("audio/") && !contentType.startsWith("application/octet-stream")) return
        const estimatedUsage = estimateAudioSpeechUsage(requestBody)
        if (!estimatedUsage) {
            return
        }

        await tracker.save(estimatedUsage, true)
    } catch (error) {
        tracker.fail()
        console.error("Error logging audio usage data:", error)
    }
}
