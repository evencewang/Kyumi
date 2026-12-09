import { sortRisksBySeverity, type ReportRun } from '@/lib/report-api'

export type JsonRecord = Record<string, unknown>

export interface ReportEvent {
  eventId: string
  eventAt: string | null
  eventType: string
  summary: string
  bodyExcerpt: string | null
  issueTitle: string | null
  /** Set on thread_title_renamed events: the title before / after the rename. */
  oldTitle: string | null
  newTitle: string | null
  isGdt: boolean
  actorDisplayName: string | null
  actorProjectRoleKey: string | null
  actorOrgRoleKey: string | null
  actorKind: string | null
  actorOrgName: string | null
  sourceTable: string | null
  sourceRowId: string | null
  fileId: string | null
  fileVersionId: string | null
  /** The drawing/model file this event pertains to (the file a DFM pin is on). */
  fileName: string | null
  revisionSetId: string | null
  reviewSessionId: string | null
  threadId: string | null
  annotationId: string | null
  messageId: string | null
  metadata: JsonRecord
}

export interface ParticipantSnapshot {
  id: string
  name: string
  email: string | null
  role: string | null
  projectRole: string | null
  orgRole: string | null
  kind: string | null
  orgName: string | null
  completedAt: string | null
  status: string | null
}

export interface MilestonePlanItem {
  id: string
  code: string
  label: string
  status: string
  sortOrder: number | null
  index: number | null
  plannedStart: string | null
  plannedEnd: string | null
  owner: string | null
}

export interface MilestonePlanSnapshot {
  current: MilestonePlanItem | null
  milestones: MilestonePlanItem[]
  completedCount: number
  totalCount: number
}

export interface DfmReportPayload {
  payloadVersion: string | null
  payloadHash: string | null
  snapshotAt: string | null
  project: JsonRecord
  submissions: JsonRecord[]
  reviews: JsonRecord[]
  decisions: JsonRecord[]
  packageFiles: JsonRecord[]
  decision: JsonRecord | null
  participants: {
    requester: ParticipantSnapshot | null
    assignees: ParticipantSnapshot[]
  }
  events: ReportEvent[]
  counts: JsonRecord
  milestonePlan: MilestonePlanSnapshot | null
}

export interface AiKeyEvent {
  event_ids: string[]
  summary: string
  significance: string
}

export interface AiOpenRisk {
  event_ids: string[]
  description: string
  severity: string
}

export interface AiFollowUpAction {
  event_ids: string[]
  action: string
  owner_hint: string | null
}

export type AiDecisionOutcome = 'approved' | 'rejected' | 'deferred' | 'changed'

export interface AiDecision {
  event_ids: string[]
  title: string
  change: { from_value: string; to_value: string } | null
  outcome: AiDecisionOutcome
  decided_at: string | null
  decider_hint: string | null
  milestone_code: string | null
  rationale: string
  impact: string
  key_takeaways: string[]
}

export interface AiSynthesisResult {
  executive_summary: string
  key_events: AiKeyEvent[]
  open_risks: AiOpenRisk[]
  decision_summary: string
  follow_up_actions: AiFollowUpAction[]
  // Optional: runs generated before prompt v3 have no decision log.
  decision_log: AiDecision[] | null
}

export function asRecord(value: unknown): JsonRecord | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return value as JsonRecord
}

export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

export function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}

export function numberValue(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function safeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === 'string')
}

const AI_DECISION_OUTCOMES: readonly AiDecisionOutcome[] = ['approved', 'rejected', 'deferred', 'changed']

function aiDecisionFromRecord(value: unknown): AiDecision | null {
  const record = asRecord(value)
  if (!record) return null
  const title = text(record.title)
  if (!title) return null
  const outcomeRaw = text(record.outcome)
  const outcome = AI_DECISION_OUTCOMES.find((entry) => entry === outcomeRaw) ?? 'changed'
  const changeRecord = asRecord(record.change)
  const fromValue = text(changeRecord?.from_value)
  const toValue = text(changeRecord?.to_value)

  return {
    event_ids: safeStringArray(record.event_ids),
    title,
    change: fromValue && toValue ? { from_value: fromValue, to_value: toValue } : null,
    outcome,
    decided_at: text(record.decided_at),
    decider_hint: text(record.decider_hint),
    // Historical immutable report results used `phase_code`; keep that read
    // alias while all newly persisted results use the canonical field.
    milestone_code: text(record.milestone_code) ?? text(record.phase_code),
    rationale: text(record.rationale) ?? '',
    impact: text(record.impact) ?? '',
    key_takeaways: safeStringArray(record.key_takeaways),
  }
}

