import { NavLink } from 'react-router-dom'
import { groups } from '@/app/routes'
import { useSession } from '@/features/session/session'
import { cn } from '@/lib/utils'

export function Navigation({ onNavigate }: { onNavigate?: () => void }) {
  const authenticated = useSession((state) => state.status === 'admin')
  return (
    <nav
      aria-label="主导航"
      className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain px-2.5 py-3"
    >
      {groups.map(
        ({ label, items, admin }) =>
          (authenticated || !admin) && (
            <div key={label} className="space-y-0.5">
              <p className="mb-1 px-2.5 text-xs font-semibold text-muted-foreground">
                {label}
              </p>
              {items.map(({ path, title, icon: Icon, tint }) => (
                <NavLink
                  key={path}
                  to={path}
                  end
                  onClick={onNavigate}
                  className={({ isActive }) =>
                    cn(
                      'flex min-h-12 items-center gap-2.5 rounded-xl px-2.5 text-[15px] lg:min-h-10 lg:text-sm',
                      isActive
                        ? 'bg-action text-white font-medium shadow-xs [&_.app-icon]:bg-transparent [&_.app-icon]:bg-none [&_.app-icon]:shadow-none'
                        : 'text-foreground hover:bg-foreground/[.055]',
                    )
                  }
                >
                  <span className={cn('app-icon size-6', tint)}>
                    <Icon className="size-4" />
                  </span>
                  {title}
                </NavLink>
              ))}
            </div>
          ),
      )}
    </nav>
  )
}
