import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '@/hooks/use-auth'
import { createShareProposal, listShareProposals, submitShareProposal } from './share-api'
import { uploadShareProposalFile } from './share-proposal-upload'
import type { ShareSession, SharedSnapshot } from './share-types'

export function ShareProposalEditor({ session, snapshot }: { session: ShareSession; snapshot: SharedSnapshot }) {
  const { user } = useAuth()
  const client = useQueryClient()
  const key = ['my-share-proposals', user?.id, session.capability]
  const proposals = useQuery({ queryKey: key, meta: { organizationIndependent: true }, queryFn: ({ signal }) => listShareProposals(session, signal) })
  const [clientId, setClientId] = useState(() => crypto.randomUUID())
  const [name, setName] = useState(snapshot.part.name)
  const [description, setDescription] = useState('')
  const [changeDescription, setChangeDescription] = useState(false)
  const [slot, setSlot] = useState<'model' | 'drawing' | 'related'>('model')
  const [replace, setReplace] = useState('')
  const root = snapshot.occurrences.find((node) => node.id === snapshot.target_occurrence_id)
  const rootFiles = snapshot.files.filter((file) => root?.file_version_ids.includes(file.file_version_id)).map((file) => ({ ...file, role: root?.files?.find((item) => item.file_version_id === file.file_version_id)?.slot ?? file.role }))
  const slotFiles = rootFiles.filter((file) => file.role === slot)
  const replacement = slot === 'related' ? replace : slotFiles[0]?.file_version_id ?? ''
  const refresh = () => { void client.invalidateQueries({ queryKey: key }) }
  const create = useMutation({
    mutationFn: () => createShareProposal(session, { client_id: clientId, ...(name !== snapshot.part.name ? { name } : {}), ...(changeDescription ? { description } : {}) }),
    onSuccess: () => { setClientId(crypto.randomUUID()); refresh() },
  })
  const upload = useMutation({ mutationFn: ({ id, file }: { id: string; file: File }) => uploadShareProposalFile(session, id, { file, slot, replaceFileVersionId: replacement || null }), onSuccess: refresh })
  const submit = useMutation({ mutationFn: (id: string) => submitShareProposal(session, id), onSuccess: refresh })
  return <section className="space-y-3 border-t pt-4" aria-label="Propose changes">
    <h2 className="font-semibold">Propose changes</h2>
    <p className="text-sm text-muted-foreground">Propose files, a name or a description for {snapshot.part.name}. An organization member reviews and applies them to a draft.</p>
    <form className="space-y-2" onSubmit={(event) => { event.preventDefault(); create.mutate() }}>
      <label className="block">Proposed name<input required className="mt-1 w-full rounded border bg-background p-2" value={name} onChange={(event) => { setName(event.target.value); setClientId(crypto.randomUUID()) }} /></label>
      <label className="flex gap-2"><input type="checkbox" checked={changeDescription} onChange={(event) => { setChangeDescription(event.target.checked); setClientId(crypto.randomUUID()) }} />Change description</label>
      {changeDescription ? <textarea aria-label="Proposed description" className="w-full rounded border bg-background p-2" value={description} onChange={(event) => { setDescription(event.target.value); setClientId(crypto.randomUUID()) }} /> : null}
      <button className="rounded border px-3 py-2" disabled={create.isPending}>Start proposal</button>
    </form>
    {proposals.isPending ? <p role="status">Loading proposals…</p> : null}
    {[proposals.error, create.error, upload.error, submit.error].filter(Boolean).map((error, index) => <p role="alert" key={index}>{error!.message}</p>)}
    {proposals.data?.proposals.map((proposal) => <article className="space-y-2 rounded-lg border p-3" key={proposal.id}>
      <p className="font-medium">Proposal · {proposal.state}</p>
      {proposal.name ? <p>Name: {proposal.name}</p> : null}
      {proposal.description !== null ? <p className="whitespace-pre-wrap">Description: {proposal.description}</p> : null}
      {proposal.files.map((file) => <p key={file.upload_id}>{file.file_name} · {file.state}</p>)}
      {proposal.state === 'draft' ? <>
        <label className="block">File slot<select className="ml-2 rounded border bg-background p-1" value={slot} onChange={(event) => { setSlot(event.target.value as typeof slot); setReplace('') }}><option value="model">Model</option><option value="drawing">Drawing</option><option value="related">Related</option></select></label>
        <label className="block">Replace file<select className="mt-1 w-full rounded border bg-background p-1" value={replacement} disabled={slot !== 'related' && slotFiles.length > 0} onChange={(event) => setReplace(event.target.value)}>{slot === 'related' || slotFiles.length === 0 ? <option value="">Add a file</option> : null}{slotFiles.map((file) => <option value={file.file_version_id} key={file.file_version_id}>{file.file_name}</option>)}</select></label>
        <label className="block">Proposed file<input type="file" className="mt-1 block w-full" disabled={upload.isPending} onChange={(event) => { const file = event.target.files?.[0]; if (file) upload.mutate({ id: proposal.id, file }); event.target.value = '' }} /></label>
        <button className="rounded border px-3 py-2" disabled={upload.isPending || submit.isPending} onClick={() => submit.mutate(proposal.id)}>Submit for review</button>
      </> : null}
    </article>)}
  </section>
}
