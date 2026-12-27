# 项目架构

AWSL One API 在 Cloudflare Workers 上提供原生 AI API 转发与管理后台。协议由请求路径和频道类型共同约束，不进行 Chat / Claude / Responses 之间的转换。请求结束后记录实际或允许估算的用量，并结算配额。

```mermaid
flowchart LR
  Browser[React 管理后台] -->|x-admin-token| Admin[admin 管理 API]
  Client[应用 / API 测试页] -->|业务令牌| Proxy[providers 原生代理入口]
  Proxy --> Auth[认证与配额检查]
  Auth --> Route[模型匹配 / 优先级 / 权重]
  Route --> Provider[按路径选择原生处理器]
  Provider --> Transport[transport 原生响应转发]
  Transport --> Upstream[OpenAI / Azure / Claude]
  Transport --> Observe[有界 JSON / SSE 用量观察]
  Observe --> Billing[billing 请求结束后结算]
  Admin --> D1[(D1)]
  Auth --> D1
  Billing --> D1
  Cron[scheduled] -->|补结算 / 清理续请求绑定| D1
  Assets[public 静态资源] --> Browser
```

## 后端文件结构

```text
src/
├── index.ts                       # Hono / OpenAPI / CORS / Cron 入口
├── admin/
│   ├── index.ts                   # 管理员认证和路由注册
│   ├── catalog_api.ts             # 分页、筛选、脱敏摘要和单条详情
│   ├── channel_api.ts             # 频道增删改查与标识列表
│   ├── usage_api.ts               # 用量趋势、排行和计费明细
│   ├── dashboard_api.ts           # 总览统计和限量预览
│   ├── token_api.ts               # 令牌、额度与重置
│   ├── pricing_api.ts             # 模型价格配置
│   └── db_api.ts                  # 数据库状态与初始化
├── providers/
│   ├── index.ts                   # 路由编排、价格选择、有限重试
│   ├── models.ts                  # 按令牌权限列出模型
│   └── shared/
│       ├── auth.ts                # 业务令牌鉴权、额度检查
│       ├── channel-resolver.ts    # 频道查询、模型匹配和排序
│       ├── provider-registry.ts   # 注册路径、允许的频道类型、原生响应处理器
│       ├── claude-usage-utils.ts  # Messages 用量与缓存写入
│       ├── transport.ts           # 请求、认证头、超时、背压、完成回调
│       ├── response-affinity.ts   # previous_response_id 的频道绑定
│       ├── json-observer.ts       # 有界 JSON 观察
│       ├── sse.ts                 # SSE 观察（不重写转发字节）
│       ├── usage-utils.ts         # 用量标准化与文本估算
│       ├── audio-usage-utils.ts    # 音频用量提取
│       ├── image-usage-utils.ts    # 图片用量提取
│       ├── openai-stream-utils.ts # OpenAI 流式用量提取
│       └── responses-stream-utils.ts # Responses 完成状态与用量
├── billing.ts                     # 价格解析、费用计算、幂等流水、补结算
├── db/index.ts                    # D1 表结构、触发器、版本迁移
├── catalog.ts                     # 前后端共用的列表请求和摘要类型
├── schemas.ts                     # 管理与代理输入校验
├── model/index.ts                 # OpenAPI 公共响应 schema
├── constants.ts                   # 配置键
└── utils.ts                       # JSON、设置写入、模型名匹配
```

同一个路由表负责注册 Hono 路径和限定频道类型。代理只对可重试的 HTTP 状态切换频道。请求体和响应按原协议处理，部署名映射、Azure 路径及 Chat 的 `include_usage` 行为保持不变。

- 普通代理一次读取令牌、配额、频道和定价。优先匹配频道价格，未命中时再解析全局价格。每个价格表先查模型和部署名的精确键，再按配置顺序匹配通配符。
- 候选选择按优先级降序、同优先级按权重随机排序。扫描过程中只保留前三名。Responses 续请求在选价前先限定原频道。
- 模型列表直接遍历显式支持的名字，只有含通配符的频道才扩展映射和价格表中的候选名称。通配符编译结果按配置对象弱引用复用，下一次请求仍读取 D1 获取最新权限和价格。
- 每次请求仍从 D1 读取权限、配额和配置。按原始 JSON 内容复用已校验的频道配置和最近一份全局价格表。频道缓存最多 512 项，两类缓存各限制 512 Ki 个 UTF-16 码元，超限配置仍正常解析。
- 客户端每次读取驱动一次上游读取。SSE 按块同步解析，只有 Responses 持久化续请求绑定时才等待异步回调。大事件和大 JSON 只提取所需字段，音频字节直接转发。
- 请求结束后将耗时、状态、重试次数和可用的流式指标写入同一条流水的用量 JSON 中的 `_metrics`，不参与计价或 Token 汇总。管理接口将其拆分成独立的 `metrics` 字段，历史流水返回 `null`。

## 前端与数据边界

控制台入口在 `frontend/src/App.tsx`。每次身份变化都会销毁旧的 QueryClient 和编辑状态。路由、侧栏和快速跳转共用 `app/routes.ts` 的页面定义。各业务页面与频道、令牌编辑器按需加载。

