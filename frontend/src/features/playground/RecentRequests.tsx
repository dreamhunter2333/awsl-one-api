import { ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import type { useComposer } from './useComposer'

type Props = Pick<
  ReturnType<typeof useComposer>,
  'busy' | 'choose' | 'clear' | 'history'
>
export function RecentRequests({
  busy: isLoading,
  choose,
  clear,
  history,
}: Props) {
  if (!history.length) return null
  return (
    <details className="group border-t p-4">
      <summary className="flex cursor-pointer list-none items-center gap-2 text-sm font-medium [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-4 text-muted-foreground group-open:rotate-90" />
        最近请求
      </summary>
      <div className="space-y-1">
        {history.map((item) => (
          <button
            key={`${item.createdAt}-${item.endpoint}`}
            type="button"
            disabled={isLoading}
            onClick={() => choose(item.endpoint, item.requestBody)}
            className="flex w-full items-center justify-between gap-3 rounded-md px-2 py-1.5 text-left text-xs hover:bg-muted"
          >
            <span className="truncate font-mono">{item.endpoint}</span>
            <span
              className={cn(
                'font-mono',
                item.statusCode >= 200 && item.statusCode < 300
                  ? 'text-primary'
                  : 'text-destructive',
              )}
            >
              {item.statusCode} · {item.responseTime}ms
            </span>
          </button>
        ))}
      </div>
      <Button variant="link" size="sm" onClick={clear} disabled={isLoading}>
        清空历史
      </Button>
    </details>
  )
}
