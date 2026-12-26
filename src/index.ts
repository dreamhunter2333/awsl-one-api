import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { cors } from 'hono/cors';
import { api as providerApi } from './providers'
import { api as adminApi } from './admin'
import { fromHono } from 'chanfana';
import { settlePendingBilling } from './billing';

const app = new Hono<HonoCustomType>()

const openapi = fromHono(app, {
  schema: {
    info: {
      title: 'AWSL One API',
      version: '1.0.0',
    }
  },
  docs_url: '/api/docs',
  redoc_url: '/api/redocs',
  openapi_url: '/api/openapi.json'
});

openapi.registry.registerComponent("securitySchemes", "AdminToken", {
  type: "apiKey", in: "header", name: "x-admin-token",
})
openapi.registry.registerComponent("securitySchemes", "BearerAuth", {
  type: "http", scheme: "bearer",
  description: "Authorization takes precedence over x-api-key. Bare tokens are also accepted.",
})
openapi.registry.registerComponent("securitySchemes", "ApiKey", {
  type: "apiKey", in: "header", name: "x-api-key",
})

// cors
openapi.use('/*', cors());
// global error handler
openapi.onError((err, c) => {
  if (err instanceof HTTPException && err.status < 500) return err.getResponse()
  console.error(err)
  return c.text("Internal server error", 500)
})

openapi.route('/', providerApi)
openapi.route('/', adminApi)

export default Object.assign(app, {
  async scheduled(_event: ScheduledController, env: CloudflareBindings) {
    await Promise.all([
      settlePendingBilling(env.DB),
      env.DB.prepare("DELETE FROM response_route WHERE created_at < datetime('now', '-30 days')").run(),
    ]);
  },
});
