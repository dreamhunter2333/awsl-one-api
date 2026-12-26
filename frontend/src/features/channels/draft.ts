import type { ChannelConfig } from '@/types'

export function channelDraft(config: ChannelConfig | null) {
  const { deployment_mapper, embedding_models, ...fields }: ChannelConfig =
    config ??
    ({
      name: '',
      type: 'azure-openai',
      endpoint: '',
      api_key: '',
      supported_models: [],
      deployment_mapper: {},
    } satisfies ChannelConfig)
  return {
    ...fields,
    embeddingModels: embedding_models?.join(', '),
    mappings: Object.entries(deployment_mapper).map(
      ([request, deployment]) => ({ request, deployment }),
    ),
  }
}
export type ChannelDraft = ReturnType<typeof channelDraft>

export function channelConfig(
  draft: ChannelDraft,
  submit: boolean,
): ChannelConfig {
  const { mappings, embeddingModels, ...config } = draft
  const entries = mappings
    .map((row) => [row.request.trim(), row.deployment.trim()])
    .filter(([from, to]) => from || to)
  if (entries.some(([from, to]) => !from || !to))
    throw new Error('请填写完整的模型映射')
  const deployment_mapper = Object.fromEntries(entries)
  if (Object.keys(deployment_mapper).length !== entries.length)
    throw new Error('请求模型重复，请合并重复行')
  const supported_models = config.supported_models
    .map((model) => model.trim())
    .filter(Boolean)
  if (submit && !supported_models.length && !entries.length)
    throw new Error('请至少填写一个支持模型或部署映射')
  return {
    ...config,
    api_version: config.api_version || undefined,
    supported_models,
    embedding_models:
      config.type === 'openai' || config.type === 'azure-openai'
        ? embeddingModels?.split(',').map((model) => model.trim()).filter(Boolean)
        : undefined,
    deployment_mapper,
  }
}
