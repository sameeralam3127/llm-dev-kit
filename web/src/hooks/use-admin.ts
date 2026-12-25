'use client'

import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'

import { api, queryKeys } from '@/lib/api-client'
import type { Role } from '@/lib/roles'
import type {
  InstallMarketplacePluginInput,
  UninstallMarketplacePluginInput,
} from '@/lib/validations/marketplace'
import type { UpdatePluginSettingInput } from '@/lib/validations/plugins'
import type { RateLimitPatchInput } from '@/lib/validations/rate-limit'
import type { ObsRange, RequestFilter } from '@/types/observability'
import type { SsoProviderSettings } from '@/types/sso'

export function useAdminUsers() {
  return useQuery({
    queryKey: queryKeys.adminUsers(),
    queryFn: ({ signal }) => api.admin.users(signal),
  })
}

export function useSetRole() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: ({ userId, role }: { userId: string; role: Role }) =>
      api.admin.setRole(userId, role),
    onSuccess: (user) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.adminUsers() })
      void queryClient.invalidateQueries({ queryKey: ['admin', 'audit'] })
      toast.success(`${user.name ?? user.email} is now ${user.role === 'admin' ? 'an' : 'a'} ${user.role}`)
    },
    onError: (error: Error) => {
      toast.error('Could not change the role', { description: error.message })
    },
  })
}

export function useAdminHealth() {
  return useQuery({
    queryKey: queryKeys.adminHealth(),
    queryFn: ({ signal }) => api.admin.health(signal),
    refetchInterval: 30_000,
  })
}

export function useAdminOverview() {
  return useQuery({
    queryKey: queryKeys.adminOverview(),
    queryFn: ({ signal }) => api.admin.overview(signal),
    refetchInterval: 60_000,
  })
}

export function useAdminSsoProviders() {
  return useQuery({
    queryKey: queryKeys.adminSso(),
    queryFn: ({ signal }) => api.admin.ssoProviders(signal),
  })
}

export function useUpdateSsoProvider() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: api.admin.updateSsoProvider,
    // Mutation variables may include a new client secret.
    gcTime: 0,
    onSuccess: (provider) => {
      queryClient.setQueryData<SsoProviderSettings[]>(queryKeys.adminSso(), (current) =>
        current?.some((entry) => entry.id === provider.id)
          ? current.map((entry) => (entry.id === provider.id ? provider : entry))
          : [...(current ?? []), provider],
      )
      void queryClient.invalidateQueries({ queryKey: queryKeys.adminSso() })
      void queryClient.invalidateQueries({ queryKey: ['admin', 'audit'] })
      toast.success('Sign-in provider settings saved')
    },
  })
}

export function useAdminApiKeys() {
  return useQuery({
    queryKey: queryKeys.adminApiKeys(),
    queryFn: ({ signal }) => api.admin.apiKeys(signal),
  })
}

export function useRevokeAnyApiKey() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (key: { id: string; name: string }) => api.admin.revokeApiKey(key.id),
    onSuccess: (_, key) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.adminApiKeys() })
      void queryClient.invalidateQueries({ queryKey: ['admin', 'audit'] })
      void queryClient.invalidateQueries({ queryKey: queryKeys.adminOverview() })
      void queryClient.invalidateQueries({ queryKey: queryKeys.adminUsers() })
      toast.success(`Revoked “${key.name}”`, { description: 'It stops working within a minute.' })
    },
    onError: (error: Error) => {
      toast.error('Could not revoke the key', { description: error.message })
    },
  })
}

/** In the lite profile, polls while core-api's worker is still indexing a document. */
export function useAdminDocuments() {
  return useQuery({
    queryKey: queryKeys.adminDocuments(),
    queryFn: ({ signal }) => api.admin.documents(signal),
    refetchInterval: (query) =>
      query.state.data?.documents?.some((d) => d.status === 'pending' || d.status === 'indexing')
        ? 3_000
        : false,
  })
}

/** Invalidate everything a change to the index or cache shows up in. */
function useRefreshDocuments() {
  const queryClient = useQueryClient()
  return () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.adminDocuments() })
    void queryClient.invalidateQueries({ queryKey: queryKeys.adminHealth() })
    void queryClient.invalidateQueries({ queryKey: queryKeys.adminJobs() })
    void queryClient.invalidateQueries({ queryKey: ['admin', 'audit'] })
  }
}

export function useUploadDocument() {
  const refresh = useRefreshDocuments()

  return useMutation({
    mutationFn: (file: File) => api.admin.uploadDocument(file),
    onSuccess: (result) => {
      refresh()
      if (result.status === 'queued') {
        toast.success(`Uploaded ${result.filename}`, {
          description: 'It is being indexed in the background; the list below shows when it is ready.',
        })
      } else if (result.status === 'duplicate') {
        toast.info(`${result.filename} is already uploaded`, {
          description: 'The same file is in the workspace, so nothing new was queued.',
        })
      } else {
        const chunks = result.chunks ?? 0
        toast.success(`Indexed ${result.filename}`, {
          description: `${chunks} chunk${chunks === 1 ? '' : 's'} added; cached answers cleared.`,
        })
      }
    },
    onError: (error: Error, file) => {
      toast.error(`Could not upload ${file.name}`, { description: error.message })
    },
  })
}

