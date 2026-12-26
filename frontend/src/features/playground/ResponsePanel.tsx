import { CodeView } from '@/components/ui/CodeView'
import { useStore } from 'zustand'
import {
  CheckCircle,
  XCircle,
  Copy,
  Download,
  Braces,
  Clock,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { useToast } from '@/components/ui/use-toast'
import { copyToClipboard } from '@/lib/utils'
import { isMedia, type PlaygroundRequest } from './request'

export function ResponsePanel({ request }: { request: PlaygroundRequest }) {
  const {
    phase,
    endpoint,
    status: statusCode,
    elapsed: responseTime,
    firstChunk,
    response,
  } = useStore(request.state)
  const isLoading = phase === 'sending' || phase === 'streaming'
  const cancelled = phase === 'cancelled'
  const addToast = useToast((s) => s.addToast)
  async function handleCopyResponse() {
    try {
      const payload = isMedia(response)
        ? { ...response, url: undefined }
        : response
      await copyToClipboard(
        typeof payload === 'string'
          ? payload
          : JSON.stringify(payload, null, 2),
      )
      addToast('已复制到剪贴板', 'success')
    } catch {
      addToast('复制失败', 'error')
    }
  }
  return (
    <section className="flex min-w-0 flex-col not-only:border-t lg:not-only:border-t-0 lg:not-only:border-l">
      <div className="panel-bar min-h-14 py-2">
        <h2 className="flex items-center gap-2 font-semibold">
          <Braces className="size-4 text-primary" />
          响应
        </h2>
        {statusCode != null && (
          <div className="flex flex-wrap items-center gap-2">
            <Badge
              variant={
                statusCode >= 200 && statusCode < 300
                  ? 'success'
                  : 'destructive'
              }
              className="text-xs"
            >
              {statusCode >= 200 && statusCode < 300 ? (
                <>
                  <CheckCircle className="h-3 w-3 mr-1" />
                  {statusCode}
                </>
              ) : (
                <>
                  <XCircle className="h-3 w-3 mr-1" />
                  {statusCode}
                </>
              )}
            </Badge>
            <Badge variant="outline" className="text-xs font-mono">
              <Clock className="h-3 w-3 mr-1" />
              {isLoading ? '接收中' : `${responseTime}ms`}
            </Badge>
            {firstChunk != null && (
              <Badge variant="outline">首块 {firstChunk}ms</Badge>
            )}
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7"
              onClick={handleCopyResponse}
              title="复制响应"
            >
              <Copy className="h-3.5 w-3.5" />
            </Button>
          </div>
        )}
      </div>

      <div className="flex flex-1 flex-col bg-muted/50 text-foreground p-4 max-h-[650px] overflow-auto overscroll-contain">
        {endpoint && (
          <code className="mb-3 break-all text-xs text-muted-foreground">
            {endpoint}
          </code>
        )}
        {cancelled && (
          <p role="status" className="mb-2 text-sm text-secondary-foreground">
            请求已取消
          </p>
        )}
        {response != null ? (
          isMedia(response) && response.object === 'audio' ? (
            <div className="space-y-4 rounded-lg bg-card text-foreground p-4">
              <div className="space-y-1">
                <div className="text-sm font-medium">音频返回成功</div>
                <div className="text-xs text-muted-foreground font-mono">
                  {response.contentType} · {response.size} bytes
                </div>
              </div>
              <audio controls src={response.url} className="w-full" />
              <Button asChild variant="outline" size="sm">
                <a href={response.url} download={response.filename}>
                  <Download className="h-4 w-4" />
                  下载音频
                </a>
              </Button>
            </div>
          ) : isMedia(response) && response.object === 'image' ? (
            <div className="space-y-4 rounded-lg bg-card text-foreground p-4">
              <div className="space-y-1">
                <div className="text-sm font-medium">图片返回成功</div>
                <div className="text-xs text-muted-foreground font-mono">
                  {response.contentType} · {response.count} 张图片
                </div>
              </div>
              <img
                src={response.url}
                alt="API 测试返回的图片"
                className="max-h-[420px] w-full rounded-lg border object-contain bg-background"
              />
              {response.usage && (
                <pre className="whitespace-pre-wrap break-words text-xs font-mono bg-muted text-foreground rounded-lg p-3">
                  {JSON.stringify(response.usage, null, 2)}
                </pre>
              )}
              <Button asChild variant="outline" size="sm">
                <a href={response.url} download={response.filename}>
                  <Download className="h-4 w-4" />
                  下载图片
                </a>
              </Button>
            </div>
          ) : (
            <CodeView
              raw={typeof response === 'string'}
              text={
                typeof response === 'string'
                  ? response
                  : JSON.stringify(response, null, 2)
              }
            />
          )
        ) : (
          <div className="flex min-h-52 flex-1 flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
            <Braces className="size-9 text-muted-foreground/60" />
            {isLoading ? '正在等待响应…' : '发送请求后在此查看响应'}
          </div>
        )}
      </div>
    </section>
  )
}
