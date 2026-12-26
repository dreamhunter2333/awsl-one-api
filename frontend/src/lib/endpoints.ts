export const endpoints = {
  '/v1/chat/completions': {
    title: '对话补全',
    body: {
      model: 'gpt-3.5-turbo',
      messages: [
        {
          role: 'user',
          content: 'Hello, how are you?',
        },
      ],
      temperature: 0.7,
      max_tokens: 100,
    },
  },
  '/v1/messages': {
    title: 'Claude 消息',
    body: {
      model: 'claude-3-5-sonnet-20241022',
      max_tokens: 1024,
      messages: [
        {
          role: 'user',
          content: 'Hello, Claude!',
        },
      ],
    },
  },
  '/v1/responses': {
    title: 'Responses',
    body: {
      model: 'gpt-4o-mini',
      input: 'Hello, Responses API!',
    },
  },
  '/v1/audio/speech': {
    title: '语音合成',
    body: {
      model: 'gpt-4o-mini-tts',
      input: 'The quick brown fox jumped over the lazy dog',
      voice: 'alloy',
    },
  },
  '/v1/images/generations': {
    title: '图像生成',
    body: {
      model: 'gpt-image-2',
      prompt: 'A clean product dashboard screenshot with crisp typography',
      size: '1024x1024',
      quality: 'high',
      n: 1,
    },
  },
  '/v1/embeddings': {
    title: '向量嵌入',
    body: {
      model: 'text-embedding-3-small',
      input: 'The quick brown fox jumped over the lazy dog',
    },
  },
  '/v1/models': {
    title: '模型列表',
    body: null,
  },
}

export type Endpoint = keyof typeof endpoints

export function isEndpoint(value: unknown): value is Endpoint {
  return (
    typeof value === 'string' &&
    Object.prototype.hasOwnProperty.call(endpoints, value)
  )
}

export function templateFor(path: Endpoint, model?: string) {
  const body = endpoints[path].body
  if (!body) return ''
  return JSON.stringify(model ? { ...body, model } : body, null, 2)
}

export function methodFor(path: Endpoint) {
  return endpoints[path].body ? 'POST' : 'GET'
}

export const paths = Object.keys(endpoints) as Endpoint[]
export function testPath(path: Endpoint) {
  return '/api-test?endpoint=' + encodeURIComponent(path)
}

export function channelTest(type: string, models: string[]) {
  const path =
    type === 'claude'
      ? '/v1/messages'
      : type.endsWith('-responses')
        ? '/v1/responses'
        : type.endsWith('-image')
          ? '/v1/images/generations'
          : type.endsWith('-audio')
            ? '/v1/audio/speech'
            : '/v1/chat/completions'
  const model = models.find((m) => !m.includes('*'))
  return testPath(path) + (model ? '&model=' + encodeURIComponent(model) : '')
}
