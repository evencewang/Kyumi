import {
  isArchivedLineageNode,
  lineageOrder,
  orderPartFiles,
} from '@/features/_shared'

import type {
  BuildMasterNodeTreeSideCardViewModelInput,
  MasterNodeTreeAttemptOutcome,
  MasterNodeTreeHistoryAttempt,
  MasterNodeTreeHistoryEntry,
  MasterNodeTreeHistoryNode,
  MasterNodeTreeHistoryRecord,
  MasterNodeTreePartAggregate,
  MasterNodeTreeResolvedRevision,
  MasterNodeTreeRevisionRecordInput,
  MasterNodeTreeSideCardContext,
  MasterNodeTreeSideCardViewModel,
} from '../types'
import { normalizeMasterNodeTreeCollaboration } from '../issue-collaboration'
import { bareShortName } from './collaborators'

const READ_ONLY_REASON = 'This side card is view-only.'
const HISTORICAL_REASON = 'Historical revisions are view-only.'

const OUTCOME_LABELS: Record<MasterNodeTreeAttemptOutcome, string> = {
  accepted: 'Accepted',
  changes_requested: 'Changes requested',
  rejected: 'Rejected',
  in_review: 'In review',
  not_reviewed: 'Not reviewed',
  unknown: 'Unknown',
}

function summaryValue(
  summary: Readonly<Record<string, unknown>> | null,
  key: string,
): string | null {
  const value = summary?.[key]
  return typeof value === 'string' ? value : null
}

export function masterNodeTreeAttemptOutcome(
  summary: Readonly<Record<string, unknown>> | null,
): MasterNodeTreeAttemptOutcome {
  const decision = summaryValue(summary, 'decisionOutcome')
    ?? summaryValue(summary, 'status')
  const reviewStatus = summaryValue(summary, 'reviewStatus')

  if (decision === 'accepted') return 'accepted'
  if (decision === 'modifications_requested') return 'changes_requested'
  if (decision === 'rejected') return 'rejected'
  if (decision === 'not_reviewed') return 'not_reviewed'
  if (summary && ['pending', 'draft', 'open', 'in_review'].includes(
    decision ?? reviewStatus ?? '',
  )) return 'in_review'
  return 'unknown'
}

function selectedIdentity(
  part: MasterNodeTreePartAggregate,
  context: MasterNodeTreeSideCardContext,
  resolved: MasterNodeTreeResolvedRevision,
): { nodeId: string | null; checkinId: string | null } {
  if (resolved.status === 'ready') {
    return { nodeId: resolved.node.id, checkinId: resolved.checkin.id }
  }
  if (context.revision.kind === 'current') {
    return { nodeId: part.currentReleaseId, checkinId: null }
  }
  if (context.revision.kind === 'node') {
    return { nodeId: context.revision.nodeId, checkinId: null }
  }
  return {
    nodeId: context.revision.nodeId,
    checkinId: context.revision.checkinId,
  }
}

function nodeIsArchived(node: MasterNodeTreeHistoryNode): boolean {
  return isArchivedLineageNode(node)
    || node.state === 'obsolete'
    || node.state === 'deleted'
}

const RECORD_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const

/** "14 Sep", in UTC as History's dates read. */
function masterNodeTreeRecordDay(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.valueOf())) return value
  return `${date.getUTCDate()} ${RECORD_MONTHS[date.getUTCMonth()]}`
}

/**
 * History's record line (R82, R144): "Approved by Dana K · 14 Sep, Maya O ·
 * 15 Sep", or "Released by Alex C · no approval" for a release no approver
 * signed (the wire's `no_approval`, Rev 1 and older releases included, as
 * the prototype reads Rev A). "from Rev 2" only when the draft came from a
 * revision older than the release before this one.
 */
export function masterNodeTreeHistoryRecord(
  record: MasterNodeTreeRevisionRecordInput,
  previousRevisionNumber: number | null,
): MasterNodeTreeHistoryRecord {
  const approvals = record.approvedBy.map((approval) => (
    [approval.name ? bareShortName(approval.name) : null, masterNodeTreeRecordDay(approval.approvedAt)]
      .filter(Boolean)
      .join(' · ')
  ))
  const releasedBy = record.releasedByName ? bareShortName(record.releasedByName) : null
  const line = approvals.length > 0
    ? `Approved by ${approvals.join(', ')}`
    : record.noApproval
      ? [releasedBy ? `Released by ${releasedBy}` : 'Released', 'no approval'].join(' · ')
      : null
  return {
    line,
    fromRevision: record.fromRevision !== null
      && previousRevisionNumber !== null
      && record.fromRevision < previousRevisionNumber
      ? record.fromRevision
      : null,
    basisRevision: record.fromRevision,
    note: record.note?.trim() || null,
  }
}

