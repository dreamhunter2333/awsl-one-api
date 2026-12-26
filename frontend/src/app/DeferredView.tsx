import { useDeferredValue, type ReactNode } from 'react'

export function DeferredView({ children }: { children: ReactNode }) {
  return (
    useDeferredValue(children, null) ?? (
      <p role="status" className="page-shell">
        正在加载…
      </p>
    )
  )
}