export function parseAiResult(run: ReportRun | null): AiSynthesisResult | null {
  if (!run?.result_json) return null
  const raw = run.result_json as Record<string, unknown>
  if (!raw.executive_summary || !raw.decision_summary) return null

  const keyEvents = asArray(raw.key_events)
    .map(asRecord)
    .filter((item): item is JsonRecord => !!item)
    .map((item) => ({
      event_ids: safeStringArray(item.event_ids),
      summary: String(item.summary ?? ''),
      significance: String(item.significance ?? ''),
    }))

  const openRisks = sortRisksBySeverity(
    asArray(raw.open_risks)
      .map(asRecord)
      .filter((item): item is JsonRecord => !!item)
      .map((item) => ({
        event_ids: safeStringArray(item.event_ids),
        description: String(item.description ?? ''),
        severity: String(item.severity ?? 'low'),
      })),
  )

  const followUpActions = asArray(raw.follow_up_actions)
    .map(asRecord)
    .filter((item): item is JsonRecord => !!item)
    .map((item) => ({
      event_ids: safeStringArray(item.event_ids),
      action: String(item.action ?? ''),
      owner_hint: typeof item.owner_hint === 'string' ? item.owner_hint : null,
    }))

  const decisionLog = Array.isArray(raw.decision_log)
    ? raw.decision_log
      .map(aiDecisionFromRecord)
      .filter((item): item is AiDecision => !!item)
    : null

  return {
    executive_summary: String(raw.executive_summary),
    key_events: keyEvents,
    open_risks: openRisks,
    decision_summary: String(raw.decision_summary),
    follow_up_actions: followUpActions,
    decision_log: decisionLog,
  }
}

export function isAiError(run: ReportRun | null): boolean {
  if (!run || run.status !== 'failed') return false
  const code = run.error_code ?? ''
  return code.startsWith('ai_')
}

export const severityTone: Record<string, string> = {
  high: 'border-kyumi-critical bg-kyumi-critical-bg text-kyumi-critical-text',
  medium: 'border-kyumi-warning bg-kyumi-warning-bg text-kyumi-warning-text',
  low: 'border-[var(--k-sev-info)] bg-[var(--k-sev-info-bg)] text-[var(--k-sev-info-rim)]',
}

export const outcomeTone: Record<AiDecisionOutcome, string> = {
  approved: 'border-kyumi-resolved bg-kyumi-resolved-bg text-kyumi-resolved',
  rejected: 'border-kyumi-critical bg-kyumi-critical-bg text-kyumi-critical-text',
  deferred: 'border-kyumi-warning bg-kyumi-warning-bg text-kyumi-warning-text',
  changed: 'border-[var(--k-sev-info)] bg-[var(--k-sev-info-bg)] text-[var(--k-sev-info-rim)]',
}

export const statusTone: Record<string, string> = {
  queued: 'border-border bg-muted text-muted-foreground',
  building_payload: 'border-[var(--k-sev-info)] bg-[var(--k-sev-info-bg)] text-[var(--k-sev-info-rim)]',
  generating_ai: 'border-[var(--k-sev-info)] bg-[var(--k-sev-info-bg)] text-[var(--k-sev-info-rim)]',
  validating_ai: 'border-[var(--k-sev-info)] bg-[var(--k-sev-info-bg)] text-[var(--k-sev-info-rim)]',
  persisting: 'border-kyumi-teal bg-kyumi-teal-light text-kyumi-teal dark:text-foreground',
  succeeded: 'border-kyumi-resolved bg-kyumi-resolved-bg text-kyumi-resolved',
  failed: 'border-kyumi-critical bg-kyumi-critical-bg text-kyumi-critical-text',
}

