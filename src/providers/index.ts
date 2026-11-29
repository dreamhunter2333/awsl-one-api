import { Context, Hono } from "hono"
import { contentJson, fromHono, OpenAPIRoute } from 'chanfana';
import { z } from "zod";

import { resolveRouteId } from "./shared/route-policy"
import { orderChannels, resolveChannel } from "./shared/channel-resolver"
import { getProvider } from "./shared/provider-registry"
import { parsePricing, resolvePricing, createUsageTracker } from "../billing"
import { isRetryableStatus } from "./shared/transport"
import { loadResponseRoute, rememberResponseRoute, responseRouteSignature } from "./shared/response-affinity"
import { ModelsEndpoint } from "./models"

export const api = fromHono(new Hono<HonoCustomType>())

class UnifiedProxyEndpoint extends OpenAPIRoute {
    schema = {
        tags: ['OpenAI Proxy'],
        request: {
            headers: z.object({
                'Authorization': z.string().optional().describe("Token for authentication (OpenAI format)"),
                'x-api-key': z.string().optional().describe("API key for authentication (Claude format)"),
            }),
            body: contentJson(z.any()),
        },
        responses: {
            200: {
                description: 'Successful response',
            },
        },
    };

    async handle(c: Context<HonoCustomType>) {
        const routeId = resolveRouteId(c.req.path)
        if (!routeId) {
            return c.text("Unknown route", 404)
        }

        const result = await resolveChannel(c, routeId)
        if (result instanceof Response) return result

        const { tokenId, model, requestBody } = result;
        let { candidates } = result;
        if (routeId === "responses") {
            if (requestBody.background === true || requestBody.conversation != null) {
                return c.json({ error: { type: "invalid_request_error", message: "Background Responses and conversation IDs are not supported" } }, 400);
            }
            const previousId = requestBody.previous_response_id;
            if (previousId != null) {
                if (typeof previousId !== "string" || !previousId || previousId.length > 256) {
                    return c.json({ error: { type: "invalid_request_error", message: "Invalid previous_response_id" } }, 400);
                }
                const route = await loadResponseRoute(c, tokenId, previousId).catch(error => {
                    console.error("Responses channel affinity unavailable", error);
                    return c.text("Responses channel affinity unavailable", 503);
                });
                if (route instanceof Response) return route;
                const channel = candidates.find(candidate => candidate.channel.key === route?.channel_key);
                if (!channel || !route || await responseRouteSignature(channel.channel.config) !== route.route_signature) {
                    return c.json({ error: { type: "invalid_request_error", message: "Previous response is unavailable for this token and model" } }, 400);
                }
                candidates = [channel];
            }
        }

        const withLocalPricing = candidates.map(candidate => ({
            ...candidate,
            price: resolvePricing(candidate.channel.config, {}, model, candidate.deployment),
        }));
        let global: Record<string, ModelPricing> = {};
        if (withLocalPricing.some(candidate => !candidate.price)) {
            try {
                global = parsePricing(result.pricing);
            } catch (error) {
                console.error("Global pricing unavailable", error);
                if (withLocalPricing.every(candidate => !candidate.price)) {
                    return c.text("Pricing configuration unavailable", 503);
                }
            }
        }
        const pricedCandidates = orderChannels(withLocalPricing.flatMap(candidate => {
            const price = candidate.price ?? resolvePricing(candidate.channel.config, global, model, candidate.deployment);
            return price ? [{ ...candidate, price }] : [];
        }));
        if (!pricedCandidates.length) return c.text("No pricing configured for this model", 503);

        for (const [index, candidate] of pricedCandidates.slice(0, 3).entries()) {
            const provider = getProvider(candidate.channel.config.type || "")
            if (!provider) continue;
            const body = { ...requestBody, model: candidate.deployment };
            const billing = createUsageTracker(c, tokenId, candidate.channel.key, model, candidate.price);
            try {
                const onResponseId = routeId === "responses" && requestBody.store !== false
                    ? (id: string) => rememberResponseRoute(c, tokenId, id, candidate.channel.key, candidate.channel.config)
                    : undefined;
                const response = await provider(c, candidate.channel.config, body, billing, onResponseId);
                if (response.ok) return response;
                if (!isRetryableStatus(response.status) || index === Math.min(pricedCandidates.length, 3) - 1) {
                    return response;
                }
                await response.body?.cancel();
            } catch (error) {
                console.error("Upstream request failed", { channel: candidate.channel.key, error });
                return c.text(c.req.raw.signal.aborted ? "Request cancelled" : "Upstream channel request failed", 502);
            }
        }
        return c.text("No available channel", 503);
    }
}

api.post("/v1/chat/completions", UnifiedProxyEndpoint)
api.post("/v1/messages", UnifiedProxyEndpoint)
api.post("/v1/responses", UnifiedProxyEndpoint)
api.post("/v1/audio/speech", UnifiedProxyEndpoint)
api.post("/v1/images/generations", UnifiedProxyEndpoint)
api.post("/v1/embeddings", UnifiedProxyEndpoint)
api.get("/v1/models", ModelsEndpoint)
