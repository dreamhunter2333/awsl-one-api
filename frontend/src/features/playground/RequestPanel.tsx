import { useComposer } from './useComposer'
import { Send, KeyRound, AlignLeft, RotateCcw, Square } from 'lucide-react'
import type { PlaygroundRequest } from './request'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { ResponsePanel } from './ResponsePanel'
import { endpoints, paths, methodFor } from '@/lib/endpoints'
import { RecentRequests } from './RecentRequests'

export function RequestPanel({
  request,
  model,
}: {
  request: PlaygroundRequest
  model: string | null
}) {
  const {
    busy: isLoading,
    history,
    clear,
    endpoint,
    requestBody,
    setRequestBody,
    format,
    choose,
    submit,
    reset,
  } = useComposer(request)
  const method = methodFor(endpoint)
  return (
    <div className="panel overflow-hidden">
      <form
        onSubmit={submit}
        id="api-composer"
        className="flex flex-wrap gap-3 p-4 border-b items-center bg-muted/45"
      >
        <div className="flex items-center rounded-[10px] border border-input bg-muted min-w-0 w-full sm:w-auto sm:flex-[1.5]">
          <span className="px-3 font-semibold text-primary text-xs">
            {method}
          </span>
          <Label htmlFor="test-endpoint" className="sr-only">
            端点
          </Label>
          <Select value={endpoint} disabled={isLoading} onValueChange={choose}>
            <SelectTrigger
              id="test-endpoint"
              className="min-w-0 h-[38px] rounded-l-none border-0 border-l font-mono text-[13px] max-sm:px-2"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="font-mono">
              {paths.map((p) => (
                <SelectItem key={p} value={p} className="text-[13px]">
                  {p}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="relative flex-1 min-w-36">
          <KeyRound className="absolute left-3 top-3 size-4 text-muted-foreground" />
          <Label htmlFor="test-token" className="sr-only">
            API 令牌
          </Label>
          <Input
            id="test-token"
            name="token"
            className="pl-9"
            type="password"
            autoComplete="off"
            required
            placeholder="API 令牌"
            disabled={isLoading}
          />
        </div>
        {isLoading ? (
          <Button
            key="cancel"
            className="sm:h-10"
            type="button"
            variant="outline"
            onClick={request.cancel}
          >
            <Square />
            取消请求
          </Button>
        ) : (
          <Button
            key="send"
            className="sm:h-10"
            type="submit"
            title="⌘ / Ctrl + Enter"
          >
            <Send />
            发送请求
          </Button>
        )}
      </form>
      {model && method === 'POST' && (
        <p className="px-4 py-2 border-b text-xs text-muted-foreground">
          已预填模型。实际频道由 API 令牌和路由规则决定。
        </p>
      )}
      <div className={method === 'POST' ? 'grid lg:grid-cols-2' : ''}>
        {method === 'POST' && (
          <section className="flex flex-col min-w-0">
            <div className="panel-bar gap-1 px-4 py-2">
              <Label htmlFor="test-body">请求体</Label>
              <div className="flex flex-wrap">
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-xs px-2"
                  disabled={isLoading}
                  onClick={format}
                >
                  <AlignLeft />
                  格式化 JSON
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-xs px-2"
                  disabled={isLoading}
                  onClick={reset}
                >
                  <RotateCcw />
                  恢复模板
                </Button>
              </div>
            </div>
            <Textarea
              form="api-composer"
              id="test-body"
              spellCheck={false}
              disabled={isLoading}
              value={requestBody}
              onChange={(e) => setRequestBody(e.target.value)}
              rows={15}
              onKeyDown={(e) => {
                if (
                  (e.ctrlKey || e.metaKey) &&
                  e.key === 'Enter' &&
                  !e.nativeEvent.isComposing
                ) {
                  e.preventDefault()
                  e.currentTarget.form?.requestSubmit()
                }
              }}
              className="resize-none border-0 shadow-none rounded-none flex-1 focus-visible:-outline-offset-3 p-5 font-mono text-[13px] leading-6 min-h-64 lg:min-h-[420px]"
            />
            <div className="flex items-center justify-between border-t px-4 py-2 text-xs text-muted-foreground">
              <span>{endpoints[endpoint].title}</span>
              <span>JSON · {new Blob([requestBody]).size} B</span>
            </div>
          </section>
        )}
        <ResponsePanel request={request} />
      </div>
      <RecentRequests
        busy={isLoading}
        history={history}
        clear={clear}
        choose={choose}
      />
    </div>
  )
}
