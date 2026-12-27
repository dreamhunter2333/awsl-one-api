import { useLayoutEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useSearchParams } from 'react-router-dom'
import { RefreshCw, ChevronDown, X } from 'lucide-react'
import { admin } from '@/api/admin'
import { PageContainer } from '@/components/ui/page-container'
import { Trends } from './Trends'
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

function Filter({
  label, value, items, all, change,
}: {
  label: string
  value: string
  items: { id: string; name: string }[]
  all: string
  change: (value: string) => void
}) {
  const current = items.find(item => item.id === value)
  return (
    <Select value={'v' + value} onValueChange={next => change(next.slice(1))}>
      <SelectTrigger aria-label={label} className="filter-field text-[13px]">
        <SelectValue>{current?.name || value || all}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="v">{all}</SelectItem>
        {items.map(item => (
          <SelectItem key={item.id} value={'v' + item.id} className="break-all">
            {item.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

export default function UsagePage() {
  const [params, setParams] = useSearchParams()
  const days = params.get('days') || '7'
  const pageParam = params.get('page')
  const page = Number(pageParam || 1)
  const search = params.toString()
  const period = new URLSearchParams(params)
  period.delete('page')
  period.delete('bucket')
  const scope = period.toString()
  const options = useQuery({
    queryKey: ['usage', 'options', days],
    queryFn: ({ signal }) => admin.usageOptions(days, signal),
  })
  const trends = useQuery({
    queryKey: ['usage', 'trends', scope],
    queryFn: ({ signal }) => admin.trends(scope, signal),
  })
  const query = useQuery({
    queryKey: ['usage', 'events', search],
    queryFn: ({ signal }) => admin.logs(search, signal),
  })
  const { data } = query
  const bucket = params.get('bucket')
  useLayoutEffect(() => {
    if (!bucket && !pageParam) {
      document.getElementById('main-content')?.scrollTo(0, 0)
    } else if (!query.isPending) {
      document.getElementById('usage-events')?.scrollIntoView({ block: 'start' })
    }
  }, [bucket, pageParam, query.isPending])
  const tokens = options.data?.tokens ?? []
  const filters = [
    {
      key: 'token', label: '令牌', all: '全部令牌',
      items: tokens.map(({ id, name }, i) => ({
        id,
        name: name && name !== tokens[i - 1]?.name && name !== tokens[i + 1]?.name
          ? name : (name || '已删除') + ' · ' + id.slice(-6),
      })),
    },
    {
      key: 'model', label: '模型名称', all: '全部模型',
      items: options.data?.models.map(id => ({ id, name: id })) ?? [],
    },
    {
      key: 'channel', label: '频道标识', all: '全部频道',
      items: options.data?.channels.map(id => ({ id, name: id })) ?? [],
    },
    {
      key: 'status', label: '计费状态', all: '全部记录',
      items: [
        { id: 'settled', name: '已结算' },
        { id: 'pending', name: '待结算' },
        { id: 'estimated', name: '估算用量' },
      ],
    },
  ]
  function update(fields: Record<string, string>) {
    const next = new URLSearchParams(params)
    next.delete('page')
    for (const [name, value] of Object.entries(fields))
      if (value) next.set(name, value)
      else next.delete(name)
    setParams(next)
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
            disabled={query.isFetching || trends.isFetching || options.isFetching}
            onClick={() => {
              void query.refetch()
              void trends.refetch()
              void options.refetch()
            }}
          >
            <RefreshCw />
          </Button>
        </>
      }
    >
      <div className="mb-4 flex items-center gap-2">
        <div className="grid min-w-0 flex-1 grid-cols-2 gap-2 md:grid-cols-4">
          {filters.map(({ key, ...filter }) => (
            <Filter
              {...filter}
              key={key}
              value={params.get(key) ?? ''}
              change={value => update({ [key]: value, bucket: '' })}
            />
          ))}
        </div>
        <Button
          variant="ghost"
          disabled={!bucket && !filters.some(({ key }) => params.has(key))}
          onClick={() => setParams({ days })}
        >
          重置
        </Button>
      </div>
      {options.isError && <p role="alert" className="mb-4 text-destructive">筛选选项加载失败，请刷新重试。</p>}
      {trends.isError ? (
        <p className="panel p-5 text-destructive" role="alert">趋势加载失败，请刷新重试。</p>
      ) : (
        <Trends data={trends.data} selected={bucket} select={bucket => update({ bucket })} />
      )}
      <div id="usage-events" className="panel mt-5 overflow-hidden">
        <div className="panel-bar text-[13px]">
          <h2 className="text-base">计费记录</h2>
          {bucket && (
            <button
              className="flex items-center gap-1 rounded-md bg-accent px-2 py-1 text-xs text-accent-foreground"
              onClick={() => update({ bucket: '' })}
              aria-label="清除时段筛选"
            >
              {bucket.replace('T', ' ')}{bucket.includes('T') && ':00'} UTC
              <X className="size-3 shrink-0" />
            </button>
          )}
          {data && (
            <span className="ml-auto">
              共 {count(data.count)} 笔 · 合计{' '}
              <b className="text-primary">{cost(data.cost)}</b>
            </span>
          )}
        </div>
        <div className="border-t" />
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
