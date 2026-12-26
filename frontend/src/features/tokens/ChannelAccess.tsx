import { useState } from 'react'
import { Check } from 'lucide-react'
import { useQuery } from '@tanstack/react-query'
import { queries } from '@/api/queries'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'

export function ChannelAccess({
  selected,
  onChange,
}: {
  selected: string[]
  onChange: (keys: string[]) => void
}) {
  const [term, setTerm] = useState('')
  const channels = useQuery(queries.channelKeys)
  const checked = new Set(selected)
  const keys = new Set([...(channels.data ?? []), ...selected])
  const visible = [...keys].filter((key) =>
    key.toLowerCase().includes(term.trim().toLowerCase()),
  )
  return (
    <section className="py-5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-1">
        <h3>频道访问权限</h3>
        <p className="text-xs text-muted-foreground">
          {checked.size
            ? '已选择 ' + checked.size + ' 个频道'
            : '未指定频道，允许访问全部频道'}
        </p>
      </div>
      {channels.isError ? (
        <p role="alert">
          频道读取失败
          <Button variant="link" onClick={() => channels.refetch()}>
            重试
          </Button>
        </p>
      ) : channels.isPending ? (
        <p role="status">正在读取频道…</p>
      ) : (
        <>
          {keys.size > 6 && (
            <Input
              aria-label="筛选可访问频道"
              placeholder="输入频道标识"
              value={term}
              onChange={(e) => setTerm(e.target.value)}
            />
          )}
          <div className="grid gap-2 sm:grid-cols-2">
            {visible.map((key) => (
              <label
                key={key}
                className="flex min-w-0 cursor-pointer items-center gap-2.5 rounded-lg px-3 py-2.5 hover:bg-muted has-checked:bg-accent has-checked:text-accent-foreground"
              >
                <span className="relative grid size-5 shrink-0 place-content-center">
                  <input
                    type="checkbox"
                    className="peer absolute inset-0 size-5 cursor-pointer appearance-none rounded-full border border-muted-foreground/50 checked:border-action checked:bg-action forced-colors:appearance-auto"
                    checked={checked.has(key)}
                    onChange={(event) =>
                      onChange(
                        event.target.checked
                          ? [...selected, key]
                          : selected.filter((k) => k !== key),
                      )
                    }
                  />
                  <Check
                    aria-hidden
                    className="relative size-3.5 text-white pointer-events-none invisible peer-checked:visible forced-colors:hidden"
                  />
                </span>
                <span className="break-all">{key}</span>
              </label>
            ))}
            {!visible.length && (
              <p>{keys.size ? '没有匹配的频道' : '暂无可用频道'}</p>
            )}
          </div>
        </>
      )}
    </section>
  )
}
