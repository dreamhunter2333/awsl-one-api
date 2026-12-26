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
    summary: string;
    example: Record<string, unknown>;
    responses?: boolean;
    forward: (
        c: Context<HonoCustomType>, response: Response, tracker: UsageTracker,
        body: ProxyRequest, remember?: (id: string) => Promise<void>
    ) => Response;
};

const openai: Pick<NativeRoute, "types" | "forward"> = {
    types: ["openai", "azure-openai"],
    forward: (c, response, tracker) => forwardWithUsage(c, response, tracker, observed =>
        isEventStream(observed) ? handleStreamResponse(observed.body ?? undefined, tracker) : checkoutUsageData(tracker, observed)),
};

export const routes = new Map<string, NativeRoute>([
    ["/v1/chat/completions", {
        ...openai, summary: "Create a chat completion", example: { messages: [{ role: "user", content: "Hello" }] },
    }],
    ["/v1/embeddings", { ...openai, summary: "Create embeddings", example: { input: "Hello" } }],
    ["/v1/messages", {
        summary: "Create a Claude message", example: { max_tokens: 256, messages: [{ role: "user", content: "Hello" }] },
        types: ["claude"],
        forward: (c, response, tracker) => forwardWithUsage(c, response, tracker, observed => checkoutClaudeUsage(tracker, observed)),
    }],
    ["/v1/responses", {
        summary: "Create a response", example: { input: "Hello" },
        types: ["openai-responses", "azure-openai-responses"],
        responses: true,
        forward: forwardResponses,
    }],
    ["/v1/audio/speech", {
        summary: "Generate speech", example: { input: "Hello", voice: "alloy" },
        types: ["openai-audio", "azure-openai-audio"],
        forward: (c, response, tracker, body) => forwardWithUsage(c, response, tracker, observed => checkoutAudioSpeechUsage(tracker, observed, body)),
    }],
    ["/v1/images/generations", {
        summary: "Generate images", example: { prompt: "A snowy mountain" },
        types: ["openai-image", "azure-openai-image"],
        forward: (c, response, tracker) => forwardWithUsage(c, response, tracker, observed => checkoutImageUsage(tracker, observed)),
    }],
]);
