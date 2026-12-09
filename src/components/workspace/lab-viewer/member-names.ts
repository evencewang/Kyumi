import { fetchOrganizationMembersRuntime } from '@/features/org-context'

/**
 * A person's name by user id from the organisation's members (CC96; 5.29, S13): the app's own members read, made once
 * per viewer and kept for its life. Once the read has answered, a name (or null for someone who is not a member) comes
 * back at once, so a line that names a person never waits for it (S17); while the read is out, a promise of it.
 */
export interface MemberNames {
  (userId: string): string | null | Promise<string | null>
  /** Starts the read now, so the names are there before the first line needs one. */
  warm(): void
}

export function createMemberNames(
  organizationId: () => string,
  read: (organizationId: string) => Promise<Array<{ user_id?: unknown; name?: unknown }>> = fetchOrganizationMembersRuntime,
): MemberNames {
  let names: Map<string, string> | null = null
  let reading: Promise<Map<string, string>> | null = null
  const start = (): Promise<Map<string, string>> | null => {
    if (names) return null
    if (reading) return reading
    const id = organizationId()
    if (!id) return null
    reading = read(id)
      .then((members) => new Map(members.map((member) => [String(member.user_id), String(member.name ?? '').trim()])))
      .catch(() => new Map<string, string>())
      .then((map) => {
        names = map
        return map
      })
    return reading
  }
  const nameOf = ((userId: string) => {
    if (names) return names.get(userId) || null
    const pending = start()
    return pending ? pending.then((map) => map.get(userId) || null) : null
  }) as MemberNames
  nameOf.warm = () => { void start() }
  return nameOf
}
