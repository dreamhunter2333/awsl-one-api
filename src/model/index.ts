import { z } from "zod";

export const adminOperation = { tags: ["Admin API"], security: [{ AdminToken: [] }] };

export const jsonBody = <T extends z.ZodType>(schema: T) => ({
    required: true,
    content: { "application/json": { schema } },
});

export const textError = (description: string) => ({
    description, content: { "text/plain": { schema: z.string() } },
});

export const validationError = {
    description: "Invalid request parameters",
    content: {
        "application/json": {
            schema: z.object({
                success: z.literal(false),
                errors: z.array(z.object({ code: z.number(), message: z.string(), path: z.array(z.string()) })),
                result: z.null(),
            }),
        },
    },
};

export const badRequest = {
    description: "Invalid parameters or business rule violation",
    content: { ...validationError.content, "text/plain": { schema: z.string() } },
};

export const adminResponses = (fields: z.ZodRawShape = {}) => ({
    200: {
        description: "Success",
        content: { "application/json": { schema: z.object({ success: z.literal(true), ...fields }) } },
    },
    401: textError("Missing or invalid x-admin-token"),
    500: textError("Internal server error"),
});

export const proxySecurity: Record<string, string[]>[] = [{ BearerAuth: [] }, { ApiKey: [] }];
