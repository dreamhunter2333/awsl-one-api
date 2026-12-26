import { Context, Hono } from "hono"
import { contentJson, fromHono, OpenAPIRoute } from 'chanfana';
import { z } from "zod";

import { resolveChannel, selectChannels } from "./shared/channel-resolver"
import { routes } from "./shared/provider-registry"
import { createUsageTracker } from "../billing"
import { buildUpstreamRequest, fetchUpstream, isRetryableStatus } from "./shared/transport"
import { rememberResponseRoute, resolveResponseChannel } from "./shared/response-affinity"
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
