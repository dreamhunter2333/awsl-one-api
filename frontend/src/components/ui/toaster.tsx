import { CheckCircle, AlertCircle, AlertTriangle, Info, X } from 'lucide-react'
import { useToast } from './use-toast'
import { cn } from '@/lib/utils'

const toastConfig = {
  success: { color: 'text-primary', Icon: CheckCircle },
  error: { color: 'text-destructive', Icon: AlertCircle },
  warning: { color: 'text-warning', Icon: AlertTriangle },
  info: { color: 'text-primary', Icon: Info },
} as const

export function Toaster() {
  const { toasts, removeToast } = useToast()
  return (
    <div
      aria-live="polite"
      aria-relevant="additions"
      className="pointer-events-none fixed top-2 left-1/2 z-[60] flex w-max max-w-[calc(100%-2rem)] -translate-x-1/2 flex-col gap-2 sm:max-w-md lg:top-auto lg:bottom-5"
    >
      {toasts.map((toast) => {
        const { Icon, color } = toastConfig[toast.type]
        return (
          <div
            key={toast.id}
            role="status"
            className="pointer-events-auto hidden last:flex lg:flex items-center gap-2 rounded-full border border-foreground/10 bg-card/90 backdrop-blur-xl pl-4 pr-2 py-1.5 text-foreground shadow-lg"
          >
            <Icon className={cn('h-5 w-5 shrink-0', color)} />
            <span className="min-w-0 flex-1 break-words text-sm leading-6">
              {toast.message}
            </span>
            <button
              type="button"
              onClick={() => removeToast(toast.id)}
              aria-label="关闭通知"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md hover:opacity-70"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )
      })}
    </div>
  )
}
