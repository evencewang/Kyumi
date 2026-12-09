import type { components } from '@/features/_shared'

export type ApiKeyScope = components['schemas']['ApiKeyProjection']['scopes'][number]

/** What each read permission opens (kyumi-app#128), in the order the form lists them. */
export const API_KEY_SCOPES: ReadonlyArray<{ value: ApiKeyScope; label: string; description: string }> = [
  { value: 'projects:read', label: 'Projects', description: 'List projects and read one.' },
  {
    value: 'files:read',
    label: 'Files',
    description: 'List files and their versions, and download originals (STEP and others).',
  },
  { value: 'issues:read', label: 'Issues', description: 'Read a project’s Issues and their comments.' },
]

export function apiKeyScopeLabel(scope: string): string {
  return API_KEY_SCOPES.find((item) => item.value === scope)?.label ?? scope
}

/** A key as the list shows it: the prefix and its last four characters. */
export function apiKeyHint(tokenHint: string): string {
  return `kyumi_ak_…${tokenHint}`
}

const USER_CODE = /^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/

/** The `XXXX-XXXX` code a program shows next to its approval link. */
export function isApiSessionUserCode(value: string | null | undefined): value is string {
  return !!value && USER_CODE.test(value)
}
