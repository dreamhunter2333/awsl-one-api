import { ConfirmAction } from '@/components/ui/alert-dialog'
import { useState } from 'react'
import { usePricing, fields } from './usePricing'
import { Calculator } from 'lucide-react'
import { PriceRow } from './PriceRow'
import { EditorMode } from '@/components/admin/EditorMode'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'

import { cn } from '@/lib/utils'
import { Plus, RefreshCw, DollarSign, Check, Search } from 'lucide-react'
import { PageContainer } from '@/components/ui/page-container'

const usageLabels = {
  prompt_tokens: '未缓存输入',
  completion_tokens: '输出 Token',
  cached_tokens: '读取缓存',
  cache_write_tokens: '写入总数',
  cache_write_12h_tokens: '其中 12 小时写入',
  image_input_tokens: '图像输入 Token',
  image_cached_tokens: '图像缓存 Token',
  image_output_tokens: '图像输出 Token',
}

export default function PricingPage() {
  const {
    rows,
    json,
    editJson,
    dirty,
    saveMutation,
    isLoading,
    isFetching,
    isError,
    refresh,
    update,
    apply,
  } = usePricing()
  const isJson = json !== null
  const [searchQuery, setSearchQuery] = useState('')
  const [page, setPage] = useState(0)
  const [estimating, setEstimating] = useState(false)
  const [usage, setUsage] = useState<Record<keyof typeof usageLabels, number>>({
    prompt_tokens: 1000,
    completion_tokens: 500,
    cached_tokens: 0,
    cache_write_tokens: 0,
    cache_write_12h_tokens: 0,
    image_input_tokens: 0,
    image_cached_tokens: 0,
    image_output_tokens: 0,
  })
  const term = searchQuery.trim().toLowerCase()
  const matches = isJson
    ? []
    : rows.flatMap((row, index) =>
        !term || row.model.toLowerCase().includes(term) ? [index] : [],
      )
  const size = 20
  const pages = Math.ceil(matches.length / size)
  const current = Math.max(0, Math.min(page, pages - 1))
  const visible = matches.slice(current * size, (current + 1) * size)
  const refreshButton = (
    <Button
      variant="ghost"
      size="icon"
      title="刷新定价"
      aria-label="刷新定价"
      onClick={dirty ? undefined : refresh}
      disabled={isFetching || saveMutation.isPending}
    >
      <RefreshCw className={cn(isFetching && 'animate-spin')} />
    </Button>
  )
  return (
    <PageContainer
      title="定价管理"
      actions={
        <>
          {dirty ? (
            <ConfirmAction
              title="放弃未保存的定价？"
              description="刷新将重新读取已保存的价格。"
              action="放弃并刷新"
              destructive
              onConfirm={refresh}
            >
              {refreshButton}
            </ConfirmAction>
          ) : (
            refreshButton
          )}
          <EditorMode
            json={isJson}
            label="表格"
            onChange={() => apply(false)}
            disabled={isFetching || saveMutation.isPending}
          />
          <Button
            size="sm"
            className="max-sm:size-10 max-sm:px-0"
            onClick={() => apply(true)}
            disabled={
              saveMutation.isPending || isFetching || (isError && !isJson)
            }
          >
            <Check />
            <span className="max-sm:sr-only">
              {saveMutation.isPending ? '保存中…' : '保存定价'}
            </span>
          </Button>
        </>
      }
    >
      <p className="mb-4 text-xs leading-5 text-muted-foreground">
        {dirty && (
          <span className="mr-3 font-medium text-warning">有未保存的修改</span>
        )}
        每百万 Token 的美元价格。按次计费时，百万配额单位为 $1。
      </p>
      {isError && (
        <p role="alert" className="mb-4 text-destructive">
          读取定价失败，请刷新或切换 JSON 修复。
        </p>
      )}
      <fieldset
        className="min-w-0"
        disabled={isFetching || saveMutation.isPending}
      >
        {isJson ? (
          <div className="panel space-y-3 p-5">
            <Label htmlFor="pricing-json">JSON 配置</Label>
            <Textarea
              id="pricing-json"
              className="mt-3 font-mono text-sm leading-6"
              rows={20}
              value={json}
              onChange={(e) => editJson(e.target.value)}
            />
            <p className="mt-3 break-words text-xs leading-6 text-muted-foreground">
              支持按缓存时长、图像用量和长上下文配置费率。长上下文阈值包含缓存读取和写入。
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="panel overflow-hidden">
              <div className="panel-bar">
                <div className="relative min-w-32 flex-1 max-sm:basis-full sm:max-w-80">
                  <Search className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                  <Input
                    aria-label="搜索模型"
                    placeholder="搜索模型…"
                    className="filter-field pl-9"
                    value={searchQuery}
                    onChange={(e) => {
                      setSearchQuery(e.target.value)
                      setPage(0)
                    }}
                  />
                </div>
                <div className="ml-auto flex items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant={estimating ? 'secondary' : 'ghost'}
                    aria-expanded={estimating}
                    onClick={() => setEstimating(!estimating)}
                  >
                    <Calculator />
                    费用试算
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setSearchQuery('')
                      setPage(Math.floor(rows.length / size))
                      update(rows.length, {
                        model: '',
                        input: 0,
                        output: 0,
                        request: 0,
                      })
                    }}
                    disabled={isLoading || isError}
                  >
                    <Plus />
                    添加模型
                  </Button>
                </div>
              </div>
              {estimating && (
                <section className="bg-muted/40 p-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <div className="col-span-full">
                    <h2 className="flex items-center gap-2">单次费用试算</h2>
                    <p className="mt-1 text-xs text-muted-foreground">
                      输入、输出和缓存分别填写。12 小时写入计入写入总数。超过阈值后整次按长上下文费率试算。
                    </p>
                  </div>
                  {(Object.keys(usageLabels) as (keyof typeof usageLabels)[]).map((key) => (
                    <label className="text-xs text-muted-foreground" key={key}>
                      {usageLabels[key]}
                      <Input
                        className="mt-1 text-foreground"
                        type="number"
                        value={usage[key]}
                        min={0}
                        step={1}
                        onChange={(e) =>
                          setUsage({
                            ...usage,
                            [key]: Math.max(
                              0,
                              Math.trunc(Number(e.target.value)),
                            ),
                          })
                        }
                      />
                    </label>
                  ))}
                </section>
              )}
              {isLoading ? (
                <div
                  role="status"
                  className="py-16 text-center text-muted-foreground"
                >
                  正在读取定价…
                </div>
              ) : (
                <>
                  <div className="overflow-x-auto">
                    <table className="data-table pricing-table">
                      <thead>
                        <tr>
                          <th>模型名称</th>
                          {fields.map(([field, label]) => (
                            <th key={field}>{label}</th>
                          ))}
                          <th>
                            <span className="sr-only">操作</span>
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {visible.map((index) => (
                          <PriceRow
                            key={index}
                            index={index}
                            usage={estimating ? usage : undefined}
                            row={rows[index]}
                            update={update}
                          />
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {pages > 1 && (
                    <div className="flex flex-wrap justify-end items-center gap-3 p-3 border-t text-xs">
                      共 {matches.length} 个模型
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={current === 0}
                        onClick={() => setPage(current - 1)}
                      >
                        上一页
                      </Button>
                      {current + 1} / {pages}
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={current === pages - 1}
                        onClick={() => setPage(current + 1)}
                      >
                        下一页
                      </Button>
                    </div>
                  )}
                  {!visible.length && (
                    <div className="flex flex-col items-center py-16 text-muted-foreground">
                      <DollarSign className="mb-3 h-7 w-7" />
                      <p>
                        {searchQuery
                          ? '没有匹配的模型'
                          : '暂无定价，添加模型开始配置。'}
                      </p>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        )}
      </fieldset>
    </PageContainer>
  )
}
