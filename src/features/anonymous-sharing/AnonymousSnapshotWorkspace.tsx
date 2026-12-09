import { useEffect, useState } from 'react'
import { AlertCircle, Box, FileText, Loader2 } from 'lucide-react'

import { cn } from '@/lib/utils'

import {
  resolvePublicSnapshot,
  resolvePublicSnapshotResource,
} from './runtime-client'
import type {
  PublicSnapshot,
  PublicSnapshotFile,
  PublicSnapshotResource,
  SnapshotResourceKind,
} from './types'
import { AnonymousSnapshotDrawingViewport } from './AnonymousSnapshotDrawingViewport'

/** Shared links show a model's thumbnail with this line (R2-9A, 25 R5B). */
const MODEL_VIEWING_LATER = '3D viewing on shared links comes later'

type PublicView = string

interface AnonymousSnapshotWorkspaceProps {
  loadSnapshot?: (capability: string, signal?: AbortSignal) => Promise<PublicSnapshot>
  loadResource?: (
    input: { capability: string; fileVersionId: string; resourceKind: SnapshotResourceKind },
    signal?: AbortSignal,
  ) => Promise<PublicSnapshotResource>
}

function capabilityFromFragment(): string {
  const raw = window.location.hash.startsWith('#')
    ? window.location.hash.slice(1)
    : window.location.hash
  try {
    return decodeURIComponent(raw).trim()
  } catch {
    return ''
  }
}

function isModel(file: PublicSnapshotFile) {
  return file.role === 'model' || file.fileType === 'cad'
}

// A model shows the thumbnail the app has today, not a 3D viewer (card 4.7;
// card 4.11 moves it to the bundle read).
function resourceKindFor(file: PublicSnapshotFile): SnapshotResourceKind {
  return isModel(file) ? 'thumbnail' : 'source'
}

function isViewable(file: PublicSnapshotFile) {
  if (!isModel(file)) return true
  return file.availableResources.includes('thumbnail')
}

function initialView(files: readonly PublicSnapshotFile[]): PublicView {
  return files.find((file) => isModel(file))?.fileVersionId
    ?? files.find((file) => !isModel(file) && isViewable(file))?.fileVersionId
    ?? files[0]?.fileVersionId
    ?? ''
}

function ModelViewingLater({ thumbnailUrl, fileName }: { thumbnailUrl: string | null; fileName: string }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 px-6 text-center">
      {thumbnailUrl ? (
        <img
          alt={fileName}
          className="max-h-[70%] max-w-full object-contain"
          draggable={false}
          src={thumbnailUrl}
        />
      ) : (
        <Box className="h-10 w-10 text-muted-foreground" strokeWidth={1.2} aria-hidden="true" />
      )}
      <p className="text-sm text-muted-foreground">{MODEL_VIEWING_LATER}</p>
    </div>
  )
}