/** core-api (the lite profile): remove one document and every passage indexed from it. */
export function useRemoveDocument() {
  const refresh = useRefreshDocuments()

  return useMutation({
    mutationFn: ({ id }: { id: string; title: string }) => api.admin.removeDocument(id),
    onSuccess: (_result, { title }) => {
      refresh()
      toast.success(`Removed ${title}`, { description: 'Answers no longer draw on it.' })
    },
    onError: (error: Error, { title }) => {
      toast.error(`Could not remove ${title}`, { description: error.message })
    },
  })
}

export function useClearDocuments() {
  const refresh = useRefreshDocuments()

  return useMutation({
    mutationFn: () => api.admin.clearDocuments(),
    onSuccess: () => {
      refresh()
      toast.success('Every document was removed from the index')
    },
    onError: (error: Error) => {
      toast.error('Could not clear the index', { description: error.message })
    },
  })
}

export function useClearCache() {
  const refresh = useRefreshDocuments()

  return useMutation({
    mutationFn: () => api.admin.clearCache(),
    onSuccess: ({ cleared }) => {
      refresh()
      toast.success(`Cleared ${cleared} cached answer${cleared === 1 ? '' : 's'}`)
    },
    onError: (error: Error) => {
      toast.error('Could not clear the cache', { description: error.message })
    },
  })
}

/** Recent ingestion jobs. Polls while one is queued or running so it flips to done by itself. */
export function useIngestionJobs() {
  return useQuery({
    queryKey: queryKeys.adminJobs(),
    queryFn: ({ signal }) => api.admin.ingestionJobs(signal),
    refetchInterval: (query) =>
      query.state.data?.some((job) => job.status === 'queued' || job.status === 'running') ? 3_000 : false,
  })
}

export function usePluginInventory() {
  return useQuery({
    queryKey: queryKeys.adminPlugins(),
    queryFn: ({ signal }) => api.admin.plugins(signal),
  })
}

export function useUpdatePlugin() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (input: UpdatePluginSettingInput) => api.admin.updatePlugin(input),
    onSuccess: (_data, input) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.adminPlugins() })
      void queryClient.invalidateQueries({ queryKey: ['admin', 'audit'] })
      toast.success(
        input.reset
          ? `Reset ${input.kind}.${input.name} to default`
          : `Saved ${input.kind}.${input.name}`,
      )
    },
    onError: (error: Error) => {
      toast.error('Could not update the plugin', { description: error.message })
    },
  })
}

export function useAdminRateLimits() {
  return useQuery({
    queryKey: queryKeys.adminRateLimits(),
    queryFn: ({ signal }) => api.admin.rateLimits(signal),
  })
}

export function useMarketplace() {
  return useQuery({
    queryKey: queryKeys.adminMarketplace(),
    queryFn: ({ signal }) => api.admin.marketplace(signal),
  })
}

export function useInstallMarketplacePlugin() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (input: InstallMarketplacePluginInput) => api.admin.installMarketplacePlugin(input),
    onSuccess: (installed) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.adminMarketplace() })
      void queryClient.invalidateQueries({ queryKey: ['admin', 'audit'] })
      toast.success(`Approved ${installed.kind}.${installed.name} v${installed.version}`)
    },
    onError: (error: Error) => {
      toast.error('Could not install plugin', { description: error.message })
    },
  })
}

export function useUninstallMarketplacePlugin() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (input: UninstallMarketplacePluginInput) => api.admin.uninstallMarketplacePlugin(input),
    onSuccess: (_data, input) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.adminMarketplace() })
      void queryClient.invalidateQueries({ queryKey: ['admin', 'audit'] })
      toast.success(`Uninstalled ${input.kind}.${input.name}`)
    },
    onError: (error: Error) => {
      toast.error('Could not uninstall plugin', { description: error.message })
    },
  })
}

export function useUpdateRateLimit() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (input: RateLimitPatchInput) => api.admin.updateRateLimit(input),
    onSuccess: (rule, input) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.adminRateLimits() })
      void queryClient.invalidateQueries({ queryKey: ['admin', 'audit'] })
      toast.success(
        'reset' in input && input.reset
          ? `Reset ${rule.name} to default`
          : `Updated ${rule.name}`,
      )
    },
    onError: (error: Error) => {
      toast.error('Could not update the rate limit', { description: error.message })
    },
  })
}

/** The audit log, newest first, one page at a time. `prefix` is an action family such as `user.`. */
export function useAuditLog(prefix: string) {
  return useInfiniteQuery({
    queryKey: queryKeys.adminAudit(prefix),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      api.admin.audit({ ...(prefix ? { prefix } : {}), ...(pageParam ? { before: pageParam } : {}) }, signal),
    getNextPageParam: (last) => last.nextBefore ?? undefined,
  })
}

export function useObsUsage(range: ObsRange) {
  return useQuery({
    queryKey: queryKeys.adminObsUsage(range),
    queryFn: ({ signal }) => api.admin.obsUsage(range, signal),
    refetchInterval: 60_000,
  })
}

/** Pages of answer metadata, newest first; `fetchNextPage` continues from the last cursor. */
export function useObsRequests(filter: Omit<RequestFilter, 'cursor'>) {
  return useInfiniteQuery({
    queryKey: queryKeys.adminObsRequests(filter),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      api.admin.obsRequests({ ...filter, ...(pageParam ? { cursor: pageParam } : {}) }, signal),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  })
}

/** One answer's text. Each fetch is audited, so it is never refetched in the background. */
export function useObsRequest(id: string | null) {
  return useQuery({
    queryKey: queryKeys.adminObsRequest(id ?? ''),
    queryFn: ({ signal }) => api.admin.obsRequest(id ?? '', signal),
    enabled: id !== null,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  })
}