export function formatTimestamp(value: string | null | undefined) {
  if (!value) return 'Not recorded'
  return new Intl.DateTimeFormat('en', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(value))
}

export function formatDate(value: string | null | undefined) {
  if (!value) return 'Not set'
  return new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(value))
}

export function labelFromKey(value: string | null | undefined) {
  if (!value) return 'Unknown'
  return value
    .replaceAll('_', ' ')
    .replaceAll('.', ' · ')
    .replace(/\b\w/g, (char) => char.toUpperCase())
}

// review_decision_outcome enum → the labels used in the review workspace, so the
// EDT names a decision by its result (Accepted / Modifications requested /
// Rejected) instead of echoing the reviewer's note.
const REVIEW_DECISION_OUTCOME_LABELS: Record<string, string> = {
  accepted: 'Accepted',
  modifications_requested: 'Modifications requested',
  rejected: 'Rejected',
}

export function reviewDecisionOutcomeLabel(outcome: string | null | undefined): string | null {
  if (!outcome) return null
  return REVIEW_DECISION_OUTCOME_LABELS[outcome] ?? labelFromKey(outcome)
}

export function shortId(value: string | null | undefined) {
  if (!value) return null
  if (value.startsWith('derived:')) return value.slice(0, 20)
  return value.length > 12 ? `${value.slice(0, 8)}…${value.slice(-4)}` : value
}

export function runStatusCopy(status: string) {
  switch (status) {
    case 'queued':
      return 'Queued'
    case 'building_payload':
      return 'Building deterministic payload'
    case 'generating_ai':
      return 'Generating Kyumi AI synthesis'
    case 'validating_ai':
      return 'Validating Kyumi AI output'
    case 'persisting':
      return 'Persisting report snapshot'
    case 'succeeded':
      return 'Report ready'
    case 'failed':
      return 'Report failed'
    default:
      return labelFromKey(status)
  }
}

function participantFromRecord(value: unknown, fallbackRole: string | null): ParticipantSnapshot | null {
  const record = asRecord(value)
  if (!record) return null
  const actorContext = asRecord(record.actor_context)
  const email = text(record.email)
  const fullName = text(record.full_name)
  const userId = text(record.user_id)
    ?? text(record.invite_id)
    ?? email
    ?? `${fallbackRole ?? 'participant'}:${fullName ?? 'unknown'}`
  const name = fullName ?? email ?? shortId(userId) ?? 'Unknown participant'

  return {
    id: userId,
    name,
    email,
    role: text(record.responsibility) ?? text(record.review_participant_role) ?? fallbackRole,
    projectRole: text(actorContext?.actor_project_role_key) ?? text(record.project_role),
    orgRole: text(actorContext?.actor_org_role_key),
    kind: text(actorContext?.actor_kind) ?? (text(record.invite_id) ? 'external' : null),
    orgName: text(actorContext?.actor_org_name),
    completedAt: text(record.completed_at),
    status: text(record.status),
  }
}

function milestonePlanItemFromRecord(value: unknown): MilestonePlanItem | null {
  const record = asRecord(value)
  if (!record) return null
  const code = text(record.code)
  const label = text(record.label)
  const id = text(record.id)
  if (!code && !label && !id) return null

  return {
    id: id ?? `${code ?? 'milestone'}:${numberValue(record.index) ?? 'unknown'}`,
    code: code ?? 'Milestone',
    label: label ?? code ?? 'Milestone',
    status: text(record.status) ?? 'unknown',
    sortOrder: numberValue(record.sort_order),
    index: numberValue(record.index),
    plannedStart: text(record.planned_start),
    plannedEnd: text(record.planned_end),
    owner: text(record.owner),
  }
}

