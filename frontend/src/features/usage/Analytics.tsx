import { Link, useSearchParams } from 'react-router-dom'
import { ArrowUpRight } from 'lucide-react'
import type { UsageReport } from '../../../../src/usage'
import { cn } from '@/lib/utils'
import { cost, count, usageLink } from './format'

const metrics = [
  { key: 'cost', title: '计费金额' },
  { key: 'count', title: '计费记录' },
  { key: 'tokens', title: 'Token 用量' },
  { key: 'pending', title: '待结算' },
] as const
type Metric = (typeof metrics)[number]['key']

function Trend({
  series,
  metric,
  days,
}: {
  series: UsageReport['series']
  metric: Metric
  days: string
}) {
  const peak = Math.max(...series.map((row) => row[metric]))
  const scale = Math.pow(10, Math.floor(Math.log10(peak || 1)))
  const step = peak ? (Math.ceil((peak / scale) * 2.5) * scale) / 10 : 1
  const max = metric === 'cost' ? Math.max(step, 1) * 4 : Math.ceil(step) * 4
  const fmt = metric === 'cost' ? cost : count
  const n = series.length
  return (
    <div className="mt-6 flex gap-2 pb-6">
      <div className="relative my-2 flex min-w-0 flex-1">
        <div
          className="pointer-events-none absolute inset-0 flex flex-col justify-between"
          aria-hidden
        >
          {[0, 1, 2, 3, 4].map((i) => (
            <div className="border-t border-dashed last:border-solid" key={i} />
          ))}
        </div>
        {series.map(({ label, ...values }, i) => {
          const text =
            label.length === 13
              ? label.slice(11) + ':00'
              : label.slice(5).replace('-', '/')
          return (
            <Link
              key={label}
              aria-label={
                label + ' UTC · ' + fmt(values[metric]) + ' · 查看明细'
              }
              to={usageLink({
                days,
                bucket: label,
                ...(metric === 'pending' ? { status: 'pending' } : {}),
              })}
              className="group relative flex min-w-0 flex-1 items-end justify-center border-l border-dashed border-border/55 last:border-r hover:bg-primary/5 focus-visible:bg-primary/5"
            >
              <span
                style={{ height: (values[metric] / max) * 100 + '%' }}
                className="w-[56%] max-w-12 rounded-t-[5px] bg-linear-to-b from-[#2997ff] to-action group-hover:brightness-110"
              />
              <span
                className={cn(
                  'absolute z-10 top-1 hidden group-hover:block group-focus-visible:block pointer-events-none whitespace-nowrap text-xs rounded-md bg-foreground text-background p-2 shadow-lg',
                  i < n / 2 ? 'left-0' : 'right-0',
                )}
              >
                {text} UTC
                <br />
                {fmt(values[metric])}
              </span>
              {(i % Math.ceil(n / 6) === 0 || n === 7) && (
                <span
                  className={cn(
                    'absolute top-full mt-2 whitespace-nowrap text-[10px] sm:text-[11px] text-muted-foreground',
                    i === 0 && n > 7 ? 'left-0' : 'left-1/2 -translate-x-1/2',
                  )}
                >
                  {text}
                </span>
              )}
            </Link>
          )
        })}
      </div>
      <div className="flex h-44 flex-col justify-between text-[10px] sm:h-52 sm:text-[11px] text-muted-foreground">
        {[4, 3, 2, 1, 0].map((i) => (
          <span key={i}>{fmt((i * max) / 4)}</span>
        ))}
      </div>
    </div>
  )
}

