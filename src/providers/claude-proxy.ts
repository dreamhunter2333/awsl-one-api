import { readObservedJson } from "./shared/json-observer"
import { Context } from "hono"
import { buildUpstreamRequest, fetchUpstream, isEventStream, forwardWithUsage } from "./shared/transport"
import { readSse } from "./shared/sse"

type ClaudeUsage = {
    input_tokens?: number;
    output_tokens?: number;
    cache_creation_input_tokens?: number;
    cache_read_input_tokens?: number;
    cache_creation?: { ephemeral_5m_input_tokens?: number; ephemeral_1h_input_tokens?: number };
};

const normalizeClaudeUsage = (raw: ClaudeUsage | undefined): Usage | null => {
    if (!raw) return null;
    const fiveMinutes = raw.cache_creation?.ephemeral_5m_input_tokens;
    const oneHour = raw.cache_creation?.ephemeral_1h_input_tokens;
    const counts = [raw.input_tokens, raw.output_tokens, raw.cache_creation_input_tokens, raw.cache_read_input_tokens, fiveMinutes, oneHour];
    if (counts.every(value => value == null) || counts.some(value => value != null && (!Number.isSafeInteger(value) || value < 0))) return null;
    return {
        prompt_tokens: raw.input_tokens ?? 0,
        completion_tokens: raw.output_tokens ?? 0,
        cached_tokens: raw.cache_read_input_tokens ?? 0,
        cache_write_tokens: raw.cache_creation_input_tokens ?? ((fiveMinutes ?? 0) + (oneHour ?? 0)),
        cache_write_1h_tokens: oneHour ?? 0,
    };
};

export default {
    async fetch(
        c: Context<HonoCustomType>,
        config: ChannelConfig,
        requestBody: Record<string, any>,
        usage: UsageTracker,
    ): Promise<Response> {
        const response = await fetchUpstream(buildUpstreamRequest(c.req.raw, requestBody, config), c.req.raw.signal)
        return forwardWithUsage(c, response, usage, async observed => {
            if (isEventStream(observed)) {
                let accumulated: ClaudeUsage | undefined
                let completed = false
                try {
                    await readSse(observed.body ?? undefined, async event => {
                        if (event.type === "error") usage.fail()
                        if (event.type === "message_stop") completed = true
                        if (event.type === "message_start" && event.message?.usage) accumulated = { ...event.message.usage }
                        if (event.type === "message_delta" && event.usage) accumulated = { ...accumulated, ...event.usage }
                    })
                } finally {
                    if (!completed) usage.fail()
                    const normalized = normalizeClaudeUsage(accumulated)
                    if (normalized) await usage.save(normalized)
                }
                return
            }
            const body = await readObservedJson<{ usage?: ClaudeUsage; error?: unknown }>(observed, ["usage", "error"])
            if (body.error) { usage.fail(); return }
            const normalized = normalizeClaudeUsage(body.usage)
            if (normalized) await usage.save(normalized)
        })
    },
}
