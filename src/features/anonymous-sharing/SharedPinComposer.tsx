import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { createSharedPin } from './share-api'
import type { ShareSession } from './share-types'

export interface SharedPinDraft {
  position: Record<string, unknown>
  cancel: () => void
}

export function SharedPinComposer({ session, fileVersionId, occurrenceId, draft, onClose, onPublished }: {
  session: ShareSession; fileVersionId: string; occurrenceId: string; draft: SharedPinDraft
  onClose: () => void; onPublished: () => void
}) {
  const [clientId] = useState(() => crypto.randomUUID())
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [kind, setKind] = useState('question')
  const [severity, setSeverity] = useState<'crit' | 'maj' | 'min'>('min')
  const publish = useMutation({
    mutationFn: () => createSharedPin(session, { client_id: clientId, occurrence_id: occurrenceId, file_version_id: fileVersionId, title, body, kind, severity, position: draft.position }),
    onSuccess: () => { draft.cancel(); onClose(); onPublished() },
  })
  return <form className="absolute bottom-3 right-3 z-30 w-[min(24rem,calc(100%-1.5rem))] space-y-2 rounded-lg border bg-background p-4 shadow-lg" aria-label="New pinned issue" onSubmit={(event) => { event.preventDefault(); publish.mutate() }}>
    <h2 className="font-semibold">New pinned issue</h2>
    <input className="w-full rounded border bg-background p-2" aria-label="Pinned issue title" required value={title} onChange={(event) => setTitle(event.target.value)} placeholder="Title" />
    <textarea className="w-full rounded border bg-background p-2" aria-label="Pinned issue description" required value={body} onChange={(event) => setBody(event.target.value)} placeholder="Describe the issue" />
    <div className="flex gap-2"><select className="rounded border bg-background p-2" aria-label="Pinned issue kind" value={kind} onChange={(event) => setKind(event.target.value)}><option value="question">Question</option><option value="finding">Finding</option><option value="blocker">Blocker</option><option value="note">Note</option></select>
      <select className="rounded border bg-background p-2" aria-label="Pinned issue severity" value={severity} onChange={(event) => setSeverity(event.target.value as typeof severity)}><option value="min">Minor</option><option value="maj">Major</option><option value="crit">Critical</option></select></div>
    {publish.error ? <p role="alert">{publish.error.message}</p> : null}
    <button className="rounded border px-3 py-2" disabled={publish.isPending || !title.trim() || !body.trim()}>Publish pinned issue</button>
    <button type="button" className="ml-3" disabled={publish.isPending} onClick={() => { draft.cancel(); onClose() }}>Cancel</button>
  </form>
}
