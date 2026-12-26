import { channelTypes } from './channel-types'
import type {
  ChannelConfig,
  TokenConfig,
  PricingConfig,
  PricingModel,
} from '@/types'

const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
const strings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string')
const number = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value)
const decode = (value: unknown): unknown => {
  try {
    return typeof value === 'string' ? JSON.parse(value) : value
  } catch {
    return null
  }
}

export function parsePricingConfig(value: unknown): PricingConfig | null {
  const config = decode(value)
  if (!object(config)) return null
  for (const price of Object.values(config)) {
    if (!object(price) || !number(price.input) || !number(price.output))
      return null
    const threshold = price.long_context_threshold
    if (threshold !== undefined && (!Number.isSafeInteger(threshold) || Number(threshold) < 1))
      return null
    if (
      Object.values(price).some(
        (value) =>
          value !== undefined && (!number(value) || (value as number) < 0),
      )
    )
      return null
  }
  return config as PricingConfig
}

export function parseChannelConfig(value: unknown): ChannelConfig | null {
  const config = decode(value)
  if (
    !object(config) ||
    !channelTypes.some(({ value }) => value === config.type) ||
    ['name', 'endpoint', 'api_key'].some(
      (key) => typeof config[key] !== 'string',
    )
  )
    return null
  if (
    config.supported_models !== undefined &&
    !strings(config.supported_models)
  )
    return null
  if (config.embedding_models !== undefined && !strings(config.embedding_models))
    return null
  if (
    config.deployment_mapper !== undefined &&
    (!object(config.deployment_mapper) ||
      Object.values(config.deployment_mapper).some(
        (value) => typeof value !== 'string',
      ))
  )
    return null
  if (
    config.model_pricing !== undefined &&
    !parsePricingConfig(config.model_pricing)
  )
    return null
  if (
    config.api_version !== undefined &&
    typeof config.api_version !== 'string'
  )
    return null
  if (
    ['priority', 'weight'].some(
      (key) => config[key] !== undefined && !number(config[key]),
    )
  )
    return null
  return {
    ...config,
    supported_models: config.supported_models ?? [],
    deployment_mapper: config.deployment_mapper ?? {},
  } as ChannelConfig
}

export function parseTokenConfig(value: unknown): TokenConfig | null {
  const config = decode(value)
  if (
    !object(config) ||
    typeof config.name !== 'string' ||
    !number(config.total_quota)
  )
    return null
  if (!strings(config.channel_keys)) return null
  if (
    config.quota_mode !== undefined &&
    config.quota_mode !== 'fixed' &&
    config.quota_mode !== 'monthly'
  )
    return null
  if (
    config.monthly_reset_day !== undefined &&
    (config.quota_mode !== 'monthly' ||
      typeof config.monthly_reset_day !== 'number' ||
      !Number.isInteger(config.monthly_reset_day) ||
      config.monthly_reset_day < 1 ||
      config.monthly_reset_day > 31)
  )
    return null
  if (
    config.quota_mode === 'monthly' &&
    (config.total_quota !== 0 ||
      typeof config.monthly_quota !== 'number' ||
      config.monthly_quota <= 0)
  )
    return null
  if (
    ['daily_quota', 'monthly_quota'].some(
      (key) => config[key] !== undefined && !number(config[key]),
    )
  )
    return null
  return config as TokenConfig
}

export function pricingFromRows(
  rows: (PricingModel & { model: string })[],
): PricingConfig {
  const entries = rows.map(
    ({ model, ...price }) => [model.trim(), price] as const,
  )
  if (entries.some(([model]) => !model))
    throw new Error('请填写模型名称，或删除空白行')
  if (new Set(entries.map(([model]) => model)).size !== entries.length)
    throw new Error('模型名称重复，请合并重复行')
  const config = parsePricingConfig(Object.fromEntries(entries))
  if (!config) throw new Error('价格必须为非负有限数字，且包含输入和输出单价')
  return config
}