| 模块 | 职责 |
| --- | --- |
| `features/session` | 验证成功后保存管理员令牌。跨标签页同步登录和退出，取消过期验证 |
| `features/overview` | 访客查看 JSON 和 cURL 示例。管理员查看统计、用量和至多五条预览，并直接打开对应编辑器 |
| `features/channels`、`features/tokens` | 管理频道草稿、部署映射、访问权限和配额。令牌权限选择器只查询频道标识 |
| `components/admin` | 管理筛选、分页、详情抽屉、表单和 JSON 切换。关闭抽屉后保留列表位置并回收详情缓存 |
| `features/pricing`、`features/database` | 编辑基础与高级价格，检查 D1 状态和执行初始化 |
| `features/playground` | 按端点保存当前页面的草稿。请求状态独立于输入表单，响应预览按浏览器绘制节奏更新。离开时取消请求并释放媒体 URL |
| `api/http.ts`、`api/admin.ts`、`api/native.ts` | HTTP 错误处理、管理员接口和原生业务请求。业务 401 不清理管理员会话 |
| `api/queries.ts` | 集中管理查询键、请求取消和写入后关联数据的刷新 |
| `components/layout`、`components/ui` | 应用外壳、主题和共用控件。主题变量由 `index.css` 定义 |

## 管理 API

所有管理接口均要求 `x-admin-token`。以下路径省略 `/api/admin` 前缀。列表搜索词放在 POST 请求体，避免把输入的完整令牌放入地址。控制台的令牌编辑和删除使用独立于令牌密钥的稳定 ID。

| 方法和路径 | 输入与行为 |
| --- | --- |
| `GET /usage` | `days` 为 1、7 或 30，默认 7。返回 UTC 小时或日序列与按费用排序的前五个频道和模型 |
| `GET /usage/options` | 按 `days` 返回周期内有计费记录的令牌（计费 ID 和名称）、模型和频道。已删除令牌的名称为 `null` |
| `GET /usage/trends` | 接受 `days`、`channel`、`model`、`token` 和 `status`。返回周期汇总和按 UTC 小时或日分组的用量与性能均值，无记录的时段用量为 0，缺失的性能指标为 `null` |
| `GET /usage/events` | 同样接受 `days`，可叠加 `bucket`（UTC 日或小时）、`channel`、`model`、`token`（计费 ID）、`status`（pending、settled 或 estimated）和 `page`。按时间和 ID 倒序，每页 20 条，返回匹配的总笔数、总费用和当页明细 |
| `POST /channels/search` | 支持 `term`、`page`、`size` 和频道 `type`。返回名称、类型、端点、模型数量及前三个模型名、路由优先级与权重、七日笔数和每日费用 |
| `POST /tokens/search` | 支持相同的搜索和分页参数。可选 `scope` 为 `all` 或 `restricted`。返回掩码标识、授权频道数与配额 |
| `GET /catalog/{resource}/{id}` | `resource` 为 `channels` 或 `tokens`。按频道标识或令牌 ID 读取一条完整配置 |
| `POST /tokens` | 新建传 `{key, config}`，重复返回 409。编辑传 `{id, config}`，已删除返回 404 |
| `POST /tokens/{id}/reset`、`DELETE /tokens/{id}` | 按 ID 重置用量或删除令牌 |

频道和令牌的分页响应为 `data.total` 和 `data.items`，按插入顺序倒序。页码从 1 开始，默认每页 20 条，最多 100 条。D1 先选中当前页，再从 `token_quota` 视图读取包含待结算费用的用量。旧版 `/channel` 和 `/token` 管理接口保留兼容，仍允许管理员读取完整配置。新版控制台不使用这两个全量列表。

配置类型来自 `src/schemas.ts` 和 `src/catalog.ts`。Worker 执行最终校验。令牌必须显式指定 `channel_keys`，空数组表示允许访问所有频道。Vite 输出目录 `public/` 由构建生成。

D1 持久化 `channel_config`、`api_token`、`settings`、`billing_event`、`response_route`。计费流水与用量更新通过触发器保持原子性；失败流水由定时任务补结算。配额为请求后结算的软上限，并发请求可能超过余额。固定方案检查累计总额度及可选的日、月上限。按月订阅以 `monthly_reset_day` 指定每月重置日，默认 1 日。新订阅可选 1 至 28 日或月末（存储值 31），历史 29 和 30 日继续按原规则执行。周期从重置日 UTC 00:00 开始，`month_key` 记录周期起始年月。入账触发器和 `token_quota` 视图按费用发生时间归属周期，待结算费用计入同一周期。修改重置日时，`change_billing_cycle` 从流水重算当前周期的已结算用量，不影响每日与累计用量。v0.0.3 至 v0.0.5 可原地升级至 v0.0.6。v0.0.3 保留旧周期表，改期时用历史日汇总补足旧流水，发布期间按日增量合并旧 Worker 的写入。手动清零时将 UTC 时间以 SQLite 儒略日写入 `api_token.reset_at`，补结算、待结算查询和改期重算均排除早于该时间的流水。升级前的清零没有时间记录，重算时仍以累计用量为上限。

## 测试分层

- `tests/benchmark.cjs` 与回归测试共用 `tests/fixture.cjs` 的 Hono 和内存 SQLite 环境。
- `tests/regression.test.cjs`：故障注入、边界输入、用量规则和背压等细粒度回归。
- `tests/worker.test.cjs`：真实 workerd / D1、九类频道、HTTP / SSE / 二进制转发及运行时生命周期。
- `e2e/console.spec.ts`：Playwright 桌面与手机浏览器，管理操作和 API 测试页面到 Worker 的完整路径。
- `e2e/server.cjs`：临时 workerd / D1 / 静态资源和本地模拟上游，结束时清理，不读取生产 Wrangler 配置。

浏览器测试借鉴 [cloudflare_temp_email 的 E2E](https://github.com/dreamhunter2333/cloudflare_temp_email/tree/main/e2e) 的真实服务、API 数据准备、浏览器操作、报告留存方式；这里无需邮箱项目的 Docker / SMTP 服务。运行方法见 [测试说明](tests/README.md)。
