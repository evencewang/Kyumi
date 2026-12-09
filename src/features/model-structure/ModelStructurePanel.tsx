import { useEffect } from 'react'
import { Loader2 } from 'lucide-react'

import { ReadErrorState, resolveVersionDisplay } from '@/features/_shared'
import { useVersionDisplayMap } from '@/hooks/use-version-display'
import { ModelStructureTree } from './ModelStructureTree'
import { useModelStructureSelectionStore } from './model-structure-selection-store'
import { isUnsupportedManifestVersion, usableManifest, useModelStructure } from './use-model-structure'
import { useModelStructureMaps } from './use-model-structure-maps'
import {
  useCadVersionModelStructureStatuses,
  useProjectCadVersions,
} from './use-project-cad-versions'
import type { ModelStructureExtractionStatus } from './types'

interface ModelStructurePanelProps {
  projectId: string
  /** The effective selection (already defaulted to the first uploaded CAD version by
   * the composition root, which shares it with the viewer swap). */
  selectedVersionId: string | null
  onSelectVersion: (versionId: string) => void
}

function statusSuffix(status: ModelStructureExtractionStatus | 'none' | undefined): string {
  switch (status) {
    case 'ready':
      return ''
    case 'pending':
    case 'running':
      return ' · analyzing'
    case 'skipped_flattened':
      return ' · no structure'
    case 'failed':
    case 'skipped_unavailable':
      return ' · unavailable'
    default:
      return ''
  }
}

function PanelNote({ title, body }: { title: string; body?: string }) {
  return (
    <div className="px-3 py-4 text-xs text-muted-foreground">
      <p className="font-medium text-muted-foreground">{title}</p>
      {body && <p className="mt-1 leading-relaxed">{body}</p>}
    </div>
  )
}

/** The Model structure siderail section: a dropdown of the project's 3D file versions
 * on top and, for the selected structured file, the assembly tree below. Flattened /
 * failed / not-extracted files show an explanatory notice and the workspace keeps the
 * existing flat viewer (this panel never mounts the 3D surface itself). */
export function ModelStructurePanel({ projectId, selectedVersionId, onSelectVersion }: ModelStructurePanelProps) {
  const { versions, isLoading: versionsLoading } = useProjectCadVersions(projectId)
  const statuses = useCadVersionModelStructureStatuses(versions)
  // Version-identity contract: dropdown rows show the pinning node label ("Rev B") when
  // one exists, else the timed save identity — never the raw save counter.
  const versionDisplayMap = useVersionDisplayMap(projectId).data
  const modelStructureQuery = useModelStructure(selectedVersionId)
  const manifest = usableManifest(modelStructureQuery.data)
  const bundle = useModelStructureMaps(manifest)
  const clearSelection = useModelStructureSelectionStore((state) => state.clear)

  // Isolation state is per-file ephemera: reset whenever the inspected version
  // changes or the panel unmounts, so a stale Set never isolates the next model.
  useEffect(() => clearSelection, [selectedVersionId, clearSelection])

  let body: React.ReactNode
  if (versionsLoading || (selectedVersionId && modelStructureQuery.isLoading)) {
    body = (
      <div className="flex items-center gap-2 px-3 py-4 text-xs text-muted-foreground">
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
        Loading assembly…
      </div>
    )
  } else if (versions.length === 0) {
    body = <PanelNote title="No 3D files in this project yet." body="Upload a STEP model to view its assembly structure." />
  } else if (!selectedVersionId) {
    body = <PanelNote title="Select a 3D file to view its assembly." />
  } else if (modelStructureQuery.isError) {
    body = (
      <div className="px-3 py-4">
        <ReadErrorState
          title="Couldn’t load assembly data"
          error={modelStructureQuery.error}
          retrying={modelStructureQuery.isFetching}
          onRetry={() => { void modelStructureQuery.refetch() }}
        />
      </div>
    )
  } else if (modelStructureQuery.data === null) {
    body = (
      <PanelNote
        title="No assembly data for this file."
        body="It was uploaded before assembly extraction was enabled. Upload a new version to extract its structure."
      />
    )
  } else if (modelStructureQuery.data?.status === 'pending' || modelStructureQuery.data?.status === 'running') {
    body = (
      <div className="flex items-center gap-2 px-3 py-4 text-xs text-muted-foreground">
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
        Analyzing assembly structure…
      </div>
    )
  } else if (
    modelStructureQuery.data?.status === 'skipped_flattened'
    || modelStructureQuery.data?.has_model_structure === false
  ) {
    body = (
      <PanelNote
        title="We couldn't parse an assembly structure from this file. Showing the whole model."
        body={modelStructureQuery.data?.reason ?? undefined}
      />
    )
  } else if (isUnsupportedManifestVersion(modelStructureQuery.data)) {
    body = (
      <PanelNote
        title="This assembly needs a newer viewer."
        body="It was extracted with a newer manifest format than this app understands. Showing the whole model."
      />
    )
  } else if (manifest && bundle) {
    body = <ModelStructureTree key={selectedVersionId} manifest={manifest} bundle={bundle} />
  } else if (modelStructureQuery.data?.status === 'ready') {
    // Ready but the manifest came as a signed URL (too large to inline) — out of
    // scope for the POC; the flat viewer keeps working.
    body = <PanelNote title="This assembly is too large to display here." body="Showing the whole model instead." />
  } else {
    body = (
      <PanelNote
        title="Assembly view isn't available for this file. Showing the whole model."
        body={modelStructureQuery.data?.reason ?? modelStructureQuery.data?.error_message ?? undefined}
      />
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="border-b border-border p-2">
        {/* Native select: the base-ui Select API diverges from radix examples; the
            Team page precedent uses a native element for reliability. */}
        <select
          aria-label="3D file version"
          className="w-full rounded-md border border-border bg-background px-2 py-1.5 text-xs text-[var(--k-text-secondary)] focus:outline-none focus:ring-1 focus:ring-ring"
          value={selectedVersionId ?? ''}
          onChange={(event) => onSelectVersion(event.target.value)}
          disabled={versions.length === 0}
        >
          {versions.length === 0 && <option value="">No 3D files</option>}
          {versions.map((entry) => (
            <option key={entry.versionId} value={entry.versionId}>
              {entry.fileName} · {resolveVersionDisplay(
                entry.versionId,
                versionDisplayMap,
                { change_summary: entry.changeSummary, created_at: entry.createdAt },
                { withTime: true },
              ).label}
              {statusSuffix(statuses.get(entry.versionId))}
            </option>
          ))}
        </select>
      </div>
      {body}
    </div>
  )
}
