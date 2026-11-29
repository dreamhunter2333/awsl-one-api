import { Context } from "hono"

import openaiProxy from "../openai-proxy"
import openaiAudioProxy from "../openai-audio-proxy"
import openaiImageProxy from "../openai-image-proxy"
import claudeProxy from "../claude-proxy"
import openaiResponsesProxy from "../openai-responses-proxy"

type ProviderFetch = (
    c: Context<HonoCustomType>,
    config: ChannelConfig,
    requestBody: any,
    usage: UsageTracker,
    onResponseId?: (id: string) => Promise<void>,
) => Promise<Response>

const providerMap: Record<string, ProviderFetch> = {
    "azure-openai": openaiProxy.fetch,
    "openai": openaiProxy.fetch,
    "azure-openai-audio": openaiAudioProxy.fetch,
    "openai-audio": openaiAudioProxy.fetch,
    "azure-openai-image": openaiImageProxy.fetch,
    "openai-image": openaiImageProxy.fetch,
    "claude": claudeProxy.fetch,
    "openai-responses": openaiResponsesProxy.fetch,
    "azure-openai-responses": openaiResponsesProxy.fetch,
}

export const getProvider = (type: string): ProviderFetch | undefined => {
    return providerMap[type]
}
