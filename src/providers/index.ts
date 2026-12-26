import { Context, Hono } from "hono"
import { fromHono, OpenAPIRoute } from 'chanfana';
import { z } from "zod";
import { jsonBody, proxySecurity } from "../model";
import { proxyRequestSchema } from "../schemas";

import { resolveChannel, selectChannels } from "./shared/channel-resolver"
import { routes } from "./shared/provider-registry"
import { createUsageTracker } from "../billing"
import { buildUpstreamRequest, fetchUpstream, isRetryableStatus } from "./shared/transport"
import { rememberResponseRoute, resolveResponseChannel } from "./shared/response-affinity"
import { ModelsEndpoint } from "./models"

export const api = fromHono(new Hono<HonoCustomType>())

const headers = z.object({
    "anthropic-version": z.string().optional(),
    "anthropic-beta": z.string().optional(),
    "openai-beta": z.string().optional(),
});
const responseRequest = proxyRequestSchema.extend({
    previous_response_id: z.string().min(1).max(256).nullish().describe("Must belong to the same token and channel."),
    background: z.unknown().meta({ not: { const: true } }).optional(),
    conversation: z.null().optional(),
});
const upstreamError = (description: string) => ({
    description,
    content: {
        "text/plain": { schema: z.string() },
        "application/json": { schema: z.unknown() },
        "*/*": { schema: z.unknown() },
    },
});

class UnifiedProxyEndpoint extends OpenAPIRoute {
    getSchema() {
        const path = this.params.route;
        const route = routes.get(path)!;
        const audio = path === "/v1/audio/speech";
        const binary = { schema: z.string().meta({ format: "binary" }) };
        return {
            tags: ["Model API"],
            summary: route.summary,
            security: proxySecurity,
            description: "Forwards native JSON without protocol conversion. The upstream validates provider-specific fields. Compatible channels: " + route.types.join(", "),
            request: {
                headers,
                body: jsonBody((route.responses ? responseRequest : proxyRequestSchema).meta({
                    example: { model: "your-model", ...route.example },
                })),
            },
            responses: {
                200: {
                    description: "Native upstream response",
                    content: {
                        ...(audio ? { "audio/mpeg": binary, "audio/*": binary, "application/octet-stream": binary } : {}),
                        "application/json": { schema: z.unknown() },
                        "text/event-stream": { schema: z.string() },
                        "*/*": { schema: z.unknown() },
                    },
                },
                400: upstreamError("Invalid request, unsupported model or invalid response reference"),
                401: upstreamError("Missing or invalid token"),
                402: upstreamError("Quota exceeded"),
                500: upstreamError("Internal server error"),
                502: upstreamError("Request cancelled or upstream connection failed"),
                503: upstreamError("Routing, pricing or channel unavailable"),
                default: upstreamError("Other upstream status and body, forwarded unchanged"),
            },
        };
    }

    async handle(c: Context<HonoCustomType>) {
        const route = routes.get(c.req.path);
        if (!route) return c.text("Unknown route", 404);

        const result = await resolveChannel(c, route.types);
        if (result instanceof Response) return result;
        const { tokenId, model, requestBody, pricing } = result;
        const candidates = route.responses
            ? await resolveResponseChannel(c, tokenId, requestBody, result.candidates)
            : result.candidates;
        if (candidates instanceof Response) return candidates;

        const { selected, invalidPricing } = selectChannels(candidates, model, pricing);
        if (!selected.length) {
            return c.text(invalidPricing ? "Pricing configuration unavailable" : "No pricing configured for this model", 503);
        }

        for (const [index, { key, config, deployment, price }] of selected.entries()) {
            const body = { ...requestBody, model: deployment };
            try {
                const request = buildUpstreamRequest(c.req.raw, body, config);
                const response = await fetchUpstream(request, c.req.raw.signal);
                if (!response.ok) {
                    if (!isRetryableStatus(response.status) || index === selected.length - 1) return response;
                    await response.body?.cancel();
                    continue;
                }
                const billing = createUsageTracker(c, tokenId, key, model, price);
                const remember = route.responses && requestBody.store !== false
                    ? (id: string) => rememberResponseRoute(c, tokenId, id, key, config)
                    : undefined;
                return route.forward(c, response, billing, body, remember);
            } catch (error) {
                console.error("Upstream request failed", { channel: key, error });
                return c.text(c.req.raw.signal.aborted ? "Request cancelled" : "Upstream channel request failed", 502);
            }
        }
        return c.text("No available channel", 503);
    }
}

for (const path of routes.keys()) api.post(path, UnifiedProxyEndpoint)
api.get("/v1/models", ModelsEndpoint)
