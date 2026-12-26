import { Suspense, useEffect, useState } from 'react'
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { DeferredView } from './app/DeferredView'
import { groups } from './app/routes'
import { NotFound } from './app/NotFound'
import { AppLayout } from './components/layout/AppLayout'
import { Toaster } from './components/ui/toaster'
import { useSession, watchSession } from './features/session/session'
import { ApiError } from './api/http'

function Console({ admin }: { admin: boolean }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            retry: (count, error) =>
              count < 1 &&
              (!(error instanceof ApiError) ||
                error.status === 0 ||
                error.status >= 500),
            refetchOnWindowFocus: false,
          },
        },
      }),
  )
  useEffect(() => () => client.clear(), [client])
  return (
    <QueryClientProvider client={client}>
      <AppLayout>
        <Suspense
          fallback={
            <p role="status" className="page-shell">
              正在加载…
            </p>
          }
        >
          <Routes>
            {groups.flatMap((group) =>
              group.items.map(({ path, view: View }) => (
                <Route
                  key={path}
                  path={path}
                  element={
                    group.admin && !admin ? (
                      <Navigate to="/" replace />
                    ) : (
                      <DeferredView key={path}>
                        <View />
                      </DeferredView>
                    )
                  }
                />
              )),
            )}
            <Route path="*" element={<NotFound />} />
          </Routes>
        </Suspense>
      </AppLayout>
    </QueryClientProvider>
  )
}

export default function App() {
  const status = useSession((s) => s.status)
  useEffect(watchSession, [])
  return (
    <BrowserRouter>
      {status === 'checking' ? (
        <p role="status" className="page-shell">
          正在验证身份…
        </p>
      ) : (
        <Console key={status} admin={status === 'admin'} />
      )}
      <Toaster />
    </BrowserRouter>
  )
}
