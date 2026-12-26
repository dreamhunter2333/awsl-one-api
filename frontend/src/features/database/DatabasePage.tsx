import { ConfirmAction } from '@/components/ui/alert-dialog'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { admin } from '@/api/admin'
import { queries, useAdminMutation } from '@/api/queries'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'

import {
  RefreshCw,
  Database as DatabaseIcon,
  Table2,
  CircleCheck,
  CircleAlert,
} from 'lucide-react'
import { PageContainer } from '@/components/ui/page-container'
import { cn } from '@/lib/utils'

const tableLabels: Record<string, string> = {
  channel_config: '频道配置',
  api_token: 'API 令牌',
  settings: '系统设置',
  billing_event_channel: '频道费用索引',
  billing_event_time: '计费时间索引',
  billing_event_token_time: '令牌账期索引',
  billing_event_pending: '待结算索引',
  billing_event: '计费流水',
  response_route: 'Responses 渠道绑定',
}

const formatCount = (value: number | null | undefined) => {
  if (value == null) return '不可用'
  return value.toLocaleString()
}

const formatTime = (timestamp: number) => {
  return new Intl.DateTimeFormat('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(timestamp)
}

export default function Database() {
  const statusQuery = useQuery(queries.database)
  const initMutation = useAdminMutation(
    'database',
    admin.initialize,
    '数据库初始化成功',
  )
  const status = statusQuery.data
  const missingIndex = status?.usageIndexes?.some((index) => !index.exists)
  const isHealthy =
    status?.isCurrent && status.tables.every((table) => table.exists)
  const statusLabel = statusQuery.isLoading
    ? '检测中'
    : isHealthy
      ? '正常'
      : '需处理'

  const metrics = [
    ['频道', formatCount(status?.counts.channels), '/channels'],
    ['令牌', formatCount(status?.counts.tokens), '/tokens'],
    ['设置项', formatCount(status?.counts.settings)],
    [
      '待结算账单',
      formatCount(status?.counts.pendingBilling),
      '/usage?days=30&status=pending',
    ],
  ]

  return (
    <PageContainer
      title="数据库管理"
      actions={
        <>
          <Button
            variant="outline"
            size="sm"
            onClick={() => statusQuery.refetch()}
            disabled={statusQuery.isFetching || initMutation.isPending}
          >
            <RefreshCw
              className={cn(statusQuery.isFetching && 'animate-spin')}
            />
            刷新
          </Button>
          <ConfirmAction
            title="初始化数据库？"
            description="创建缺少的表和索引，并更新数据库结构。"
            action="初始化"
            onConfirm={() => initMutation.mutate(undefined)}
          >
            <Button size="sm" disabled={initMutation.isPending}>
              {initMutation.isPending ? '初始化中…' : '初始化'}
            </Button>
          </ConfirmAction>
        </>
      }
    >
      <div className="space-y-5">
        <div className="panel">
          <div className="flex flex-wrap items-center gap-3 p-5">
            <DatabaseIcon className="size-5 text-primary" />
            <h2 className="text-base">Cloudflare D1</h2>
            <Badge variant={isHealthy ? 'success' : 'warning'}>
              {statusLabel}
            </Badge>
            <span className="text-xs text-muted-foreground">
              当前版本 {status?.version || '—'} · 目标版本{' '}
              {status?.expectedVersion || '—'}
            </span>
          </div>
          {statusQuery.isError ? (
            <p role="alert" className="mb-4 px-5 text-sm text-destructive">
              状态读取失败，请刷新重试。
            </p>
          ) : (
            !statusQuery.isLoading &&
            !isHealthy && (
              <p role="alert" className="mb-4 px-5 text-sm text-warning">
                数据库结构需要更新，请执行初始化补齐。
              </p>
            )
          )}
          {isHealthy && missingIndex && (
            <p className="px-5 pb-4 text-sm text-warning">
              缺少用量查询索引，执行初始化可补齐索引并保留已有数据。
            </p>
          )}
          <dl className="grid grid-cols-2 gap-y-5 border-t py-5 sm:grid-cols-4 sm:divide-x">
            {metrics.map(([label, value, path]) => (
              <div key={label} className="px-5">
                <dt className="text-xs text-muted-foreground">{label}</dt>
                <dd className="mt-1 text-2xl font-semibold tabular-nums">
                  {path ? (
                    <Link
                      to={path}
                      title={
                        label === '待结算账单'
                          ? '查看近 30 天待结算明细'
                          : '查看' + label
                      }
                      className="hover:text-primary"
                    >
                      {value}{' '}
                      <span className="text-sm text-muted-foreground">↗</span>
                    </Link>
                  ) : (
                    value
                  )}
                </dd>
              </div>
            ))}
          </dl>
        </div>
        <section className="panel">
          <h2 className="panel-bar text-base">表结构与用量索引</h2>
          <div className="divide-y px-5">
            {[...(status?.tables ?? []), ...(status?.usageIndexes ?? [])].map(
              (table) => (
                <div
                  key={table.name}
                  className="flex items-center gap-3 py-4 text-sm"
                >
                  <Table2 className="size-4 text-muted-foreground" />
                  <div className="min-w-0 flex-1 sm:grid sm:grid-cols-2 sm:items-center">
                    {tableLabels[table.name] || table.name}
                    <p className="mt-1 font-mono text-xs text-muted-foreground sm:mt-0">
                      {table.name}
                    </p>
                  </div>
                  <span
                    className={cn(
                      'flex items-center gap-1.5 text-[13px]',
                      table.exists ? 'text-primary' : 'text-warning',
                    )}
                  >
                    {table.exists ? (
                      <CircleCheck className="size-4" />
                    ) : (
                      <CircleAlert className="size-4" />
                    )}
                    {table.exists ? '已就绪' : '缺失'}
                  </span>
                </div>
              ),
            )}
            {!status?.tables.length && (
              <p className="py-8 text-sm text-muted-foreground">
                {statusQuery.isLoading ? '正在检测表结构…' : '暂无状态数据'}
              </p>
            )}
          </div>
        </section>
        {(initMutation.isError || initMutation.isSuccess) && (
          <section aria-live="polite">
            <h2 className="mb-3 text-sm font-medium">
              最近初始化结果 · {initMutation.isError ? '失败' : '成功'} ·{' '}
              {formatTime(initMutation.submittedAt)}
            </h2>
            <pre className="code-panel max-h-64 overflow-auto whitespace-pre-wrap">
              {initMutation.error?.message || initMutation.data}
            </pre>
          </section>
        )}
      </div>
    </PageContainer>
  )
}
