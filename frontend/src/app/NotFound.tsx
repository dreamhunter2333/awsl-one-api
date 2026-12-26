import { Button } from '@/components/ui/button'
import { Link } from 'react-router-dom'
import { ArrowLeft } from 'lucide-react'

export function NotFound() {
  return (
    <div className="flex flex-col items-center justify-center min-h-[60vh] px-4">
      <h1 className="text-6xl font-semibold tracking-tight text-foreground mb-2">404</h1>
      <p className="text-lg text-muted-foreground mb-8">页面不存在</p>
      <Button variant="outline" size="lg" asChild>
        <Link to="/">
          <ArrowLeft className="h-4 w-4" />
          返回首页
        </Link>
      </Button>
    </div>
  )
}
