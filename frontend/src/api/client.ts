import { ApiResponse, AudioTestResponse, ImageTestResponse, TestResponse } from '@/types'

const BASE_URL = import.meta.env.VITE_API_BASE_URL || ''

// 错误类型
export class ApiError extends Error {
  status: number

  constructor(message: string, status: number) {
    super(message)
    this.name = 'ApiError'
    this.status = status
  }
}

// 全局错误处理回调
let onUnauthorized: (() => void) | null = null
let onError: ((error: ApiError) => void) | null = null

export function setErrorHandlers(handlers: {
  onUnauthorized?: () => void
  onError?: (error: ApiError) => void
}) {
  onUnauthorized = handlers.onUnauthorized || null
  onError = handlers.onError || null
}

// 请求拦截器
async function requestInterceptor(config: RequestInit): Promise<RequestInit> {
  const headers = new Headers(config.headers)

  // 设置默认 Content-Type
  if (!headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json')
  }

  // 添加 admin token
  const adminToken = localStorage.getItem('adminToken')
  if (adminToken) {
    headers.set('x-admin-token', adminToken)
  }

  return { ...config, headers }
}

// 响应拦截器
async function responseInterceptor(response: Response, isAdminRequest = true): Promise<any> {
  if (!response.ok) {
    let errorMessage: string

    // 先读取为文本，避免 body stream already read 错误
    const responseText = await response.text()

    try {
      // 尝试解析为 JSON
      const errorData = JSON.parse(responseText)
      if (typeof errorData?.message === 'string') {
        errorMessage = errorData.message
      } else if (typeof errorData?.error === 'string') {
        errorMessage = errorData.error
      } else {
        errorMessage = JSON.stringify(errorData)
      }
    } catch {
      // 不是 JSON，直接使用文本
      errorMessage = responseText || `请求失败: ${response.status}`
    }

    const error = new ApiError(errorMessage, response.status)
    if (!isAdminRequest) {
      onError?.(error)
      throw error
    }

    // 处理特定状态码
    switch (response.status) {
      case 401:
        // 未授权 - 清除 token 并触发回调
        localStorage.removeItem('adminToken')
        onUnauthorized?.()
        error.message = '认证已过期，请重新登录'
        break
      case 403:
        error.message = '没有权限执行此操作'
        break
      case 404:
        error.message = '请求的资源不存在'
        break
      case 500:
        error.message = '服务器内部错误'
        break
      case 502:
      case 503:
      case 504:
        if (!responseText) error.message = '服务暂时不可用，请稍后重试'
        break
    }

    // 触发全局错误回调
    onError?.(error)

    throw error
  }

  const contentType = response.headers.get('content-type')
  if (contentType && contentType.includes('application/json')) {
    return response.json()
  }

  if (contentType && contentType.startsWith('audio/')) {
    const blob = await response.blob()
    return {
      object: 'audio',
      contentType,
      size: blob.size,
    }
  }

  return response.text()
}

function buildAudioFilename(endpoint: string, contentType: string): string {
  const extension = contentType.split('/')[1]?.split(';')[0] || 'bin'
  const suffix = endpoint.split('/').filter(Boolean).join('-') || 'response'
  return `${suffix}.${extension}`
}

function buildImageFilename(endpoint: string, contentType: string): string {
  const extension = contentType.split('/')[1]?.split(';')[0] || 'png'
  const suffix = endpoint.split('/').filter(Boolean).join('-') || 'image'
  return `${suffix}.${extension}`
}

function base64ToBlobUrl(base64: string, contentType: string): { url: string; size: number } {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i)
  }

  const blob = new Blob([bytes], { type: contentType })
  return {
    url: URL.createObjectURL(blob),
    size: blob.size,
  }
}

type ImageApiPayload = {
  data?: Array<{
    b64_json?: string
    url?: string
  }>
  usage?: ImageTestResponse['usage']
}

function extractImageTestResponse(endpoint: string, payload: ImageApiPayload): ImageTestResponse | null {
  const firstImage = Array.isArray(payload.data) ? payload.data[0] : null
  const imageUrl = typeof firstImage?.url === 'string' ? firstImage.url : null
  const b64Json = typeof firstImage?.b64_json === 'string' ? firstImage.b64_json : null
  const contentType = 'image/png'

  if (imageUrl) {
    return {
      object: 'image',
      contentType,
      count: payload.data?.length ?? 0,
      url: imageUrl,
      filename: buildImageFilename(endpoint, contentType),
      usage: payload.usage,
    }
  }

  if (!b64Json) {
    return null
  }

  const image = base64ToBlobUrl(b64Json, contentType)
  return {
    object: 'image',
    contentType,
    count: payload.data?.length ?? 0,
    url: image.url,
    filename: buildImageFilename(endpoint, contentType),
    usage: payload.usage,
  }
}

