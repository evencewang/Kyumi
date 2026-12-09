/** The two faces of the issue view: the comments, and the tasks (G5). */
export type MasterNodeTreeIssueFace = 'comments' | 'tasks'

interface MasterNodeTreeIssueStatusReader {
  closed: boolean
  face: MasterNodeTreeIssueFace
  /** The comments on the issue, the post not counted. */
  commentCount: number
  openTasks: number
  /** Any task at all, whatever its state: "all done" needs one to be done. */
  hasTasks: boolean
}

function count(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`
}

/**
 * Where the issue stands, at the left of the status foot (p.js:4240-4244).
 * Closed reads first and names only the tasks it left open; an open issue
 * reads the face it is on. G5 flips the face; the words are already here.
 */
export function issueStatusFoot(issue: MasterNodeTreeIssueStatusReader): string {
  if (issue.closed) {
    return issue.openTasks
      ? `Closed · ${count(issue.openTasks, 'task still open', 'tasks still open')}`
      : 'Closed'
  }
  if (issue.face === 'tasks') {
    if (issue.openTasks) return `Open · ${count(issue.openTasks, 'task open', 'tasks open')}`
    return issue.hasTasks ? 'Open · all done' : 'Open · no task yet'
  }
  return issue.commentCount
    ? `Open · ${count(issue.commentCount, 'comment', 'comments')}`
    : 'Open · no comments yet'
}
