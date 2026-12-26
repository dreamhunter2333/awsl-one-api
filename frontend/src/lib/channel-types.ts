import type { ChannelConfig } from '@/types'

export const channelTypes = [
  { value: 'azure-openai', label: 'Azure OpenAI' },
  { value: 'openai', label: 'OpenAI' },
  { value: 'azure-openai-audio', label: 'Azure OpenAI Audio' },
  { value: 'openai-audio', label: 'OpenAI Audio' },
  { value: 'azure-openai-image', label: 'Azure OpenAI Image' },
  { value: 'openai-image', label: 'OpenAI Image' },
  { value: 'claude', label: 'Claude' },
  { value: 'openai-responses', label: 'OpenAI Responses' },
  { value: 'azure-openai-responses', label: 'Azure OpenAI Responses' },
] satisfies { value: ChannelConfig['type']; label: string }[]

export const channelLabel = (type: string) =>
  channelTypes.find((t) => t.value === type)?.label ?? type
