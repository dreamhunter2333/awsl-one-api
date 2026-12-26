import { useState, Suspense, type ComponentType } from 'react'
import { DeferredView } from '@/app/DeferredView'
import { useQuery } from '@tanstack/react-query'
import { admin, type Resource } from '@/api/admin'
import type { Detail } from '@/types'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog'

export type EditorProps = {
  item: Detail | null
  id: string | null
  close: () => void
}

export function DetailDrawer({
  resource,
  id,
  close,
  editor: Editor,
}: Omit<EditorProps, 'item'> & {
  resource: Resource
  editor: ComponentType<EditorProps>
}) {
  const query = useQuery({
    queryKey: ['detail', resource, id],
    enabled: id !== null,
    gcTime: 0,
    staleTime: Infinity,
    queryFn: ({ signal }) => admin.detail(resource, id!, signal),
  })
  const [trigger] = useState(() => document.activeElement)
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <DialogContent
        className="h-dvh max-h-none w-full max-w-[620px] grid-rows-[auto_minmax(0,1fr)] gap-0 rounded-none sm:h-auto sm:max-h-[90dvh] sm:w-[calc(100%-3rem)] sm:rounded-[26px] p-0 overflow-hidden"
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          if (trigger instanceof HTMLElement)
            trigger.focus({ preventScroll: true })
        }}
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          if (event.currentTarget instanceof HTMLElement)
            event.currentTarget.focus()
        }}
        onPointerDownOutside={(event) => event.preventDefault()}
      >
        <div className="flex h-14 items-center justify-center px-12 sm:justify-start sm:px-5">
          <DialogTitle>
            {id ? '编辑' : '添加'}
            {resource === 'channels' ? '频道' : '令牌'}
          </DialogTitle>
          <DialogDescription className="sr-only">
            编辑配置后保存或取消
          </DialogDescription>
        </div>
        <Suspense
          fallback={
            <p role="status" className="p-6">
              正在加载编辑器…
            </p>
          }
        >
          {id === null ? (
            <DeferredView>
              <Editor id={null} item={null} close={close} />
            </DeferredView>
          ) : query.isError ? (
            <div role="alert" className="p-6">
              {query.error.message}
              <Button variant="link" onClick={() => query.refetch()}>
                重试
              </Button>
            </div>
          ) : query.data ? (
            <DeferredView>
              <Editor id={id} item={query.data} close={close} />
            </DeferredView>
          ) : (
            <p role="status" className="p-6">
              正在读取配置…
            </p>
          )}
        </Suspense>
      </DialogContent>
    </Dialog>
  )
}
