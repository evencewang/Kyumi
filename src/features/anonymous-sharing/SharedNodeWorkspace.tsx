import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '@/hooks/use-auth'
import { readSharedResource, readSharedSnapshot } from './share-api'
import { clearShareReturn, readShareReturn, shareCapability, readShareVisitor, rememberShareVisitor, clearShareVisitor } from './share-location'
import type { ShareSession } from './share-types'
import { SharedFilePreview, type SharedModelRendererProps } from './SharedFilePreview'
import { SharedIssueList } from './SharedIssueList'
import { ShareProposalEditor } from './ShareProposalEditor'
import { ShareVerification } from './ShareVerification'
import { SnapshotSharingRuntimeError } from './runtime-client'
import { ShareSignInLink } from './ShareSignInLink'

export function SharedNodeWorkspace({ renderModel }: { renderModel: (props: SharedModelRendererProps) => ReactNode }) {
  const location = useLocation()
  const navigate = useNavigate()
  const [returned] = useState(() => location.hash ? '' : readShareReturn())
  const capability = location.hash ? shareCapability(location.hash) : returned
  useEffect(() => {
    if (!location.hash && returned) void navigate(`/shared#${encodeURIComponent(returned)}`, { replace: true })
    // Consume only after this router observes the fragment, never before navigation.
    else if (capability) clearShareReturn(capability)
  }, [capability, location.hash, navigate, returned])
  if (!location.hash && returned) return <main className="p-8" role="status">Opening shared snapshot…</main>
  return <SharedNodeSession key={capability} capability={capability} renderModel={renderModel} />
}

