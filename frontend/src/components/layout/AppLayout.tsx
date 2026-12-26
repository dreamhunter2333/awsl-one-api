import { ReactNode, useRef, useState, useLayoutEffect } from 'react'
import { QuickNav } from './QuickNav'
import { Navigation } from './Navigation'
import { ThemeControl } from './ThemeControl'
import { Link, useLocation } from 'react-router-dom'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { useSession, logout } from '@/features/session/session'
import { getApiBaseUrl } from '@/api/http'
import { Menu, LogOut, BookOpen, ArrowUpRight, UserRound } from 'lucide-react'

function Brand({ onClick }: { onClick?: () => void }) {
  return (
    <Link
      to="/"
      onClick={onClick}
      className="flex items-center gap-2.5 whitespace-nowrap text-[16px] font-semibold tracking-tight"
    >
      <img
        src="/mark.svg"
        width="38"
        height="38"
        className="size-8 lg:size-[34px]"
        alt=""
      />
      AWSL One API
    </Link>
  )
}

function DocsLink() {
  return (
    <a
      href={getApiBaseUrl() + '/api/docs'}
      target="_blank"
      rel="noreferrer"
      className="flex min-h-11 items-center gap-3 rounded-xl px-3 text-secondary-foreground hover:bg-secondary"
    >
      <BookOpen className="size-[17px]" />
      API 文档
      <ArrowUpRight className="ml-auto size-4 text-muted-foreground" />
    </a>
  )
}

interface AppLayoutProps {
  children: ReactNode
}

export function AppLayout({ children }: AppLayoutProps) {
  const { pathname } = useLocation()
  const main = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    main.current?.scrollTo(0, 0)
  }, [pathname])
  const menuButton = useRef<HTMLButtonElement>(null)
  const [isMobileNavOpen, setIsMobileNavOpen] = useState(false)
  const isAuthenticated = useSession((s) => s.status === 'admin')
  return (
    <div className="workspace grid h-dvh grid-rows-[auto_minmax(0,1fr)] lg:grid-cols-[248px_minmax(0,1fr)] lg:grid-rows-[minmax(0,1fr)_auto]">
      <aside
        aria-label="侧边栏"
        className="sidebar hidden min-h-0 flex-col lg:col-start-1 lg:row-start-1 lg:flex"
      >
        <div className="flex h-[74px] shrink-0 items-center px-5">
          <Brand />
        </div>
        <QuickNav />
        <Navigation />
        <div className="px-3 pb-3">
          <DocsLink />
        </div>
      </aside>
      <header className="account-bar lg:col-start-1 lg:row-start-2">
        <div className="flex h-14 items-center justify-between gap-1 px-3 lg:h-[62px]">
          <div className="flex items-center gap-1 lg:hidden">
            <Button
              variant="ghost"
              size="icon"
              ref={menuButton}
              onClick={() => setIsMobileNavOpen(true)}
              aria-label="打开侧边栏"
            >
              <Menu />
            </Button>
            <Brand />
          </div>
          <span className="hidden items-center gap-2.5 pl-2 text-[13px] font-medium lg:flex">
            <UserRound className="size-8 rounded-full bg-linear-to-b from-[#adbbce] to-[#77869e] p-1.5 text-white" />
            {isAuthenticated ? '管理员' : '访客'}
          </span>
          <div className="flex items-center">
            <div className="lg:hidden">
              <QuickNav mobile />
            </div>
            <ThemeControl />

            {isAuthenticated && (
              <Button
                variant="ghost"
                size="icon"
                aria-label="退出登录"
                title="退出登录"
                onClick={logout}
              >
                <LogOut />
              </Button>
            )}
          </div>
        </div>
      </header>
      <main
        ref={main}
        id="main-content"
        className="min-h-0 min-w-0 overflow-y-auto scroll-pt-24 lg:col-start-2 lg:row-span-2 lg:row-start-1"
      >
        {children}
      </main>
      <Dialog open={isMobileNavOpen} onOpenChange={setIsMobileNavOpen}>
        <DialogContent
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            menuButton.current?.focus()
          }}
          className="inset-y-0 left-0 h-dvh max-h-none w-[288px] max-w-[85vw] translate-x-0 translate-y-0 flex flex-col rounded-none rounded-r-[26px] bg-sidebar p-0 gap-0"
        >
          <DialogTitle className="sr-only">导航</DialogTitle>
          <div className="px-6 py-5">
            <Brand onClick={() => setIsMobileNavOpen(false)} />
          </div>
          <DialogDescription className="sr-only">
            选择管理页面
          </DialogDescription>
          <Navigation onNavigate={() => setIsMobileNavOpen(false)} />
          <div className="px-3 pb-3">
            <DocsLink />
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
