import { Context } from "hono";
import { OpenAPIRoute } from "chanfana";
import { z } from "zod";
import { getApiKeyFromHeaders, fetchRoutingData } from "./shared/auth";
import { getSupportedModels } from "../utils";
import { matchDeployment, parseChannel } from "./shared/channel-resolver";
import { parsePricing, resolvePricing } from "../billing";

export class ModelsEndpoint extends OpenAPIRoute {
    schema = {
        tags: ['OpenAI Proxy'],
        summary: 'List available models',
        request: {
            headers: z.object({
                'Authorization': z.string().optional().describe("Token for authentication (OpenAI format)"),
                'x-api-key': z.string().optional().describe("API key for authentication (Claude format)"),
            }),
        },
        responses: {
            200: {
                description: 'List of available models',
                content: {
                    'application/json': {
                        schema: z.object({
                            object: z.string(),
                            data: z.array(z.object({
                                id: z.string(),
                                object: z.string(),
                                created: z.number(),
                                owned_by: z.string(),
                            })),
                        }),
                    },
                },
            },
        },
    };

    async handle(c: Context<HonoCustomType>) {
        const apiKey = getApiKeyFromHeaders(c);
        if (!apiKey) {
            return c.json({ object: "list", data: [] });
        }

        const tokenInfo = await fetchRoutingData(c, apiKey).catch(error => {
            console.error("Token accounting unavailable", error);
            return c.text("Routing data unavailable. Initialize the database.", 503);
        });
        if (tokenInfo instanceof Response) return tokenInfo;
        if (!tokenInfo) {
            return c.text("Invalid API key", 401);
        }

        let globalPricing: Record<string, ModelPricing> = {};
        try {
            globalPricing = parsePricing(tokenInfo.pricing);
        } catch (error) {
            console.error("Global pricing unavailable", error);
        }
        const modelsSet = new Set<string>();
        const globallyPricedNames = Object.keys(globalPricing);

        for (const row of tokenInfo.channels) {
            const config = parseChannel(row);
            if (!config) continue;
            const supported = getSupportedModels(config);
            const names = supported.some(name => name.includes("*"))
                ? new Set([...supported, ...Object.keys(config.deployment_mapper), ...Object.keys(config.model_pricing ?? {}), ...globallyPricedNames])
                : supported;
            for (const name of names) {
                if (name.includes("*") || modelsSet.has(name)) continue;
                const deployment = matchDeployment(config, name);
                if (deployment && resolvePricing(config, globalPricing, name, deployment)) modelsSet.add(name);
            }
        }

        const models = Array.from(modelsSet).sort().map((modelId) => ({
            id: modelId,
            object: "model" as const,
            created: 1700000000,
            owned_by: "system",
        }));

        return c.json({
            object: "list",
            data: models,
        });
    }
}
