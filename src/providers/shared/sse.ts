import type { BodyObserver } from "./transport";
import { JsonFields, type JsonField } from "./json-observer";

const MAX_EVENT_SIZE = 64 * 1024;

export const observeSse = (
    onEvent: (event: Record<string, any>) => void | Promise<void>,
    onEnd: (done: boolean, complete: boolean) => void | Promise<void>,
    fields: readonly JsonField[] = ["type", "error", "usage"],
): BodyObserver => {
    const decoder = new TextDecoder();
    let label = "";
    let value = "";
    let projection: JsonFields | undefined;
    let line: "prefix" | "data" | "event" | "ignore" = "prefix";
    let prefix = "";
    let eventName = "";
    let stripSpace = false;
    let skipLineFeed = false;
    let done = false;

    const append = (fragment: string) => {
        if (!projection && value.length + fragment.length > MAX_EVENT_SIZE) {
            projection = new JsonFields(fields);
            projection.write(value);
            value = "";
        }
        if (projection) projection.write(fragment);
        else value += fragment;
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

    const dispatch = (data: string) => {
        let event: Record<string, any> | null = projection?.finish() ?? null;
        if (!projection && data) {
            if (data.trim() === "[DONE]") {
                done = true;
                if (label === "error") return onEvent({ type: label });
                return;
            }
            try {
                event = JSON.parse(data);
            } catch {
                // A malformed event cannot invalidate usage in later events.
            }
        }
        if (event && typeof event === "object") {
            if (label === "error" || (!event.type && label)) event.type = label;
            return onEvent(event);
        }
        if (label === "error") return onEvent({ type: label });
    };

    const endLine = () => {
        let pending: void | Promise<void> = undefined;
        if (line === "data") append("\n");
        if (line === "event") label = eventName;
        if (line === "prefix" && !prefix) {
            pending = dispatch(value);
            label = "";
            value = "";
            projection = undefined;
        }
        line = "prefix";
        prefix = "";
        eventName = "";
        stripSpace = false;
        return pending;
    };

    const newline = /[\r\n]/g;
    const consumeChunk = (chunk: string, offset: number): void | Promise<void> => {
        newline.lastIndex = offset;
        for (let match = newline.exec(chunk); match; match = newline.exec(chunk)) {
            // Complete single-line frames can be parsed without assembling fragmented fields.
            if (line === "prefix" && !prefix && !label && !value && !projection &&
                chunk.startsWith("data:", offset) && chunk.startsWith("\n\n", match.index) &&
                match.index - offset <= MAX_EVENT_SIZE) {
                const pending = dispatch(chunk.slice(offset + 5, match.index));
                offset = newline.lastIndex = match.index + 2;
                if (pending) return pending.then(() => consumeChunk(chunk, offset));
                continue;
            }
            consume(chunk.slice(offset, match.index));
            const pending = endLine();
            offset = match.index + 1;
            if (match[0] === "\r") {
                if (chunk[offset] === "\n") newline.lastIndex = ++offset;
                else if (offset === chunk.length) skipLineFeed = true;
            }
            if (pending) return pending.then(() => consumeChunk(chunk, offset));
        }
        consume(chunk.slice(offset));
    };
    return {
        write(bytes) {
            const chunk = decoder.decode(bytes, { stream: true });
            if (!chunk) return;
            const offset = skipLineFeed && chunk[0] === "\n" ? 1 : 0;
            skipLineFeed = false;
            return consumeChunk(chunk, offset);
        },
        finish(complete) { return onEnd(done, complete); },
    };
};
