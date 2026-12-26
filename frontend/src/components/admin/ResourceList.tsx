import { ConfirmAction } from '@/components/ui/alert-dialog'
import { useState } from 'react'
import { Link as RouteLink } from 'react-router-dom'
import { usageLink } from '@/features/usage/format'
import type { ReactNode, ComponentType } from 'react'
import {
  useCatalog,
  type CatalogRow,
  type Search as SearchParams,
} from './useCatalog'
import type { Page } from '@/types'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { DetailDrawer, type EditorProps } from './DetailDrawer'
import {
  ChevronLeft,
  ChevronRight,
  Copy,
  Key,
  LayoutGrid,
  Rows3,
  ChartNoAxesCombined,
  Link,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { PageContainer } from '@/components/ui/page-container'
import { cn } from '@/lib/utils'

type Props<T extends CatalogRow> = {
  resource: 'channels' | 'tokens'
  load: (search: SearchParams, signal: AbortSignal) => Promise<Page<T>>
  filters: { value: string; label: string }[]
  columns: ReactNode
  card: (item: T) => ReactNode
  cells: (item: T) => ReactNode
  actions?: (item: T) => ReactNode
  editor: ComponentType<EditorProps>
}
export function ResourceList<T extends CatalogRow>({
  resource,
  load,
  filters,
  columns,
  card,
  cells,
  actions,
  editor,
}: Props<T>) {
  const {
    query,
    label,
    editing,
    edit,
    input,
    setInput,
    search,
    setSearch,
    reset,
    pages,
    current,
    total,
    remove,
    copy,
  } = useCatalog(resource, load)
  const viewKey = resource + '-view'
  const [grid, setGrid] = useState(
    () => localStorage.getItem(viewKey) === 'grid',
  )
  const tokens = resource === 'tokens'
  const Icon = tokens ? Key : Link
  const { isFetching, isLoading, isError, refetch } = query
  const rows = query.data?.items ?? []
  const setPage = (page: number) => {
    setSearch({ ...search, page })
    document.getElementById('main-content')?.scrollTo(0, 0)
  }
  const add = (
    <Button size="sm" onClick={() => edit(null)}>
      <Plus />
      添加{label}
    </Button>
  )

  function identity(item: T) {
    const { id, displayKey } = item
    const name = item.name || displayKey
    return (
      <>
        <button
          type="button"
          className="block max-w-full text-left truncate font-medium hover:text-primary"
          onClick={() => edit(id)}
        >
          {item.name || '配置解析失败'}
        </button>
        <button
          type="button"
          aria-label={`复制 ${name} 标识`}
          onClick={() => copy(item)}
          className="group mt-1 flex max-w-full items-center gap-2 text-xs text-muted-foreground hover:text-primary"
        >
          <span className="truncate font-mono">{displayKey}</span>
          <Copy className="size-3 shrink-0 sm:opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100" />
        </button>
      </>
    )
  }
  function controls(item: T) {
    const { id } = item
    const name = item.name || item.displayKey
    return (
      <>
        {grid && (
          <Button
            asChild
            variant="ghost"
            size="sm"
            className="mr-auto px-2"
            title="用量明细"
          >
            <RouteLink
              aria-label={'查看用量 ' + name}
              to={usageLink(tokens ? { token: id } : { channel: id })}
            >
              <ChartNoAxesCombined />
              用量
            </RouteLink>
          </Button>
        )}
        <Button
          variant="ghost"
          size="icon"
          aria-label={'编辑 ' + name}
          title="编辑"
          onClick={() => edit(id)}
        >
          <Pencil />
        </Button>
        {actions?.(item)}
        <ConfirmAction
          title={'删除' + label + '？'}
          description={'将删除「' + name + '」。此操作无法撤销。'}
          destructive
          action="删除"
          onConfirm={() => remove.mutate(id)}
        >
          <Button
            variant="ghost"
            size="icon"
            className="text-muted-foreground hover:text-destructive"
            aria-label={'删除 ' + name}
            title="删除"
            disabled={remove.isPending}
          >
            <Trash2 />
          </Button>
        </ConfirmAction>
      </>
    )
  }
  return (
    <PageContainer
      title={label + '管理'}
      actions={
        <>
          <Button
            variant="ghost"
            size="icon"
            title="刷新"
            aria-label={'刷新' + label}
            onClick={() => refetch()}
            disabled={isFetching}
          >
            <RefreshCw className={cn(isFetching && 'animate-spin')} />
          </Button>
          {add}
        </>
      }
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative min-w-36 flex-1 max-sm:basis-full sm:max-w-80">
            <Search className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
            <Input
              aria-label={'搜索' + label}
              placeholder="搜索名称或标识…"
              value={input}
              maxLength={512}
              onChange={(e) => {
                setInput(e.target.value)
              }}
              className="filter-field pl-9"
            />
          </div>
          <Select
            value={search.filter || 'any'}
            onValueChange={(value) =>
              setSearch({
                ...search,
                filter: value === 'any' ? '' : value,
                page: 1,
              })
            }
          >
            <SelectTrigger
              aria-label={'筛选' + label}
              className="mr-auto w-auto min-w-0 max-w-full max-sm:flex-1"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="any">
                {tokens ? '全部范围' : '全部类型'}
              </SelectItem>
              {filters.map((f) => (
                <SelectItem key={f.value} value={f.value}>
                  {f.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <span className="text-xs text-muted-foreground">
            {isLoading
              ? '读取中…'
              : isError
                ? '读取失败'
                : `共 ${total} 个${label}`}
          </span>
          <div className="segmented" role="group" aria-label="显示方式">
            {[true, false].map((value) => {
              const View = value ? LayoutGrid : Rows3
              return (
                <button
                  key={String(value)}
                  aria-label={value ? '卡片视图' : '列表视图'}
                  aria-pressed={grid === value}
                  className="!px-2.5"
                  onClick={() => {
                    setGrid(value)
                    localStorage.setItem(viewKey, value ? 'grid' : 'list')
                  }}
                >
                  <View className="size-4" />
                </button>
              )
            })}
          </div>
        </div>
        {isLoading ? (
          <div
            role="status"
            className="py-16 text-center text-muted-foreground"
          >
            正在加载{label}…
          </div>
        ) : isError ? (
          <div role="alert" className="py-16 text-center">
            <p className="mb-4 text-destructive">无法读取{label}，请重试。</p>
            <Button variant="outline" onClick={() => refetch()}>
              重新加载
            </Button>
          </div>
        ) : !total && !search.term && !search.filter ? (
          <div className="flex flex-col items-center px-6 py-20 text-center">
            <Icon className="mb-4 h-8 w-8 text-muted-foreground" />
            <h2 className="text-lg">还没有{label}</h2>
            <p className="mb-6 mt-2 text-sm text-muted-foreground">
              {tokens
                ? '为应用创建独立的令牌，设置可访问频道与使用配额。'
                : '接入服务商后，即可转发原生 API 请求。'}
            </p>
          </div>
        ) : !rows.length ? (
          <div className="py-16 text-center text-muted-foreground">
            未找到匹配的{label}
            <Button variant="link" onClick={reset}>
              清除搜索
            </Button>
          </div>
        ) : grid ? (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {rows.map((item) => (
              <div
                key={item.id}
                className="panel flex min-w-0 flex-col overflow-hidden"
              >
                <div className="flex items-center gap-3 p-5 pb-0">
                  <div className="size-9 shrink-0 bg-muted text-muted-foreground grid place-items-center rounded-lg">
                    <Icon className="size-5" />
                  </div>
                  <div className="min-w-0 text-[15px]">{identity(item)}</div>
                </div>
                <div className="p-5 flex-1">{card(item)}</div>
                <div className="flex items-center gap-1 px-3 py-2 border-t bg-muted/30 text-muted-foreground">
                  {controls(item)}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="panel overflow-x-auto">
            <table className="data-table resource-table">
              <thead>
                <tr>
                  <th>{label}</th>
                  {columns}
                  <th className="text-right">操作</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((item) => (
                  <tr key={item.id}>
                    <td>
                      <div className="max-w-56">{identity(item)}</div>
                    </td>
                    {cells(item)}
                    <td>
                      <div className="flex justify-end gap-1 text-muted-foreground">
                        {controls(item)}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {pages > 1 && !isError && (
          <div className="flex items-center justify-between border-t px-4 py-2 text-[13px] text-muted-foreground">
            <span aria-live="polite">
              第 {current} / {pages} 页
            </span>
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="icon"
                aria-label="上一页"
                disabled={current === 1}
                onClick={() => setPage(current - 1)}
              >
                <ChevronLeft />
              </Button>
              <Button
                variant="outline"
                size="icon"
                aria-label="下一页"
                disabled={current === pages}
                onClick={() => setPage(current + 1)}
              >
                <ChevronRight />
              </Button>
            </div>
          </div>
        )}
      </div>
      {editing !== undefined && (
        <DetailDrawer
          key={editing}
          resource={resource}
          id={editing}
          close={() => edit(undefined)}
          editor={editor}
        />
      )}
    </PageContainer>
  )
}
