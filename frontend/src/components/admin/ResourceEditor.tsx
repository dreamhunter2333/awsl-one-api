import { useState, type ReactNode } from 'react'
import { Check, Sparkles } from 'lucide-react'
import { type Resource, type Change } from '@/api/admin'
import { useAdminMutation } from '@/api/queries'
import { generateTokenKey } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import type { EditorProps } from './DetailDrawer'
import { EditorMode } from './EditorMode'
type Props<T> = EditorProps & {
  resource: Resource
  save: (change: Change<T>) => Promise<Response>
  name: string
  onNameChange: (name: string) => void
  invalid: boolean
  parse: (input: unknown) => T | null
  readForm: (submit: boolean) => T
  setForm: (next: T) => void
  children: ReactNode
}

export function ResourceEditor<T>({
  resource,
  name,
  onNameChange,
  save,
  parse,
  invalid,
  readForm,
  setForm,
  item,
  id,
  close,
  children,
}: Props<T>) {
  const tokens = resource === 'tokens'
  const label = tokens ? '令牌' : '频道'
  const [key, setKey] = useState(
    () => item?.key ?? (tokens ? generateTokenKey() : ''),
  )
  const [error, setError] = useState('')
  const [json, setJson] = useState<string | null>(() =>
    item && invalid ? (item.value ?? '') : null,
  )
  const mutation = useAdminMutation(
    resource,
    save,
    label + (item ? '更新成功' : '添加成功'),
  )
  function apply(submit: boolean) {
    if (mutation.isPending) return
    try {
      const config = json === null ? readForm(submit) : parse(json)
      if (!config)
        throw new Error('配置字段类型错误，请检查 JSON 对象和数组字段')
      setError('')
      if (submit) {
        mutation.mutate(
          { key, config, id: id ?? undefined },
          { onSuccess: close },
        )
        return
      }
      if (json === null) {
        setJson(JSON.stringify(config, null, 2))
        return
      }
      setForm(config)
      setJson(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : '配置无效')
    }
  }
  return (
    <form
      className="flex min-h-0 flex-col"
      onSubmit={(e) => {
        e.preventDefault()
        apply(true)
      }}
    >
      <div className="flex items-center justify-center px-4 pb-3 sm:absolute sm:inset-x-1/4 sm:top-3 sm:p-0">
        <EditorMode
          label="表单"
          json={json !== null}
          disabled={mutation.isPending}
          onChange={() => apply(false)}
        />
      </div>
      <div
        className="editor-form min-h-0 flex-1 overflow-y-auto"
        key={json === null ? 'form' : 'json'}
      >
        <section className="settings-group">
          <div className="settings-row">
            <label htmlFor="resource-key">{label}标识</label>
            <div className="flex min-w-0 flex-1 gap-2">
              <Input
                id="resource-key"
                className="font-mono text-sm min-w-0"
                required
                value={key}
                disabled={!!item}
                onChange={(e) => setKey(e.target.value)}
                placeholder={tokens ? 'sk-…' : 'azure-chat-east'}
              />
              {tokens && !item && (
                <Button
                  variant="outline"
                  aria-label="生成新令牌"
                  onClick={() => setKey(generateTokenKey())}
                >
                  <Sparkles />
                </Button>
              )}
            </div>
          </div>
          {json === null && (
            <label className="settings-row">
              {label}名称
              <Input
                required
                value={name}
                onChange={(e) => onNameChange(e.target.value)}
                placeholder={tokens ? '例如 生产环境' : '例如 Azure 东区'}
              />
            </label>
          )}
        </section>
        {json === null ? (
          children
        ) : (
          <section className="py-5 space-y-3">
            <label htmlFor="config-json" className="block font-medium">
              JSON 配置
            </label>
            <Textarea
              id="config-json"
              spellCheck={false}
              rows={18}
              className="font-mono text-sm"
              value={json}
              onChange={(e) => {
                setError('')
                setJson(e.target.value)
              }}
            />
          </section>
        )}
      </div>
      <footer className="px-5 py-3.5 border-t">
        {(error || mutation.error) && (
          <p role="alert" className="mb-3 text-destructive">
            {error || mutation.error?.message}
          </p>
        )}
        <div className="flex justify-end gap-3">
          <Button
            variant="outline"
            disabled={mutation.isPending}
            onClick={close}
          >
            取消
          </Button>
          <Button type="submit" disabled={mutation.isPending}>
            <Check />
            {mutation.isPending ? '保存中…' : '保存' + label}
          </Button>
        </div>
      </footer>
    </form>
  )
}