// 统一请求方法
async function request<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
  const url = `${BASE_URL}${endpoint}`

  try {
    const config = await requestInterceptor(options)
    const response = await fetch(url, config)
    return responseInterceptor(response)
  } catch (error) {
    // 处理网络错误
    if (error instanceof TypeError && error.message.includes('fetch')) {
      const networkError = new ApiError('网络连接失败，请检查网络', 0)
      onError?.(networkError)
      throw networkError
    }
    throw error
  }
}

type TestOptions = {
  signal?: AbortSignal
  onHeaders?: (status: number) => void
  onStream?: (preview: string) => void
}

async function readStreamPreview(body: ReadableStream<Uint8Array>, onStream: (preview: string) => void) {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  const limit = 64 * 1024
  let text = ''
  let truncated = false
  const append = (chunk: string) => {
    if (!chunk || truncated) return
    const remaining = limit - text.length
    text += chunk.slice(0, remaining)
    truncated = chunk.length > remaining
    onStream(truncated ? text + '\n… 已达到预览上限，仍在接收响应' : text)
  }

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      append(decoder.decode(value, { stream: true }))
    }
    append(decoder.decode())
    return truncated ? text + '\n… 响应超过预览上限' : text
  } finally {
    reader.releaseLock()
  }
}

// API 方法
export const apiClient = {
  // Channel APIs
  getChannels: () => request<ApiResponse>('/api/admin/channel', { method: 'GET' }),

  saveChannel: (key: string, config: unknown) =>
    request(`/api/admin/channel/${encodeURIComponent(key)}`, {
      method: 'POST',
      body: JSON.stringify(config),
    }),

  deleteChannel: (key: string) =>
    request(`/api/admin/channel/${encodeURIComponent(key)}`, { method: 'DELETE' }),

  // Token APIs
  getTokens: () => request<ApiResponse>('/api/admin/token', { method: 'GET' }),

  saveToken: (key: string, config: unknown) =>
    request(`/api/admin/token/${encodeURIComponent(key)}`, {
      method: 'POST',
      body: JSON.stringify(config),
    }),

  deleteToken: (key: string) =>
    request(`/api/admin/token/${encodeURIComponent(key)}`, { method: 'DELETE' }),

  resetTokenUsage: (key: string) =>
    request(`/api/admin/token/${encodeURIComponent(key)}/reset`, { method: 'POST' }),

  // Pricing APIs
  getPricing: () => request<ApiResponse>('/api/admin/pricing', { method: 'GET' }),

  savePricing: (config: unknown) =>
    request('/api/admin/pricing', {
      method: 'POST',
      body: JSON.stringify(config),
    }),

  // Database APIs
  getDatabaseStatus: () => request<ApiResponse>('/api/admin/db_status', { method: 'GET' }),

  initDatabase: () => request<ApiResponse<string>>('/api/admin/db_initialize', { method: 'POST' }),

  // API Test - 使用自定义 token，不走通用拦截器
  testApi: async (endpoint: string, token: string, body: unknown, options: TestOptions = {}): Promise<{ status: number; data: TestResponse }> => {
    const url = `${BASE_URL}${endpoint}`
    const response = await fetch(url, {
      method: 'POST',
      signal: options.signal,
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`,
      },
      body: JSON.stringify(body),
    })

    options.onHeaders?.(response.status)
    if (response.ok) {
      const contentType = response.headers.get('content-type') || ''
      if (contentType.split(';', 1)[0].trim().toLowerCase() === 'text/event-stream' && response.body && options.onStream) {
        return { status: response.status, data: await readStreamPreview(response.body, options.onStream) }
      }

      if (contentType.startsWith('audio/') || (endpoint === '/v1/audio/speech' && contentType.startsWith('application/octet-stream'))) {
        const blob = await response.blob()
        const audioResponse: AudioTestResponse = {
          object: 'audio',
          contentType,
          size: blob.size,
          url: URL.createObjectURL(blob),
          filename: buildAudioFilename(endpoint, contentType),
        }
        return { status: response.status, data: audioResponse }
      }

      if (endpoint.startsWith('/v1/images/') && contentType.includes('application/json')) {
        const payload = await response.json()
        const imageResponse = extractImageTestResponse(endpoint, payload)
        return { status: response.status, data: imageResponse ?? payload }
      }
    }

    return { status: response.status, data: await responseInterceptor(response, false) }
  },

  // Auth check
  checkAuth: () => request<ApiResponse>('/api/admin/auth', { method: 'GET' }),
}
