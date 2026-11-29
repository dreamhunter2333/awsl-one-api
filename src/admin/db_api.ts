import { Context } from "hono"
import { OpenAPIRoute } from 'chanfana';
import { z } from 'zod';

import db from "../db"
import { CommonErrorResponse, CommonSuccessfulResponse } from "../model";

export class DBInitializeEndpoint extends OpenAPIRoute {
    schema = {
        tags: ['Admin API'],
        responses: {
            ...CommonSuccessfulResponse(z.string()),
            ...CommonErrorResponse,
        },
    };

    async handle(c: Context<HonoCustomType>) {
        const version = await db.initialize(c);
        if (!version) return c.text("Database version is unsupported", 409);
        return { success: true, data: version } as CommonResponse;
    }
}

export class DBStatusEndpoint extends OpenAPIRoute {
    schema = {
        tags: ['Admin API'],
        responses: {
            ...CommonSuccessfulResponse(z.any()),
            ...CommonErrorResponse,
        },
    };

    async handle(c: Context<HonoCustomType>) {
        return {
            success: true,
            data: await db.getStatus(c)
        } as CommonResponse;
    }
}
