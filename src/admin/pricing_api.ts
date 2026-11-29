import { loadPricing } from "../billing";
import { Context } from "hono";
import { OpenAPIRoute } from 'chanfana';
import { pricingSchema } from "../schemas";
import { saveSetting } from "../utils";
import { CONSTANTS } from "../constants";
import { CommonErrorResponse, CommonSuccessfulResponse } from "../model";

// Pricing 获取配置 API
export class PricingGetEndpoint extends OpenAPIRoute {
    schema = {
        tags: ['Admin API'],
        summary: 'Get global pricing configuration',
        responses: {
            ...CommonSuccessfulResponse(pricingSchema),
            ...CommonErrorResponse,
        },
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
        tags: ['Admin API'],
        summary: 'Update global pricing configuration',
        request: {
            body: {
                content: {
                    'application/json': {
                        schema: pricingSchema,
                    }
                }
            }
        },
        responses: {
            ...CommonSuccessfulResponse(),
            ...CommonErrorResponse,
        },
    };

    async handle(c: Context<HonoCustomType>) {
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
