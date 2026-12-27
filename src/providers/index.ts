import { Context, Hono } from "hono"
import { fromHono, OpenAPIRoute } from 'chanfana';
import { z } from "zod";
import { jsonBody, proxySecurity } from "../model";
import { proxyRequestFor } from "../schemas";

import { resolveChannel, selectChannels } from "./shared/channel-resolver"
import { routes } from "./shared/provider-registry"
import { createUsageTracker } from "../billing"
import { buildUpstreamRequest, fetchUpstream, forwardWithUsage, isRetryableStatus } from "./shared/transport"
import { rememberResponseRoute, resolveResponseChannel } from "./shared/response-affinity"
import { ModelsEndpoint } from "./models"

export const api = fromHono(new Hono<HonoCustomType>())

const headers = z.object({
    "anthropic-version": z.string().optional(),
    "anthropic-beta": z.string().optional(),
    "openai-beta": z.string().optional(),
});
const upstreamError = (description: string, example?: unknown) => ({
    description,
    content: {
        "text/plain": { schema: z.string() },
        "application/json": { schema: z.unknown(), example },
        "*/*": { schema: z.unknown() },
    },
});

const retryHeaders = { "Retry-After": { description: "Forwarded when supplied by the upstream.", schema: { type: "string" as const } } };

class UnifiedProxyEndpoint extends OpenAPIRoute {
    getSchema() {
        const path = this.params.route;
        const route = routes.get(path)!;
        const audio = path === "/v1/audio/speech";
        const binary = { schema: z.string().meta({ format: "binary" }) };
        const success = {
            description: "Native response with upstream status, Content-Type and body.",
            content: {
                ...(audio ? { "audio/mpeg": binary, "audio/*": binary, "application/octet-stream": binary } : {}),
                "application/json": { schema: z.unknown() },
                "text/event-stream": { schema: z.string() },
                "*/*": { schema: z.unknown() },
            },
        };
        return {
            tags: ["Model API"],
            summary: route.summary,
            security: proxySecurity,
            description: [
                "Forwards native JSON without protocol conversion. The provider validates additional fields.",
                "Gateway errors are plain text." + (route.responses ? " Invalid Responses options or references return JSON (invalid_request_error)." : ""),
                "Upstream 429, 500, 502, 503 and 504 may be retried across up to three channels. The final upstream error body and status are preserved, except redirects.",
                "Compatible channels: " + route.types.join(", "),
            ].join("\n\n"),
            request: {
                headers,
                body: jsonBody(proxyRequestFor(path).meta({
                    example: { model: "your-model", ...route.example },
                })),
            },
            responses: {
                200: success,
                204: { description: "No content" },
                205: { description: "Reset content" },
                "2XX": success,
                400: upstreamError("Malformed JSON, invalid parameters, unsupported model or upstream rejection",
                    route.responses ? { error: { type: "invalid_request_error", message: "Invalid previous_response_id" } } : undefined),
                401: upstreamError("Missing or invalid token, or upstream authentication failed"),
                402: upstreamError("Total, daily or monthly quota exceeded, or upstream payment required"),
                403: upstreamError("Upstream denied access"),
                404: upstreamError("Upstream resource not found"),
                422: upstreamError("Upstream validation failed"),
                429: { ...upstreamError("Upstream rate limit exceeded"), headers: retryHeaders },
                500: upstreamError("Internal server error or upstream failure"),
                502: upstreamError("Request cancelled, connection failed, timed out before headers, blocked redirect or upstream bad gateway"),
                503: { ...upstreamError("Routing, pricing, channel or upstream unavailable"), headers: retryHeaders },
                504: upstreamError("Upstream returned a gateway timeout"),
                default: upstreamError("Other upstream error, forwarded unchanged"),
            },
        };
    }

    async handle(c: Context<HonoCustomType>) {
        const started = Date.now();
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

        const routed = Date.now();
        for (const [index, { key, config, deployment, price }] of selected.entries()) {
            const body = { ...requestBody, model: deployment };
            try {
                const request = buildUpstreamRequest(c.req.raw, body, config);
                const response = await fetchUpstream(request, c.req.raw.signal);
                if (!response.ok) {
                    console.warn("Upstream HTTP error", { channel: key, model, status: response.status, retries: index, elapsed_ms: Date.now() - started });
                    if (!isRetryableStatus(response.status) || index === selected.length - 1) return response;
                    await response.body?.cancel();
                    continue;
                }
                const billing = createUsageTracker(c, tokenId, key, model, price, {
                    started, routed, status: response.status, retries: index,
                });
                const remember = route.responses && requestBody.store !== false
                    ? (id: string) => rememberResponseRoute(c, tokenId, id, key, config)
                    : undefined;
                return forwardWithUsage(c, response, billing, route.observe(response, billing, body, remember));
            } catch (error) {
                console.error("Upstream request failed", { channel: key, model, retries: index, elapsed_ms: Date.now() - started, error });
                return c.text(c.req.raw.signal.aborted ? "Request cancelled" : "Upstream channel request failed", 502);
            }
        }
        return c.text("No available channel", 503);
    }
}

for (const path of routes.keys()) api.post(path, UnifiedProxyEndpoint)
api.get("/v1/models", ModelsEndpoint)
