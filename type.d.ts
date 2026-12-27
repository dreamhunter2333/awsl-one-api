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

type ChannelConfig = import("./src/schemas").ChannelConfig;
type ChannelType = ChannelConfig["type"];
type ModelPricing = import("./src/schemas").ModelPricing;

type Usage = import("./src/cost").Usage;

type UsageTracker = {
    output: () => void;
    flushChunk: () => void;
    save: (usage: Usage, estimated?: boolean) => Promise<void>;
    complete: () => Promise<void>;
    fail: () => void;
}

type CommonResponse = {
    success?: boolean;
    message?: string;
    data?: any;
}
