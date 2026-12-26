import { readObservedJson } from "./json-observer"
import { normalizeUsage, OpenAIResponsesUsage } from "./usage-utils"
import { readSse } from "./sse"
import { mediaType, drainResponse } from "./transport"

export const checkoutUsageData = async (
    tracker: UsageTracker,
    response: Response,
): Promise<void> => {
    if (mediaType(response) !== "application/json") return drainResponse(response)
    const res = await readObservedJson<{ usage?: OpenAIResponsesUsage; error?: unknown }>(response, ["error", "usage"])
    if (res.error) { tracker.fail(); return }
    const usage = normalizeUsage(res.usage)
    if (usage) await tracker.save(usage)
}

export const handleStreamResponse = async (
    stream: ReadableStream<Uint8Array> | undefined,
    tracker: UsageTracker
): Promise<void> => {
    let usage: Usage | null = null
    let completed = false
    try {
        completed = await readSse(stream, event => {
            if (event.type === "error" || event.error) tracker.fail()
            const next = normalizeUsage(event.usage)
            if (next) usage = next
        })
    } finally {
        if (!completed) tracker.fail()
        if (usage) await tracker.save(usage)
    }
}
