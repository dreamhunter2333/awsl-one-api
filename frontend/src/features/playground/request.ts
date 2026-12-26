import { createStore } from 'zustand/vanilla'
import { testApi } from '@/api/native'
import { ApiError } from '@/api/http'
import type {
  TestResponse,
  ImageTestResponse,
  AudioTestResponse,
} from '@/types'
import type { Endpoint } from '@/lib/endpoints'

export type Run = {
  phase: 'idle' | 'sending' | 'streaming' | 'complete' | 'cancelled' | 'failed'
  endpoint?: Endpoint
  status?: number
  firstChunk?: number
  elapsed?: number
  response: TestResponse
}
export function isMedia(
  value: TestResponse,
): value is AudioTestResponse | ImageTestResponse {
  return (
    !!value &&
    typeof value === 'object' &&
    (value.object === 'audio' || value.object === 'image') &&
    typeof value.url === 'string' &&
    typeof value.filename === 'string'
  )
}
function release(data: TestResponse) {
  if (isMedia(data) && data.url.startsWith('blob:'))
    URL.revokeObjectURL(data.url)
}

export function createRequest() {
  const state = createStore<Run>(() => ({ phase: 'idle', response: null }))
  let active: AbortController | undefined
  const cancel = () => active?.abort()
  const dispose = () => {
    cancel()
    active = undefined
    release(state.getState().response)
  }
  async function send(endpoint: Endpoint, token: string, body: unknown) {
    if (active) return
    const controller = new AbortController()
    active = controller
    release(state.getState().response)
    state.setState({ phase: 'sending', response: null, endpoint }, true)
    const start = performance.now()
    const elapsed = () => Math.round(performance.now() - start)
    let frame: number | undefined
    let latest = ''
    let firstChunk: number | undefined
    try {
      const result = await testApi(endpoint, token, body, {
        signal: controller.signal,
        onHeaders: (status) => state.setState({ status }),
        onStream: (chunk) => {
          firstChunk ??= elapsed()
          latest = chunk
          frame ??= requestAnimationFrame(() => {
            frame = undefined
            if (!controller.signal.aborted)
              state.setState({
                phase: 'streaming',
                firstChunk,
                response: latest,
              })
          })
        },
      })
      if (controller.signal.aborted) {
        release(result.data)
        state.setState({ phase: 'cancelled', elapsed: elapsed() })
        return
      }
      state.setState({
        phase: 'complete',
        elapsed: elapsed(),
        firstChunk,
        response: result.data,
      })
    } catch (error) {
      if (controller.signal.aborted) {
        state.setState({ phase: 'cancelled', elapsed: elapsed() })
        return
      }
      state.setState({
        phase: 'failed',
        elapsed: elapsed(),
        status:
          error instanceof ApiError ? error.status : state.getState().status,
        response: {
          error: error instanceof Error ? error.message : '请求失败',
        },
      })
    } finally {
      if (frame !== undefined) cancelAnimationFrame(frame)
      if (active === controller) active = undefined
    }
    const { status, elapsed: duration } = state.getState()
    if (status && duration != null)
      return { statusCode: status, responseTime: duration }
  }
  return { state, send, cancel, dispose }
}
export type PlaygroundRequest = ReturnType<typeof createRequest>
