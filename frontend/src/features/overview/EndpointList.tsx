import { useState, useRef } from 'react'
import { Link } from 'react-router-dom'
import {
  ArrowUpRight,
  Copy,
  Braces,
  SquareTerminal,
  MessageSquare,
  MessagesSquare,
  AudioLines,
  Image,
  Boxes,
  ListTree,
  TextQuote,
  ChevronRight,
  Search,
} from 'lucide-react'
import {
  endpoints,
  paths,
  testPath,
  methodFor,
  templateFor,
  type Endpoint,
} from '@/lib/endpoints'
import { CodeView } from '@/components/ui/CodeView'
import { getApiBaseUrl } from '@/api/http'
import { Button } from '@/components/ui/button'
import { useToast } from '@/components/ui/use-toast'
import { copyToClipboard, cn } from '@/lib/utils'

function example(path: Endpoint) {
  const url = getApiBaseUrl() + path
  if (methodFor(path) === 'GET')
    return `curl '${url}' -H "Authorization: Bearer $API_KEY"`
  return [
    "curl '" + url + "'",
    '  -H "Authorization: Bearer $API_KEY"',
    "  -H 'Content-Type: application/json'",
    "  -d '" + templateFor(path) + "'",
  ].join(' \\\n')
}

const icons = {
  '/v1/chat/completions': [MessagesSquare, 'bg-[#087cf2]'],
  '/v1/messages': [MessageSquare, 'bg-[#ec752b]'],
  '/v1/responses': [TextQuote, 'bg-[#6352cc]'],
  '/v1/audio/speech': [AudioLines, 'bg-[#e32955]'],
  '/v1/images/generations': [Image, 'bg-[#a242c1]'],
  '/v1/embeddings': [Boxes, 'bg-[#42759c]'],
  '/v1/models': [ListTree, 'bg-[#64748b]'],
} as const

export function EndpointList() {
  const [term, setTerm] = useState('')
  const results = paths.filter((p) =>
    (p + endpoints[p].title).toLowerCase().includes(term.trim().toLowerCase()),
  )
  const preview = useRef<HTMLDivElement>(null)
  const [path, setPath] = useState<Endpoint>('/v1/chat/completions')
  const [curl, setCurl] = useState(false)
  const notify = useToast((s) => s.addToast)
  const method = methodFor(path)
  const text = curl || method === 'GET' ? example(path) : templateFor(path)
  async function copy() {
    try {
      await copyToClipboard(text)
      notify('已复制请求示例', 'success')
    } catch {
      notify('复制失败，请手动复制', 'error')
    }
  }
  return (
    <section className="panel grid min-w-0 overflow-hidden md:grid-cols-[minmax(304px,35%)_minmax(0,1fr)]">
      <div className="min-w-0 p-3 sm:p-4">
        <div className="flex justify-between items-center px-3 py-2 mb-2">
          <h2 className="text-base">API 端点</h2>
          <span className="text-xs text-muted-foreground">
            {results.length} 个接口
          </span>
        </div>
        <label className="flex items-center gap-2 rounded-xl bg-muted text-muted-foreground px-3 py-2.5 mb-3 focus-within:ring-2 focus-within:ring-ring">
          <Search className="size-4" />
          <input
            type="search"
            value={term}
            onChange={(e) => setTerm(e.target.value)}
            aria-label="搜索端点"
            className="min-w-0 flex-1 outline-none text-foreground text-[13px]"
            placeholder="搜索名称或路径"
          />
        </label>
        <ul className="space-y-1">
          {results.map((key) => {
            const [Icon, tint] = icons[key]
            return (
              <li key={key}>
                <button
                  aria-pressed={key === path}
                  className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left hover:bg-muted aria-pressed:bg-accent aria-pressed:text-accent-foreground"
                  onClick={() => {
                    setPath(key)
                    if (!matchMedia('(min-width:768px)').matches)
                      preview.current?.scrollIntoView({ block: 'nearest' })
                  }}
                >
                  <span className={cn('app-icon size-9', tint)}>
                    <Icon className="size-5" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">
                      {endpoints[key].title}
                    </span>
                    <code className="mt-1 block text-muted-foreground truncate text-xs">
                      {key}
                    </code>
                  </span>
                  <ChevronRight
                    className={cn(
                      'size-4',
                      key !== path && 'text-muted-foreground/60',
                    )}
                  />
                </button>
              </li>
            )
          })}
        </ul>
        {!results.length && (
          <p className="p-5 text-center text-muted-foreground">未找到端点</p>
        )}
      </div>
      <div
        ref={preview}
        className="flex min-w-0 flex-col scroll-mt-24 border-t md:border-t-0 md:border-l"
      >
        <div className="flex items-center gap-3 px-5 pt-6 sm:px-7">
          <span className="rounded-md bg-accent text-accent-foreground font-semibold text-xs px-2 py-1">
            {method}
          </span>
          <code className="break-all font-medium text-sm sm:text-base">
            {path}
          </code>
        </div>
        <div className="flex justify-between items-center px-5 sm:px-7 pt-5">
          {method === 'GET' ? (
            <span className="text-muted-foreground text-sm">cURL</span>
          ) : (
            <div role="group" aria-label="示例格式" className="segmented">
              {[false, true].map((isCurl) => {
                const Icon = isCurl ? SquareTerminal : Braces
                return (
                  <button
                    key={String(isCurl)}
                    aria-pressed={curl === isCurl}
                    onClick={() => setCurl(isCurl)}
                  >
                    <Icon className="size-4" />
                    {isCurl ? 'cURL' : 'JSON'}
                  </button>
                )
              })}
            </div>
          )}
          <button
            className="flex items-center gap-1.5 text-[13px] text-primary hover:underline py-2"
            aria-label="复制请求示例"
            onClick={copy}
          >
            <Copy className="size-4" />
            复制
          </button>
        </div>
        <div className="m-4 flex-1 rounded-2xl bg-muted px-2 py-5 sm:mx-7 sm:px-4">
          <CodeView text={text} />
        </div>
        <div className="px-5 pt-1 pb-6 sm:px-7 flex flex-wrap justify-between items-center gap-3">
          <span className="text-xs text-muted-foreground">
            Authorization · Bearer
          </span>
          <Button asChild>
            <Link
              aria-label={'测试' + endpoints[path].title}
              to={testPath(path)}
            >
              在测试台打开
              <ArrowUpRight />
            </Link>
          </Button>
        </div>
      </div>
    </section>
  )
}
