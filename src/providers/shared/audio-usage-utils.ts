import { observeOpenAI } from "./openai-stream-utils"
import { mediaType, BodyObserver, isEventStream } from "./transport"
import { observeSse } from "./sse"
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

export const observeAudio = (response: Response, tracker: UsageTracker, requestBody: unknown): BodyObserver => {
    if (isEventStream(response)) {
        let completed = false
        let failed = false
        let usage: Usage | null = null
        return observeSse(event => {
            if (event.type === "error" || event.error) { failed = true; tracker.fail() }
            usage = normalizeUsage(event.usage) ?? usage
            if (event.type === "speech.audio.done") completed = true
        }, (_, complete) => {
            if (!completed) tracker.fail()
            if (usage) return tracker.save(usage)
            if (!complete || !completed || failed) return
            const estimated = estimateAudioSpeechUsage(requestBody)
            if (estimated) return tracker.save(estimated, true)
        })
    }
    const type = mediaType(response)
    if (type === "application/json") return observeOpenAI(response, tracker)
    return {
        finish(complete) {
            if (!complete || !(type.startsWith("audio/") || type === "application/octet-stream")) return
            const estimated = estimateAudioSpeechUsage(requestBody)
            if (estimated) return tracker.save(estimated, true)
        },
    }
}
