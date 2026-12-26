import { JsonFields } from "./json-observer";

const MAX_EVENT_SIZE = 4 * 1024 * 1024;

export const readSse = async (
    stream: ReadableStream<Uint8Array> | undefined,
    onEvent: (event: Record<string, any>) => void | Promise<void>,
    fields?: readonly string[],
    onChunkObserved?: () => void,
): Promise<boolean> => {
    if (!stream) throw new Error("Missing upstream stream");
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let label = "";
    let value = "";
    let projection = fields ? new JsonFields(fields) : undefined;
    let oversized = false;
    let line: "prefix" | "data" | "event" | "ignore" = "prefix";
    let prefix = "";
    let eventName = "";
    let stripSpace = false;
    let skipLineFeed = false;
    let done = false;

    const append = (fragment: string) => {
        if (projection) {
            projection.write(fragment);
        } else if (!oversized) {
            if (value.length + fragment.length > MAX_EVENT_SIZE) {
                value = "";
                oversized = true;
            } else {
                value += fragment;
            }
        }
    };

    const consume = (fragment: string) => {
        let offset = 0;
        if (line === "prefix") {
            while (offset < fragment.length) {
                prefix += fragment[offset++];
                if (prefix === "data:" || prefix === "event:") {
                    line = prefix === "data:" ? "data" : "event";
                    stripSpace = true;
                    break;
                }
                if (!"data:".startsWith(prefix) && !"event:".startsWith(prefix)) {
                    line = "ignore";
                    break;
                }
            }
        }
        if (offset === fragment.length) return;
        if (stripSpace) {
            if (fragment[offset] === " ") offset++;
            stripSpace = false;
        }
        if (line === "data") append(fragment.slice(offset));
        if (line === "event") eventName += fragment.slice(offset, offset + Math.max(0, 128 - eventName.length));
    };

    const endLine = () => {
        let pending: void | Promise<void> = undefined;
        if (line === "data") append("\n");
        if (line === "event") label = eventName;
        if (line === "prefix" && !prefix) {
            let event: Record<string, any> | null = projection?.finish() ?? null;
            if (!projection && !oversized && value.trim()) {
                if (value.trim() === "[DONE]") {
                    done = true;
                } else {
                    try {
                        event = JSON.parse(value);
                    } catch {
                        // A malformed event cannot invalidate usage in later events.
                    }
                }
            }
            if (event && typeof event === "object") {
                if (label === "error" || (!event.type && label)) event.type = label;
                pending = onEvent(event);
            } else if (label === "error") {
                pending = onEvent({ type: label });
            }
            label = "";
            value = "";
            oversized = false;
            projection = fields ? new JsonFields(fields) : undefined;
        }
        line = "prefix";
        prefix = "";
        eventName = "";
        stripSpace = false;
        return pending;
    };

    try {
        while (true) {
            const { done: ended, value: bytes } = await reader.read();
            const chunk = ended ? decoder.decode() : decoder.decode(bytes, { stream: true });
            if (!chunk) {
                if (ended) break;
                onChunkObserved?.();
                continue;
            }
            let offset = skipLineFeed && chunk[0] === "\n" ? 1 : 0;
            skipLineFeed = false;
            const newline = /[\r\n]/g;
            newline.lastIndex = offset;
            for (let match = newline.exec(chunk); match; match = newline.exec(chunk)) {
                consume(chunk.slice(offset, match.index));
                const pending = endLine();
                if (pending) await pending;
                offset = match.index + 1;
                if (match[0] === "\r") {
                    if (chunk[offset] === "\n") newline.lastIndex = ++offset;
                    else if (offset === chunk.length) skipLineFeed = true;
                }
            }
            consume(chunk.slice(offset));
            if (ended) break;
            onChunkObserved?.();
        }
        return done;
    } catch (error) {
        void reader.cancel().catch(() => {});
        throw error;
    } finally {
        reader.releaseLock();
    }
};
