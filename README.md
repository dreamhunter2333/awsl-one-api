# AWSL One API

一个基于 Cloudflare Workers 的 OpenAI API 代理服务，支持多渠道管理、Token 管理和使用量统计。

## ✨ 特性

- 🚀 **基于 Cloudflare Workers**：无服务器架构，全球边缘部署
- 🔐 **多渠道支持**：支持 OpenAI、Azure OpenAI、Claude、OpenAI Responses、Azure OpenAI Responses
- 🎫 **Token 管理**：完整的 API Token 生成、管理和配额控制
- 📊 **使用量统计**：实时统计 API 使用量和费用
- 💰 **定价管理**：灵活的模型定价配置
- 🎨 **Web 管理界面**：直观的 Web 界面进行配置管理
- 🧪 **API 测试工具**：内置 API 测试功能，支持实时调试
- 📚 **OpenAPI 文档**：自动生成的 API 文档

## 文档导航

- [架构与请求流程](#系统架构)：模块职责、原生路由、流式转发和计费时序。
- [快速开始](#-快速开始)：本地配置、运行与部署。
- [转发与计费约定](#转发与计费约定)：价格、配额、失败和重试规则。
- [测试说明](tests/README.md)：回归测试、Workers/D1 集成测试与验证边界。
- [前端开发](frontend/README.md)：管理界面入口、构建和开发配置。
- [自动部署](.github/workflows/deploy.yml) 在 `main` 推送或手动触发时运行，通过[检查](.github/workflows/check.yml)后发布到 Cloudflare Workers。PR 只执行检查。

## 系统架构

服务只做同协议转发。模型名可按渠道映射为部署名，认证头替换成渠道密钥；流式 Chat 会启用用量回传，传统 Azure 图片接口将部署名放在 URL 中。其余原生字段由上游校验，保留上游响应，不进行 Chat、Messages、Responses 之间的协议转换。

```mermaid
flowchart TB
    Client["业务客户端"]
    Browser["管理员浏览器"]
    Assets["Workers 静态资源 · public"]
    DB[("Cloudflare D1")]
    Upstream["OpenAI / Azure OpenAI / Claude"]

    subgraph Worker["Cloudflare Worker · Hono"]
        API["业务路由 /v1/*"]
        Resolve["令牌鉴权 · 当前配额 · 原生渠道匹配"]
        Pricing["价格选择 · 部署名映射"]
        Provider["五类原生处理器"]
        Transport["共享请求构造与转发 · 客户端背压 / 取消"]
        Usage["逐块解析原生 usage · 判定完成状态"]
        Billing["转发结束后写入 D1 流水并结算"]
        Admin["管理 API · x-admin-token 鉴权"]
        API --> Resolve --> Pricing --> Provider --> Transport
        Transport -. "观察响应，不改写字节" .-> Usage
        Usage --> Billing
    end

    Browser --> Assets
    Browser -->|"/api/admin/*"| Admin
    Admin <-->|"渠道 / 令牌 / 定价 / 初始化"| DB
    Client --> API
    Resolve <-->|"读取令牌、配额和渠道"| DB
    Pricing <-->|"读取全局价格"| DB
    Transport <-->|"原生请求与响应"| Upstream
    Transport -->|"原生状态、响应头与响应体"| Client
    Billing -->|"总 / 日 / 月用量原子累计"| DB
```

### 模块与路由

| 模块 | 职责 |
| --- | --- |
| `src/providers/index.ts` | 注册业务路由，选取已定价渠道，处理可重试的 HTTP 状态 |
| `src/providers/shared/channel-resolver.ts` | 校验令牌、配额和请求，筛选协议与模型匹配的渠道 |
| `src/providers/shared/provider-registry.ts` | 统一注册六条 POST 路由、允许的九种频道类型和五类用量处理器 |
| `src/providers/shared/transport.ts` | 构造上游 URL/认证头，超时、取消、背压和原文转发 |
| `src/providers/shared/sse.ts` 与用量工具 | 解析原生 SSE/JSON 用量与终止状态，不生成新协议响应 |
| `src/billing.ts` | 价格选择、费用计算、转发结束后的单次结算 |
| `src/admin/`、`src/db/` | 管理接口、数据库初始化 |
| `frontend/` → `public/` | React 管理界面，构建后由 Workers 静态资源服务提供 |

| 业务路由 | 允许的渠道类型 |
| --- | --- |
| `POST /v1/chat/completions`、`POST /v1/embeddings` | `openai`、`azure-openai` |
| `POST /v1/messages` | `claude` |
| `POST /v1/responses` | `openai-responses`、`azure-openai-responses` |
| `POST /v1/images/generations` | `openai-image`、`azure-openai-image` |
| `POST /v1/audio/speech` | `openai-audio`、`azure-openai-audio` |
| `GET /v1/models` | 列出令牌可访问且已定价的具体模型 |

### 转发与结算时序

```mermaid
sequenceDiagram
    participant C as 客户端
    participant R as 路由与渠道选择
    participant T as 共享转发层
    participant U as 上游服务
    participant B as 用量观察与计费
    participant D as D1
    C->>R: 原生 API 请求
    R->>D: 读取令牌、当前配额、渠道和价格
    D-->>R: 配置与已消费额度
    R->>T: 原生请求与渠道配置
    T->>U: 替换认证头和部署名后发送
    U-->>T: HTTP 状态与响应头
    T-->>C: 保留上游状态与响应头
    loop 客户端持续消费
        U-->>T: 响应数据块
        T->>B: 观察原生 usage / 终止事件
        T-->>C: 原始响应字节
    end
    T->>B: 转发结束，允许结算
    B->>D: 幂等写入一条流水，触发器同步更新配额
```

时序图展示已选渠道的成功转发。鉴权、配额或价格检查失败时不会调用上游；可重试的 HTTP 错误在响应交付客户端前最多尝试三个渠道。客户端取消会取消上游并结束观察；解析失败仍继续原文转发，已获得的真实用量在转发结束后结算，失败或截断不收成功请求固定费。

配额采用请求后计费：请求前不预扣、不预留，因此并发或单次大请求可能超额。待结算流水也计入配额。D1 触发器原子更新总、日、月用量，周期以请求完成时的 UTC 为准。详细规则见[转发与计费约定](#转发与计费约定)。

### 用量与请求性能

在「用量明细」中可按令牌、模型、频道和结算状态组合筛选。用量图显示费用、Token 数或计费笔数，性能图显示所选指标的逐笔平均值。每项指标只统计有测量值的记录，缺失时折线留空。缓存命中率取各笔百分比的平均值。

最近 24 小时按 UTC 小时分组，最近 7 天和 30 天按 UTC 日期分组。点击柱形或折线上的时段可查看对应流水。翻页和选择时段均保留完整周期的趋势。

展开「用量明细」中的记录，可查看鉴权与路由耗时、收到上游响应头的时间、转发总耗时、上游 HTTP 状态和重试次数。耗时均从进入代理处理开始计算，包含重试和客户端读取造成的等待，不含后台结算。网关收到非成功 HTTP 状态时会记录 Worker 日志，直接返回的上游错误不产生计费流水。

Chat、Responses 和 Claude 流式文本或工具参数增量还会记录首次输出时间。生成速度按上游报告的输出 Token 数减一，除以首末输出块的时间差估算。遇到估算用量、异常流或无法测出时间差时省略速度。输入缓存命中率是读取缓存的文本与图片 Token 占总输入的比例，缓存写入只计入分母。历史流水没有性能数据。

### 项目结构

```text
awsl-one-api/
├── src/
│   ├── admin/                    # 渠道、令牌、定价、数据库管理 API
│   ├── providers/
│   │   ├── shared/              # 鉴权、路由、传输、SSE 与用量
│   │   ├── models.ts            # 令牌可用模型列表
│   │   └── index.ts             # 业务路由与渠道重试
│   ├── billing.ts               # 请求结束后计费
│   ├── schemas.ts               # 配置与请求校验
│   ├── db/                      # D1 初始化
│   ├── model/                   # 管理 API 的 OpenAPI 响应结构
│   ├── constants.ts
│   ├── utils.ts
│   └── index.ts                 # Worker 入口、CORS、OpenAPI
├── frontend/                    # React / Vite 管理界面源码
├── public/                      # 前端构建产物
├── tests/                       # 回归测试与隔离的 Workers/D1 集成测试
├── .github/workflows/check.yml  # 测试、构建与依赖审计
├── .github/workflows/deploy.yml # 发布 Worker 与已测试的前端
├── type.d.ts                    # 共享类型
├── wrangler.toml.template       # Worker 配置模板
└── package.json
```

## 🚀 快速开始

### 环境要求

- Node.js 22.19+（回归测试使用内置 SQLite；CI 使用 Node.js 24）
- pnpm 12.31.0
- Cloudflare Workers 账户

### 安装依赖

```bash
pnpm install
pnpm -C frontend install
```

### 配置环境

1. 复制 `wrangler.toml.template` 为 `wrangler.toml` 并修改配置：

```toml
name = "awsl-one-api"
main = "src/index.ts"
compatibility_date = "2025-04-28"
compatibility_flags = ["enable_request_signal"]
routes = [
    { pattern = "your-domain.com", custom_domain = true },
]

[vars]
ADMIN_TOKEN = "your-secure-admin-token-here"

[triggers]
crons = ["*/5 * * * *"]

[assets]
directory = "public"
binding = "ASSETS"
run_worker_first = ["/api/*", "/v1/*"]
not_found_handling = "single-page-application"

[[d1_databases]]
binding = "DB"
database_name = "your-database-name"
database_id = "your-database-id"
```

1. 创建 Cloudflare D1 数据库：

```bash
wrangler d1 create awsl-one-api
```

### 本地开发

```bash
pnpm dev
```

### 部署到生产环境

#### GitHub Actions

在 GitHub 仓库的 Settings → Environments 中创建 `production`，添加三个环境 Secret。建议将该环境的部署分支限制为 `main`。

| Secret | 内容 |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | 可发布目标 Worker、配置路由、读写目标 D1 和查询 Time Travel 恢复点的 Cloudflare API Token |
| `CLOUDFLARE_ACCOUNT_ID` | 目标 Cloudflare 账户 ID |
| `WRANGLER_TOML` | 完整的生产 Wrangler TOML 文本，保留 Worker 名称、真实路由、D1 绑定、静态资源和定时任务 |

从 `wrangler.toml.template` 准备生产配置时，替换占位符并删除 `[vars]` 下的 `ADMIN_TOKEN` 示例。将 `ADMIN_TOKEN` 单独设为 Cloudflare Worker 的 Secret。首次部署新 Worker 后，先配置此 Secret 再登录管理台。请先创建 D1 数据库，并确认绑定指向目标库。工作流会初始化空库或升级受支持的旧库。

推送到 `main` 会自动运行 **Deploy**。也可在 Actions → Deploy → Run workflow 选择 `main` 手动发布。检查通过后，生产任务下载同一次运行中测试过的前端产物，执行 Wrangler 试构建，再运行 [D1 升级脚本](scripts/upgrade-d1.mjs)。脚本在变更前检查 Time Travel 恢复点，变更后核对版本、令牌用量和计费触发器，全部通过后才发布 Worker 和静态资源。发布失败不会自动回滚 D1。PR、其他分支和标签只执行检查。

#### 本地命令

确认根目录的 `wrangler.toml` 指向生产环境后执行

```bash
pnpm run deploy
```

<details>
<summary><h2>📖 使用与配置</h2></summary>

### 使用指南

#### 初始化数据库

GitHub Actions 自动执行初始化和升级。手动部署时，新库或已有 v0.0.3、v0.0.4、v0.0.5 数据库可在「数据库」执行一次「初始化」升级到 v0.0.6。v0.0.3 需保留原有周期用量表，升级会沿用日、月汇总，无法还原历史单笔请求。升级会添加手动清零时间字段，更新计费视图、触发器和索引，保留配置、已有用量和流水。升级完成后才能新增、编辑令牌或手动清零。更早的版本仍会返回 409。

1. 访问 `https://your-domain.com`
2. 使用管理员 Token 登录
3. 切换到 **📊 数据库** 标签
4. 点击 **初始化** 按钮

#### 频道配置

1. 在 Web 界面切换到 **🔗 频道管理** 标签
2. 点击 **➕ 添加频道** 按钮
3. 选择频道类型（OpenAI、Azure OpenAI、Claude、Responses）
4. 填写频道标识和配置信息（名称、端点、API 密钥、模型映射）
5. 点击 **💾 保存频道** 按钮

**提示**：系统会根据选择的频道类型自动显示相应的配置字段。

#### Token 创建和使用

1. 在 Web 界面切换到 **🔑 令牌管理** 标签
2. 点击 **➕ 添加令牌** 按钮
3. 填写令牌名称，系统会自动生成 `sk-` 开头的 Token
4. 配置允许访问的频道和配额
5. 点击 **💾 保存令牌** 按钮
6. 使用 **📋 复制** 按钮获取 Token 用于 API 调用

#### OpenAI 兼容 API

本项目提供完全兼容的 OpenAI API 接口：

```bash
curl https://your-domain.com/v1/chat/completions \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer YOUR_API_TOKEN" \
  -d '{
    "model": "gpt-6-luna",
    "messages": [
      {
        "role": "user",
        "content": "Hello, world!"
      }
    ]
  }'
```

#### Responses API（OpenAI / Azure）

```bash
curl https://your-domain.com/v1/responses \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer YOUR_API_TOKEN" \
  -d '{
    "model": "gpt-6-luna",
    "input": "Hello, Responses API!"
  }'
```

#### API 测试工具

在侧栏打开「API 测试」，输入业务令牌。选择 `GET /v1/models` 可查询该令牌有权使用且已定价的模型，无需填写请求体。其他六个端点使用 POST，支持编辑和格式化 JSON、发送请求和取消流式响应。

响应面板显示 HTTP 状态码和耗时。流式文本预览最多显示 65,536 个字符，超出后继续接收。音频和图像支持预览与下载。切换端点会保留草稿。

### 管理功能

#### Web 管理界面

访问 `https://your-domain.com` 即可使用 Web 管理界面，功能包括：

- **📊 数据库管理**：一键初始化数据库表结构
- **🔗 频道配置管理**：添加、编辑、删除 AI 服务提供商频道（支持 OpenAI、Azure OpenAI、Claude、OpenAI Responses、Azure Responses）
- **🔑 API Token 管理**：生成、管理和监控 API Token 使用情况
- **💰 定价配置**：灵活配置不同模型的定价策略
- **🧪 API 测试工具**：内置 API 测试界面，支持实时调试和错误排查

**管理界面特性**

- **现代化 UI**：响应式设计，支持桌面和移动设备
- **实时反馈**：操作结果即时显示，支持悬浮提示
- **智能表单**：自动生成 Token、JSON 格式验证、一键复制功能，根据频道类型智能显示配置字段
- **安全认证**：管理员 Token 认证，数据安全保护

### 配置说明

#### 渠道配置

目前支持以下 AI 服务提供商：

**OpenAI 配置**

```json
{
  "name": "My OpenAI Channel",
  "type": "openai",
  "endpoint": "https://api.openai.com/v1/",
  "api_key": "sk-your-openai-api-key",
  "supported_models": ["gpt-6-luna", "gpt-6.1-terra"]
}
```

**Azure OpenAI 配置**

```json
{
  "name": "My Azure OpenAI",
  "type": "azure-openai",
  "endpoint": "https://your-resource.openai.azure.com/openai/v1",
  "api_key": "your-azure-api-key",
  "supported_models": ["gpt-6-luna", "gpt-6.1-terra", "text-embedding-3-small"],
  "embedding_models": ["text-embedding-3-small"]
}
```

**Claude 配置**

```json
{
  "name": "My Claude Channel",
  "type": "claude",
  "endpoint": "https://api.anthropic.com/v1/",
  "api_key": "sk-your-claude-api-key",
  "api_version": "2023-06-01",
  "deployment_mapper": {
    "claude-3-5-sonnet-20241022": "claude-3-5-sonnet-20241022"
  }
}
```

**OpenAI Responses 配置**

```json
{
  "name": "My OpenAI Responses",
  "type": "openai-responses",
  "endpoint": "https://api.openai.com/v1/",
  "api_key": "sk-your-openai-api-key",
  "supported_models": ["gpt-6-luna", "gpt-6.1-terra"]
}
```

**Azure OpenAI Responses 配置（v1）**

```json
{
  "name": "My Azure Responses",
  "type": "azure-openai-responses",
  "endpoint": "https://your-resource.openai.azure.com/",
  "api_key": "your-azure-api-key",
  "supported_models": ["gpt-6-luna", "gpt-6.1-terra"]
}
```

**配置字段说明**：

- `name`: 频道显示名称
- `type`: 服务提供商类型（`openai`、`azure-openai`、`claude`、`openai-responses`、`azure-openai-responses`）
- `endpoint`: API 端点地址
- `api_key`: API 密钥
- `api_version`: API 版本（Azure OpenAI / Claude 可用；Azure Responses v1 请留空）
- `priority` 与 `weight` 控制候选顺序。先尝试高优先级渠道，再按同级权重分流。默认分别为 `0` 与 `1`。
- `deployment_mapper`: 模型名称映射关系（用于自定义模型名称映射）
- OpenAI 和 Azure OpenAI 混合渠道可勾选「区分对话和向量模型」。`embedding_models` 按公开模型名匹配，支持 `*`。匹配项仅用于向量，其余仅用于对话。空数组表示仅对话，省略则保留两个接口均可用的兼容行为。此设置不会扩大支持模型或令牌的授权范围。

### 当前部署与定价

以下部署名和公开模型名相同，无需设置 `deployment_mapper`。模型发现按令牌权限和价格过滤，同名模型只列一次。渠道示例中的 API 密钥应使用相应资源的密钥。

| 区域 | 渠道类型 | 接口 | 模型 |
| --- | --- | --- | --- |
| Canada East | `azure-openai` | Chat Completions | `gpt-6-luna`、`gpt-6.1-terra` |
| Canada East | `azure-openai` | Embeddings | `text-embedding-3-small` |
| Sweden Central | `azure-openai-responses` | Responses | `gpt-6-luna`、`gpt-6.1-terra` |
| Sweden Central | `azure-openai-image` | Images Generations | `gpt-image-2.6-flare`、`gpt-image-2.6-sunburst` |

Chat、向量和图片渠道使用资源主机加 `/openai/v1`，不填 API 版本。语音和 Claude 接口保留，需自行配置相应渠道和价格。

以下为 2026-12-26 核对的 [OpenAI 标准价](https://developers.openai.com/api/docs/pricing)，单位为美元 / 百万 Token，未加按次费用。实际价格由后台管理，部署代码不会重写价格表或历史流水。

| 模型 | 输入 | 读缓存 | 写入 30 分钟 | 写入 12 小时 | 输出 |
| --- | ---: | ---: | ---: | ---: | ---: |
| GPT-6 Luna | 0.10 | 0.01 | 0.125 | 0.25 | 0.50 |
| GPT-6.1 Terra | 1 | 0.05 | 1.25 | 2.50 | 5 |
| GPT-Image-2.6 两款，文本 | 5 | 1.25 | — | — | — |
| GPT-Image-2.6 两款，图片 | 8 | 2 | — | — | 30 |
| [text-embedding-3-small](https://developers.openai.com/api/docs/models/text-embedding-3-small) | 0.02 | — | — | — | — |

Luna 和 Terra 设置 `long_context_threshold=272000`、`long_input_multiplier=2`、`long_output_multiplier=1.5`。总输入含缓存读写，严格超过阈值才对整次请求应用倍率。普通输入不重复计入缓存读写。按上游报告的 `cache_write_tokens` 和 `cache_write` 计价，12 小时写入按 `cache_write_12h` 单价计费。优先使用上游 `cache_write_tokens_details` 中的时长明细，缺少明细时按 Responses 请求的 `prompt_cache_options.ttl` 区分。未配置倍率的模型仍按基础价格计费。

### Token 配置

支持详细的 Token 配置，包括名称、访问权限和配额管理：

```json
{
  "name": "用户令牌1",
  "channel_keys": ["azure-openai-1", "azure-openai-2"],
  "total_quota": 1000000
}
```

**配置字段说明**：

- `name`: Token 名称，便于管理识别
- `channel_keys`: 允许访问的频道列表，空数组表示允许所有频道
- `total_quota` 是固定方案的累计总额度。1,000,000 配额单位等于 $1，实际 Token 成本由模型定价决定。
- `daily_quota` 和 `monthly_quota` 在固定方案下可选，0 或省略表示该周期不限。固定总额度为 0 时禁止请求。

在「令牌管理」添加或编辑令牌，选择「按月订阅」，设置每月额度和重置日。例如下方配置每月 $20，每天最多 $5，每月 15 日重置。

```json
{
  "name": "月度订阅",
  "channel_keys": ["azure-east"],
  "quota_mode": "monthly",
  "total_quota": 0,
  "monthly_quota": 20000000,
  "monthly_reset_day": 15,
  "daily_quota": 5000000
}
```

月订阅要求 `monthly_quota` 大于 0，`total_quota` 设为 0。仅按月订阅可设置 `monthly_reset_day`。可选每月 1 至 28 日，或「每月最后一天」（API 使用整数 `31`），省略时默认为 1。重置时间为当日 00:00 UTC（北京时间 08:00）。月末选项自动适配平年和闰年。旧订阅原先设置的 29 或 30 日可以保持不变，改用新选项后不可再选回。余额不结转。

修改重置日后立即按新周期统计用量，包含待结算费用。单纯调额会保留当前周期用量。手动清零后，清零前完成的请求保留计费流水，即使延迟入账也不会重新占用额度。修改方案不清零累计用量。切回固定方案后，累计用量重新受总额度约束。省略 `quota_mode` 或填 `fixed` 均使用原有固定方案。此处订阅只管理令牌配额，不收取订阅费。

### 转发与计费约定

- 仅转发原生协议：`/v1/chat/completions` 和 `/v1/embeddings` 使用 OpenAI/Azure OpenAI 渠道，`/v1/messages` 使用 Claude 渠道，Responses、语音和图片各自使用对应渠道。
- 各代理 POST 请求都要求 JSON 对象和非空的 `model`，可选的 `stream` 必须是布尔值。Chat 的 `stream_options` 接受对象或 `null`。仅流式 Chat 强制设置 `include_usage: true`，保留其他选项。
- 不再支持 `claude-to-openai` 协议转换。已有记录仍可在管理界面查看、修改或删除，但不会参与转发；请改配原生渠道并让客户端使用匹配的 API。
- 请求前检查当前配额，请求结束后累计费用，不预扣、不预留额度。并发或单次大请求可能超过剩余额度，后续请求会被拦截。
- 普通请求通过一次 D1 查询获取令牌、配额、可用渠道和全局定价。转发结束后以一次写入记下一条用量流水，同一事务更新令牌行的总、日、月用量。即时结算失败时保留待结算流水，额度检查会计入这部分费用，Cron 每五分钟重放一批。全部写入重试都失败时，错误日志会记录请求 ID，该笔费用无法自动补录。
- 计价先查渠道配置，再查全局配置。每层先匹配精确的对外模型名、再匹配精确的部署名，最后按同一顺序查通配符。没有可用价格时返回 503。免费模型需显式配置零价格。
- `cache` 用于缓存读取。Claude 可分别配置 `cache_write` 和 `cache_write_1h`。图片可分别配置 `image_input`、`image_cache` 和 `image_output`。可选费率缺省时回退到对应的基础费率。上游未细分缓存的图片输入时，只有能确认归类的用量使用专用费率。`request` 是每次成功的固定费用，1,000,000 内部单位对应 $1。
- Responses 支持使用同一令牌、通过本代理创建的 `previous_response_id`，续请求固定到原渠道和上游账号，绑定保留 30 天。设置 `store: false` 不会建立新的绑定。`background` 仅接受 `false` 或 `null`，`conversation` 仅接受 `null`，均可省略。无效的续请求引用或 Responses 专用选项返回 400 和 JSON 格式的 `invalid_request_error`。
- 优先使用上游 usage；Responses 成功完成且未报告 usage 时（矛盾的缓存明细不会触发估算）、完整语音响应未提供 usage 时沿用估算。图片和语音 SSE 读取原生完成事件的 usage；截断、取消和错误流不估算，也不收成功请求固定费，但已收到的真实 usage 仍在转发结束后结算。其他缺失用量的成功响应只收取已配置的固定请求费并记录告警。HTTP 错误不计费。
- 上游返回 429、500、502、503、504 时，最多尝试三个原生协议匹配的渠道。普通 4xx、网络结果不确定及已开始交付的流不会重放。响应头等待上限 60 秒，每次上游尝试总时限 10 分钟，客户端取消会传递给上游。
- 已有配置需同步模板的 Cron 和 `enable_request_signal`，分别用于重放账单和接收客户端断开信号；见 [Cloudflare Request.signal 说明](https://developers.cloudflare.com/workers/configuration/compatibility-flags/#enable-requestsignal-for-incoming-requests)。网关拦截上游重定向并返回 502，避免将密钥转发到跳转地址。
- OpenAI/Claude 的 endpoint 可填写主机或包含路径前缀的 `/v1/` 地址；以 `#` 结尾时按完整 URL 使用。Azure 传统 API 支持资源主机或 `/openai/` 前缀，填写 `/openai/v1/` 时使用 v1 路径；Azure Responses 推荐填写资源主机，已有的 `/openai/responses` 和 `/openai/v1/responses` 路径也会归一到 v1。配置的查询参数会保留，路径以 `#` 结尾时按原地址转发。
- 九种渠道共用原生请求构造与转发层；Azure 与 OpenAI 共用同协议的响应处理，仅 URL、认证和传统 Azure 图片的 model 字段按渠道处理。流式判断依据上游 Content-Type，不依赖客户端是否传入 `stream`。

实现参考了 [New API 的结算生命周期](https://github.com/QuantumNous/new-api/blob/main/service/billing_session.go)、[渠道权重](https://github.com/QuantumNous/new-api/blob/main/model/ability.go)和[图片流用量处理](https://github.com/QuantumNous/new-api/blob/a2defd2a8256abe039e5295bd583aeb2d02f111f/relay/channel/openai/relay_image.go)和 [Magpie 的透传用量观察与终止识别](https://github.com/yetone/magpie/blob/fb2e11e288fafbc6f8eeffe44c0bba7a3e64f9ae/internal/gateway/sniff.go)。本项目保留原生响应字节，计费观察失败不阻断透传，结算等待转发结束。

### 验证

```bash
pnpm check
```

`pnpm check` 依次运行回归测试、前后端构建、真实 Workers/D1 集成测试和前端 lint。也可分别运行 `pnpm test`、`pnpm build`、`pnpm test:worker`、`pnpm -C frontend lint`。

`pnpm test:e2e` 运行桌面和手机视口的 Chromium 测试。`pnpm bench` 在本地测量代理、模型列表、流式处理和总览，详见[本地基准](tests/README.md#本地基准)。

回归测试使用内存 SQLite。集成测试通过 Miniflare 启动 workerd、隔离的临时 D1 和本地 HTTP 模拟上游，退出后清理状态。测试不读取现有 `wrangler.toml`，不访问生产数据库或真实模型。集成测试前需先构建前端。详细覆盖见 [测试说明](tests/README.md)。`pnpm deploy` 先构建再部署。

### 监控与统计

总览按 UTC 显示当前小时及前 23 小时、含今天的近 7 天或近 30 天。点击图上的时间点可查看对应计费明细。切换到「费用排行」可按频道或模型查看开销。统计来自 `billing_event`，包含待结算和估算记录。未生成计费流水的请求不会进入统计，因此不能用它计算请求成功率。令牌重置配额后历史流水仍保留。

已使用当前版本 D1 的实例可在「数据库」查看查询索引状态。若缺少索引，执行一次「初始化」可创建 `billing_event_time` 和 `billing_event_channel`，保留原有配置与流水。旧版本结构不兼容时初始化会拒绝执行。

### 核心优势

- **零配置部署**：基于 Cloudflare Workers，无需服务器维护
- **全球加速**：利用 Cloudflare 全球边缘网络，低延迟访问
- **成本优化**：按需计费，无固定服务器成本
- **高可用性**：Cloudflare 基础设施保证 99.9% 可用性
- **安全可靠**：内置 Token 认证和配额管理机制

### 安全性

- **Token 认证**：代理请求使用 `Authorization: Bearer <token>` 或 `x-api-key`，同时提供时优先读取 Authorization。`GET /v1/models` 未携带凭证时返回空列表。
- **管理员认证**：管理接口使用独立的 `x-admin-token`，可用 `GET /api/admin/auth` 验证。
- **CORS 支持**：配置跨域访问策略

### 管理控制台

控制台使用 React、Vite 和 shadcn/ui。访客可选择原生 API 端点、复制 JSON 或 cURL 示例，再打开测试台。cURL 示例从环境变量 `API_KEY` 读取业务令牌。测试台可使用 Ctrl / ⌘ + Enter 发送请求，切换端点会保留当前页内的草稿。最近五条请求体保存在本机，可在「最近请求」中清空。

管理员可用 Ctrl / ⌘ + K 快速跳转。总览中的频道和令牌可直接进入编辑器。列表按需加载，支持服务端筛选。频道和令牌默认使用列表，可切换卡片视图并记住选择。频道卡展示近七日费用，点模型可预填 API 测试请求，实际路由由令牌权限和路由规则决定。定价表按每页 20 行展示，点击「费用试算」可估算单次文本请求的费用，展开高级费率可编辑缓存写入和图像价格。新版管理接口及兼容范围见[架构说明](ARCHITECTURE.md#管理-api)。

### API 文档

Swagger UI 和 ReDoc 使用同一份 OpenAPI 3.1 文档。代理请求示例中的 `your-model` 需要替换为令牌可用的模型。文档描述网关校验的字段，其他原生字段由上游校验。

- Swagger UI: `https://your-domain.com/api/docs`
- ReDoc: `https://your-domain.com/api/redocs`
- OpenAPI JSON: `https://your-domain.com/api/openapi.json`

</details>

## 🤝 贡献

欢迎提交 Issue 和 Pull Request！

## 📄 许可证

MIT License

## 🙋‍♂️ 支持

如有问题或建议，请创建 Issue 或联系维护者。

## 架构与界面维护

- [架构图、后端文件结构与测试分层](ARCHITECTURE.md)
- [前端主题与组件约定](DESIGN.md)
- [验证命令与 E2E 说明](tests/README.md)
