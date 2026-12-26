import type { Context } from "hono";
import type { ProxyRequest } from "../../schemas";
import { forwardWithUsage, isEventStream } from "./transport";
import { checkoutUsageData, handleStreamResponse } from "./openai-stream-utils";
import { checkoutAudioSpeechUsage } from "./audio-usage-utils";
import { checkoutImageUsage } from "./image-usage-utils";
import { checkoutClaudeUsage } from "./claude-usage-utils";
import { forwardResponses } from "./responses-stream-utils";

type NativeRoute = {
    types: readonly ChannelType[];
    responses?: boolean;
    forward: (
        c: Context<HonoCustomType>, response: Response, tracker: UsageTracker,
        body: ProxyRequest, remember?: (id: string) => Promise<void>
    ) => Response;
};

const openai: NativeRoute = {
    types: ["openai", "azure-openai"],
    forward: (c, response, tracker) => forwardWithUsage(c, response, tracker, observed =>
        isEventStream(observed) ? handleStreamResponse(observed.body ?? undefined, tracker) : checkoutUsageData(tracker, observed)),
};

export const routes = new Map<string, NativeRoute>([
    ["/v1/chat/completions", openai],
    ["/v1/embeddings", openai],
    ["/v1/messages", {
        types: ["claude"],
        forward: (c, response, tracker) => forwardWithUsage(c, response, tracker, observed => checkoutClaudeUsage(tracker, observed)),
    }],
    ["/v1/responses", {
        types: ["openai-responses", "azure-openai-responses"],
        responses: true,
        forward: forwardResponses,
    }],
    ["/v1/audio/speech", {
        types: ["openai-audio", "azure-openai-audio"],
        forward: (c, response, tracker, body) => forwardWithUsage(c, response, tracker, observed => checkoutAudioSpeechUsage(tracker, observed, body)),
    }],
    ["/v1/images/generations", {
        types: ["openai-image", "azure-openai-image"],
        forward: (c, response, tracker) => forwardWithUsage(c, response, tracker, observed => checkoutImageUsage(tracker, observed)),
    }],
]);
