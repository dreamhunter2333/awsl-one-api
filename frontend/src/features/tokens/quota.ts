import type { TokenSummary } from '@/types'

export function resetLabel(day: number) {
  return day === 31 ? '每月最后一天' : `每月 ${day} 日`
}

export function quota(
  token: Pick<
    TokenSummary,
    'quota_mode' | 'total_quota' | 'monthly_quota' | 'usage' | 'monthly_usage'
  >,
) {
  if (token.quota_mode === 'monthly')
    return {
      label: '按月订阅',
      used: token.monthly_usage,
      limit: token.monthly_quota,
    }
  return { label: '固定额度', used: token.usage, limit: token.total_quota }
}