export function milestonePlanFromRecord(value: unknown): MilestonePlanSnapshot | null {
  const record = asRecord(value)
  if (!record) return null
  // Historical immutable v4 payloads stored the same plan under `phases`.
  const milestones = asArray(record.milestones ?? record.phases)
    .map(milestonePlanItemFromRecord)
    .filter((entry): entry is MilestonePlanItem => !!entry)
  const current = milestonePlanItemFromRecord(record.current)
  const completedCount = numberValue(record.completed_count)
    ?? milestones.filter((milestone) => milestone.status === 'completed').length
  const totalCount = numberValue(record.total_count) ?? milestones.length

  if (!current && milestones.length === 0) return null
  return { current, milestones, completedCount, totalCount }
}

function eventFromRecord(value: unknown, index: number): ReportEvent | null {
  const record = asRecord(value)
  if (!record) return null
  const metadata = asRecord(record.metadata) ?? {}
  const eventType = text(record.event_type) ?? text(record.source_event_type) ?? 'report_event'
  const eventId = text(record.event_id) ?? `derived:${eventType}:${index}`

  return {
    eventId,
    eventAt: text(record.event_at),
    eventType,
    summary: text(record.summary) ?? labelFromKey(eventType),
    bodyExcerpt: text(record.body_excerpt) ?? text(metadata.body_excerpt) ?? text(metadata.decision_note_excerpt),
    issueTitle: text(record.thread_title) ?? text(metadata.thread_title) ?? text(metadata.title),
    oldTitle: text(metadata.old_title),
    newTitle: text(metadata.new_title),
    isGdt: text(record.annotation_shape) === 'gdt' || text(metadata.annotation_shape) === 'gdt' || !!asRecord(record.gdt),
    actorDisplayName: text(record.actor_display_name),
    actorProjectRoleKey: text(record.actor_project_role_key),
    actorOrgRoleKey: text(record.actor_org_role_key),
    actorKind: text(record.actor_kind),
    actorOrgName: text(record.actor_org_name),
    sourceTable: text(record.source_table),
    sourceRowId: text(record.source_row_id),
    fileId: text(record.file_id),
    fileVersionId: text(record.file_version_id),
    fileName: text(record.file_name) ?? text(metadata.file_name),
    revisionSetId: text(record.revision_set_id),
    reviewSessionId: text(record.review_session_id),
    threadId: text(record.thread_id),
    annotationId: text(record.annotation_id),
    messageId: text(record.message_id),
    metadata,
  }
}

export function reportPayloadFromRun(run: ReportRun | null): DfmReportPayload | null {
  const root = asRecord(run?.payload_json)
  if (!root) return null
  const participantsRoot = asRecord(root.participants) ?? {}
  const requester = participantFromRecord(participantsRoot.requester, 'requester')
  const assignees = asArray(participantsRoot.assignees)
    .map((entry) => participantFromRecord(entry, null))
    .filter((entry): entry is ParticipantSnapshot => !!entry)
  return {
    payloadVersion: text(root.payload_version) ?? run?.payload_version ?? null,
    payloadHash: text(root.payload_hash) ?? run?.payload_hash ?? null,
    snapshotAt: text(root.snapshot_at) ?? run?.snapshot_at ?? null,
    project: asRecord(root.project) ?? {},
    submissions: asArray(root.submissions)
      .map(asRecord)
      .filter((entry): entry is JsonRecord => !!entry),
    reviews: asArray(root.reviews)
      .map(asRecord)
      .filter((entry): entry is JsonRecord => !!entry),
    decisions: asArray(root.decisions)
      .map(asRecord)
      .filter((entry): entry is JsonRecord => !!entry),
    packageFiles: asArray(root.package_files)
      .map(asRecord)
      .filter((entry): entry is JsonRecord => !!entry),
    decision: asRecord(root.decision),
    participants: { requester, assignees },
    events: asArray(root.events)
      .map(eventFromRecord)
      .filter((entry): entry is ReportEvent => !!entry),
    counts: asRecord(root.counts) ?? {},
    // Report snapshots are immutable, so normalize the pre-rename key at read
    // time instead of rewriting history.
    milestonePlan: milestonePlanFromRecord(root.milestone_plan ?? root.phase_gate),
  }
}

// ---------------------------------------------------------------------------
// Timeline and marker derivations
// ---------------------------------------------------------------------------

export type TimelineEntryType = 'file' | 'dfm' | 'message' | 'review' | 'decision' | 'other'

