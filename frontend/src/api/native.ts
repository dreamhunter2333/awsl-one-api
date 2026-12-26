import type {
  AudioTestResponse,
  ImageTestResponse,
  TestResponse,
} from '@/types'
import { methodFor, type Endpoint } from '@/lib/endpoints'
import { failure, send } from './http'

function buildFilename(endpoint: string, contentType: string): string {
  const extension = contentType.split('/')[1]?.split(';')[0] || 'bin'
  const suffix = endpoint.split('/').filter(Boolean).join('-') || 'response'
  return `${suffix}.${extension}`
}

function base64ToBlobUrl(base64: string, contentType: string): string {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i)
  }

  return URL.createObjectURL(new Blob([bytes], { type: contentType }))
}

type ImageApiPayload = {
  data?: Array<{
    b64_json?: string
    url?: string
  }>
  usage?: ImageTestResponse['usage']
}

function extractImageTestResponse(
  endpoint: string,
  payload: ImageApiPayload,
): ImageTestResponse | null {
  const firstImage = Array.isArray(payload.data) ? payload.data[0] : null
  const imageUrl = typeof firstImage?.url === 'string' ? firstImage.url : null
  const b64Json =
    typeof firstImage?.b64_json === 'string' ? firstImage.b64_json : null
  const contentType = 'image/png'

  const url = imageUrl || (b64Json && base64ToBlobUrl(b64Json, contentType))
  if (!url) return null
  return {
    object: 'image',
    contentType,
    count: payload.data?.length ?? 0,
    url,
    filename: buildFilename(endpoint, contentType),
    usage: payload.usage,
  }
}

type TestOptions = {
  signal?: AbortSignal
  onHeaders?: (status: number) => void
  onStream?: (preview: string) => void
}

async function readStreamPreview(
  body: ReadableStream<Uint8Array>,
  onStream: (preview: string) => void,
) {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  const limit = 64 * 1024
  let text = ''
  let truncated = false
  const append = (chunk: string) => {
    if (!chunk) return
    const remaining = limit - text.length
    text += chunk.slice(0, remaining)
    truncated = chunk.length > remaining
    onStream(truncated ? text + '\n… 已达到预览上限，仍在接收响应' : text)
  }

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!truncated) append(decoder.decode(value, { stream: true }))
    }
    if (!truncated) append(decoder.decode())
    return truncated ? text + '\n… 响应超过预览上限' : text
  } finally {
    reader.releaseLock()
  }
}

export async function testApi(
  endpoint: Endpoint,
  token: string,
  body: unknown,
  options: TestOptions = {},
): Promise<{ status: number; data: TestResponse }> {
  const method = methodFor(endpoint)
  const response = await send(endpoint, {
    method,
    signal: options.signal,
    headers: {
      ...(method === 'POST' && { 'Content-Type': 'application/json' }),
      Authorization: `Bearer ${token}`,
    },
    body: method === 'POST' ? JSON.stringify(body) : undefined,
  })

  options.onHeaders?.(response.status)
  if (!response.ok) throw await failure(response)
  const contentType =
    response.headers
      .get('content-type')
      ?.split(';', 1)[0]
      .trim()
      .toLowerCase() ?? ''
  if (
    contentType === 'text/event-stream' &&
    response.body &&
    options.onStream
  ) {
    return {
      status: response.status,
      data: await readStreamPreview(response.body, options.onStream),
    }
  }

  if (
    contentType.startsWith('audio/') ||
    (endpoint === '/v1/audio/speech' &&
      contentType.startsWith('application/octet-stream'))
  ) {
    const blob = await response.blob()
    const audioResponse: AudioTestResponse = {
      object: 'audio',
      contentType,
      size: blob.size,
      url: URL.createObjectURL(blob),
      filename: buildFilename(endpoint, contentType),
    }
    return { status: response.status, data: audioResponse }
  }

  if (
    endpoint.startsWith('/v1/images/') &&
    contentType.includes('application/json')
  ) {
    const payload = await response.json()
    const imageResponse = extractImageTestResponse(endpoint, payload)
    return { status: response.status, data: imageResponse ?? payload }
  }
  const data = contentType.includes('application/json')
    ? await response.json()
    : await response.text()
  return { status: response.status, data }
}