export function AnonymousSnapshotWorkspace({
  loadSnapshot = resolvePublicSnapshot,
  loadResource = resolvePublicSnapshotResource,
}: AnonymousSnapshotWorkspaceProps) {
  const [capability] = useState(() => capabilityFromFragment())
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>(() => (
    capability ? 'loading' : 'error'
  ))
  const [snapshot, setSnapshot] = useState<PublicSnapshot | null>(null)
  const [view, setView] = useState<PublicView>('')
  const [resourceResult, setResourceResult] = useState<{
    key: string
    status: 'ready' | 'error'
    resource: PublicSnapshotResource | null
  }>({ key: '', status: 'error', resource: null })

  useEffect(() => {
    if (!capability) return
    const controller = new AbortController()
    void loadSnapshot(capability, controller.signal).then((next) => {
      if (controller.signal.aborted) return
      setSnapshot(next)
      setView(initialView(next.files))
      setStatus('ready')
    }).catch(() => {
      if (!controller.signal.aborted) setStatus('error')
    })
    return () => controller.abort()
  }, [capability, loadSnapshot])

  const selectedFile = snapshot?.files.find((file) => file.fileVersionId === view) ?? null
  const resourceKind: SnapshotResourceKind = selectedFile ? resourceKindFor(selectedFile) : 'source'
  const resourceKey = selectedFile
    ? `${selectedFile.fileVersionId}:${resourceKind}`
    : ''
  const canLoadResource = Boolean(
    selectedFile
    && isViewable(selectedFile),
  )

  useEffect(() => {
    if (!selectedFile || !resourceKey || !canLoadResource) return
    const controller = new AbortController()
    void loadResource({
      capability,
      fileVersionId: selectedFile.fileVersionId,
      resourceKind,
    }, controller.signal).then((next) => {
      if (controller.signal.aborted) return
      setResourceResult({ key: resourceKey, status: 'ready', resource: next })
    }).catch(() => {
      if (!controller.signal.aborted) {
        setResourceResult({ key: resourceKey, status: 'error', resource: null })
      }
    })
    return () => controller.abort()
  }, [canLoadResource, capability, loadResource, resourceKey, resourceKind, selectedFile])

  const resourceStatus = !selectedFile
    ? 'idle'
    : !canLoadResource
      ? 'error'
      : resourceResult.key === resourceKey
        ? resourceResult.status
        : 'loading'
  const resource = resourceResult.key === resourceKey ? resourceResult.resource : null

  if (status === 'loading') {
    return (
      <main className="flex min-h-screen items-center justify-center bg-muted text-foreground" role="status">
        <Loader2 className="h-7 w-7 animate-spin text-[#00B3A4]" aria-hidden="true" />
        <span className="ml-3 text-sm">Opening shared revision…</span>
      </main>
    )
  }

  if (status === 'error' || !snapshot) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-muted px-6 text-foreground">
        <section className="max-w-md rounded-2xl border border-border bg-background p-8 text-center shadow-sm">
          <AlertCircle className="mx-auto h-8 w-8 text-muted-foreground" aria-hidden="true" />
          <h1 className="mt-4 text-lg font-semibold">This shared revision is unavailable.</h1>
          <p className="mt-2 text-sm text-muted-foreground">Ask the sender for a new link.</p>
        </section>
      </main>
    )
  }

  const tabs: Array<{ id: PublicView; label: string; icon: typeof Box }> = snapshot.files.map((file) => ({
      id: file.fileVersionId,
      label: file.fileName,
      icon: isModel(file) ? Box : FileText,
    }))

  return (
    <main
      data-testid="public-snapshot-workspace"
      className="flex h-dvh flex-col overflow-hidden bg-muted text-foreground"
    >
      <header className="shrink-0 border-b border-border bg-background px-5 py-4 sm:px-8">
        <div className="mx-auto flex max-w-[1600px] items-center justify-between gap-5">
          <div className="min-w-0">
            <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#008B8B]">
              Shared revision · {snapshot.project.name}
            </p>
            <h1 className="mt-1 truncate text-xl font-semibold tracking-[-0.02em]">{snapshot.part.name}</h1>
            <p className="mt-1 truncate text-sm text-muted-foreground">
              {snapshot.node.label} · {snapshot.checkin.note || 'Saved revision'}
            </p>
          </div>
          <span className="shrink-0 rounded-full border border-kyumi-teal bg-kyumi-teal-light px-3 py-1 text-xs font-semibold text-kyumi-teal dark:text-foreground">
            Read only
          </span>
        </div>
      </header>

      <div className="mx-auto flex min-h-0 w-full max-w-[1600px] flex-1 flex-col px-4 py-4 sm:px-8">
        <div className="flex shrink-0 gap-1 overflow-x-auto border-b border-border" role="tablist" aria-label="Shared revision views">
          {tabs.map((tab) => {
            const Icon = tab.icon
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={view === tab.id}
                onClick={() => setView(tab.id)}
                className={cn(
                  'flex shrink-0 items-center gap-2 border-b-2 px-4 py-3 text-sm font-semibold transition-colors',
                  view === tab.id
                    ? 'border-kyumi-teal text-foreground'
                    : 'border-transparent text-muted-foreground hover:text-foreground',
                )}
              >
                <Icon className="h-4 w-4" aria-hidden="true" />
                {tab.label}
              </button>
            )
          })}
        </div>

        <section
          data-testid="public-snapshot-viewport"
          className="relative mt-4 min-h-0 flex-1 overflow-hidden rounded-2xl border border-border bg-background shadow-sm"
        >
          {selectedFile && isModel(selectedFile) && resourceStatus !== 'loading' ? (
            <ModelViewingLater
              fileName={selectedFile.fileName}
              thumbnailUrl={resourceStatus === 'ready' ? resource?.url ?? null : null}
            />
          ) : resourceStatus === 'loading' ? (
            <div className="flex h-full items-center justify-center" role="status">
              <Loader2 className="h-6 w-6 animate-spin text-[#00B3A4]" aria-hidden="true" />
              <span className="ml-3 text-sm text-muted-foreground">Loading {selectedFile?.fileName ?? 'file'}…</span>
            </div>
          ) : resourceStatus === 'error' || !resource ? (
            <div className="flex h-full items-center justify-center px-6 text-center">
              <div>
                <AlertCircle className="mx-auto h-7 w-7 text-muted-foreground" aria-hidden="true" />
                <p className="mt-3 text-sm font-semibold">This file is not ready to preview.</p>
                <p className="mt-1 text-sm text-muted-foreground">The share remains valid while processing completes.</p>
              </div>
            </div>
          ) : selectedFile ? (
            <AnonymousSnapshotDrawingViewport
              key={selectedFile.fileVersionId}
              fileVersionId={selectedFile.fileVersionId}
              fileName={selectedFile.fileName}
              mimeType={resource.mimeType}
              url={resource.url}
            />
          ) : null}
        </section>
      </div>
    </main>
  )
}
