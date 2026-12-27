import { useQuery } from '@tanstack/react-query'
import { useSearchParams } from 'react-router-dom'
import { RefreshCw, ChevronDown, Search, X } from 'lucide-react'
import { admin } from '@/api/admin'
import { PageContainer } from '@/components/ui/page-container'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Period } from './period'
import { cost, count } from './format'
import type { RequestMetrics, UsageLogs } from '../../../../src/usage'

const names: Record<string, string> = {
  total_tokens: '总 Token 数',
  prompt_tokens: '文本输入',
  completion_tokens: '文本输出',
  cached_tokens: '缓存读取',
  cache_write_tokens: '写入缓存',
  cache_write_1h_tokens: '其中 1 小时缓存',
  cache_write_12h_tokens: '其中 12 小时缓存',
  image_input_tokens: '图像输入',
  image_output_tokens: '图像输出',
  image_cached_tokens: '图像缓存',
}
function PerformanceDetails({ data }: { data: RequestMetrics }) {
  const values = [
    ['总耗时', count(data.duration_ms) + ' ms'],
    ['鉴权与路由', count(data.routing_ms) + ' ms'],
    ['收到响应头', count(data.headers_ms) + ' ms'],
    ['首个输出', data.first_token_ms != null && count(data.first_token_ms) + ' ms'],
    ['生成速度（约）', data.tokens_per_second != null && count(data.tokens_per_second) + ' tokens/s'],
    ['输入缓存命中率', data.cache_hit_percent != null && data.cache_hit_percent + '%'],
    ['上游状态', 'HTTP ' + data.status + (data.failed ? ' · 响应异常' : '')],
    ['重试次数', count(data.retries)],
  ] as const
  return (
    <dl className="flex flex-wrap gap-x-8 gap-y-3 border-t pt-4 tabular-nums">
      {values.map(([label, value]) =>
        value && (
          <div key={label}>
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="mt-1 text-sm font-semibold">{value}</dd>
          </div>
        ),
      )}
    </dl>
  )
}

const columns =
  'grid grid-cols-2 gap-x-4 gap-y-2 md:grid-cols-[1.15fr_1.25fr_1fr_1fr_5rem_1fr_1rem] items-center'
function Events({ items }: { items: UsageLogs['items'] }) {
  return (
    <div className="divide-y">
      <div
        className={
          columns +
          ' usage-heading hidden md:grid'
        }
      >
        {['时间 (UTC)', '模型', '频道', '令牌', '结算状态', '费用'].map(
          (label) => (
            <span className="last:text-right" key={label}>
              {label}
            </span>
          ),
        )}
      </div>
      {items.map((row) => (
        <details key={row.id} className="group">
          <summary
            className={
              columns +
              ' relative list-none cursor-pointer hover:bg-muted/50 group-open:bg-muted/50 focus-visible:-outline-offset-2 px-4 py-3.5 sm:px-5 text-[13px] [&::-webkit-details-marker]:hidden'
            }
          >
            <time
              dateTime={row.occurred_at}
              className="text-xs text-muted-foreground"
            >
              {row.occurred_at.slice(5, 19).replace('T', ' ')}
            </time>
            <span
              title={row.model}
              className="truncate font-medium max-md:mr-5"
            >
              {row.model}
            </span>
            <code title={row.channel} className="truncate text-xs">
              <span className="md:hidden font-sans text-muted-foreground">
                频道 ·{' '}
              </span>
              {row.channel}
            </code>
            <span title={row.name ?? row.token_id} className="truncate">
              <span className="md:hidden text-muted-foreground">令牌 · </span>
              {row.name ?? '已删除或不可用'}
            </span>
            <span
              className={
                row.settled_at ? 'text-muted-foreground' : 'text-warning'
              }
            >
              {row.settled_at ? '已结算' : '待结算'}
              {!!row.estimated && (
                <span className="ml-1 text-warning text-xs">估算</span>
              )}
            </span>
            <span className="font-medium break-all md:text-right">
              {cost(row.cost)}
            </span>
            <ChevronDown className="size-4 text-muted-foreground group-open:rotate-180 max-md:absolute max-md:right-4 max-md:top-4" />
          </summary>
          <div className="bg-muted/50 px-4 pb-4 sm:px-5 text-xs space-y-3">
            {row.metrics && <PerformanceDetails data={row.metrics} />}
            <dl className="flex flex-wrap gap-x-8 gap-y-3 border-t pt-4">
              {row.usage ? (
                Object.entries(row.usage).map(([key, value]) => (
                  <div key={key}>
                    <dt className="text-muted-foreground">
                      {names[key] ?? key}
                    </dt>
                    <dd className="mt-1 text-sm font-semibold">
                      {count(value)}
                    </dd>
                  </div>
                ))
              ) : (
                <div>上游未提供用量</div>
              )}
            </dl>
            <div className="flex flex-wrap gap-x-6 gap-y-2 break-all text-muted-foreground">
              <span>
                计费 ID <code>{row.id}</code>
              </span>
              <span>
                令牌 ID <code>{row.token_id}</code>
              </span>
              {row.settled_at && <span>结算时间 {row.settled_at} UTC</span>}
            </div>
          </div>
        </details>
      ))}
    </div>
  )
}

