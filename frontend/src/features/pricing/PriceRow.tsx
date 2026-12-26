import { calculateCost, type Usage } from '../../../../src/cost'
import { cost } from '../usage/format'
import { memo, useState } from 'react'
import { Trash2, ChevronDown } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { fields, type PricingRow } from './usePricing'

const advanced = [
  ['cache_write', '缓存写入'],
  ['cache_write_1h', '一小时缓存写入'],
  ['cache_write_12h', '12 小时缓存写入'],
  ['long_context_threshold', '长上下文阈值（输入 Token）'],
  ['long_input_multiplier', '长输入及缓存倍率'],
  ['long_output_multiplier', '长输出倍率'],
  ['image_input', '图像输入'],
  ['image_cache', '图像缓存'],
  ['image_output', '图像输出'],
] as const

type RowProps = {
  row: PricingRow
  usage?: Usage
  index: number
  update: (index: number, row: PricingRow | null) => void
}

function estimate(row: PricingRow, usage: Usage) {
  if (
    Object.values(row).some((value) => typeof value === 'number' && value < 0)
  )
    return '费率无效'
  try {
    return cost(calculateCost(row, usage))
  } catch {
    return '无法试算'
  }
}

export const PriceRow = memo(function PriceRow({
  row,
  usage,
  index,
  update,
}: RowProps) {
  const [expanded, setExpanded] = useState(false)
  return (
    <>
      <tr>
        <td>
          <Input
            aria-label={`模型名称 ${index + 1}`}
            className="min-w-0 md:min-w-44 font-mono text-xs"
            value={row.model}
            placeholder="模型名称"
            onChange={(e) => update(index, { ...row, model: e.target.value })}
          />
          <div className="flex items-center justify-between gap-2 mt-2 flex-wrap">
            <button
              className="flex items-center gap-1 text-xs text-primary max-md:min-h-8"
              aria-expanded={expanded}
              type="button"
              onClick={() => setExpanded(!expanded)}
            >
              高级费率
              <ChevronDown
                className={expanded ? 'size-3 rotate-180' : 'size-3'}
              />
            </button>
            {usage && (
              <output
                aria-label={'试算费用 ' + (index + 1)}
                className="text-xs font-medium"
              >
                {estimate(row, usage)}
              </output>
            )}
          </div>
        </td>
        {fields.map(([field, label]) => (
          <td key={field}>
            <span className="mb-2 block text-xs text-muted-foreground md:hidden">
              {label}
            </span>
            <Input
              aria-label={`${label} ${index + 1}`}
              type="number"
              min="0"
              step="0.001"
              className="min-w-0 md:min-w-24 tabular-nums"
              value={row[field] ?? (field === 'cache' ? '' : 0)}
              placeholder={field === 'cache' ? '同输入' : '0'}
              onChange={(e) =>
                update(index, {
                  ...row,
                  [field]:
                    field === 'cache' && !e.target.value
                      ? undefined
                      : Number(e.target.value),
                })
              }
            />
          </td>
        ))}
        <td>
          <Button
            variant="ghost"
            size="icon"
            aria-label={`删除模型 ${row.model || index + 1}`}
            className="text-muted-foreground hover:text-destructive"
            onClick={() => update(index, null)}
          >
            <Trash2 />
          </Button>
        </td>
      </tr>
      {expanded && (
        <tr className="bg-muted/40">
          <td colSpan={6} className="text-left">
            <div className="grid gap-3 text-left sm:grid-cols-3 xl:grid-cols-3">
              {advanced.map(([field, label]) => (
                <label className="text-xs" key={field}>
                  {label}
                  <Input
                    type="number"
                    className="mt-2"
                    min={field === 'long_context_threshold' ? 1 : 0}
                    step={field === 'long_context_threshold' ? 1 : 'any'}
                    value={row[field] ?? ''}
                    placeholder="默认"
                    onChange={(e) =>
                      update(index, {
                        ...row,
                        [field]:
                          e.target.value === ''
                            ? undefined
                            : e.target.valueAsNumber,
                      })
                    }
                  />
                </label>
              ))}
            </div>
          </td>
        </tr>
      )}
    </>
  )
})
