const base = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '')
export const getApiBaseUrl = () =>
  new URL(base || '/', window.location.origin).href.replace(/\/$/, '')

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

export async function send(path: string, options: RequestInit) {
  try {
    return await fetch(base + path, options)
  } catch (error) {
    if (error instanceof TypeError && !options.signal?.aborted)
      throw new ApiError('网络连接失败，请检查网络', 0)
    throw error
  }
}

export async function failure(response: Response) {
  const text = await response.text()
  let message =
    text ||
    (response.status >= 502
      ? '服务暂时不可用，请稍后重试'
      : '请求失败 ' + response.status)
  try {
    const data = JSON.parse(text)
    if (typeof data?.message === 'string') message = data.message
    else if (typeof data?.error === 'string') message = data.error
    else if (typeof data?.error?.message === 'string')
      message = data.error.message
  } catch {
    return new ApiError(message, response.status)
  }
  return new ApiError(message, response.status)
}
