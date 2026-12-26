import { useState, type FormEvent } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useStore } from 'zustand'
import { useQueryClient } from '@tanstack/react-query'
import { invalidate } from '@/api/queries'
import { useToast } from '@/components/ui/use-toast'
import {
  isEndpoint,
  methodFor,
  templateFor,
  type Endpoint,
} from '@/lib/endpoints'
import type { PlaygroundRequest } from './request'
import { useHistory } from './useHistory'

export function useComposer(request: PlaygroundRequest) {
  const busy = useStore(
    request.state,
    (s) => s.phase === 'sending' || s.phase === 'streaming',
  )
  const { history, saveHistory, clear } = useHistory()
  const client = useQueryClient()
  const notify = useToast((s) => s.addToast)
  const [params, setParams] = useSearchParams()
  const initial = params.get('endpoint')
  const endpoint = isEndpoint(initial) ? initial : '/v1/chat/completions'
  const model = params.get('model') || undefined
  const [drafts, setDrafts] = useState<Partial<Record<Endpoint, string>>>({})
  const requestBody = drafts[endpoint] ?? templateFor(endpoint, model)
  function setRequestBody(body: string, path: Endpoint = endpoint) {
    setDrafts((prev) => ({ ...prev, [path]: body }))
  }
  function choose(path: string, body?: string) {
    if (busy || !isEndpoint(path)) return
    if (body !== undefined) setRequestBody(body, path)
    else if (model && !drafts[endpoint]) setRequestBody(requestBody)
    setParams(
      {
        endpoint: path,
        ...(model && !body && path === endpoint ? { model } : {}),
      },
      { replace: true },
    )
  }
  function parse() {
    try {
      return JSON.parse(requestBody) as unknown
    } catch {
      notify('请求体 JSON 格式错误', 'error')
      return undefined
    }
  }
  function format() {
    const value = parse()
    if (value !== undefined) setRequestBody(JSON.stringify(value, null, 2))
  }
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy) return
    const token = String(
      new FormData(e.currentTarget).get('token') ?? '',
    ).trim()
    if (!token) {
      notify('请输入 API 令牌', 'error')
      return
    }
    const body = methodFor(endpoint) === 'GET' ? null : parse()
    if (body === undefined) return
    const result = await request.send(endpoint, token, body)
    if (result)
      saveHistory({ endpoint, requestBody, ...result, createdAt: Date.now() })
    void invalidate(client, 'tokens')
  }
  return {
    busy,
    history,
    clear,
    endpoint,
    requestBody,
    setRequestBody,
    format,
    choose,
    submit,
    reset: () => setRequestBody(templateFor(endpoint, model)),
  }
}
