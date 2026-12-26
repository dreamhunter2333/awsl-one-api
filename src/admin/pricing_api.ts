import { loadPricing } from "../billing";
import { z } from "zod";
import { Context } from "hono";
import { OpenAPIRoute } from 'chanfana';
import { pricingSchema } from "../schemas";
import { saveSetting } from "../utils";
import { CONSTANTS } from "../constants";
import { adminOperation, adminResponses, jsonBody, textError, validationError } from "../model";

// Pricing 获取配置 API
export class PricingGetEndpoint extends OpenAPIRoute {
    schema = {
        ...adminOperation,
        summary: 'Get global pricing configuration',
        responses: { ...adminResponses({ data: pricingSchema }), 503: textError("Pricing unavailable") },
    };

    async handle(c: Context<HonoCustomType>) {
        try {
            return { success: true, data: await loadPricing(c) };
        } catch (error) {
            console.error("Global pricing unavailable", error);
            return c.text("Invalid or unavailable global pricing configuration", 503);
        }
    }
}

// Pricing 更新配置 API
export class PricingUpdateEndpoint extends OpenAPIRoute {
    schema = {
        ...adminOperation,
        summary: 'Replace global pricing (an empty object clears all prices)',
        request: { body: jsonBody(pricingSchema) },
        responses: { ...adminResponses({ message: z.string() }), 400: validationError },
    };

    async handle(c: Context<HonoCustomType>) {
        // Chanfana falls back to {} on JSON errors. Only an explicit {} may clear pricing.
        this.unvalidatedData = { body: await c.req.json().catch(() => null) };
        const { body } = await this.getValidatedData<typeof this.schema>();

        await saveSetting(
            c,
            CONSTANTS.MODEL_PRICING_KEY,
            JSON.stringify(body)
        );

        return {
            success: true,
            message: "Pricing config updated successfully"
        } as CommonResponse;
    }
}
