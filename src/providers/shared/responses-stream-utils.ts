import { readObservedJson } from "./json-observer"
import { OpenAIResponsesResponse, extractUsageFromResponse, estimateUsageFromBodies } from "./usage-utils"
import { readSse } from "./sse"
import type { Context } from "hono"
import { mediaType, drainResponse, isEventStream, forwardWithUsage } from "./transport"

const responseFields = [
    "id", "status", "store", "error", "usage", "input_tokens", "output_tokens", "total_tokens",
    "prompt_tokens", "completion_tokens", "input_tokens_details", "prompt_tokens_details",
]

const hasReportedUsage = (response: OpenAIResponsesResponse) =>
    response.usage != null || response.input_tokens != null || response.output_tokens != null ||
    response.prompt_tokens != null || response.completion_tokens != null || response.total_tokens != null

const handleStreamResponse = async (
    stream: ReadableStream<Uint8Array> | undefined,
    requestBody: unknown,
    tracker: UsageTracker,
    remember?: (id: string) => Promise<void>,
    chunkObserved?: () => void,
): Promise<void> => {
    let usage: Usage | null = null
    let completed = false
    let failed = false
    let canEstimate = false
    let output = ""
    try {
        await readSse(stream, event => {
            if (event.type === "error" || event.type === "response.failed" || event.type === "response.cancelled" || event.error || event.response?.error) {
                failed = true
                tracker.fail()
            }
            if (event.type === "response.output_text.delta" && typeof event.delta === "string") {
                output += event.delta.slice(0, Math.max(0, 200_000 - output.length))
            }
            if (event.type === "response.completed" || event.type === "response.incomplete") {
                completed = true
                canEstimate = event.type === "response.completed" && event.response != null &&
                    (event.response.status ?? "completed") === "completed" && !hasReportedUsage(event.response)
                usage = extractUsageFromResponse(event.response, requestBody)
            }
            if (remember && event.response?.store !== false && typeof event.response?.id === "string" &&
                ["response.created", "response.completed", "response.incomplete"].includes(event.type)) {
                return remember(event.response.id)
            }
        }, ["type", "delta", "error", { name: "response", fields: responseFields }], chunkObserved)
    } finally {
        if (!completed) tracker.fail()
        const result = usage ?? (!failed && canEstimate ? estimateUsageFromBodies(requestBody, undefined, output) : null)
        if (result) await tracker.save(result, usage == null)
        else tracker.fail()
    }
}

const checkoutResponsesUsageData = async (
    tracker: UsageTracker,
    response: Response,
    requestBody: unknown,
    remember?: (id: string) => Promise<void>,
): Promise<void> => {
    if (mediaType(response) !== "application/json") return drainResponse(response)
    const body = await readObservedJson<OpenAIResponsesResponse & { id?: string; error?: unknown; status?: string; store?: boolean }>(
        response, responseFields, true)
    if (body.error || body.status === "failed") { tracker.fail(); return }
    const actual = extractUsageFromResponse(body, requestBody)
    const usage = actual ?? (body.status === "completed" && !hasReportedUsage(body) ? estimateUsageFromBodies(requestBody, body) : null)
    if (usage) await tracker.save(usage, actual == null)
    else tracker.fail()
    if (remember && body.store !== false && typeof body.id === "string" && (body.status === "completed" || body.status === "incomplete" || !body.status)) {
        await remember(body.id)
    }
}

export const forwardResponses = (
    c: Context<HonoCustomType>, response: Response, usage: UsageTracker,
    requestBody: unknown, onResponseId?: (id: string) => Promise<void>,
): Response => {
    let recordedId: string | undefined;
    const remember = onResponseId && (async (id: string) => {
        if (id === recordedId) return;
        try {
            await onResponseId(id).catch(() => onResponseId(id));
            recordedId = id;
        } catch (error) {
            console.error("Unable to retain Responses channel affinity", error);
        }
    });

    const streaming = isEventStream(response);
    return forwardWithUsage(c, response, usage, (observed, chunkObserved) => streaming
        ? handleStreamResponse(observed.body ?? undefined, requestBody, usage, remember, chunkObserved)
        : checkoutResponsesUsageData(usage, observed, requestBody, remember),
    remember ? (streaming ? "chunk" : "eof") : undefined);
}
