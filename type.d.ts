type CloudflareBindings = {
    DB: D1Database;
    ASSETS: Fetcher;
    ADMIN_TOKEN: string;
}

type HonoCustomType = {
    "Bindings": CloudflareBindings;
}

// 数据库表行的基础结构
type BaseDbRow = {
    created_at: string;
    updated_at: string;
}

// channel_config 表的行结构
type ChannelConfigRow = BaseDbRow & {
    key: string;
    value: string; // JSON 字符串，解析后为 ChannelConfig 类型
}

// api_token 表的行结构
type ApiTokenRow = BaseDbRow & {
    key: string;
    value: string; // JSON 字符串，解析后为 ApiTokenData 类型
    usage: number;
    billing_id: string;
    daily_usage?: number;
    monthly_usage?: number;
}

type ChannelType =
    | "azure-openai"
    | "openai"
    | "azure-openai-audio"
    | "openai-audio"
    | "azure-openai-image"
    | "openai-image"
    | "claude"
    | "openai-responses"
    | "azure-openai-responses"
    | undefined
    | null;

type ChannelConfig = {
    name: string;
    type: ChannelType;
    endpoint: string;
    api_key: string;
    api_version?: string;
    priority?: number;
    weight?: number;
    supported_models?: string[];
    deployment_mapper: Record<string, string>;
    model_pricing?: Record<string, ModelPricing>;
}

type Usage = {
    prompt_tokens?: number,
    completion_tokens?: number,
    total_tokens?: number,
    cached_tokens?: number,
    cache_write_tokens?: number,
    cache_write_1h_tokens?: number,
    image_input_tokens?: number,
    image_cached_tokens?: number,
    image_output_tokens?: number,
}

type UsageTracker = {
    save: (usage: Usage, estimated?: boolean) => Promise<void>;
    complete: () => Promise<void>;
    fail: () => void;
}

type CommonResponse = {
    success?: boolean;
    message?: string;
    data?: any;
}

type ModelPricing = {
    input: number;
    output: number;
    cache?: number;
    cache_write?: number;
    cache_write_1h?: number;
    image_input?: number;
    image_cache?: number;
    image_output?: number;
    request?: number;
}

type ApiTokenData = {
    name: string;
    channel_keys: string[];
    total_quota: number;
    daily_quota?: number;
    monthly_quota?: number;
}