function historyEntries(
  part: MasterNodeTreePartAggregate,
  selectedNodeId: string | null,
  records: readonly MasterNodeTreeRevisionRecordInput[] | null = null,
): MasterNodeTreeHistoryEntry[] {
  const releaseNumbers = part.nodes
    .flatMap((node) => node.kind === 'release' && node.revisionNumber !== null ? [node.revisionNumber] : [])
    .sort((left, right) => left - right)
  return lineageOrder(part.nodes).map((node) => {
    const record = node.kind === 'release'
      ? records?.find((candidate) => candidate.releaseNodeId === node.id) ?? null
      : null
    const previous = record
      ? releaseNumbers.filter((number) => number < record.revisionNumber).at(-1) ?? null
      : null
    const archived = nodeIsArchived(node)
    return {
      nodeId: node.id,
      kind: node.kind,
      label: node.label,
      state: node.state,
      revisionNumber: node.revisionNumber,
      createdAt: node.releasedAt ?? node.createdAt,
      authorName: node.authorName,
      archived,
      archiveReason: node.archiveReason,
      isCurrent: node.id === part.currentReleaseId,
      selected: node.id === selectedNodeId,
      record: record ? masterNodeTreeHistoryRecord(record, previous) : null,
    }
  })
}

function historyAttempts(
  part: MasterNodeTreePartAggregate,
  selectedNodeId: string | null,
  selectedCheckinId: string | null,
): MasterNodeTreeHistoryAttempt[] {
  return part.nodes.flatMap((node) => {
    if (node.kind !== 'change' || node.path !== 'governed') return []
    const archived = nodeIsArchived(node)
    return [...node.checkins]
      .sort((left, right) => (
        left.seq - right.seq
        || left.checkedInAt.localeCompare(right.checkedInAt)
        || left.id.localeCompare(right.id)
      ))
      .map((checkin) => {
        const outcome = masterNodeTreeAttemptOutcome(checkin.reviewSummary)
        return {
          nodeId: node.id,
          checkinId: checkin.id,
          seq: checkin.seq,
          note: checkin.note,
          checkedInAt: checkin.checkedInAt,
          authorName: checkin.authorName,
          outcome,
          outcomeLabel: OUTCOME_LABELS[outcome],
          archived,
          selected: node.id === selectedNodeId && checkin.id === selectedCheckinId,
        }
      })
  })
}

function unavailableRevision(reason: string): MasterNodeTreeResolvedRevision {
  return { status: 'unavailable', reason }
}

/**
 * A release with no saved file set (an empty Revision 1 of any node kind,
 * R33, R223) stays inspectable: the card shows the revision, and its
 * file-dependent regions say why they are empty.
 */
export function preserveFilelessRevision(
  part: MasterNodeTreePartAggregate,
  context: MasterNodeTreeSideCardContext,
  resolved: MasterNodeTreeResolvedRevision,
): MasterNodeTreeResolvedRevision {
  if (resolved.status !== 'unavailable'
    || context.revision.kind === 'snapshot') return resolved
  const nodeId = context.revision.kind === 'current'
    ? part.currentReleaseId
    : context.revision.nodeId
  const node = part.nodes.find((candidate) => candidate.id === nodeId)
  if (!node || node.kind !== 'release' || node.promotedCheckinId !== null) return resolved
  return {
    status: 'unsupported',
    node,
    isCurrent: node.id === part.currentReleaseId,
    reason: resolved.reason,
  }
}

export function applyMasterNodeTreePartReadState(
  viewModel: MasterNodeTreeSideCardViewModel,
  partRead: {
    status: 'pending' | 'success' | 'error'
    error: Error | null
    refetch?: () => unknown
  },
): MasterNodeTreeSideCardViewModel {
  const readState = {
    status: partRead.status,
    error: partRead.error?.message ?? null,
    retry: partRead.refetch ?? null,
  }
  if (viewModel.status === 'closed' || partRead.status === 'success') {
    return { ...viewModel, partRead: readState }
  }
  return {
    ...viewModel,
    status: partRead.status,
    partRead: readState,
  }
}

