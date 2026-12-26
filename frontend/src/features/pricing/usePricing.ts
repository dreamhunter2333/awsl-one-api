import { useState, useMemo, useCallback } from 'react'
import { useQuery } from '@tanstack/react-query'
import { queries, useAdminMutation } from '@/api/queries'
import { admin } from '@/api/admin'
import { parsePricingConfig, pricingFromRows } from '@/lib/config'
import { useToast } from '@/components/ui/use-toast'
import type { PricingConfig, PricingModel } from '@/types'

export type PricingRow = PricingModel & { model: string }
const toRows = (prices: PricingConfig) =>
  Object.entries(prices).map(([model, price]) => ({ ...price, model }))

export function usePricing() {
  const [draft, setDraft] = useState<PricingRow[] | string | null>(null)
  const [dirty, setDirty] = useState(false)
  const addToast = useToast((s) => s.addToast)
  const { data, isLoading, isFetching, isError, refetch } = useQuery(
    queries.pricing,
  )
  const saveMutation = useAdminMutation(
    'pricing',
    admin.savePricing,
    '定价配置已保存',
  )
  const savedRows = useMemo(() => toRows(data ?? {}), [data])
  const rows = Array.isArray(draft) ? draft : savedRows
  const isJson = typeof draft === 'string'
  const apply = (save: boolean) => {
    try {
      const config = isJson ? parsePricingConfig(draft) : pricingFromRows(rows)
      if (!config)
        throw new Error('定价 JSON 必须是模型到价格的对象，价格必须为非负数字')
      if (save)
        return saveMutation.mutate(config, {
          onSuccess: () => {
            setDraft((current) =>
              current === draft
                ? isJson
                  ? JSON.stringify(config, null, 2)
                  : null
                : current,
            )
            setDirty(false)
          },
        })
      setDraft(isJson ? toRows(config) : JSON.stringify(config, null, 2))
    } catch (error) {
      addToast(error instanceof Error ? error.message : '定价配置无效', 'error')
    }
  }

  const refresh = async () => {
    const result = await refetch()
    if (!result.data || result.isError) return
    setDirty(false)
    const next = isJson ? JSON.stringify(result.data, null, 2) : null
    setDraft((current) => (current === draft ? next : current))
  }
  const update = useCallback(
    (index: number, row: PricingRow | null) => {
      setDirty(true)
      setDraft((current) => {
        const next = (Array.isArray(current) ? current : savedRows).slice()
        if (row) next[index] = row
        else next.splice(index, 1)
        return next
      })
    },
    [savedRows],
  )

  return {
    rows,
    json: isJson ? draft : null,
    editJson: (value: string) => {
      setDirty(true)
      setDraft(value)
    },
    dirty,
    saveMutation,
    isLoading,
    isFetching,
    isError,
    refresh,
    update,
    apply,
  }
}

export const fields = [
  ['input', '输入单价'],
  ['output', '输出单价'],
  ['cache', '缓存读取单价'],
  ['request', '按次配额'],
] as const
