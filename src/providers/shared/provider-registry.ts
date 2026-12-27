import type { ProxyRequest } from "../../schemas";
import type { BodyObserver } from "./transport";
import { observeOpenAI } from "./openai-stream-utils";
import { observeAudio } from "./audio-usage-utils";
import { observeImage } from "./image-usage-utils";
import { observeClaude } from "./claude-usage-utils";
import { observeResponses } from "./responses-stream-utils";

type NativeRoute = {
    types: readonly ChannelType[];
    summary: string;
    example: Record<string, unknown>;
    responses?: boolean;
    observe: (
        response: Response, tracker: UsageTracker,
        body: ProxyRequest, remember?: (id: string) => Promise<void>
    ) => BodyObserver;
};

const openai: Pick<NativeRoute, "types" | "observe"> = {
    types: ["openai", "azure-openai"],
    observe: observeOpenAI,
};

export const routes = new Map<string, NativeRoute>([
    ["/v1/chat/completions", {
        ...openai, summary: "Create a chat completion", example: { messages: [{ role: "user", content: "Hello" }] },
    }],
    ["/v1/embeddings", { ...openai, summary: "Create embeddings", example: { input: "Hello" } }],
    ["/v1/messages", {
        summary: "Create a Claude message", example: { max_tokens: 256, messages: [{ role: "user", content: "Hello" }] },
        types: ["claude"],
        observe: observeClaude,
    }],
    ["/v1/responses", {
        summary: "Create a response", example: { input: "Hello" },
        types: ["openai-responses", "azure-openai-responses"],
        responses: true,
        observe: observeResponses,
    }],
    ["/v1/audio/speech", {
        summary: "Generate speech", example: { input: "Hello", voice: "alloy" },
        types: ["openai-audio", "azure-openai-audio"],
        observe: observeAudio,
    }],
    ["/v1/images/generations", {
        summary: "Generate images", example: { prompt: "A snowy mountain" },
        types: ["openai-image", "azure-openai-image"],
        observe: observeImage,
    }],
]);
