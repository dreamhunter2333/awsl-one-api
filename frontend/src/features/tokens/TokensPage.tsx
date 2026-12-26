import { ConfirmAction } from '@/components/ui/alert-dialog'
import { Link } from 'react-router-dom'
import { RotateCcw } from 'lucide-react'
import { admin } from '@/api/admin'
import { useAdminMutation } from '@/api/queries'
import { ResourceList } from '@/components/admin/ResourceList'
import { Button } from '@/components/ui/button'
import { cost, usageLink } from '@/features/usage/format'
import type { TokenSummary } from '@/types'
import { lazy } from 'react'
import { quota, resetLabel } from './quota'
const TokenEditor = lazy(() => import('./TokenEditor'))

function available(row: TokenSummary) {
  const { used, limit } = quota(row)
  const remaining = limit - used
  if (remaining <= 0) return '已用尽'
  const monthly = row.monthly_quota
    ? row.monthly_quota - row.monthly_usage
    : Infinity
  const daily = row.daily_quota ? row.daily_quota - row.daily_usage : Infinity
  if (monthly <= 0) return '本月已用尽'
  if (daily <= 0) return '今日已用尽'
  if (daily < Math.min(remaining, monthly)) return '今日可用 ' + cost(daily)
  if (monthly < remaining) return '本月可用 ' + cost(monthly)
  return '剩余 ' + cost(remaining)
}

function Quotas({ row }: { row: TokenSummary }) {
  if (!row.name) return <p className="text-destructive">需修复配置</p>
  const limits = [
    quota(row),
    { label: '今日', used: row.daily_usage, limit: row.daily_quota },
    ...(row.quota_mode === 'monthly'
      ? []
      : [{ label: '本月', used: row.monthly_usage, limit: row.monthly_quota }]),
  ]
  return (
    <div className="min-w-32 space-y-3 text-xs">
      {limits.map(({ label, used, limit }, i) => {
        if (i !== 0 && !limit) return null
        return (
          <div key={label}>
            <p className="mb-1.5 flex flex-wrap justify-between gap-1">
              <span className="text-muted-foreground">
                {label}
                {i === 0 &&
                  row.quota_mode === 'monthly' &&
                  ` · ${resetLabel(row.monthly_reset_day)}重置`}
              </span>
              <span className={used >= limit ? 'text-destructive' : ''}>
                {used >= limit && '已用尽 · '}
                {cost(used)} / {cost(limit)}
              </span>
            </p>
            <progress
              aria-label={row.name + ' ' + label}
              className="w-full h-1.5"
              data-full={used >= limit}
              value={limit ? Math.min(used, limit) : 1}
              max={limit || 1}
            />
          </div>
        )
      })}
    </div>
  )
}

function QuotaLink({ row }: { row: TokenSummary }) {
  if (!row.name) return <span className="text-destructive">需修复配置</span>
  const { label, used, limit } = quota(row)
  return (
    <Link
      to={usageLink({ token: row.id })}
      aria-label={'查看用量 ' + (row.name || row.displayKey)}
      title="查看用量明细"
      className="block text-[13px] hover:text-primary"
    >
      <span className="mb-1 block text-xs text-muted-foreground">
        <span>{label}</span>
        {row.quota_mode === 'monthly' &&
          ` · ${resetLabel(row.monthly_reset_day)}重置`}
        {' · '}
        {available(row)}
      </span>
      <span className={used >= limit ? 'text-destructive' : ''}>
        {cost(used)}
      </span>
      <span className="text-muted-foreground"> / {cost(limit)}</span>
      <progress
        className="mt-2 h-1.5 w-full max-w-52"
        data-full={used >= limit}
        aria-label="配额使用率"
        value={limit ? Math.min(used, limit) : 1}
        max={limit || 1}
      />
    </Link>
  )
}

export default function TokensPage() {
  const reset = useAdminMutation('tokens', admin.resetUsage, '已用额度已重置')
  return (
    <ResourceList<TokenSummary>
      resource="tokens"
      load={({ filter, ...search }, signal) =>
        admin.tokens(
          {
            ...search,
            scope:
              filter === 'restricted' || filter === 'all' ? filter : undefined,
          },
          signal,
        )
      }
      filters={[
        { value: 'all', label: '全部频道' },
        { value: 'restricted', label: '指定频道' },
      ]}
      editor={TokenEditor}
      card={(row) => (
        <div className="space-y-4">
          <div className="flex justify-between text-xs text-muted-foreground">
            {row.name && (
              <span>
                {row.channels ? row.channels + ' 个频道' : '全部频道'}
              </span>
            )}
            {row.name && (
              <span className="font-medium text-primary">{available(row)}</span>
            )}
          </div>
          <Quotas row={row} />
        </div>
      )}
      columns={
        <>
          <th className="hidden md:table-cell">访问范围</th>
          <th>方案与已用额度</th>
        </>
      }
      cells={(row) => (
        <>
          <td>
            <span className="text-[13px] text-secondary-foreground">
              {!row.name
                ? '需修复'
                : row.channels
                  ? row.channels + ' 个频道'
                  : '全部频道'}
            </span>
          </td>
          <td>
            <QuotaLink row={row} />
          </td>
        </>
      )}
      actions={(row) => (
        <ConfirmAction
          title="重置已用额度？"
          description={
            '将清零「' +
            (row.name || row.displayKey) +
            '」的累计、当日和当前月度周期用量，保留计费流水。'
          }
          action="重置"
          destructive
          onConfirm={() => reset.mutate(row.id)}
        >
          <Button
            variant="ghost"
            size="icon"
            aria-label={'重置 ' + (row.name || '令牌') + ' 额度'}
            title="重置额度"
            disabled={reset.isPending}
          >
            <RotateCcw />
          </Button>
        </ConfirmAction>
      )}
    />
  )
}
