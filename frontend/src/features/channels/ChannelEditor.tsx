import { useState } from 'react'
import { admin } from '@/api/admin'
import { ResourceEditor } from '@/components/admin/ResourceEditor'
import type { EditorProps } from '@/components/admin/DetailDrawer'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { channelTypes } from '@/lib/channel-types'
import { parseChannelConfig } from '@/lib/config'
import { channelConfig, channelDraft, type ChannelDraft } from './draft'
import { ModelRules } from './ModelRules'

export default function ChannelEditor(props: EditorProps) {
  const [initial] = useState(() => parseChannelConfig(props.item?.value))
  const [draft, setDraft] = useState(() => channelDraft(initial))
  const patch = (change: Partial<ChannelDraft>) =>
    setDraft({ ...draft, ...change })
  const versioned = draft.type.startsWith('azure-') || draft.type === 'claude'
  return (
    <ResourceEditor
      {...props}
      resource="channels"
      save={admin.saveChannel}
      name={draft.name}
      onNameChange={(name) => patch({ name })}
      invalid={!initial}
      parse={parseChannelConfig}
      readForm={(submit) => channelConfig(draft, submit)}
      setForm={(config) => setDraft(channelDraft(config))}
    >
      <section className="settings-group">
        <div className="settings-row">
          <label htmlFor="channel-type">频道类型</label>
          <Select
            value={draft.type}
            onValueChange={(value) =>
              patch({ type: value as ChannelDraft['type'] })
            }
          >
            <SelectTrigger
              id="channel-type"
              className="w-auto flex-initial justify-end text-primary"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="end">
              {channelTypes.map(({ value, label }) => (
                <SelectItem key={value} value={value}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <label className="settings-row">
          API 端点
          <Input
            required
            type="url"
            value={draft.endpoint}
            onChange={(e) => patch({ endpoint: e.target.value })}
            placeholder="https://…"
          />
        </label>
        <label className="settings-row">
          API 密钥
          <Input
            required
            type="password"
            autoComplete="off"
            value={draft.api_key}
            onChange={(e) => patch({ api_key: e.target.value })}
            placeholder="sk-…"
          />
        </label>
        {versioned && (
          <label className="settings-row">
            API 版本
            <Input
              value={draft.api_version ?? ''}
              onChange={(e) => patch({ api_version: e.target.value })}
              placeholder={
                draft.type === 'azure-openai-responses' ? 'v1 留空' : '可选'
              }
            />
          </label>
        )}
      </section>
      <ModelRules draft={draft} patch={patch} />
      <section className="settings-group">
        <label className="settings-row">
          路由优先级
          <Input
            type="number"
            min={-1000}
            max={1000}
            placeholder="0"
            value={draft.priority ?? ''}
            onChange={(e) =>
              patch({
                priority:
                  e.target.value === '' ? undefined : e.target.valueAsNumber,
              })
            }
          />
        </label>
        <label className="settings-row">
          同级路由权重
          <Input
            type="number"
            min={1}
            max={1000}
            placeholder="1"
            value={draft.weight ?? ''}
            onChange={(e) =>
              patch({
                weight:
                  e.target.value === '' ? undefined : e.target.valueAsNumber,
              })
            }
          />
        </label>
      </section>
    </ResourceEditor>
  )
}
