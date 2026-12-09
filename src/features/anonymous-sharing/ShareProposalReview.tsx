import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '@/hooks/use-auth'
import { downloadProposedFile, listMemberShareProposals, reviewShareProposal } from './share-api'

export function ShareProposalReview({ partId }: { partId: string }) {
  const { user } = useAuth()
  const client = useQueryClient()
  const key = ['share-proposals', user?.id, partId]
  const proposals = useQuery({ queryKey: key, queryFn: ({ signal }) => listMemberShareProposals(partId, signal) })
  const [approved, setApproved] = useState<Record<string, boolean>>({})
  const download = useMutation({ mutationFn: ({ id, uploadId }: { id: string; uploadId: string }) => downloadProposedFile(id, uploadId), onSuccess: (grant) => {
    const link = document.createElement('a'); link.href = grant.url; link.download = grant.file_name; link.rel = 'noreferrer'; link.click()
  } })
  const review = useMutation({
    mutationFn: ({ id, decision }: { id: string; decision: 'accept' | 'reject' }) => reviewShareProposal(id, decision, approved[id] === true),
    onSuccess: () => { void client.invalidateQueries({ queryKey: key }) },
  })
  return <section className="space-y-3 border-t pt-4" aria-label="Proposed changes">
    <h3 className="font-semibold">Proposed changes</h3>
    {proposals.isPending ? <p role="status">Loading proposals…</p> : null}
    {proposals.error ? <p role="alert">{proposals.error.message}</p> : null}
    {review.error ? <p role="alert">{review.error.message}</p> : null}
    {download.error ? <p role="alert">{download.error.message}</p> : null}
    {proposals.data?.proposals.length === 0 ? <p className="text-muted-foreground">No proposed changes.</p> : null}
    {proposals.data?.proposals.map((proposal) => <article key={proposal.id} className="space-y-2 rounded-lg border p-3">
      <p className="font-medium">Proposal · {proposal.state}</p>
      {proposal.name !== null ? <p>Name: {proposal.name}</p> : null}
      {proposal.changed_fields.includes('description') ? <p className="whitespace-pre-wrap">Description: {proposal.description || '(clear description)'}</p> : null}
      {proposal.files.map((file) => <p key={file.upload_id}>{file.replace_file_version_id ? 'Replace' : 'Add'} {file.slot}: {file.file_name} {file.state === 'finalized' ? <button className="ml-2 underline" disabled={download.isPending} onClick={() => download.mutate({ id: proposal.id, uploadId: file.upload_id })}>Review file</button> : null}</p>)}
      {proposal.state === 'submitted' ? <>
        {proposal.changed_fields.length > 0 ? <label className="flex items-start gap-2">
          <input type="checkbox" checked={approved[proposal.id] ?? false} onChange={(event) => setApproved({ ...approved, [proposal.id]: event.target.checked })} />
          Approve the name and description changes
        </label> : null}
        <div className="flex gap-2">
          <button className="rounded border px-3 py-1.5" disabled={review.isPending || (proposal.changed_fields.length > 0 && !approved[proposal.id])} onClick={() => review.mutate({ id: proposal.id, decision: 'accept' })}>Apply to a draft</button>
          <button className="rounded border px-3 py-1.5" disabled={review.isPending} onClick={() => review.mutate({ id: proposal.id, decision: 'reject' })}>Reject</button>
        </div>
      </> : null}
      {proposal.applied_draft_id ? <p className="text-muted-foreground">Applied to a draft for review. The released revision is unchanged.</p> : null}
    </article>)}
  </section>
}
