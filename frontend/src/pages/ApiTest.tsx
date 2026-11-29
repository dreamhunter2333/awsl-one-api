import { useEffect, useRef, useState } from 'react'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Badge } from '@/components/ui/badge'
import { useToast } from '@/components/ui/use-toast'
import { ApiError, apiClient } from '@/api/client'
import { AudioTestResponse, ImageTestResponse, TestResponse } from '@/types'
import { Send, Clock, CheckCircle, XCircle, Copy, Download, History } from 'lucide-react'
import { PageContainer } from '@/components/ui/page-container'
import { cn, copyToClipboard } from '@/lib/utils'

const requestTemplates: Record<string, unknown> = {
  '/v1/chat/completions': {
    model: 'gpt-3.5-turbo',
    messages: [
      {
        role: 'user',
        content: 'Hello, how are you?',
      },
    ],
    temperature: 0.7,
    max_tokens: 100,
  },
  '/v1/messages': {
    model: 'claude-3-5-sonnet-20241022',
    max_tokens: 1024,
    messages: [
      {
        role: 'user',
        content: 'Hello, Claude!',
      },
    ],
  },
  '/v1/responses': {
    model: 'gpt-4o-mini',
    input: 'Hello, Responses API!',
  },
  '/v1/audio/speech': {
    model: 'gpt-4o-mini-tts',
    input: 'The quick brown fox jumped over the lazy dog',
    voice: 'alloy',
  },
  '/v1/images/generations': {
    model: 'gpt-image-2',
    prompt: 'A clean product dashboard screenshot with crisp typography',
    size: '1024x1024',
    quality: 'high',
    n: 1,
  },
  '/v1/embeddings': {
    model: 'text-embedding-3-small',
    input: 'The quick brown fox jumped over the lazy dog',
  },
}

type TestHistoryItem = {
  endpoint: string
  requestBody: string
  statusCode: number
  responseTime: number
  createdAt: number
}

const historyStorageKey = 'api-test-history'

const loadHistory = (): TestHistoryItem[] => {
  try {
    const raw = localStorage.getItem(historyStorageKey)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.slice(0, 5) : []
  } catch {
    return []
  }
}

