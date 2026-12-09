import { serializeOccurrencePath } from '@/features/_shared'

import type {
  CheckinIdentity,
  OccurrenceIdentity,
  PartDefinitionIdentity,
  ReleaseIdentity,
  UsageIdentity,
} from '../types'

export function partDefinitionIdentity(partId: string): PartDefinitionIdentity {
  return { kind: 'part-definition', partId }
}

export function releaseIdentity(
  partId: string,
  releaseNodeId: string,
): ReleaseIdentity {
  return { kind: 'release', partId, releaseNodeId }
}

export function checkinIdentity(
  partId: string,
  checkinId: string,
): CheckinIdentity {
  return { kind: 'checkin', partId, checkinId }
}

export function usageIdentity(usageId: string): UsageIdentity {
  return { kind: 'usage', usageId }
}

export function occurrenceIdentity(
  usagePath: readonly string[],
): OccurrenceIdentity {
  return {
    kind: 'occurrence',
    occurrencePath: serializeOccurrencePath(usagePath),
    usagePath: [...usagePath],
  }
}
