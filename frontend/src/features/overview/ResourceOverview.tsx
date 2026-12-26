import { Link } from 'react-router-dom'
import {
  ChevronRight,
  Plus,
  KeyRound,
  CalendarDays,
  Cloud,
  AudioLines,
  Image,
  MessagesSquare,
  Braces,
} from 'lucide-react'
import { channelLabel } from '@/lib/channel-types'
import { quota, resetLabel } from '../tokens/quota'
import { cost } from '../usage/format'
import type { DashboardData } from '@/types'

function ResourceHeader({
  label,
  path,
  total,
}: {
  label: string
  path: string
  total: number
}) {
  return (
    <div className="flex items-center justify-between px-1 pb-2">
      <h2 className="text-[17px]">
        <Link className="flex items-center gap-2 hover:text-primary" to={path}>
          {label}
          <span className="text-sm font-normal text-muted-foreground">
            {total}
          </span>
          <ChevronRight className="size-4 text-muted-foreground" />
        </Link>
      </h2>
      <Link
        className="flex items-center gap-1 text-[13px] py-2 text-primary hover:underline"
        to={path + '?new'}
      >
        <Plus className="size-3.5" />
        添加{label}
      </Link>
    </div>
  )
}

function ChannelIcon({ type }: { type: string | null }) {
  const Icon = type?.endsWith('-audio')
    ? AudioLines
    : type?.endsWith('-image')
      ? Image
      : type?.endsWith('-responses')
        ? Braces
        : type?.startsWith('azure-')
          ? Cloud
          : MessagesSquare
  return <Icon aria-hidden className="size-[18px] shrink-0 text-primary" />
}

export function ResourceOverview({ data }: { data: DashboardData }) {
  return (
    <div className="grid gap-5 md:grid-cols-2">
      <section className="min-w-0">
        <ResourceHeader
          label="频道"
          path="/channels"
          total={data.channelCount}
        />
        <ul className="panel divide-y divide-border/70 px-4 sm:px-5">
          {data.channels.map((channel) => (
            <li key={channel.key}>
              <Link
                className="flex min-h-14 items-center gap-3 py-3 hover:text-primary"
                to={'/channels?edit=' + encodeURIComponent(channel.key)}
                title={channel.endpoint ?? channel.key}
              >
                <ChannelIcon type={channel.type} />
                <span className="min-w-0 flex-1 truncate font-medium">
                  {channel.name ?? '配置异常'}
                </span>
                <span className="shrink-0 text-[13px] text-muted-foreground">
                  {channel.type ? channelLabel(channel.type) : '需修复'}
                </span>
              </Link>
            </li>
          ))}
          {!data.channels.length && (
            <li className="py-6 text-muted-foreground">暂无频道</li>
          )}
        </ul>
      </section>
      <section className="min-w-0">
        <ResourceHeader label="令牌" path="/tokens" total={data.tokenCount} />
        <ul className="panel divide-y divide-border/70 px-4 sm:px-5">
          {data.tokens.map((token) => {
            const { used, limit, label } = quota(token)
            const Icon =
              token.quota_mode === 'monthly' ? CalendarDays : KeyRound
            return (
              <li key={token.id}>
                <Link
                  className="flex min-h-14 items-center gap-3 py-3 hover:text-primary"
                  to={'/tokens?edit=' + encodeURIComponent(token.id)}
                >
                  <Icon
                    aria-hidden
                    className="size-[18px] shrink-0 text-primary"
                  />
                  <span className="min-w-0 flex-1 truncate font-medium">
                    {token.name ?? '配置异常'}
                  </span>
                  {token.name && (
                    <span
                      className="max-w-[65%] text-[13px] text-right break-words"
                      title={
                        token.quota_mode === 'monthly'
                          ? `${resetLabel(token.monthly_reset_day)}重置`
                          : label
                      }
                    >
                      <span
                        className={
                          used >= limit
                            ? 'text-destructive'
                            : 'text-secondary-foreground'
                        }
                      >
                        {token.quota_mode === 'monthly' && '本期 '}
                        {cost(used)}
                      </span>
                      <span className="text-muted-foreground">
                        {' '}
                        / {cost(limit)}
                      </span>
                    </span>
                  )}
                </Link>
              </li>
            )
          })}
          {!data.tokens.length && (
            <li className="py-6 text-muted-foreground">暂无令牌</li>
          )}
        </ul>
      </section>
    </div>
  )
}