export function ApiTest() {
  const [endpoint, setEndpoint] = useState('/v1/chat/completions')
  const [apiToken, setApiToken] = useState('')
  const [requestBody, setRequestBody] = useState(
    JSON.stringify(requestTemplates['/v1/chat/completions'], null, 2)
  )
  const [isLoading, setIsLoading] = useState(false)
  const [response, setResponse] = useState<TestResponse>(null)
  const activeRequest = useRef<AbortController | null>(null)
  const [firstChunk, setFirstChunk] = useState<number | null>(null)
  const [cancelled, setCancelled] = useState(false)
  const [responseTime, setResponseTime] = useState<number>(0)
  const [statusCode, setStatusCode] = useState<number | null>(null)
  const [history, setHistory] = useState<TestHistoryItem[]>(loadHistory)

  const { addToast } = useToast()
  useEffect(() => () => activeRequest.current?.abort(), [])

  const isAudioResponse = (value: unknown): value is AudioTestResponse => {
    return !!value && typeof value === 'object' && 'object' in value && 'url' in value && value.object === 'audio' && typeof value.url === 'string'
  }

  const isImageResponse = (value: unknown): value is ImageTestResponse => {
    return !!value && typeof value === 'object' && 'object' in value && 'url' in value && value.object === 'image' && typeof value.url === 'string'
  }

  useEffect(() => {
    return () => {
      if (isAudioResponse(response) || (isImageResponse(response) && response.url.startsWith('blob:'))) {
        URL.revokeObjectURL(response.url)
      }
    }
  }, [response])

  const handleEndpointChange = (newEndpoint: string) => {
    setEndpoint(newEndpoint)
    setRequestBody(JSON.stringify(requestTemplates[newEndpoint], null, 2))
  }

  const saveHistory = (item: TestHistoryItem) => {
    const nextHistory = [
      item,
      ...history.filter((entry) => entry.endpoint !== item.endpoint || entry.requestBody !== item.requestBody),
    ].slice(0, 5)
    setHistory(nextHistory)
    try {
      localStorage.setItem(historyStorageKey, JSON.stringify(nextHistory))
    } catch {
      // History is a convenience feature; storage failures must not affect API test results.
    }
  }

  const restoreHistory = (item: TestHistoryItem) => {
    setEndpoint(item.endpoint)
    setRequestBody(item.requestBody)
  }

  const handleCopyResponse = async () => {
    if (response) {
      try {
        const payload = isAudioResponse(response)
          ? {
              object: response.object,
              contentType: response.contentType,
              size: response.size,
              filename: response.filename,
            }
          : isImageResponse(response)
            ? {
                object: response.object,
                contentType: response.contentType,
                count: response.count,
                filename: response.filename,
                usage: response.usage,
              }
          : response
        await copyToClipboard(typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2))
        addToast('已复制到剪贴板', 'success')
      } catch {
        addToast('复制失败', 'error')
      }
    }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()

    if (!apiToken) {
      addToast('请输入 API 令牌', 'error')
      return
    }

    if (activeRequest.current) return

    let body: unknown
    try {
      body = JSON.parse(requestBody)
    } catch {
      addToast('请求体 JSON 格式错误', 'error')
      return
    }

    const controller = new AbortController()
    activeRequest.current = controller
    setIsLoading(true)
    setCancelled(false)
    setResponse(null)
    setStatusCode(null)
    setFirstChunk(null)
    setResponseTime(0)

    const startTime = performance.now()
    const elapsed = () => Math.round(performance.now() - startTime)
    let receivedChunk = false
    let status: number | null = null

    try {
      const result = await apiClient.testApi(endpoint, apiToken, body, {
        signal: controller.signal,
        onHeaders: (code) => {
          status = code
          setStatusCode(code)
        },
        onStream: (preview) => {
          if (!receivedChunk) {
            receivedChunk = true
            setFirstChunk(elapsed())
          }
          setResponse(preview)
        },
      })
      const responseTime = elapsed()
      setResponseTime(responseTime)
      setResponse(result.data)
      saveHistory({ endpoint, requestBody, statusCode: result.status, responseTime, createdAt: Date.now() })
    } catch (error) {
      const responseTime = elapsed()
      setResponseTime(responseTime)
      if (controller.signal.aborted) {
        setCancelled(true)
        return
      }
      const code = error instanceof ApiError ? error.status : status
      setStatusCode(code)
      setResponse({ error: error instanceof Error ? error.message : '请求失败' })
      if (code != null) saveHistory({ endpoint, requestBody, statusCode: code, responseTime, createdAt: Date.now() })
    } finally {
      activeRequest.current = null
      setIsLoading(false)
    }
  }

  return (
    <PageContainer
      title="API 测试"
      description="测试 API 连接和配置"
    >
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Request Panel */}
        <Card>
          <CardContent className="p-5">
            <div className="flex items-center gap-2 mb-5">
              <div className="w-2 h-2 rounded-full bg-primary" />
              <h3 className="font-semibold text-sm">请求</h3>
            </div>

            <form onSubmit={handleSubmit} className="space-y-4">
              <div className="space-y-2">
                <Label className="text-xs font-medium text-muted-foreground uppercase tracking-wider">端点</Label>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {Object.keys(requestTemplates).map((templateEndpoint) => (
                    <button
                      key={templateEndpoint}
                      type="button"
                      onClick={() => handleEndpointChange(templateEndpoint)}
                      className={cn(
                        "rounded-md border px-3 py-2 text-left font-mono text-xs transition-colors",
                        endpoint === templateEndpoint
                          ? "border-primary bg-primary/8 text-primary"
                          : "bg-background hover:bg-muted/50"
                      )}
                    >
                      {templateEndpoint}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-2">
                <Label className="text-xs font-medium text-muted-foreground uppercase tracking-wider">API 令牌</Label>
                <Input
                  type="password"
                  value={apiToken}
                  onChange={(e) => setApiToken(e.target.value)}
                  placeholder="sk-..."
                />
              </div>

              <div className="space-y-2">
                <Label className="text-xs font-medium text-muted-foreground uppercase tracking-wider">请求体</Label>
                <Textarea
                  value={requestBody}
                  onChange={(e) => setRequestBody(e.target.value)}
                  rows={14}
                  className="font-mono text-sm"
                />
              </div>

              <Button type="submit" disabled={isLoading} className="w-full">
                {isLoading ? (
                  <>
                    <div className="w-4 h-4 border-2 border-primary-foreground border-t-transparent rounded-full animate-spin" />
                    发送中...
                  </>
                ) : (
                  <>
                    <Send className="h-4 w-4" />
                    发送请求
                  </>
                )}
              </Button>

              {isLoading && (
                <Button type="button" variant="outline" className="w-full" onClick={() => activeRequest.current?.abort()}>
                  取消请求
                </Button>
              )}

              {history.length > 0 && (
                <div className="rounded-lg border bg-muted/20 p-3">
                  <div className="mb-2 flex items-center gap-2 text-xs font-medium text-muted-foreground uppercase tracking-wide">
                    <History className="h-3.5 w-3.5" />
                    最近请求
                  </div>
                  <div className="space-y-1">
                    {history.map((item) => (
                      <button
                        key={`${item.createdAt}-${item.endpoint}`}
                        type="button"
                        onClick={() => restoreHistory(item)}
                        className="flex w-full items-center justify-between gap-3 rounded-md px-2 py-1.5 text-left text-xs hover:bg-background"
                      >
                        <span className="truncate font-mono">{item.endpoint}</span>
                        <span className={cn("font-mono", item.statusCode >= 200 && item.statusCode < 300 ? "text-success" : "text-destructive")}>
                          {item.statusCode} · {item.responseTime}ms
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </form>
          </CardContent>
        </Card>

        {/* Response Panel */}
        <Card className={cn(
          "transition-all duration-300",
          !response && "opacity-60"
        )}>
          <CardContent className="p-5">
            <div className="flex items-center justify-between mb-5">
              <div className="flex items-center gap-2">
                <div className={cn(
                  "w-2 h-2 rounded-full",
                  !statusCode ? "bg-muted-foreground/30" :
                  statusCode >= 200 && statusCode < 300 ? "bg-success" : "bg-destructive"
                )} />
                <h3 className="font-semibold text-sm">响应</h3>
              </div>
              {statusCode && (
                <div className="flex items-center gap-2">
                  <Badge variant={statusCode >= 200 && statusCode < 300 ? 'success' : 'destructive'} className="text-xs">
                    {statusCode >= 200 && statusCode < 300 ? (
                      <><CheckCircle className="h-3 w-3 mr-1" />{statusCode}</>
                    ) : (
                      <><XCircle className="h-3 w-3 mr-1" />{statusCode}</>
                    )}
                  </Badge>
                  <Badge variant="outline" className="text-xs font-mono">
                    <Clock className="h-3 w-3 mr-1" />
                    {isLoading ? '接收中' : `${responseTime}ms`}
                  </Badge>
                  {firstChunk != null && <Badge variant="outline">首块 {firstChunk}ms</Badge>}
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

            {cancelled && <p role="status" className="mb-2 text-sm text-muted-foreground">请求已取消</p>}
            {response ? (
              isAudioResponse(response) ? (
                <div className="space-y-4 rounded-lg bg-muted/50 p-4">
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
              ) : isImageResponse(response) ? (
                <div className="space-y-4 rounded-lg bg-muted/50 p-4">
                  <div className="space-y-1">
                    <div className="text-sm font-medium">图片返回成功</div>
                    <div className="text-xs text-muted-foreground font-mono">
                      {response.contentType} · {response.count} image{response.count > 1 ? 's' : ''}
                    </div>
                  </div>
                  <img
                    src={response.url}
                    alt="API test image response"
                    className="max-h-[420px] w-full rounded-lg border object-contain bg-background"
                  />
                  {response.usage && (
                    <pre className="whitespace-pre-wrap break-words text-xs font-mono bg-slate-950 text-slate-100 rounded-lg p-3">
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
                <pre className="whitespace-pre-wrap break-words text-sm font-mono bg-slate-950 text-slate-100 rounded-lg p-4 max-h-[500px] overflow-y-auto scrollbar-thin">
                  {typeof response === 'string' ? response : JSON.stringify(response, null, 2)}
                </pre>
              )
            ) : (
              <div className="flex flex-col items-center justify-center h-[400px] text-muted-foreground/40">
                <Send className="h-10 w-10 mb-3" />
                <p className="text-sm">发送请求后在此查看响应</p>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </PageContainer>
  )
}
