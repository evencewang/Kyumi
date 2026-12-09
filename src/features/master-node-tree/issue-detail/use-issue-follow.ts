import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useRef, useState } from 'react'
// App toasts go through the open viewer's lane first (5.8b, CC102).
import { appToast as toast } from '@/features/cad-viewer-toasts'

import {
  createIssueCommandIdentities,
  issueCommandAnswerLost,
  type IssueCommandIdentities,
} from '../side-card/lib/command-identity'
import type { MasterNodeTreeIssueProjection } from '../side-card/issue-collaboration'
import { issueRefusalLine } from '../side-card/lib/issue-refusals'
import { useIssueCommand } from '../side-card/lib/use-issue-command'
import type { SelectedIssueSession } from './use-selected-issue'

/**
 * What the Follow toggle reads from the open Issue's controller: the Issue as
 * it is shown, the port that sends the choice, who is looking, and where a
 * lost access is reported. Both cards hand their own session.
 */
export type IssueFollowSession = Pick<
  SelectedIssueSession,
  'issue' | 'feature' | 'canRead' | 'gone' | 'actorId' | 'detailKey' | 'selectionToken' | 'reportCommandRefusal'
>

export interface IssueFollow {
  /** False while there is nothing to choose: no `following` served, no port, no project, no reader. */
  shown: boolean
  /** The caller's choice as shown: the one pressed while it is out, the Issue's own otherwise. */
  following: boolean
  pending: boolean
  toggle: () => void
}

interface FollowPress {
  issueId: string
  projectId: string
  following: boolean
  selectionToken: string
}

/** The port's subject when nobody is signed in. */
const UNKNOWN_OWNER = 'unknown-owner'

/** The line for an Issue the caller can no longer reach: deleted, or no longer readable. */
const ISSUE_UNAVAILABLE = 'This issue is no longer available.'

/** The read the Issue's own detail query makes (`useViewerIssueDiscussion`). */
const DETAIL_READ = { messageLimit: 1, attachmentLimit: 100 } as const

/** What the read after a refusal makes of it: the choice as served, or the refusal to word. */
type FollowJudgement =
  | { answer: MasterNodeTreeIssueProjection }
  | { refusal: unknown }

function refusalCode(error: unknown): unknown {
  return typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : null
}

/**
 * The Issue's 404s, from the follow route and from the read after it.
 * `RESOURCE_NOT_FOUND` is an Issue that is not there for the caller: deleted,
 * or out of their sight, and on the follow route also one they may no longer
 * read, whose 403 the route masks (decision Q10). `resource_not_found` is a
 * reader with no membership of the Issue's project, or an Issue deleted while
 * the choice was being stored. The two read alike: the Issue is no longer
 * available to this person, and no read can tell a delete from a lost sight.
 */
function followRefusalIsUnreachable(error: unknown): boolean {
  const code = refusalCode(error)
  return code === 'resource_not_found' || code === 'RESOURCE_NOT_FOUND'
}

/**
 * Follow or Following on the open Issue (activity-inbox D4, spec
 * issue-following): any reader may choose, on a closed or archived Issue too,
 * so the toggle asks for read access only.
 *
 * - The press shows at once: the pressed choice stands in for the Issue's own
 *   while the command is out, and gives way to the answer, which is written
 *   to the Issue's read; a refusal puts the Issue's own choice back and says
 *   its line in a toast.
 * - One identity per choice across its retries (`createIssueCommandIdentities`):
 *   a press after an answer that never came replays the same command, and a
 *   second press while one is out sends nothing.
 * - A lost answer, or a 404, reads the Issue once more (`judgeRefusal`): a
 *   choice that landed is done, a read the server forbids is the reader's
 *   lost access, and an Issue the read cannot find is "no longer available".
 * - A refusal that means the reader lost access goes to the controller, whose
 *   view then says so; no toast repeats it.
 */
