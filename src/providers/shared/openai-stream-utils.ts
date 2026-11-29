import { readObservedJson } from "./json-observer"
import { normalizeUsage, OpenAIResponsesUsage } from "./usage-utils"
import { readSse } from "./sse"
import { drainResponse } from "./transport"

export const checkoutUsageData = async (
    tracker: UsageTracker,
    response: Response,
): Promise<void> => {
    if (!response.headers.get("content-type")?.includes("application/json")) return drainResponse(response)
    const res = await readObservedJson<{ usage?: OpenAIResponsesUsage; error?: unknown }>(response)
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
        completed = await readSse(stream, async event => {
            if (event.type === "error" || event.error) tracker.fail()
            const next = normalizeUsage(event.usage)
            if (next) usage = next
        })
    } finally {
        if (!completed) tracker.fail()
        if (usage) await tracker.save(usage)
    }
}
