import { observeJson } from "./json-observer"
import { BodyObserver, isEventStream } from "./transport"
import { observeSse } from "./sse"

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
    const writes = raw.cache_creation_input_tokens ?? ((fiveMinutes ?? 0) + (oneHour ?? 0));
    if ((fiveMinutes ?? 0) + (oneHour ?? 0) > writes) return null;
    if (fiveMinutes != null && oneHour != null && fiveMinutes + oneHour !== writes) return null;
    return {
        prompt_tokens: raw.input_tokens ?? 0,
        completion_tokens: raw.output_tokens ?? 0,
        cached_tokens: raw.cache_read_input_tokens ?? 0,
        cache_write_tokens: writes,
        cache_write_1h_tokens: oneHour ?? (fiveMinutes == null ? 0 : writes - fiveMinutes),
    };
};

export const observeClaude = (response: Response, tracker: UsageTracker): BodyObserver => {
    if (isEventStream(response)) {
        let accumulated: ClaudeUsage | undefined
        let completed = false
        return observeSse(event => {
            if (event.type === "error") tracker.fail()
            if (event.type === "message_stop") completed = true
            if (event.type === "content_block_delta" && (event.delta?.text || event.delta?.partial_json)) tracker.output()
            if (event.type === "message_start" && event.message?.usage) accumulated = { ...event.message.usage }
            if (event.type === "message_delta" && event.usage) accumulated = { ...accumulated, ...event.usage }
        }, () => {
            if (!completed) tracker.fail()
            const normalized = normalizeClaudeUsage(accumulated)
            if (normalized) return tracker.save(normalized)
        }, ["type", "error", "usage", "delta", { name: "message", fields: ["usage"] }])
    }
    return observeJson<{ usage?: ClaudeUsage; error?: unknown }>(["usage", "error"], body => {
        if (body.error) return tracker.fail()
        const normalized = normalizeClaudeUsage(body.usage)
        if (normalized) return tracker.save(normalized)
    })
}
