export interface Channel {
  key: string
  value: string | ChannelConfig
  usage?: number
}

export interface ChannelConfig {
  name: string
  type: 'openai' | 'azure-openai' | 'openai-audio' | 'azure-openai-audio' | 'openai-image' | 'azure-openai-image' | 'claude' | 'openai-responses' | 'azure-openai-responses'
  endpoint: string
  api_key: string
  api_version?: string
  priority?: number
  weight?: number
  supported_models: string[]
  deployment_mapper: Record<string, string>
  model_pricing?: PricingConfig
}

export interface Token {
  key: string
  value: string | TokenConfig
  usage?: number
  daily_usage?: number
  monthly_usage?: number
}

export interface TokenConfig {
  name: string
  channel_keys?: string[]
  total_quota: number
  daily_quota?: number
  monthly_quota?: number
}

export interface PricingModel {
  input: number
  output: number
  cache?: number
  cache_write?: number
  cache_write_1h?: number
  image_input?: number
  image_cache?: number
  image_output?: number
  request?: number
}

export type PricingConfig = Record<string, PricingModel>

export interface ApiResponse<T = any> {
  data?: T
  error?: string
  message?: string
}

export interface AudioTestResponse {
  object: 'audio'
  contentType: string
  size: number
  url: string
  filename: string
}

export interface ImageTestResponse {
  object: 'image'
  contentType: string
  count: number
  url: string
  filename: string
  usage?: {
    input_tokens?: number
    output_tokens?: number
    total_tokens?: number
    prompt_tokens?: number
    completion_tokens?: number
  }
}

export interface JsonTestResponse {
  id?: string
  model?: string
  choices?: Array<{
    message?: {
      role: string
      content: string
    }
    text?: string
  }>
  usage?: {
    prompt_tokens?: number
    completion_tokens?: number
    total_tokens?: number
  }
  [key: string]: any
}

export type TestResponse = JsonTestResponse | AudioTestResponse | ImageTestResponse | string | null
