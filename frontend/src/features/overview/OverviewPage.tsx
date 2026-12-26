import { useQuery } from '@tanstack/react-query'
import { Link, useSearchParams } from 'react-router-dom'
import { Copy, RefreshCw, Globe } from 'lucide-react'
import { queries } from '@/api/queries'
import { admin } from '@/api/admin'
import { getApiBaseUrl } from '@/api/http'
import { Button } from '@/components/ui/button'
import { PageContainer } from '@/components/ui/page-container'
import { useToast } from '@/components/ui/use-toast'
import { useSession } from '@/features/session/session'
import { Login } from '@/features/session/Login'
import { copyToClipboard, cn } from '@/lib/utils'
import { Analytics } from '../usage/Analytics'
import { Period } from '../usage/period'
import { ResourceOverview } from './ResourceOverview'
import { EndpointList } from './EndpointList'

function Address() {
  const notify = useToast((s) => s.addToast)
  const base = getApiBaseUrl() + '/v1'
  return (
    <button
      title="复制 API 地址"
      aria-label="复制 API 地址"
      className="inline-flex items-center gap-2 text-muted-foreground hover:text-primary max-w-full rounded-lg"
      onClick={() =>
        copyToClipboard(base).then(
          () => notify('API 地址已复制', 'success'),
          () => notify('复制失败，请手动复制地址', 'error'),
        )
      }
    >
      <Globe className="size-4 shrink-0" />{' '}
      <code className="text-[13px] break-all">{base}</code>
      <Copy className="size-3.5 shrink-0" />
    </button>
  )
}

function Dashboard() {
  const [params, setParams] = useSearchParams()
  const period = params.get('days')
  const days = period === '1' || period === '30' ? period : '7'
  const setDays = (value: string) =>
    setParams({ ...Object.fromEntries(params), days: value }, { replace: true })
  const dashboard = useQuery(queries.dashboard)
  const report = useQuery({
    queryKey: ['usage', 'report', days],
    queryFn: ({ signal }) => admin.report(days, signal),
  })
  const busy = report.isFetching || dashboard.isFetching
  return (
    <PageContainer
      title="总览"
      actions={
        <>
          <Period days={days} change={setDays} />
          <Button
            variant="ghost"
            size="icon"
            aria-label="刷新"
            disabled={busy}
            onClick={() => {
              void dashboard.refetch()
              void report.refetch()
            }}
          >
            <RefreshCw className={cn(busy && 'animate-spin')} />
          </Button>
        </>
      }
    >
      <div className="space-y-6">
        {(dashboard.isError || report.isError) && (
          <p className="panel p-6 text-destructive" role="alert">
            数据读取失败，请刷新重试。首次使用请前往
            <Link className="underline" to="/database">
              数据库
            </Link>
            初始化。
          </p>
        )}
        {report.data ? (
          <Analytics report={report.data} days={days} />
        ) : (
          report.isPending && (
            <p role="status" className="panel h-96 grid place-content-center">
              正在读取用量…
            </p>
          )
        )}
        {dashboard.data && <ResourceOverview data={dashboard.data} />}
        <Address />
      </div>
    </PageContainer>
  )
}

export default function OverviewPage() {
  const authenticated = useSession((s) => s.status === 'admin')
  if (authenticated) return <Dashboard />
  return (
    <PageContainer title="管理控制台" actions={<Login />}>
      <div className="mb-5">
        <Address />
      </div>
      <EndpointList />
    </PageContainer>
  )
}
