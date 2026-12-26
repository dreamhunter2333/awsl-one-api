import { useSearchParams } from 'react-router-dom'
import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { admin, type Resource } from '@/api/admin'
import { useAdminMutation } from '@/api/queries'
import type { Page } from '@/types'
import { copyToClipboard } from '@/lib/utils'
import { useToast } from '@/components/ui/use-toast'

export type Search = {
  page: number
  size: number
  term: string
  filter: string
}
export type CatalogRow = { id: string; displayKey: string; name: string | null }

export function useCatalog<T extends CatalogRow>(
  resource: Resource,
  load: (search: Search, signal: AbortSignal) => Promise<Page<T>>,
) {
  const [input, setInput] = useState('')
  const [search, setSearch] = useState<Search>({
    term: '',
    filter: '',
    page: 1,
    size: 20,
  })
  const [params, setParams] = useSearchParams()
  const editing = params.has('new') ? null : params.get('edit') || undefined
  function edit(id?: string | null) {
    setParams(id === null ? { new: '' } : id ? { edit: id } : {}, {
      replace: true,
    })
  }
  const notify = useToast((s) => s.addToast)
  const label = resource === 'tokens' ? '令牌' : '频道'
  useEffect(() => {
    const term = input.trim()
    if (term === search.term) return
    const timer = setTimeout(
      () => setSearch((prev) => ({ ...prev, term, page: 1 })),
      180,
    )
    return () => clearTimeout(timer)
  }, [input, search.term])
  const query = useQuery({
    queryKey: [resource, search] as const,
    queryFn: ({ signal }) => load(search, signal),
    placeholderData: (data, previous) => {
      if (!previous) return
      const [kind, params] = previous.queryKey
      if (kind === resource && params.page === search.page && params.filter === search.filter)
        return data
    },
    gcTime: 0,
  })
  const total = query.data?.total ?? 0
  const pages = Math.max(1, Math.ceil(total / search.size))
  const current = query.data ? Math.min(search.page, pages) : search.page
  useEffect(() => {
    if (current !== search.page)
      setSearch((prev) => ({ ...prev, page: current }))
  }, [current, search.page])
  const remove = useAdminMutation(
    resource,
    (id: string) => admin.remove(resource, id),
    label + '已删除',
  )
  async function copy(item: T) {
    try {
      const key =
        resource === 'tokens'
          ? (await admin.detail(resource, item.id)).key
          : item.id
      await copyToClipboard(key)
      notify('已复制到剪贴板', 'success')
    } catch {
      notify('复制失败', 'error')
    }
  }
  const reset = () => {
    setInput('')
    setSearch({ ...search, term: '', filter: '', page: 1 })
  }
  return {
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
  }
}
