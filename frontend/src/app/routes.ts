import { lazy } from 'react'
import {
  LayoutDashboard,
  ChartNoAxesCombined,
  SquareTerminal,
  Network,
  KeyRound,
  Tags,
  Database,
} from 'lucide-react'

export const groups = [
  {
    label: '工作台',
    admin: false,
    items: [
      {
        path: '/',
        title: '总览',
        icon: LayoutDashboard,
        tint: 'bg-[#007aff]',
        view: lazy(() => import('@/features/overview/OverviewPage')),
      },
      {
        path: '/api-test',
        title: 'API 测试',
        icon: SquareTerminal,
        tint: 'bg-[#42444c]',
        view: lazy(() => import('@/features/playground/PlaygroundPage')),
      },
    ],
  },
  {
    label: '资源管理',
    admin: true,
    items: [
      {
        path: '/usage',
        title: '用量明细',
        icon: ChartNoAxesCombined,
        tint: 'bg-[#6256dc]',
        view: lazy(() => import('@/features/usage/UsagePage')),
      },
      {
        path: '/channels',
        title: '频道管理',
        icon: Network,
        tint: 'bg-[#008acf]',
        view: lazy(() => import('@/features/channels/ChannelsPage')),
      },
      {
        path: '/tokens',
        title: '令牌管理',
        icon: KeyRound,
        tint: 'bg-[#ec8417]',
        view: lazy(() => import('@/features/tokens/TokensPage')),
      },
      {
        path: '/pricing',
        title: '定价管理',
        icon: Tags,
        tint: 'bg-[#de365f]',
        view: lazy(() => import('@/features/pricing/PricingPage')),
      },
    ],
  },
  {
    label: '系统',
    admin: true,
    items: [
      {
        path: '/database',
        title: '数据库',
        icon: Database,
        tint: 'bg-[#747780]',
        view: lazy(() => import('@/features/database/DatabasePage')),
      },
    ],
  },
]
