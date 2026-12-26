import { useState } from 'react'
import { isEndpoint, type Endpoint } from '@/lib/endpoints'

type TestHistoryItem = {
  endpoint: Endpoint
  requestBody: string
  statusCode: number
  responseTime: number
  createdAt: number
}

const historyStorageKey = 'api-test-history'

const loadHistory = (): TestHistoryItem[] => {
  try {
    const raw = localStorage.getItem(historyStorageKey)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed)
      ? parsed
          .filter(
            (item) =>
              item &&
              typeof item === 'object' &&
              isEndpoint(item.endpoint) &&
              typeof item.requestBody === 'string' &&
              Number.isFinite(item.statusCode) &&
              Number.isFinite(item.responseTime) &&
              Number.isFinite(item.createdAt),
          )
          .slice(0, 5)
      : []
  } catch {
    return []
  }
}

export function useHistory() {
  const [history, setHistory] = useState(loadHistory)
  const saveHistory = (item: TestHistoryItem) => {
    const nextHistory = [
      item,
      ...history.filter(
        (entry) =>
          entry.endpoint !== item.endpoint ||
          entry.requestBody !== item.requestBody,
      ),
    ].slice(0, 5)
    setHistory(nextHistory)
    try {
      localStorage.setItem(historyStorageKey, JSON.stringify(nextHistory))
    } catch {
      // History is a convenience feature; storage failures must not affect API test results.
    }
  }

  function clear() {
    setHistory([])
    try {
      localStorage.removeItem(historyStorageKey)
    } catch {
      return
    }
  }
  return { history, saveHistory, clear }
}
