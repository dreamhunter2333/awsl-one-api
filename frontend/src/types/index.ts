import type { ModelPricing } from '../../../src/schemas'
export type {
  ChannelConfig,
  TokenConfig,
  DashboardData,
} from '../../../src/schemas'
export type {
  ChannelSearch,
  TokenSearch,
  ChannelSummary,
  TokenSummary,
} from '../../../src/catalog'
export type Detail = { key: string; value: string | null }
export type Page<T> = { total: number; items: T[] }

export type PricingModel = ModelPricing
export type PricingConfig = Record<string, PricingModel>

type DbTableStatus = {
  name: string
  exists: boolean
}

export type DbStatus = {
  version: string | null
  expectedVersion: string
  isCurrent: boolean
  usageIndexes: DbTableStatus[]
  tables: DbTableStatus[]
  counts: {
    channels: number | null
    tokens: number | null
    settings: number | null
    pendingBilling: number | null
  }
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

interface JsonTestResponse {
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
  [key: string]: unknown
}

export type TestResponse =
  | JsonTestResponse
  | AudioTestResponse
  | ImageTestResponse
  | string
  | null