export default function UsagePage() {
  const [params, setParams] = useSearchParams()
  const days = params.get('days') || '7'
  const page = Number(params.get('page') || 1)
  const search = params.toString()
  const query = useQuery({
    queryKey: ['usage', 'events', search],
    queryFn: ({ signal }) => admin.logs(search, signal),
  })
  const { data } = query
  function update(fields: Record<string, string>) {
    const next = new URLSearchParams(params)
    next.delete('page')
    for (const [name, value] of Object.entries(fields))
      if (value) next.set(name, value)
      else next.delete(name)
    setParams(next)
    document.getElementById('main-content')?.scrollTo(0, 0)
  }
  return (
    <PageContainer
      title="用量明细"
      actions={
        <>
          <Period days={days} change={(days) => update({ days, bucket: '' })} />
          <Button
            size="icon"
            variant="outline"
            aria-label="刷新明细"
            disabled={query.isFetching}
            onClick={() => query.refetch()}
          >
            <RefreshCw />
          </Button>
        </>
      }
    >
      <div className="panel overflow-hidden">
        <form
          key={search}
          className="p-4 flex items-center gap-2 flex-wrap"
          onSubmit={(e) => {
            e.preventDefault()
            const f = new FormData(e.currentTarget)
            const status = String(f.get('status') ?? '')
            update({
              model: String(f.get('model')).trim(),
              channel: String(f.get('channel')).trim(),
              status: status === 'any' ? '' : status,
            })
          }}
        >
          <Input
            name="channel"
            className="filter-field min-w-36 flex-1"
            aria-label="频道标识"
            placeholder="频道标识"
            maxLength={512}
            defaultValue={params.get('channel') ?? ''}
          />
          <Input
            name="model"
            className="filter-field min-w-36 flex-1"
            aria-label="模型名称"
            placeholder="模型名称"
            maxLength={512}
            defaultValue={params.get('model') ?? ''}
          />
          <Select name="status" defaultValue={params.get('status') || 'any'}>
            <SelectTrigger
              aria-label="计费状态"
              className="w-auto max-sm:flex-1"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="any">全部记录</SelectItem>
              <SelectItem value="settled">已结算</SelectItem>
              <SelectItem value="pending">待结算</SelectItem>
              <SelectItem value="estimated">估算用量</SelectItem>
            </SelectContent>
          </Select>
          <Button type="submit">
            <Search />
            查询
          </Button>
          <Button variant="ghost" type="reset" onClick={() => setParams({})}>
            重置
          </Button>
        </form>
        <div className="border-t flex flex-wrap items-center gap-3 px-5 py-3 text-[13px]">
          {['token', 'bucket'].map(
            (key) =>
              params.has(key) && (
                <button
                  key={key}
                  className="bg-accent text-accent-foreground rounded-md px-2 py-1 flex items-center gap-1 text-xs break-all"
                  onClick={() => update({ [key]: '' })}
                >
                  {key === 'token' ? '令牌 ID ' : 'UTC '}
                  {params.get(key)}
                  <X className="size-3 shrink-0" />
                </button>
              ),
          )}
          {data && (
            <span className="ml-auto">
              共 {count(data.count)} 笔 · 合计{' '}
              <b className="text-primary">{cost(data.cost)}</b>
            </span>
          )}
        </div>
        {query.isError ? (
          <p className="text-center text-destructive py-12" role="alert">
            无法读取明细，请重置筛选或刷新重试。
          </p>
        ) : !data ? (
          <p role="status" className="text-center py-12">
            正在读取明细…
          </p>
        ) : data.items.length ? (
          <Events items={data.items} />
        ) : (
          <p className="text-center py-12 text-muted-foreground">
            没有符合条件的计费记录
          </p>
        )}
        {data && (page > 1 || data.count > data.pageSize) && (
          <div className="border-t p-3 flex justify-end items-center gap-4 text-xs">
            <Button
              size="sm"
              variant="outline"
              disabled={page === 1}
              onClick={() => update({ page: String(page - 1) })}
            >
              上一页
            </Button>
            第 {page} 页
            <Button
              size="sm"
              variant="outline"
              disabled={page * data.pageSize >= data.count}
              onClick={() => update({ page: String(page + 1) })}
            >
              下一页
            </Button>
          </div>
        )}
      </div>
    </PageContainer>
  )
}