export function Analytics({
  report,
  days,
}: {
  report: UsageReport
  days: string
}) {
  const [params, setParams] = useSearchParams()
  const metric =
    metrics.find((m) => m.key === params.get('metric'))?.key ?? 'cost'
  const ranking = params.has('by')
  const group = params.get('by') === 'model' ? 'model' : 'channel'
  function select(name: string, value: string) {
    const next = new URLSearchParams(params)
    if (value) next.set(name, value)
    else next.delete(name)
    setParams(next, { replace: true })
  }
  const { series } = report
  const sum = (key: Metric | 'estimated') =>
    series.reduce((a, row) => a + row[key], 0)
  const ranks = group === 'channel' ? report.channels : report.models
  return (
    <section className="panel p-4 sm:px-6 sm:py-5" aria-label="用量分析">
      <div className="flex flex-wrap gap-2 items-center justify-between text-sm">
        <div className="segmented">
          {['用量趋势', '费用排行'].map((label, index) => {
            const active = ranking === Boolean(index)
            return (
              <button
                key={label}
                aria-pressed={active}
                onClick={() => select('by', index ? group : '')}
              >
                {label}
              </button>
            )
          })}
        </div>
        <Link
          className="flex items-center gap-1 text-[13px] text-primary hover:underline"
          to={usageLink({
            days,
            ...(!ranking && metric === 'pending' ? { status: 'pending' } : {}),
          })}
        >
          查看明细
          <ArrowUpRight className="size-3.5" />
        </Link>
      </div>
      {ranking ? (
        <div className="mt-5 min-h-72">
          <div className="segmented">
            {(['channel', 'model'] as const).map((g) => (
              <button
                key={g}
                aria-pressed={group === g}
                onClick={() => select('by', g)}
              >
                {g === 'channel' ? '按频道' : '按模型'}
              </button>
            ))}
          </div>
          <ol className="mt-3 divide-y">
            {ranks.map(({ label, cost: value, count: amount }, i) => (
              <li key={label}>
                <Link
                  to={usageLink({ days, [group]: label })}
                  className="flex items-center gap-3 py-4 hover:text-primary"
                >
                  <span className="text-xs text-muted-foreground">{i + 1}</span>
                  <span
                    className="min-w-0 flex-1 truncate font-medium"
                    title={label}
                  >
                    {label}
                  </span>
                  <progress
                    aria-label={label + ' 费用'}
                    value={value}
                    max={ranks[0].cost || 1}
                    className="hidden sm:block w-1/3 h-1"
                  />
                  <span className="w-16 text-right text-xs text-muted-foreground">
                    {count(amount)} 笔
                  </span>
                  <span className="sm:w-32 text-right">{cost(value)}</span>
                </Link>
              </li>
            ))}
          </ol>
          {!ranks.length && (
            <p className="text-center py-12 text-muted-foreground">
              暂无费用排行
            </p>
          )}
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-y-4 gap-x-3 sm:grid-cols-4 pt-5">
            {metrics.map(({ key, title }) => (
              <button
                key={key}
                aria-pressed={metric === key}
                onClick={() => select('metric', key)}
                className="group min-w-0 text-left rounded-xl p-2 sm:px-3 aria-pressed:bg-accent/70 hover:bg-muted"
              >
                <span
                  className={cn(
                    'flex items-center gap-2 text-[13px] text-muted-foreground group-hover:text-primary',
                    metric === key && 'text-primary',
                  )}
                >
                  {title}
                  {metric === key && (
                    <span className="size-1.5 rounded-full bg-primary" />
                  )}
                </span>
                <span
                  className={cn(
                    'block mt-1 text-[21px] md:text-[27px] leading-tight tracking-tight font-semibold break-all',
                    metric === key ? 'text-primary' : 'text-foreground',
                  )}
                >
                  {key === 'cost' ? cost(sum(key)) : count(sum(key))}
                </span>
              </button>
            ))}
          </div>
          {sum('count') ? (
            <Trend series={series} days={days} metric={metric} />
          ) : (
            <div className="grid h-44 place-content-center text-center gap-3 text-muted-foreground">
              此时段暂无计费记录
              <Link to="/api-test" className="text-primary">
                发起 API 测试 ↗
              </Link>
            </div>
          )}
        </>
      )}
      <div className="mt-3 flex justify-between text-xs text-muted-foreground">
        <span>UTC · {days === '1' ? '按小时' : '按天'}</span>
        {sum('estimated') > 0 && (
          <Link
            to={usageLink({ days, status: 'estimated' })}
            className="hover:text-primary"
          >
            含 {sum('estimated')} 笔估算记录 ↗
          </Link>
        )}
      </div>
    </section>
  )
}
