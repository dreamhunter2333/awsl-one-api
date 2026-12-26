import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Search, CornerDownLeft } from 'lucide-react'
import { groups } from '@/app/routes'
import { useSession } from '@/features/session/session'
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog'
import { cn } from '@/lib/utils'

export function QuickNav({ mobile = false }: { mobile?: boolean }) {
  const [open, setOpen] = useState(false)
  const [term, setTerm] = useState('')
  const [index, setIndex] = useState(0)
  const admin = useSession((s) => s.status === 'admin')
  const navigate = useNavigate()
  function start() {
    setTerm('')
    setIndex(0)
    setOpen(true)
  }
  useEffect(() => {
    if (mobile) return
    function shortcut(event: KeyboardEvent) {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'k')
        return
      if (
        document.querySelector(
          '[role="dialog"],[role="alertdialog"],[role="listbox"]',
        )
      )
        return
      event.preventDefault()
      start()
    }
    document.addEventListener('keydown', shortcut)
    return () => document.removeEventListener('keydown', shortcut)
  }, [mobile])
  const items = groups
    .filter((group) => admin || !group.admin)
    .flatMap((group) => group.items)
    .filter((item) =>
      (item.title + ' ' + item.path)
        .toLowerCase()
        .includes(term.trim().toLowerCase()),
    )
  function go(path: string) {
    setOpen(false)
    navigate(path)
  }
  return (
    <>
      <button
        type="button"
        aria-label="快速跳转"
        onClick={start}
        className={cn(
          'items-center text-muted-foreground hover:text-foreground',
          mobile
            ? 'size-9 justify-center min-[355px]:flex hidden'
            : 'mx-3 mb-2 flex gap-2 rounded-xl bg-foreground/[.065] px-3 py-2 text-[13px] shadow-[inset_0_1px_2px_#0000000b]',
        )}
      >
        <Search className="size-4" />
        {!mobile && (
          <>
            快速跳转
            <kbd className="ml-auto text-xs font-sans">
              {/Mac/.test(navigator.platform) ? '⌘ K' : 'Ctrl K'}
            </kbd>
          </>
        )}
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="gap-2 p-3 grid-rows-[auto_minmax(0,1fr)] overflow-hidden">
          <DialogTitle className="sr-only">快速跳转</DialogTitle>
          <DialogDescription className="sr-only">
            用上下键选择，按回车打开页面
          </DialogDescription>
          <div className="flex items-center gap-3 border-b pb-3 pl-2 pr-8">
            <Search className="size-4 text-muted-foreground" />
            <input
              role="combobox"
              aria-label="搜索页面"
              aria-controls="page-results"
              aria-expanded="true"
              aria-activedescendant={items[index] ? 'page-' + index : undefined}
              className="h-9 min-w-0 flex-1 text-base focus-visible:outline-none"
              placeholder="搜索页面或路径"
              value={term}
              onChange={(e) => {
                setTerm(e.target.value)
                setIndex(0)
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || !items.length) return
                if (e.key === 'Enter') {
                  go(items[index].path)
                  return
                }
                if (!['ArrowUp', 'ArrowDown'].includes(e.key)) return
                e.preventDefault()
                const next =
                  (index + items.length + (e.key === 'ArrowDown' ? 1 : -1)) %
                  items.length
                setIndex(next)
                document
                  .getElementById('page-' + next)
                  ?.scrollIntoView({ block: 'nearest' })
              }}
            />
          </div>
          <div
            role="listbox"
            className="overflow-y-auto overscroll-contain"
            id="page-results"
            aria-label="页面"
          >
            {items.map(({ title, path, icon: Icon, tint }, i) => (
              <button
                key={path}
                role="option"
                type="button"
                tabIndex={-1}
                id={'page-' + i}
                aria-selected={index === i}
                onMouseMove={() => setIndex(i)}
                onClick={() => go(path)}
                className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 aria-selected:bg-accent aria-selected:text-accent-foreground"
              >
                <span className={cn('app-icon size-6', tint)}>
                  <Icon className="size-4" />
                </span>
                {title}
                <code className="text-xs text-muted-foreground">{path}</code>
                {index === i && <CornerDownLeft className="ml-auto size-4" />}
              </button>
            ))}
            {!items.length && (
              <p className="p-6 text-center text-muted-foreground">
                没有匹配的页面
              </p>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}