export function buildMasterNodeTreeSideCardViewModel({
  context,
  part,
  resolvedRevision,
  collaboration,
  revisionRecords = null,
  revisionRecordsStatus,
}: BuildMasterNodeTreeSideCardViewModelInput): MasterNodeTreeSideCardViewModel {
  const exactPart = context && part?.id === context.partId ? part : null
  const revision = exactPart && context
    ? preserveFilelessRevision(
        exactPart,
        context,
        resolvedRevision ?? unavailableRevision('Select a saved revision to inspect it.'),
      )
    : unavailableRevision(context
      ? 'This Part is not available.'
      : 'Select a Part to open revision details.')
  const isHistorical = revision.status !== 'unavailable'
    ? !revision.isCurrent
    : context?.revision.kind !== 'current'
  const files = revision.status === 'ready'
    ? orderPartFiles(revision.checkin.files)
    : []
  // The separate Related group (#64) comes from the same check-in read; it is
  // never part of the native `items` fileset. Related associations can exist
  // whether or not the revision has native 2D/3D files.
  const related = revision.status === 'ready'
    ? [...(revision.checkin.relatedFiles ?? [])]
    : []
  // A release with no Check-in (an empty Revision 1, R223) has no files yet:
  // both slots read empty rather than the region failing.
  const filesModel = revision.status === 'unsupported'
    ? { status: 'empty' as const, items: [], related, reason: null }
    : revision.status !== 'ready'
    ? { status: 'unavailable' as const, items: [], related, reason: revision.reason }
    : files.length > 0
      ? { status: 'ready' as const, items: files, related, reason: null }
      : {
          status: 'empty' as const,
          items: [],
          related,
          reason: 'This revision has no 2D or 3D files.',
        }

  const normalizedCollaboration = collaboration
    ? normalizeMasterNodeTreeCollaboration(collaboration)
    : collaboration
  const collaborationIssues = normalizedCollaboration?.threads ?? []
  const issueBucket = normalizedCollaboration?.thread_bucket ?? 'open'
  const localIssueCounts = {
    open: collaborationIssues.filter((issue) => (
      !('archived_at' in issue && issue.archived_at)
      && issue.status !== 'resolved'
      && issue.status !== 'closed'
    )).length,
    closed: collaborationIssues.filter((issue) => (
      !('archived_at' in issue && issue.archived_at)
      && (issue.status === 'resolved' || issue.status === 'closed')
    )).length,
    archived: collaborationIssues.filter((issue) => (
      'archived_at' in issue && Boolean(issue.archived_at)
    )).length,
  }
  const issueCounts = normalizedCollaboration?.thread_counts ?? localIssueCounts

  // An issue belongs to the revision, not to a file (principle 5), so a
  // release with no file set lists and raises like any other.
  const issuesReadable = revision.status === 'ready' || revision.status === 'unsupported'
  const issuesModel = !issuesReadable
    ? {
        status: 'unavailable' as const,
        bucket: issueBucket,
        counts: issueCounts,
        items: [],
        reason: revision.reason,
      }
    : collaboration === undefined
        ? { status: 'pending' as const, items: [], reason: null }
        : collaboration === null
          ? {
              status: 'unavailable' as const,
              items: [],
              reason: 'Issues could not be loaded for this revision.',
            }
          : (collaboration.threads ?? []).length > 0
            ? {
                status: 'ready' as const,
                items: collaborationIssues,
                reason: null,
              }
            : {
                status: 'empty' as const,
                items: [],
                reason: 'No issues on this revision yet.',
              }

  const normalizedIssuesModel = {
    bucket: issueBucket,
    counts: issueCounts,
    ...issuesModel,
  }

  const selected = exactPart && context
    ? selectedIdentity(exactPart, context, revision)
    : { nodeId: null, checkinId: null }
  const feedbackTotal = normalizedCollaboration
    ? (normalizedCollaboration.threads ?? []).filter((issue) => issue.dfm_detail).length
    : 0

  return {
    status: context === null
      ? 'closed'
      : exactPart && revision.status !== 'unavailable'
        ? 'ready'
        : 'unavailable',
    context,
    part: exactPart ? {
      id: exactPart.id,
      name: exactPart.name,
      kind: exactPart.kind,
      partNumber: exactPart.partNumber,
    } : null,
    revision,
    isHistorical,
    readOnly: true,
    readOnlyReason: revision.status !== 'unavailable' && revision.node.kind === 'change'
      ? 'Saved Change content is view-only. Use its available workflow action to continue.'
      : isHistorical ? HISTORICAL_REASON : READ_ONLY_REASON,
    partRead: { status: 'success', error: null, retry: null },
    activeRegion: context?.region ?? 'threads',
    topLayer: context?.layers.at(-1) ?? null,
    issues: normalizedIssuesModel,
    files: filesModel,
    structure: {
      occurrencePaths: context?.occurrencePaths ?? [],
      selectedOccurrencePath: context?.occurrencePath ?? null,
    },
    history: {
      entries: exactPart ? historyEntries(exactPart, selected.nodeId, revisionRecords) : [],
      attempts: exactPart
        ? historyAttempts(exactPart, selected.nodeId, selected.checkinId)
        : [],
      selectedNodeId: selected.nodeId,
      selectedCheckinId: selected.checkinId,
      positiveFeedbackTotal: feedbackTotal > 0 ? feedbackTotal : null,
      ...(revisionRecordsStatus ? { recordsStatus: revisionRecordsStatus } : {}),
      // The node's own first revision, from the read that holds them all.
      ...(revisionRecords && revisionRecords.length > 0
        ? { firstRevisionNumber: Math.min(...revisionRecords.map((record) => record.revisionNumber)) }
        : {}),
    },
    activity: { reason: null },
  }
}
