import { Context } from "hono";
import { OpenAPIRoute } from "chanfana";
import { z } from "zod";
import { authenticate } from "./shared/auth";
import { matchRecord, matchWildcard } from "../utils";
import { parseChannel } from "./shared/channel-resolver";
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
        const tokenInfo = await authenticate(c);
        if (tokenInfo instanceof Response) return tokenInfo;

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
            const mappings = config.deployment_mapper;
            const supported = config.supported_models.length ? config.supported_models : Object.keys(mappings);
            const add = (name: string) => {
                if (name.includes("*") || modelsSet.has(name)) return;
                const deployment = matchRecord(mappings, name) ?? name;
                if (resolvePricing(config, globalPricing, name, deployment)) modelsSet.add(name);
            };
            supported.forEach(add);
            if (!supported.some(name => name.includes("*"))) continue;
            for (const names of [Object.keys(mappings), Object.keys(config.model_pricing ?? {}), globallyPricedNames]) {
                for (const name of names) {
                    if (!modelsSet.has(name) && matchWildcard(supported, name)) add(name);
                }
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
