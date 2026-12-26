import { useEffect, useState } from 'react'
import { Moon, Sun } from 'lucide-react'
import { Button } from '@/components/ui/button'

type Theme = 'light' | 'dark'
const storedTheme = (): Theme | null => {
  try {
    const value = localStorage.getItem('theme') ?? 'light'
    return value === 'light' || value === 'dark' ? value : null
  } catch {
    return null
  }
}

export function ThemeControl() {
  const [override, setOverride] = useState(storedTheme)
  const [systemDark, setSystemDark] = useState(
    () => matchMedia('(prefers-color-scheme: dark)').matches,
  )
  const dark = override ? override === 'dark' : systemDark
  useEffect(() => {
    const media = matchMedia('(prefers-color-scheme: dark)')
    const change = () => setSystemDark(media.matches)
    const storage = (event: StorageEvent) => {
      if (event.key === 'theme' || event.key === null)
        setOverride(storedTheme())
    }
    media.addEventListener('change', change)
    window.addEventListener('storage', storage)
    return () => {
      media.removeEventListener('change', change)
      window.removeEventListener('storage', storage)
    }
  }, [])
  useEffect(() => {
    const root = document.documentElement
    if (override) root.dataset.theme = override
    else delete root.dataset.theme
    document
      .querySelector('meta[name="color-scheme"]')
      ?.setAttribute('content', override ?? 'light dark')
  }, [override])
  const toggle = () => {
    const target = dark ? 'light' : 'dark'
    const next = (target === 'dark') === systemDark ? null : target
    setOverride(next)
    try {
      localStorage.setItem('theme', next ?? 'system')
    } catch {
      /* Theme still works without persistence. */
    }
  }
  return (
    <Button
      variant="ghost"
      size="icon"
      onClick={toggle}
      aria-label={dark ? '切换浅色主题' : '切换深色主题'}
      title={override ? '切换主题' : '主题跟随系统'}
    >
      {dark ? <Moon /> : <Sun />}
    </Button>
  )
}
