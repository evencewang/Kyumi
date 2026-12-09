import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { commentOnSharedIssue, createSharedIssue } from './share-api'
import type { ShareSession, SharedSnapshot } from './share-types'

export function SharedIssueList({ session, snapshot, occurrenceId, onChanged }: {
  session: ShareSession; snapshot: SharedSnapshot; occurrenceId: string; onChanged: () => void
}) {
  const [replies, setReplies] = useState<Record<string, string>>({})
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [kind, setKind] = useState('question')
  const reply = useMutation({
    mutationFn: ({ id, text }: { id: string; text: string }) => commentOnSharedIssue(session, id, text),
    onSuccess: (_, input) => { setReplies((previous) => ({ ...previous, [input.id]: '' })); onChanged() },
  })
  const create = useMutation({
    mutationFn: () => createSharedIssue(session, { occurrence_id: occurrenceId, title, body, kind }),
    onSuccess: () => { setTitle(''); setBody(''); onChanged() },
  })
  return <section className="space-y-4" aria-label="Shared issues and comments">
    <h2 className="font-semibold">Issues and comments · {snapshot.issues.length}</h2>
    {snapshot.permissions.can_comment ? <form className="space-y-2 rounded-lg border p-3" onSubmit={(event) => { event.preventDefault(); create.mutate() }}>
      <h3 className="font-medium">New issue on the selected node</h3>
      <input aria-label="Issue title" className="w-full rounded border bg-background p-2" required value={title} onChange={(event) => setTitle(event.target.value)} placeholder="Title" />
      <textarea aria-label="Issue description" className="w-full rounded border bg-background p-2" required value={body} onChange={(event) => setBody(event.target.value)} placeholder="Describe the issue" />
      <select aria-label="Issue kind" value={kind} className="rounded border bg-background p-2" onChange={(event) => setKind(event.target.value)}><option value="question">Question</option><option value="finding">Finding</option><option value="blocker">Blocker</option><option value="note">Note</option></select>
      <button className="ml-2 rounded border px-3 py-2" disabled={create.isPending}>Publish issue</button>
      {create.error ? <p role="alert">{create.error.message}</p> : null}
    </form> : null}
    {snapshot.issues.length === 0 ? <p className="text-muted-foreground">No issues in this shared snapshot.</p> : null}
    {snapshot.issues.map((issue) => <article id={`shared-issue-${issue.id}`} tabIndex={-1} key={issue.id} className="space-y-3 rounded-lg border p-3">
      <div><h3 className="font-semibold">{issue.title}</h3><p className="text-xs text-muted-foreground">{issue.kind} · {issue.state} · {snapshot.occurrences.find((node) => node.part_id === issue.part_id)?.name ?? 'Shared node'}</p></div>
      <p className="whitespace-pre-wrap">{issue.body}</p>
      {issue.comments.map((comment) => <div key={comment.id} className="border-l-2 pl-3"><p className="text-xs text-muted-foreground">{comment.author_name} · {new Date(comment.created_at).toLocaleString()}</p><p className="whitespace-pre-wrap">{comment.body}</p></div>)}
      {snapshot.permissions.can_comment ? <form onSubmit={(event) => { event.preventDefault(); reply.mutate({ id: issue.id, text: replies[issue.id] ?? '' }) }}>
        <textarea aria-label={`Comment on ${issue.title}`} required className="w-full rounded border bg-background p-2" value={replies[issue.id] ?? ''} onChange={(event) => setReplies({ ...replies, [issue.id]: event.target.value })} />
        <button className="mt-1 rounded border px-3 py-1.5" disabled={reply.isPending}>Post comment</button>
      </form> : null}
    </article>)}
    {reply.error ? <p role="alert">{reply.error.message}</p> : null}
  </section>
}
