import type { ReactElement } from 'react'
import * as AlertDialog from '@radix-ui/react-alert-dialog'
import { Button } from './button'

type Props = {
  children: ReactElement
  title: string
  description: string
  action: string
  destructive?: boolean
  onConfirm: () => void
}

export function ConfirmAction({
  children,
  title,
  description,
  action,
  destructive,
  onConfirm,
}: Props) {
  return (
    <AlertDialog.Root>
      <AlertDialog.Trigger asChild>{children}</AlertDialog.Trigger>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="fixed inset-0 z-50 bg-black/20 backdrop-blur-[3px]" />
        <AlertDialog.Content
          data-slot="alert-dialog-content"
          className="fixed left-1/2 top-1/2 z-50 grid max-h-[90dvh] w-[min(23rem,calc(100%-2rem))] -translate-x-1/2 -translate-y-1/2 gap-2 overflow-auto overscroll-contain rounded-[24px] border border-foreground/10 bg-card p-5 text-center shadow-2xl"
        >
          <AlertDialog.Title className="text-lg">{title}</AlertDialog.Title>
          <AlertDialog.Description className="text-sm leading-6 text-muted-foreground [overflow-wrap:anywhere]">
            {description}
          </AlertDialog.Description>
          <div className="mt-3 grid grid-cols-2 gap-3">
            <AlertDialog.Cancel asChild>
              <Button variant="outline">取消</Button>
            </AlertDialog.Cancel>
            <AlertDialog.Action asChild>
              <Button
                className={
                  destructive
                    ? 'bg-destructive text-destructive-foreground'
                    : ''
                }
                onClick={onConfirm}
              >
                {action}
              </Button>
            </AlertDialog.Action>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  )
}
