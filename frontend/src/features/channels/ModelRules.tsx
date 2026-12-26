import { ArrowRight, Plus, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import type { ChannelDraft } from './draft'

export function ModelRules({
  draft,
  patch,
}: {
  draft: ChannelDraft
  patch: (change: Partial<ChannelDraft>) => void
}) {
  const { supported_models: models, mappings } = draft
  return (
    <section className="space-y-3 py-5">
      <h3>模型与部署</h3>
      <p className="text-xs text-muted-foreground">
        支持精确名称与 * 通配符。部署名不同时，添加请求模型到上游模型的映射。
      </p>
      {(draft.type === 'openai' || draft.type === 'azure-openai') && (
        <>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={draft.embeddingModels !== undefined}
              onChange={(e) =>
                patch({ embeddingModels: e.target.checked ? '' : undefined })
              }
            />
            区分对话和向量模型
          </label>
          {draft.embeddingModels !== undefined && (
            <label className="block text-xs text-muted-foreground">
              向量模型仅用于嵌入接口，其余模型仅用于对话。多个名称用英文逗号分隔。
              <Input
                aria-label="向量模型"
                className="mt-2"
                value={draft.embeddingModels}
                placeholder="text-embedding-*"
                onChange={(e) => patch({ embeddingModels: e.target.value })}
              />
            </label>
          )}
        </>
      )}
      {models.map((model, i) => (
        <div className="flex gap-2" key={i}>
          <Input
            aria-label="支持模型"
            value={model}
            placeholder="gpt-*"
            onChange={(e) =>
              patch({
                supported_models: models.map((m, j) =>
                  i === j ? e.target.value : m,
                ),
              })
            }
          />
          <Button
            size="icon"
            variant="ghost"
            aria-label={'删除支持模型 ' + (model || i + 1)}
            onClick={() =>
              patch({ supported_models: models.filter((_, j) => i !== j) })
            }
          >
            <Trash2 />
          </Button>
        </div>
      ))}
      {mappings.map((row, i) => {
        const edit = (field: keyof typeof row, value: string) =>
          patch({
            mappings: mappings.map((m, j) =>
              i === j ? { ...row, [field]: value } : m,
            ),
          })
        return (
          <div key={i} className="flex items-center gap-2">
            <Input
              className="min-w-0 flex-1"
              aria-label="请求模型"
              placeholder="请求模型"
              value={row.request}
              onChange={(e) => edit('request', e.target.value)}
            />
            <ArrowRight className="size-4 text-muted-foreground" />
            <Input
              className="min-w-0 flex-1"
              aria-label="上游模型"
              placeholder="上游模型"
              value={row.deployment}
              onChange={(e) => edit('deployment', e.target.value)}
            />
            <Button
              size="icon"
              variant="ghost"
              aria-label={'删除模型映射 ' + (row.request || i + 1)}
              onClick={() =>
                patch({ mappings: mappings.filter((_, j) => i !== j) })
              }
            >
              <Trash2 />
            </Button>
          </div>
        )
      })}
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="outline"
          onClick={() => patch({ supported_models: [...models, ''] })}
        >
          <Plus />
          添加支持模型
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={() =>
            patch({ mappings: [...mappings, { request: '', deployment: '' }] })
          }
        >
          <Plus />
          添加模型映射
        </Button>
      </div>
    </section>
  )
}
