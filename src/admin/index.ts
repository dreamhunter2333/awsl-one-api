import { Hono } from "hono"
import { fromHono, OpenAPIRoute } from 'chanfana';
import { adminOperation, adminResponses } from '../model';
import { ChannelSearchEndpoint, TokenSearchEndpoint, ResourceDetailEndpoint } from "./catalog_api"
import { UsageEndpoint, UsageLogEndpoint, UsageTrendsEndpoint, UsageOptionsEndpoint } from "./usage_api"
import { DashboardEndpoint } from "./dashboard_api"
import { DBInitializeEndpoint, DBStatusEndpoint } from "./db_api"
import {
    ChannelGetEndpoint, ChannelKeysEndpoint, ChannelUpsertEndpoint, ChannelDeleteEndpoint
} from "./channel_api"
import {
    TokenResetByIdEndpoint, TokenDeleteByIdEndpoint,
    TokenListEndpoint, TokenUpsertEndpoint, TokenWriteEndpoint, TokenDeleteEndpoint, TokenResetUsageEndpoint
} from "./token_api"
import {
    PricingGetEndpoint, PricingUpdateEndpoint
} from "./pricing_api"

const app = new Hono<HonoCustomType>()
export const api = fromHono(app)

// Authentication Middleware - using environment variable
app.use('/api/admin/*', async (c, next) => {
    const token = c.req.header('x-admin-token');
    const adminToken = c.env.ADMIN_TOKEN;

    if (!token || !adminToken || token !== adminToken) {
        return c.text("Unauthorized", 401);
    }
    c.header('Cache-Control', 'no-store');
    await next();
});

class AdminAuthEndpoint extends OpenAPIRoute {
    schema = { ...adminOperation, summary: "Verify the admin token", responses: adminResponses() };

    async handle() {
        return { success: true };
    }
}

api.get("/api/admin/auth", AdminAuthEndpoint)

api.post("/api/admin/db_initialize", DBInitializeEndpoint)
api.get("/api/admin/db_status", DBStatusEndpoint)

api.post("/api/admin/channels/search", ChannelSearchEndpoint)
api.post("/api/admin/tokens/search", TokenSearchEndpoint)
api.post("/api/admin/tokens", TokenWriteEndpoint)
api.post("/api/admin/tokens/:key/reset", TokenResetByIdEndpoint)
api.delete("/api/admin/tokens/:key", TokenDeleteByIdEndpoint)
api.get("/api/admin/catalog/:resource/:id", ResourceDetailEndpoint)
api.get("/api/admin/usage", UsageEndpoint)
api.get("/api/admin/usage/events", UsageLogEndpoint)
api.get("/api/admin/usage/trends", UsageTrendsEndpoint)
api.get("/api/admin/usage/options", UsageOptionsEndpoint)
api.get("/api/admin/dashboard", DashboardEndpoint)
api.get("/api/admin/channel_keys", ChannelKeysEndpoint)
api.get("/api/admin/channel", ChannelGetEndpoint)
api.post("/api/admin/channel/:key", ChannelUpsertEndpoint)
api.delete("/api/admin/channel/:key", ChannelDeleteEndpoint)

// Token management routes
api.get("/api/admin/token", TokenListEndpoint)
api.post("/api/admin/token/:key", TokenUpsertEndpoint)
api.post("/api/admin/token/:key/reset", TokenResetUsageEndpoint)
api.delete("/api/admin/token/:key", TokenDeleteEndpoint)

// Pricing management routes
api.get("/api/admin/pricing", PricingGetEndpoint)
api.post("/api/admin/pricing", PricingUpdateEndpoint)