export function timelineTypeForEvent(event: ReportEvent): TimelineEntryType {
  const type = event.eventType
  if (type.startsWith('file_')) return 'file'
  if (type === 'submission_created' || type === 'submission_file_version_added') return 'file'
  if (type === 'dfm_pin_thread_created' || type === 'thread_opened' || type === 'thread_resolved' || type === 'annotation_placed' || type === 'thread_title_renamed') return 'dfm'
  if (type === 'thread_message_created' || type === 'comment_posted' || type === 'reply_posted') return 'message'
  if (type.startsWith('review_decision') || type === 'review_finalized' || type === 'decision_made' || type === 'decision_overridden') return 'decision'
  if (type.startsWith('review_')) return 'review'
  return 'other'
}

export interface ThreadRename {
  at: string | null
  oldTitle: string
  newTitle: string
}

/**
 * Group `thread_title_renamed` events by thread, oldest-first, so a thread's
 * title at any past moment can be reconstructed from its rename log.
 */
export function threadRenamesByThread(events: ReportEvent[]): Map<string, ThreadRename[]> {
  const map = new Map<string, ThreadRename[]>()
  for (const event of events) {
    if (event.eventType !== 'thread_title_renamed' || !event.threadId) continue
    if (event.oldTitle == null || event.newTitle == null) continue
    const list = map.get(event.threadId) ?? []
    list.push({ at: event.eventAt, oldTitle: event.oldTitle, newTitle: event.newTitle })
    map.set(event.threadId, list)
  }
  for (const list of map.values()) {
    list.sort((a, b) => (a.at ? Date.parse(a.at) : 0) - (b.at ? Date.parse(b.at) : 0))
  }
  return map
}

/**
 * The title a thread carried at `at`, reconstructed from its rename history: the
 * most recent rename at or before that moment gives the title then in effect;
 * before the first rename the thread still had its original name (the first
 * rename's old title). With no renames the current title (`fallback`) is correct.
 * This keeps each timeline event labeled with the title it actually had then,
 * instead of the thread's latest name.
 */
export function effectiveThreadTitleAt(
  renames: ThreadRename[] | undefined,
  at: string | null,
  fallback: string | null,
): string | null {
  if (!renames || renames.length === 0) return fallback
  const atMs = at != null ? Date.parse(at) : Number.NaN
  let result: string | null = null
  let matched = false
  if (!Number.isNaN(atMs)) {
    for (const rename of renames) {
      const renameMs = rename.at != null ? Date.parse(rename.at) : Number.NaN
      if (!Number.isNaN(renameMs) && renameMs <= atMs) {
        result = rename.newTitle
        matched = true
      }
    }
  }
  return matched ? result : renames[0].oldTitle
}

export type TimelineMarkerKind = 'file' | 'review' | 'decision'

export interface TimelineMarker {
  eventId: string
  date: string
  kind: TimelineMarkerKind
  label: string
}

const TIMELINE_MARKER_EVENT_TYPES: Record<string, TimelineMarkerKind> = {
  file_initial_version_uploaded: 'file',
  submission_created: 'file',
  review_launched: 'review',
  review_cycle_opened: 'review',
  review_finalized: 'decision',
  review_decision_recorded: 'decision',
  decision_made: 'decision',
}

export function timelineMarkersFromEvents(events: ReportEvent[]): TimelineMarker[] {
  return events.flatMap((event) => {
    const kind = TIMELINE_MARKER_EVENT_TYPES[event.eventType]
    if (!kind || !event.eventAt) return []
    return [{
      eventId: event.eventId,
      date: event.eventAt,
      kind,
      label: event.summary,
    }]
  })
}

/** Find a decision's sort date: the AI-stated decided_at, else the latest cited event time. */
export function decisionSortDate(decision: AiDecision, eventsById: Map<string, ReportEvent>): string | null {
  if (decision.decided_at) return decision.decided_at
  const cited = decision.event_ids
    .map((id) => eventsById.get(id)?.eventAt)
    .filter((value): value is string => !!value)
    .sort()
  return cited.at(-1) ?? null
}
