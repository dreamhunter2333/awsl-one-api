import { useState } from 'react'
import { cn } from '@/lib/utils'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import type { UsageTrends } from '../../../../src/usage'
import { cost, count } from './format'

const usage = {
  cost: '计费金额',
  tokens: 'Token 用量',
  count: '计费笔数',
}
const performance = {
  duration_ms: '总耗时',
  first_token_ms: '首个输出',
  tokens_per_second: '生成速度',
  cache_hit_percent: '缓存命中率',
  routing_ms: '鉴权与路由',
  headers_ms: '收到响应头',
}
type Metric = keyof UsageTrends['summary']

function format(metric: Metric, value: number) {
  if (metric === 'cost') return cost(value)
  if (metric === 'count' || metric === 'tokens') return count(value)
  const unit = metric === 'cache_hit_percent' ? '%' : metric === 'tokens_per_second' ? ' tokens/s' : ' ms'
  return count(Math.round(value * 10) / 10) + unit
}

function time(label: string) {
  return label.length === 13 ? label.slice(11) + ':00' : label.slice(5).replace('-', '/')
}

type Props = {
  data?: UsageTrends
  selected: string | null
  select: (label: string) => void
}

function Chart({ data, selected, select, line }: Props & { line: boolean }) {
  const title = line ? '性能趋势' : '用量趋势'
  const [metric, setMetric] = useState<Metric>(line ? 'duration_ms' : 'cost')
  const series = data?.series ?? []
  const summary = data?.summary
  const n = series.length
  const ticks = n === 7 ? [0, 1, 2, 3, 4, 5, 6] : [0, 1, 2, 3, 4].map(i => Math.round(i * (n - 1) / 4))
  const amount = summary?.[metric]
  const peak = Math.max(...series.map(row => row[metric] ?? 0))
  const magnitude = 10 ** Math.floor(Math.log10(peak || 1))
  const max = metric === 'cache_hit_percent' ? 100 : Math.ceil((peak || 1) / magnitude) * magnitude
  const x = (index: number) => ((index + 0.5) * 100) / n
  const y = (value: number) => 100 - (100 * value) / max
  const path = line && series.map((row, i) => {
    const value = row[metric]
    if (value == null) return ''
    return (series[i - 1]?.[metric] == null ? 'M' : 'L') + x(i) + ' ' + y(value)
  }).join(' ')

  return (
    <section aria-label={title} className="panel min-w-0 p-4 sm:p-5">
      <header className="flex items-center justify-between gap-2">
        <h2 className="text-base">{title}</h2>
        <Select value={metric} onValueChange={key => setMetric(key as Metric)}>
          <SelectTrigger
            aria-label={title + '指标'}
            className="filter-field h-8 w-auto rounded-full text-[13px] text-primary"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent align="end">
            {Object.entries(line ? performance : usage).map(([key, name]) => (
              <SelectItem value={key} key={key}>{name}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </header>
      <div className="mt-2 flex flex-wrap items-baseline gap-x-2">
        <strong className="break-all text-2xl font-semibold tracking-tight">
          {amount == null ? '—' : format(metric, amount)}
        </strong>
        <span className="text-xs text-muted-foreground">
          {line ? '逐笔平均' : '周期合计'}{n > 0 && (n === 24 ? ' · 每小时 UTC' : ' · 每日 UTC')}
        </span>
      </div>
      {amount == null || !summary?.count ? (
        <p className="grid h-44 place-items-center text-sm text-muted-foreground sm:h-52">
          {!summary ? '正在读取趋势…' : summary.count ? '此时段暂无该项测量数据' : '此时段暂无计费记录'}
        </p>
      ) : (
        <div className="mt-6 mb-7 flex gap-2">
          <div className="@container relative flex h-32 min-w-0 flex-1 sm:h-40">
            <div className="absolute inset-0 flex flex-col justify-between" aria-hidden>
              {[0, 1, 2, 3, 4].map(i => (
                <div key={i} className="border-t border-dashed last:border-solid" />
              ))}
            </div>
            {path && (
              <svg aria-hidden viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 size-full overflow-visible text-primary">
                <path d={path} fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
              </svg>
            )}
            {series.map((row, i) => {
              const value = row[metric]
              const active = selected === row.label
              const text = value == null ? '无测量数据' : format(metric, value)
              return (
                <button
                  type="button"
                  key={row.label}
                  aria-label={row.label + ' UTC · ' + text + ' · 查看明细'}
                  aria-pressed={active}
                  onClick={() => select(active ? '' : row.label)}
                  className="group relative flex min-w-0 flex-1 items-end justify-center hover:bg-primary/5 focus-visible:bg-primary/5 aria-pressed:bg-primary/10"
                >
                  {value != null && (line ? (
                    <span
                      className="absolute size-2 -translate-y-1/2 rounded-full border-[1.5px] border-primary bg-card group-hover:bg-primary group-aria-pressed:bg-primary"
                      style={{ top: y(value) + '%' }}
                    />
                  ) : (
                    <span
                      className="w-[60%] max-w-9 rounded-t-[4px] bg-linear-to-b from-[#2997ff] to-action"
                      style={{ height: (value * 100) / max + '%', minHeight: value ? 2 : 0 }}
                    />
                  ))}
                  <span
                    className={cn(
                      'pointer-events-none absolute z-10 hidden whitespace-nowrap rounded-lg bg-foreground px-2.5 py-1.5 text-xs text-background shadow-lg group-hover:block group-focus-visible:block',
                      value != null && y(value) < 50 ? 'bottom-1' : 'top-1',
                      i < n / 2 ? 'left-0' : 'right-0',
                    )}
                  >
                    {n === 24 && time(row.label.slice(0, 10)) + ' '}{time(row.label)} UTC<br />{text}
                  </span>
                  {ticks.includes(i) && (
                    <span className={cn(
                      'absolute top-full mt-2 whitespace-nowrap text-[10px] text-muted-foreground sm:text-[11px]',
                      n === 7 && i % 2 === 1 && '@max-[14rem]:hidden',
                      i === 0 && n > 7 && 'left-0',
                      i === n - 1 && n > 7 && 'right-0',
                    )}>
                      {time(row.label)}
                    </span>
                  )}
                </button>
              )
            })}
          </div>
          <div className="-my-1.5 flex flex-col justify-between text-[10px] leading-3 text-muted-foreground sm:text-[11px]" aria-hidden>
            {[1, 0.5, 0].map(ratio => (
              <span key={ratio}>{format(metric, max * ratio)}</span>
            ))}
          </div>
        </div>
      )}
    </section>
  )
}

export function Trends(props: Props) {
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Chart {...props} line={false} />
      <Chart {...props} line />
    </div>
  )
}