function SharedNodeSession({ capability, renderModel }: { capability: string; renderModel: (props: SharedModelRendererProps) => ReactNode }) {
  const { user } = useAuth()
  const [visitor, setVisitor] = useState<string | null>(() => readShareVisitor(capability))
  const verified = (token: string, expiresAt: string) => { rememberShareVisitor(capability, token, expiresAt); setVisitor(token) }
  const [selected, setSelected] = useState<string | null>(null)
  const [selectedFile, setSelectedFile] = useState<string | null>(null)
  const [downloadError, setDownloadError] = useState<string | null>(null)
  const [downloading, setDownloading] = useState(false)
  const session = useMemo<ShareSession>(() => ({ capability, ...(visitor ? { visitor_token: visitor } : {}) }), [capability, visitor])
  const query = useQuery({
    queryKey: ['shared-node-snapshot', user?.id, capability, visitor],
    meta: { organizationIndependent: true },
    queryFn: async ({ signal }) => {
      try {
        const snapshot = await readSharedSnapshot(session, signal)
        if (visitor && !user && !snapshot.permissions.email_verified) clearShareVisitor(capability)
        return snapshot
      } catch (error) {
        if (error instanceof SnapshotSharingRuntimeError && ['SHARE_IDENTITY_REQUIRED', 'SNAPSHOT_SHARE_UNAVAILABLE'].includes(error.code)) clearShareVisitor(capability)
        throw error
      }
    }, enabled: Boolean(capability), retry: false,
    refetchOnWindowFocus: true,
  })
  const snapshot = query.data
  const onChanged = () => { void query.refetch() }
  if (!capability) return <main className="p-8"><h1 className="text-xl font-semibold">This shared link is incomplete.</h1><p>Ask the sender for the full link.</p></main>
  if (query.isPending) return <main className="p-8" role="status">Opening shared snapshot…</main>
  // A failed refresh hides formerly authorized content immediately.
  if (query.error || !snapshot || !snapshot.permissions.can_view) return <main className="mx-auto max-w-xl space-y-5 p-8">
    <h1 className="text-xl font-semibold">Open shared snapshot</h1>
    {query.error ? <p role="alert">{query.error.message}</p> : null}
    {!(query.error instanceof SnapshotSharingRuntimeError) || query.error.code === 'SHARE_IDENTITY_REQUIRED' ? <>
      <p>{user ? 'This account may not have access. Sign in with your organization account, or continue as an email guest below.' : 'Organization members can sign in. Invited guests can verify their email below.'}</p>
      <ShareSignInLink capability={capability} switchAccount={Boolean(user)}>{user ? 'Sign in with another account' : 'Sign in to open this link'}</ShareSignInLink>
      <ShareVerification session={session} onVerified={verified} />
    </> : <p>Ask the sender for a new link.</p>}
    <button className="rounded border px-3 py-2" onClick={onChanged}>Try again</button>
  </main>
  const occurrence = snapshot.occurrences.find((item) => item.id === (selected ?? snapshot.target_occurrence_id))
  if (!occurrence) return <main className="p-8"><h1>This shared node is unavailable.</h1><p>Ask the sender for a new link.</p></main>
  const files = snapshot.files.filter((file) => occurrence.file_version_ids.includes(file.file_version_id)).map((file) => ({ ...file, role: occurrence.files?.find((item) => item.file_version_id === file.file_version_id)?.slot ?? file.role }))
  const file = files.find((item) => item.file_version_id === selectedFile)
    ?? files.find((item) => item.role === 'model') ?? files[0]
  const download = async () => {
    if (!file || !snapshot.permissions.can_download) return
    setDownloading(true); setDownloadError(null)
    try {
      const grant = await readSharedResource(session, file.file_version_id, 'source')
      const link = document.createElement('a')
      link.href = grant.url; link.download = file.file_name; link.rel = 'noreferrer'; link.click()
    } catch (error) { setDownloadError(error instanceof Error ? error.message : 'Could not download the file.') }
    finally { setDownloading(false) }
  }
  return <main className="flex h-dvh flex-col bg-background text-foreground">
    <header className="flex flex-wrap items-center justify-between gap-3 border-b px-5 py-4">
      <div><p className="text-xs text-muted-foreground">{snapshot.project.name} · Shared {snapshot.subject_kind === 'draft' ? 'draft snapshot' : 'revision'}</p><h1 className="text-xl font-semibold">{occurrence.name}</h1></div>
      <div className="flex items-center gap-3"><span className="rounded-full border px-3 py-1 text-sm">{snapshot.permissions.role === 'edit' ? 'Edit by proposal' : snapshot.permissions.role === 'comment' ? 'Comment' : 'View'}</span>{snapshot.permissions.requires_sign_in ? <ShareSignInLink capability={capability}>Sign in to propose changes</ShareSignInLink> : null}</div>
    </header>
    {snapshot.permissions.legacy_notice ? <p className="border-b px-5 py-2 text-sm text-muted-foreground">{snapshot.permissions.legacy_notice}</p> : null}
    <div className="grid min-h-0 flex-1 grid-cols-1 overflow-auto lg:grid-cols-[14rem_minmax(0,1fr)_22rem] lg:overflow-hidden">
      <nav className="overflow-y-auto border-r p-3" aria-label="Shared node tree">
        <ul role="tree" aria-label="Snapshot nodes" className="space-y-1">{snapshot.occurrences.map((node) => <li key={node.id} role="treeitem" aria-label={`${node.name}${node.revision_number !== null ? ` Rev ${node.revision_number}` : ''}`} aria-selected={node.id === occurrence.id} aria-level={node.occurrence_path.length + 1}>
          <button aria-label={`${node.name}${node.revision_number !== null ? ` Rev ${node.revision_number}` : ''}`} className={`w-full rounded px-2 py-2 text-left text-sm ${node.id === occurrence.id ? 'bg-muted font-semibold' : ''}`} style={{ paddingLeft: `${8 + Math.min(node.occurrence_path.length, 8) * 12}px` }} onClick={() => { setSelected(node.id); setSelectedFile(null) }}><span>{node.name}</span>{node.revision_number !== null ? <small className="ml-2 text-muted-foreground"> Rev {node.revision_number}</small> : null}</button>
        </li>)}</ul>
      </nav>
      <section className="flex min-h-[26rem] min-w-0 flex-col lg:min-h-0" aria-label="Shared node viewer">
        <div className="flex flex-wrap items-center gap-2 border-b p-3">
          <select aria-label="Shared file" className="min-w-0 flex-1 rounded border bg-background p-2" value={file?.file_version_id ?? ''} onChange={(event) => setSelectedFile(event.target.value)}>{files.map((item) => <option key={item.file_version_id} value={item.file_version_id}>{item.file_name}</option>)}</select>
          {file && snapshot.permissions.can_download ? <button className="rounded border px-3 py-2" disabled={downloading} onClick={() => { void download() }}>Download source</button> : null}
        </div>
        {downloadError ? <p role="alert" className="p-3">{downloadError}</p> : null}
        <div className="relative min-h-0 flex-1">{file ? <SharedFilePreview key={`${occurrence.id}:${file.file_version_id}`} session={session} file={file} issues={snapshot.issues} canComment={snapshot.permissions.can_comment} occurrenceId={occurrence.id} onChanged={onChanged} renderModel={renderModel} /> : <p className="p-6 text-muted-foreground">This node has no preview file. Its shared children and issues are available.</p>}</div>
      </section>
      <aside className="space-y-5 overflow-y-auto border-l p-4">
        {snapshot.permissions.requires_verification ? <ShareVerification session={session} onVerified={verified} /> : null}
        <SharedIssueList session={session} snapshot={snapshot} occurrenceId={occurrence.id} onChanged={onChanged} />
        {snapshot.permissions.can_edit ? <ShareProposalEditor session={session} snapshot={snapshot} /> : null}
      </aside>
    </div>
  </main>
}
