import {
  queryOptions,
  useMutation,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query'
import { useToast } from '@/components/ui/use-toast'
import { admin } from './admin'

type Source =
  | 'usage'
  | 'dashboard'
  | 'channels'
  | 'tokens'
  | 'channelKeys'
  | 'pricing'
  | 'database'
function query<T>(
  key: Source,
  load: (signal: AbortSignal) => Promise<T>,
  staleTime = 0,
) {
  return queryOptions({
    queryKey: [key],
    queryFn: ({ signal }) => load(signal),
    staleTime,
  })
}
export const queries = {
  dashboard: query('dashboard', admin.dashboard),

  channelKeys: query('channelKeys', admin.channelKeys, 30_000),
  database: query('database', admin.database),
  pricing: query('pricing', admin.pricing),
}
const affected: Record<
  'channels' | 'tokens' | 'pricing' | 'database',
  Source[]
> = {
  channels: ['channels', 'channelKeys', 'dashboard', 'database'],
  tokens: ['tokens', 'dashboard', 'database', 'usage'],
  pricing: ['pricing', 'database'],
  database: [
    'database',
    'usage',
    'dashboard',
    'channels',
    'tokens',
    'channelKeys',
    'pricing',
  ],
}
export function invalidate(
  client: QueryClient,
  resource: keyof typeof affected,
) {
  return Promise.all(
    affected[resource].map((key) =>
      client.invalidateQueries({ queryKey: [key] }),
    ),
  )
}

export function useAdminMutation<Input, Result>(
  resource: keyof typeof affected,
  write: (input: Input) => Promise<Result>,
  success: string,
) {
  const client = useQueryClient()
  const notify = useToast((s) => s.addToast)
  return useMutation({
    mutationFn: write,
    gcTime: 0,
    onSuccess: async () => {
      notify(success, 'success')
      await invalidate(client, resource)
    },
    onError: (error) => {
      notify(error.message, 'error')
      if (resource === 'database') void invalidate(client, resource)
    },
  })
}
