import { useState } from 'react'
import { admin } from '@/api/admin'
import { ResourceEditor } from '@/components/admin/ResourceEditor'
import type { EditorProps } from '@/components/admin/DetailDrawer'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { parseTokenConfig } from '@/lib/config'
import { cost } from '../usage/format'
import type { TokenConfig } from '@/types'
import { resetLabel } from './quota'
import { ChannelAccess } from './ChannelAccess'

const quotas = [
  ['total_quota', '总额度'],
  ['daily_quota', '每日额度'],
  ['monthly_quota', '每月额度'],
] as const

export default function TokenEditor(props: EditorProps) {
  const [initial] = useState(() => parseTokenConfig(props.item?.value))
  const [draft, setDraft] = useState<TokenConfig>(
    () =>
      initial ?? {
        name: '',
        channel_keys: [],
        total_quota: 0,
        daily_quota: 0,
        monthly_quota: 0,
      },
  )
  const monthly = draft.quota_mode === 'monthly'
  const resetDay = draft.monthly_reset_day ?? 1
  const previousDay = initial?.monthly_reset_day
  const legacyDay =
    previousDay === 29 || previousDay === 30 ? previousDay : undefined
  const budget = monthly ? 'monthly_quota' : 'total_quota'
  return (
    <ResourceEditor
      {...props}
      resource="tokens"
      save={admin.saveToken}
      name={draft.name}
      onNameChange={(name) => setDraft({ ...draft, name })}
      invalid={!initial}
      parse={(value) => {
        const config = parseTokenConfig(value)
        const day = config?.monthly_reset_day
        if ((day === 29 || day === 30) && day !== legacyDay)
          throw new Error('请选择 1 至 28 日或每月最后一天')
        return config
      }}
      readForm={() => {
        if (!monthly) return { ...draft, monthly_reset_day: undefined }
        if (!draft.monthly_quota || draft.monthly_quota <= 0)
          throw new Error('请设置大于 0 的每月订阅额度')
        return { ...draft, total_quota: 0, monthly_reset_day: resetDay }
      }}
      setForm={setDraft}
    >
      <section className="space-y-3 py-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3>额度方案</h3>
          <div className="segmented" role="group" aria-label="额度方案">
            <button
              type="button"
              aria-pressed={!monthly}
              onClick={() => setDraft({ ...draft, quota_mode: 'fixed' })}
            >
              固定额度
            </button>
            <button
              type="button"
              aria-pressed={monthly}
              onClick={() => setDraft({ ...draft, quota_mode: 'monthly' })}
            >
              按月订阅
            </button>
          </div>
        </div>
        <div
          className={
            monthly ? 'grid grid-cols-2 gap-3' : 'grid gap-3 sm:grid-cols-3'
          }
        >
          {(monthly ? [quotas[2], quotas[1]] : quotas).map(([field, label]) => (
            <div key={field}>
              <label>
                {label}
                <Input
                  className="mt-2"
                  type="number"
                  min={0}
                  step="any"
                  required={monthly && field === 'monthly_quota'}
                  value={draft[field] || ''}
                  placeholder={field === budget ? '0' : '不限'}
                  onChange={(e) =>
                    setDraft({ ...draft, [field]: Number(e.target.value) })
                  }
                />
              </label>
              <span className="mt-1 block text-xs text-muted-foreground">
                {field !== budget && !draft[field]
                  ? '不限'
                  : cost(draft[field] ?? 0)}
              </span>
            </div>
          ))}
        </div>
        <div
          className="flex flex-wrap gap-1.5"
          role="group"
          aria-label={monthly ? '每月订阅金额' : '总额度金额'}
        >
          {[1, 5, 10, 20, 50, 100].map((value) => (
            <Button
              variant={draft[budget] === value * 1e6 ? 'default' : 'outline'}
              size="sm"
              className="flex-1 px-2"
              key={value}
              aria-pressed={draft[budget] === value * 1e6}
              onClick={() => setDraft({ ...draft, [budget]: value * 1e6 })}
            >
              ${value}
            </Button>
          ))}
        </div>
        {monthly && (
          <div className="settings-row border-t">
            <label htmlFor="monthly-reset-day">每月重置日</label>
            <Select
              value={String(resetDay)}
              onValueChange={(value) =>
                setDraft({ ...draft, monthly_reset_day: Number(value) })
              }
            >
              <SelectTrigger
                id="monthly-reset-day"
                className="w-auto flex-initial text-primary"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="end" className="min-w-32">
                {Array.from({ length: 28 }, (_, i) => (
                  <SelectItem key={i} value={String(i + 1)}>
                    {i + 1} 日
                  </SelectItem>
                ))}
                {legacyDay && (
                  <SelectItem value={String(legacyDay)}>
                    {legacyDay} 日
                  </SelectItem>
                )}
                <SelectItem value="31">每月最后一天</SelectItem>
              </SelectContent>
            </Select>
          </div>
        )}
        <p className="text-xs leading-5 text-muted-foreground">
          1,000,000 配额单位等于 $1。
          {monthly ? (
            <>
              {resetLabel(resetDay)} 00:00 UTC 重置，余额不结转。
              {resetDay === legacyDay &&
                '当月没有该日期时，在月末最后一天重置。'}
              {initial &&
                (initial.monthly_reset_day ?? 1) !== resetDay &&
                '保存后将按新周期重新统计用量。'}
            </>
          ) : (
            '总额度为 0 或用尽时暂停使用。每日和每月额度留空表示不限。'
          )}
        </p>
      </section>
      <ChannelAccess
        selected={draft.channel_keys}
        onChange={(channel_keys) => setDraft({ ...draft, channel_keys })}
      />
    </ResourceEditor>
  )
}
