import type { ReactNode } from 'react'

interface PageContainerProps {
  title: string
  actions?: ReactNode
  children: ReactNode
}

export function PageContainer({
  title,
  actions,
  children,
}: PageContainerProps) {
  return (
    <>
      <header className="page-toolbar">
        <div className="page-shell flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-[23px] sm:text-[26px] leading-tight tracking-tight">
            {title}
          </h1>
          {actions && (
            <div className="flex min-w-0 flex-wrap items-center gap-1 sm:gap-2">
              {actions}
            </div>
          )}
        </div>
      </header>
      <div className="page-shell pb-10 pt-4">{children}</div>
    </>
  )
}
