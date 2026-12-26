import { Context } from "hono";
import { OpenAPIRoute } from "chanfana";
import { z } from "zod";
import { proxySecurity, textError } from "../model";
import { authenticate } from "./shared/auth";
import { matchRecord, matchWildcard } from "../utils";
import { parseChannel } from "./shared/channel-resolver";
import { parsePricing, resolvePricing } from "../billing";

export class ModelsEndpoint extends OpenAPIRoute {
    schema = {
        tags: ["Model API"],
        summary: "List available models",
        description: "Returns an empty list without credentials. Authenticated requests list permitted, priced models.",
        security: [...proxySecurity, {}],
        responses: {
            401: textError("Invalid API key"),
            500: textError("Internal server error"),
            503: textError("Routing data unavailable"),
            200: {
                description: 'List of available models',
                content: {
                    'application/json': {
                        schema: z.object({
                            object: z.literal("list"),
                            data: z.array(z.object({
                                id: z.string(),
                                object: z.literal("model"),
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
