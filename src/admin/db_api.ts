import { Context } from "hono"
import { OpenAPIRoute } from 'chanfana';
import { z } from 'zod';

import db from "../db"
import { adminOperation, adminResponses, textError } from "../model";

const dbObject = z.object({ name: z.string(), exists: z.boolean() });
const count = z.number().int().nonnegative().nullable();
const dbStatus = z.object({
    version: z.string().nullable(),
    expectedVersion: z.string(),
    isCurrent: z.boolean(),
    tables: z.array(dbObject),
    usageIndexes: z.array(dbObject),
    counts: z.object({ channels: count, tokens: count, settings: count, pendingBilling: count }),
});

export class DBInitializeEndpoint extends OpenAPIRoute {
    schema = {
        ...adminOperation,
        summary: "Initialize or upgrade the database",
        responses: { ...adminResponses({ data: z.string() }), 409: textError("Unsupported database version") },
    };

    async handle(c: Context<HonoCustomType>) {
        const version = await db.initialize(c);
        if (!version) return c.text("Database version is unsupported", 409);
        return { success: true, data: version } as CommonResponse;
    }
}

export class DBStatusEndpoint extends OpenAPIRoute {
    schema = {
        ...adminOperation,
        summary: "Get database version, tables, indexes and counts",
        responses: adminResponses({ data: dbStatus }),
    };

    async handle(c: Context<HonoCustomType>) {
        return {
            success: true,
            data: await db.getStatus(c)
        } as CommonResponse;
    }
}
