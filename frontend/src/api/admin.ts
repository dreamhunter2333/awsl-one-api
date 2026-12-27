import type { UsageReport, UsageLogs, UsageTrends, UsageOptions } from '../../../src/usage'
import type {
  ChannelSearch,
  TokenSearch,
  ChannelSummary,
  TokenSummary,
  Page,
  Detail,
  ChannelConfig,
  TokenConfig,
  DbStatus,
  PricingConfig,
  DashboardData,
} from '@/types'
import { currentToken, logout } from '../features/session/session'
import { ApiError, failure, send } from './http'

async function request(
  path: string,
  method: 'GET' | 'POST' | 'DELETE',
  signal?: AbortSignal,
  body?: unknown,
) {
  const token = currentToken()
  if (!token) throw new ApiError('请先登录', 401)
  const headers = new Headers({ 'x-admin-token': token })
  if (body !== undefined) headers.set('Content-Type', 'application/json')
  const response = await send('/api/admin/' + path, {
    headers,
    signal,
    method,
    body: JSON.stringify(body),
  })
  if (response.status === 401) {
    if (currentToken() === token && !signal?.aborted) logout()
    throw new ApiError('认证已过期，请重新登录', 401)
  }
  if (response.status === 403) throw new ApiError('没有权限执行此操作', 403)
  if (response.status === 404) throw new ApiError('请求的资源不存在', 404)
  if (response.status === 500) throw new ApiError('服务器内部错误', 500)
  if (!response.ok) throw await failure(response)
  return response
}

async function read<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await request(path, 'GET', signal)
  const { data } = await response.json()
  if (data == null) throw new ApiError('管理接口未返回数据', response.status)
  return data
}

export type Resource = 'channels' | 'tokens'
export type Change<T> = { key: string; id?: string; config: T }
async function search<T>(
  resource: Resource,
  input: ChannelSearch | TokenSearch,
  signal: AbortSignal,
): Promise<Page<T>> {
  const response = await request(resource + '/search', 'POST', signal, input)
  return (await response.json()).data
}

export const admin = {
  channels: (input: ChannelSearch, signal: AbortSignal) =>
    search<ChannelSummary>('channels', input, signal),
  tokens: (input: TokenSearch, signal: AbortSignal) =>
    search<TokenSummary>('tokens', input, signal),
  detail: (resource: Resource, id: string, signal?: AbortSignal) =>
    read<Detail>('catalog/' + resource + '/' + encodeURIComponent(id), signal),
  saveChannel: ({ key, config }: Change<ChannelConfig>) =>
    request('channel/' + encodeURIComponent(key), 'POST', undefined, config),
  saveToken: ({ id, key, config }: Change<TokenConfig>) =>
    request('tokens', 'POST', undefined, id ? { id, config } : { key, config }),
  remove: (resource: Resource, id: string) =>
    request(
      (resource === 'channels' ? 'channel/' : 'tokens/') +
        encodeURIComponent(id),
      'DELETE',
    ),
  resetUsage: (id: string) =>
    request('tokens/' + encodeURIComponent(id) + '/reset', 'POST'),
  report: (days: string, signal: AbortSignal) =>
    read<UsageReport>('usage?days=' + encodeURIComponent(days), signal),
  usageOptions: (days: string, signal: AbortSignal) =>
    read<UsageOptions>('usage/options?days=' + encodeURIComponent(days), signal),
  trends: (filters: string, signal: AbortSignal) =>
    read<UsageTrends>('usage/trends?' + filters, signal),
  logs: (filters: string, signal: AbortSignal) =>
    read<UsageLogs>('usage/events?' + filters, signal),
  dashboard: (signal: AbortSignal) => read<DashboardData>('dashboard', signal),
  channelKeys: (signal: AbortSignal) => read<string[]>('channel_keys', signal),
  pricing: (signal: AbortSignal) => read<PricingConfig>('pricing', signal),
  savePricing: (config: PricingConfig) =>
    request('pricing', 'POST', undefined, config),
  database: (signal: AbortSignal) => read<DbStatus>('db_status', signal),
  initialize: async () => {
    const response = await request('db_initialize', 'POST')
    return (await response.json()).data as string
  },
}
