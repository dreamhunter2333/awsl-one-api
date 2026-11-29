import { readObservedJson } from "./json-observer"
import { OpenAIResponsesResponse, extractUsageFromResponse, estimateUsageFromBodies } from "./usage-utils"
import { readSse } from "./sse"
import { drainResponse } from "./transport"

export const handleStreamResponse = async (
    stream: ReadableStream<Uint8Array> | undefined,
    requestBody: unknown,
    tracker: UsageTracker,
    remember?: (id: string) => Promise<void>,
    chunkObserved?: () => void,
): Promise<void> => {
    let usage: Usage | null = null
    let completed = false
    let canEstimate = false
    let output = ""
    try {
        await readSse(stream, async event => {
            if (event.type === "error" || event.type === "response.failed" || event.type === "response.cancelled") tracker.fail()
            if (remember && event.response?.store !== false && typeof event.response?.id === "string" &&
                ["response.created", "response.completed", "response.incomplete"].includes(event.type)) {
                await remember(event.response.id)
            }
            if (event.type === "response.output_text.delta" && typeof event.delta === "string") {
                output += event.delta.slice(0, Math.max(0, 200_000 - output.length))
            }
            if (event.type === "response.completed" || event.type === "response.incomplete") {
                completed = true
                canEstimate = event.type === "response.completed"
                usage = extractUsageFromResponse(event.response)
            }
        }, undefined, chunkObserved)
    } finally {
        if (!completed) tracker.fail()
        const result = usage ?? (canEstimate ? estimateUsageFromBodies(requestBody, undefined, output) : null)
        if (result) await tracker.save(result, usage == null)
        else tracker.fail()
    }
}

export const checkoutResponsesUsageData = async (
    tracker: UsageTracker,
    response: Response,
    requestBody: unknown,
    remember?: (id: string) => Promise<void>,
): Promise<void> => {
    if (!response.headers.get("content-type")?.includes("application/json")) return drainResponse(response)
    const body = await readObservedJson<OpenAIResponsesResponse & { id?: string; error?: unknown; status?: string; store?: boolean }>(response)
    if (body.error || body.status === "failed") { tracker.fail(); return }
    const actual = extractUsageFromResponse(body)
    const usage = actual ?? (body.status === "completed" ? estimateUsageFromBodies(requestBody, body) : null)
    if (usage) await tracker.save(usage, actual == null)
    else tracker.fail()
    if (remember && body.store !== false && typeof body.id === "string" && (body.status === "completed" || body.status === "incomplete" || !body.status)) {
        await remember(body.id)
    }
}
