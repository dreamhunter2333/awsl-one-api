import { Link } from 'react-router-dom'
import { cost, count, usageLink } from '../usage/format'
import { Play } from 'lucide-react'
import { channelTest } from '@/lib/endpoints'
import { Button } from '@/components/ui/button'
import { admin } from '@/api/admin'
import { ResourceList } from '@/components/admin/ResourceList'
import { channelTypes, channelLabel } from '@/lib/channel-types'
import type { ChannelSummary, ChannelConfig } from '@/types'
import { lazy } from 'react'
const ChannelEditor = lazy(() => import('./ChannelEditor'))

function Week({ row }: { row: ChannelSummary }) {
  const peak = Math.max(...row.week)
  const total = row.week.reduce((sum, day) => sum + day, 0)
  return (
    <Link
      to={usageLink({ channel: row.id })}
      className="flex items-end gap-3 group"
    >
      <div className="flex-1 min-w-0">
        <span className="text-xs text-muted-foreground">
          近 7 天 · {count(row.records)} 笔
        </span>
        <p className="text-xl font-semibold tracking-tight group-hover:text-primary break-all">
          {cost(total)}
        </p>
      </div>
      <div className="flex h-10 gap-1 items-end">
        {row.week.map((day, i) => (
          <span
            key={i}
            title={(6 - i ? 6 - i + ' 天前' : '今天') + ' UTC · ' + cost(day)}
            style={{ height: peak ? (100 * day) / peak + '%' : 0 }}
            className={
              'w-2.5 min-h-[3px] rounded-sm ' +
              (!day
                ? 'bg-border'
                : day === peak
                  ? 'bg-primary'
                  : 'bg-primary/40')
            }
          />
        ))}
      </div>
    </Link>
  )
}

export default function ChannelsPage() {
  return (
    <ResourceList<ChannelSummary>
      resource="channels"
      load={({ filter, ...search }, signal) =>
        admin.channels(
          {
            ...search,
            type: filter ? (filter as ChannelConfig['type']) : undefined,
          },
          signal,
        )
      }
      filters={channelTypes}
      editor={ChannelEditor}
      card={(row) =>
        row.type ? (
          <div className="space-y-4">
            <div>
              <p className="text-xs font-medium text-primary">
                {channelLabel(row.type)}
              </p>
              <p
                className="mt-1 font-mono text-xs text-muted-foreground truncate"
                title={row.endpoint ?? undefined}
              >
                {row.endpoint}
              </p>
            </div>
            <Week row={row} />
            <div className="flex flex-wrap gap-1.5">
              {row.modelPreview.map((model) => (
                <Link
                  to={channelTest(row.type!, [model], row.embeddingPreview)}
                  aria-label={'在测试台打开 ' + model}
                  key={model}
                  className="rounded bg-muted px-2 py-1 text-xs truncate font-mono hover:text-primary"
                  title={model}
                >
                  {model}
                </Link>
              ))}
              {row.models > 3 && (
                <span className="text-xs py-1">+{row.models - 3}</span>
              )}
              {!row.models && (
                <span className="text-xs text-muted-foreground">
                  未配置模型
                </span>
              )}
            </div>
            <div className="flex items-center gap-3 text-xs text-muted-foreground">
              <span>{row.models} 个模型</span>
              <span className="ml-auto">优先级 {row.priority}</span>
              <span>权重 {row.weight}</span>
            </div>
          </div>
        ) : (
          <p className="text-destructive">需修复配置</p>
        )
      }
      actions={(row) =>
        row.type && (
          <Button
            variant="ghost"
            size="icon"
            title="在测试台打开"
            className="text-secondary-foreground"
            asChild
          >
            <Link
              to={channelTest(row.type, row.modelPreview, row.embeddingPreview)}
              aria-label={'测试 ' + row.name}
            >
              <Play />
            </Link>
          </Button>
        )
      }
      columns={
        <>
          <th>类型</th>
          <th className="hidden md:table-cell">模型</th>
          <th>近 7 天费用</th>
        </>
      }
      cells={(row) => (
        <>
          <td className="text-[13px] text-secondary-foreground">
            {row.type ? channelLabel(row.type) : '需修复'}
          </td>
          <td className="hidden md:table-cell">
            <div className="flex gap-1 items-center text-[13px] text-secondary-foreground">
              <span
                className="max-w-44 truncate"
                title={row.modelPreview.join('、')}
              >
                {row.modelPreview[0] ?? '—'}
              </span>
              {row.models > 1 && (
                <span className="text-muted-foreground">+{row.models - 1}</span>
              )}
            </div>
          </td>
          <td>
            <Link
              to={usageLink({ channel: row.id })}
              aria-label={'查看用量 ' + (row.name || row.id)}
              title="查看用量明细"
              className="text-[13px] hover:text-primary hover:underline"
            >
              <span className="text-muted-foreground md:hidden">近 7 天 </span>
              {cost(row.week.reduce((sum, day) => sum + day, 0))}
            </Link>
          </td>
        </>
      )}
    />
  )
}
