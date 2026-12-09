import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { authIdentityChanged, captureAuthIdentity } from '@/lib/auth-identity'

import {
  createApiKeyRuntime,
  decideApiSessionRuntime,
  fetchApiKeysRuntime,
  fetchApiSessionRequestRuntime,
  revokeApiKeyRuntime,
  type ApiKey,
  type ApiKeyList,
  type ApiSessionRequest,
  type CreatedApiKey,
} from './api-keys-runtime-client'
import type { ApiKeyScope } from './lib/api-key-scopes'

function apiKeysKey(orgId: string | null | undefined) {
  return ['org-api-keys', orgId] as const
}

export function useApiKeys(orgId: string | null | undefined) {
  return useQuery({
    queryKey: apiKeysKey(orgId),
    enabled: !!orgId,
    queryFn: ({ signal }) => fetchApiKeysRuntime(orgId!, signal),
  })
}

/**
 * Create a key for the signed-in member. The answer's `key` goes back to the
 * caller only: the list cache keeps the row without it.
 */
export function useCreateApiKey(orgId: string | null | undefined) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (input: { name: string; scopes: ApiKeyScope[]; expiresAt: string | null }): Promise<CreatedApiKey> => {
      if (!orgId) throw new Error('No active organization.')
      return await createApiKeyRuntime({ organizationId: orgId, ...input })
    },
    onMutate: () => captureAuthIdentity(),
    onSuccess: async (created, _input, identity) => {
      if (authIdentityChanged(identity)) return
      const row: ApiKey = { ...created }
      delete (row as Partial<CreatedApiKey>).key
      const key = apiKeysKey(orgId)
      await queryClient.cancelQueries({ queryKey: key, exact: true })
      queryClient.setQueryData<ApiKeyList>(
        key,
        (current) => current
          ? { ...current, keys: [row, ...current.keys.filter((item) => item.id !== row.id)] }
          : current,
      )
      void queryClient.invalidateQueries({ queryKey: key, exact: true })
    },
  })
}

/** Revoke a key. A revoked key leaves the list. */
export function useRevokeApiKey(orgId: string | null | undefined) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (apiKeyId: string): Promise<ApiKey> => {
      if (!orgId) throw new Error('No active organization.')
      return await revokeApiKeyRuntime({ organizationId: orgId, apiKeyId })
    },
    onMutate: () => captureAuthIdentity(),
    onSuccess: async (revoked, _apiKeyId, identity) => {
      if (authIdentityChanged(identity)) return
      const key = apiKeysKey(orgId)
      await queryClient.cancelQueries({ queryKey: key, exact: true })
      queryClient.setQueryData<ApiKeyList>(
        key,
        (current) => current
          ? { ...current, keys: current.keys.filter((item) => item.id !== revoked.id) }
          : current,
      )
      void queryClient.invalidateQueries({ queryKey: key, exact: true })
    },
  })
}

function sessionRequestKey(orgId: string | null | undefined, userCode: string | null | undefined) {
  return ['api-session-request', orgId, userCode] as const
}

export function useApiSessionRequest(orgId: string | null | undefined, userCode: string | null | undefined) {
  return useQuery({
    queryKey: sessionRequestKey(orgId, userCode),
    enabled: !!orgId && !!userCode,
    queryFn: ({ signal }) => fetchApiSessionRequestRuntime({ organizationId: orgId!, userCode: userCode! }, signal),
  })
}

export function useDecideApiSession(orgId: string | null | undefined, userCode: string | null | undefined) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (approve: boolean): Promise<ApiSessionRequest> => {
      if (!orgId || !userCode) throw new Error('No API session request.')
      return await decideApiSessionRuntime({ organizationId: orgId, userCode, approve })
    },
    onMutate: () => captureAuthIdentity(),
    onSuccess: (decided, _approve, identity) => {
      if (authIdentityChanged(identity)) return
      queryClient.setQueryData(sessionRequestKey(orgId, userCode), decided)
      void queryClient.invalidateQueries({ queryKey: apiKeysKey(orgId), exact: true })
    },
  })
}
