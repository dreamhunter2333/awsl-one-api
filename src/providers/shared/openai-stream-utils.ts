import { observeJson } from "./json-observer"
import { normalizeUsage, OpenAIResponsesUsage } from "./usage-utils"
import { observeSse } from "./sse"
import { BodyObserver, mediaType, isEventStream } from "./transport"

export const observeOpenAI = (response: Response, tracker: UsageTracker): BodyObserver => {
    if (isEventStream(response)) {
        let usage: Usage | null = null
        return observeSse(event => {
            if (event.type === "error" || event.error) tracker.fail()
            if (Array.isArray(event.choices)) {
                for (const choice of event.choices) {
                    const delta = choice?.delta
                    const tools = delta?.tool_calls
                    if (delta?.content || (Array.isArray(tools) && tools.some(tool => tool?.function?.arguments))) {
                        tracker.output()
                        break
                    }
                }
            }
            usage = normalizeUsage(event.usage) ?? usage
        }, done => {
            if (!done) tracker.fail()
            if (usage) return tracker.save(usage)
        }, ["type", "error", "usage", "choices"])
    }
    if (mediaType(response) !== "application/json") return { finish() {} }
    return observeJson<{ usage?: OpenAIResponsesUsage; error?: unknown }>(["error", "usage"], res => {
        if (res.error) return tracker.fail()
        const usage = normalizeUsage(res.usage)
        if (usage) return tracker.save(usage)
    })
}