export function useIssueFollow(session: IssueFollowSession): IssueFollow {
  const queryClient = useQueryClient()
  const { issue, feature } = session
  const projectId = issue?.project_id ?? null
  const served = issue?.following
  // A share-link visitor has no `/me`: the port names no signed-in subject
  // (`'unknown-owner'`, use-master-node-tree-snapshot-collaboration-port.tsx),
  // and only a member follows.
  const member = Boolean(session.actorId && feature && feature.identity.ownerKey !== UNKNOWN_OWNER)
  const shown = Boolean(
    issue && typeof served === 'boolean' && feature?.setFollowing && projectId
      && session.canRead && !session.gone && member,
  )
  // The identities belong to one reader in one organization and project.
  const scope = JSON.stringify([session.actorId, feature?.identity.organizationId ?? '', projectId ?? ''])
  const commands = useRef<{ scope: string; store: IssueCommandIdentities } | null>(null)
  if (!commands.current || commands.current.scope !== scope) {
    commands.current = { scope, store: createIssueCommandIdentities() }
  }
  const [asked, setAsked] = useState<FollowPress | null>(null)
  // A refusal the controller's view speaks for (the reader's lost access):
  // no toast repeats it.
  const handedOver = useRef<unknown>(null)
  const latest = useRef(session)
  latest.current = session

  /**
   * A refusal that leaves the Issue's state in doubt reads the Issue once
   * more: an answer that was lost (the choice may have landed), and a 404
   * (the Issue gone, or, behind the route's mask, no longer readable).
   *
   * The read is the port's own, never the Issue's detail query: the canvas
   * draws its Tasks face from that key, so a read that failed there would
   * stand in for tasks already on screen. Only an answer the read judges is
   * written to it, by the command, as every answer is.
   *
   * - A lost answer whose choice the read shows is done (the controller's
   *   `judgeLostCommand`): its identity is let go and the read is the answer.
   * - A read the server forbids answers its own 403 code: that is the
   *   reader's lost access, which goes to the controller as any refusal does,
   *   and its view says it.
   * - A read that finds no Issue is "no longer available", said here: its
   *   `RESOURCE_NOT_FOUND` is also what a delete answers, so it is never taken
   *   as the project's read denied (that is the controller's own read's to
   *   judge, and it does not read an Issue known to be deleted).
   * - Anything else, a read that itself failed included, keeps the refusal,
   *   its line and its identity.
   */
  const judgeRefusal = async (error: unknown, press: FollowPress,
    store: IssueCommandIdentities): Promise<FollowJudgement> => {
    const lost = issueCommandAnswerLost(error)
    const readIssue = latest.current.feature?.readIssue
    if (!readIssue || (!lost && !followRefusalIsUnreachable(error))) return { refusal: error }
    // A 404 on an Issue the view has left changes nothing on screen.
    if (!lost && latest.current.selectionToken !== press.selectionToken) return { refusal: error }
    let read: MasterNodeTreeIssueProjection
    try {
      read = await readIssue({ issueId: press.issueId, ...DETAIL_READ })
    } catch (cause) {
      if (followRefusalIsUnreachable(cause)) {
        // Nothing is left to replay: the Issue is not there for this reader.
        store.settle('follow', press.issueId)
        return { refusal: cause }
      }
      if (latest.current.reportCommandRefusal(cause, press.selectionToken)) {
        store.settle('follow', press.issueId)
        handedOver.current = cause
        return { refusal: cause }
      }
      return { refusal: error }
    }
    if (!lost || read.following !== press.following) return { refusal: error }
    store.settle('follow', press.issueId)
    return { answer: read }
  }

  const command = useIssueCommand('follow', async (press: FollowPress): Promise<MasterNodeTreeIssueProjection> => {
    const current = latest.current
    const setFollowing = current.feature?.setFollowing
    if (!setFollowing) throw new Error('Following is unavailable.')
    const store = commands.current!.store
    const key = current.detailKey(press.issueId, press.selectionToken)
    setAsked(press)
    try {
      let answer: MasterNodeTreeIssueProjection
      try {
        answer = await store.run('follow', press.issueId, { following: press.following },
          (operationId) => setFollowing({
            projectId: press.projectId,
            issueId: press.issueId,
            following: press.following,
            operationId,
          }))
      } catch (error) {
        if (latest.current.reportCommandRefusal(error, press.selectionToken)) {
          handedOver.current = error
          throw error
        }
        const judged = await judgeRefusal(error, press, store)
        if ('refusal' in judged) throw judged.refusal
        answer = judged.answer
      }
      // A read already out may have left before the choice landed: it is
      // stopped, and read again after the answer is in.
      const reading = queryClient.isFetching({ queryKey: key, exact: true }) > 0
      if (reading) await queryClient.cancelQueries({ queryKey: key, exact: true })
      queryClient.setQueryData<MasterNodeTreeIssueProjection>(key, (shownIssue) => (shownIssue
        ? { ...shownIssue, following: answer.following }
        : answer))
      if (reading) void queryClient.invalidateQueries({ queryKey: key, exact: true })
      return answer
    } finally {
      setAsked((now) => (now === press ? null : now))
    }
  }, {
    announce: (line) => { if (line) toast.error(line) },
    word: (error, verb) => {
      if (handedOver.current === error) return ''
      // An Issue that is not there for this reader, from the route or from
      // the read after a lost answer.
      if (followRefusalIsUnreachable(error)) return ISSUE_UNAVAILABLE
      return issueRefusalLine(error, verb)
    },
  })

  const run = command.run
  const toggle = useCallback(() => {
    const current = latest.current
    const target = current.issue
    if (!shown || !target?.project_id) return
    const pressed = asked?.issueId === target.id ? asked.following : target.following === true
    void run({
      issueId: target.id,
      projectId: target.project_id,
      following: !pressed,
      selectionToken: current.selectionToken,
    })
  }, [asked, run, shown])

  const following = asked && asked.issueId === issue?.id ? asked.following : served === true
  return { shown, following, pending: command.pending, toggle }
}
