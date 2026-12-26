import { UserRound } from 'lucide-react'
import { useState } from 'react'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogFooter,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Button } from '@/components/ui/button'
import { useToast } from '@/components/ui/use-toast'
import { authenticate, cancelLogin, useSession } from './session'

export function Login() {
  const [open, setOpen] = useState(false)
  const { signingIn, error } = useSession()
  const notify = useToast((s) => s.addToast)
  function closeLogin() {
    cancelLogin()
    setOpen(false)
  }
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (signingIn) return
    const token = String(new FormData(e.currentTarget).get('token') ?? '')
    if (await authenticate(token)) notify('登录成功', 'success')
  }
  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)}>
        <UserRound />
        管理员登录
      </Button>
      <Dialog open={open} onOpenChange={(open) => !open && closeLogin()}>
        <DialogContent className="max-w-sm rounded-[26px]">
          <DialogHeader className="items-center text-center pr-0">
            <img
              alt=""
              src="/mark.svg"
              width="56"
              height="56"
              className="mb-2"
            />
            <DialogTitle>管理员身份验证</DialogTitle>
            <DialogDescription>
              登录后可配置频道、令牌和模型定价。
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={submit}>
            <div className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="adminToken">管理员令牌</Label>
                <Input
                  id="adminToken"
                  className="bg-muted border-transparent"
                  type="password"
                  placeholder="请输入管理员令牌"
                  name="token"
                  autoComplete="current-password"
                  required
                />
              </div>

              {error && (
                <p role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              )}
            </div>

            <DialogFooter className="mt-6">
              <Button type="button" variant="outline" onClick={closeLogin}>
                取消
              </Button>
              <Button type="submit" disabled={signingIn}>
                {signingIn ? '验证中...' : '登录'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}
