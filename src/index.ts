import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { cors } from 'hono/cors';
import { api as providerApi } from './providers'
import { api as adminApi } from './admin'
import { fromHono, getReDocUI } from 'chanfana';
import { settlePendingBilling } from './billing';

const app = new Hono<HonoCustomType>()
const schemaUrl = '/api/openapi.json'

function redocPage() {
    return getReDocUI(schemaUrl)
        .replace(/<link (?:rel="shortcut icon"|href="https:\/\/fonts\.googleapis\.com)[^>]*>/g, '')
        .replace('</head>', `<link rel="icon" href="/mark.svg">
            <link rel="stylesheet" href="/docs.css">
            <script>
              try {
                const theme = localStorage.getItem('theme') ?? 'light'
                if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme
              } catch {}
            </script>
        </head>`)
        .replace('<body>', `<body><nav class="docs-bar">
            <a href="/"><img src="/mark.svg" width="30" height="30" alt="">AWSL One API</a>
            <a href="/api-test">API 测试</a>
        </nav>`)
}

app.get('/api/redocs', c => c.html(redocPage()))

const openapi = fromHono(app, {
  schema: {
    info: {
      title: 'AWSL One API',
      version: '1.0.0',
    }
  },
  docs_url: '/api/docs',
  redoc_url: null,
  openapi_url: schemaUrl
});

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
