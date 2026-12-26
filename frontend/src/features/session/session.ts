import { create } from 'zustand'
import { ApiError, send } from '../../api/http'

type Session = {
  status: 'checking' | 'guest' | 'admin'
  signingIn: boolean
  error: string | null
}

const key = 'adminToken'
const guest: Session = { status: 'guest', signingIn: false, error: null }
export const useSession = create<Session>(() => ({
  ...guest,
  status: 'checking',
}))
let pending: AbortController | undefined

export function currentToken() {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

export function logout() {
  pending?.abort()
  localStorage.removeItem(key)
  useSession.setState(guest)
}

export async function authenticate(token: string, restore = false) {
  pending?.abort()
  const controller = new AbortController()
  pending = controller
  useSession.setState({
    ...guest,
    status: restore ? 'checking' : 'guest',
    signingIn: !restore,
  })
  try {
    const response = await send('/api/admin/auth', {
      signal: controller.signal,
      headers: { 'x-admin-token': token },
    })
    if (controller.signal.aborted) return false
    if (!response.ok)
      throw new ApiError(
        response.status === 401 ? '管理员令牌无效' : '暂时无法验证身份',
        response.status,
      )
    if (!restore) localStorage.setItem(key, token)
    useSession.setState({ ...guest, status: 'admin' })
    return true
  } catch (error) {
    if (controller.signal.aborted) return false
    if (
      restore &&
      error instanceof ApiError &&
      error.status === 401 &&
      token === currentToken()
    )
      localStorage.removeItem(key)
    useSession.setState({
      ...guest,
      error: error instanceof Error ? error.message : '登录失败',
    })
    return false
  } finally {
    if (pending === controller) pending = undefined
  }
}

export function cancelLogin() {
  pending?.abort()
  useSession.setState(guest)
}

export function watchSession() {
  const restore = () => {
    const token = currentToken()
    if (!token) return cancelLogin()
    void authenticate(token, true)
  }
  const onStorage = (event: StorageEvent) => {
    if (event.key === key || event.key === null) restore()
  }
  window.addEventListener('storage', onStorage)
  restore()
  return () => {
    pending?.abort()
    window.removeEventListener('storage', onStorage)
  }
}
