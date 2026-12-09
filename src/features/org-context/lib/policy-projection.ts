export interface PresentedRoleOption {
  key: string
  label: string
  description: string
  rank: number
  assignmentRule: string
  capabilityKeys: string[]
}

export interface PolicyRegistryPresentation {
  version: string
  organizationRoleOptions: PresentedRoleOption[]
  planOptions: Array<{ key: string; label: string }>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

function readStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : []
}

function readRoleOptions(value: unknown): PresentedRoleOption[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => {
    if (!isRecord(item)) return []
    const key = readString(item.key)
    const label = readString(item.label)
    const rank = typeof item.rank === 'number' ? item.rank : null
    const assignmentRule = readString(item.assignment_rule)
    if (!key || !label || rank === null || !assignmentRule) return []
    return [{
      key,
      label,
      description: readString(item.description) ?? '',
      rank,
      assignmentRule,
      capabilityKeys: readStringArray(item.capability_keys),
    }]
  })
}

export function readPolicyRegistryPresentation(
  value: unknown,
): PolicyRegistryPresentation | null {
  if (!isRecord(value)) return null
  const version = readString(value.version)
  if (!version) return null

  const planOptions = Array.isArray(value.plan_options)
    ? value.plan_options.flatMap((item) => {
      if (!isRecord(item)) return []
      const key = readString(item.key)
      const label = readString(item.label)
      return key && label ? [{ key, label }] : []
    })
    : []

  return {
    version,
    organizationRoleOptions: readRoleOptions(value.organization_role_options),
    planOptions,
  }
}

export function hasPresentedCapability(
  projection: unknown,
  actionKey: string,
): boolean {
  return isRecord(projection)
    && readStringArray(projection.capability_keys).includes(actionKey)
}

export function presentedDenialMessage(
  projection: unknown,
  actionKey: string,
): string | null {
  if (!isRecord(projection) || !Array.isArray(projection.denials)) return null
  for (const denial of projection.denials) {
    if (!isRecord(denial) || denial.action_key !== actionKey) continue
    return readString(denial.message)
  }
  return null
}
