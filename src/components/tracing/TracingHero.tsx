import { useMemo, useState } from 'react'
import { Box, FileText, Loader2 } from 'lucide-react'
import { useFiles } from '@/hooks/use-files'
import { useCadBundleThumbnail } from '@/features/cad-bundle-thumbnail'
import { useProcessingArtifacts } from '@/hooks/use-processing-artifacts'
import {
  getDisplayArtifact,
  getOriginalArtifact,
} from '@/lib/model-processing-adapter'
import {
  formatTimestamp,
  text,
  type DfmReportPayload,
} from '@/lib/report-parsing'
import { cn } from '@/lib/utils'
import { TracingDrawingPreview } from '@/components/tracing/TracingDrawingPreview'
import { resolveTracingSurfaces, type TracingSurface } from '@/components/tracing/tracing-surfaces'

type SurfaceView = '2d' | '3d'

interface TracingHeroProps {
  payload: DfmReportPayload
  generatedAt: string | null
  /** Drives the live file lookup so the preview shows the part's latest version. */
  projectId: string
}

function MetaRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-border py-1.5 last:border-b-0">
      <dt className="shrink-0 text-xs text-muted-foreground">{label}</dt>
      <dd className="min-w-0 truncate text-right text-sm text-foreground">{children}</dd>
    </div>
  )
}

function HeroLoader() {
  return (
    <div className="flex h-full min-h-[260px] items-center justify-center text-muted-foreground">
      <Loader2 className="h-6 w-6 animate-spin" />
    </div>
  )
}

function HeroEmpty({ icon: Icon, label }: { icon: typeof Box; label: string }) {
  return (
    <div className="flex h-full min-h-[260px] flex-col items-center justify-center gap-2 text-muted-foreground">
      <Icon className="h-10 w-10" strokeWidth={1.2} />
      <p className="font-mono text-xs">{label}</p>
    </div>
  )
}

/**
 * The part's 3D model as a still: the lab bundle's thumbnail (card 4.11, R3-5A), read once from the bundle read
 * without queuing a conversion (CC48). No thumbnail yet (the bundle preparing, or none made) shows the neutral
 * model placeholder with the file's name, and nothing that suggests progress (CC79).
 */
function ModelSurface({ fileVersionId, fileName }: { fileVersionId: string; fileName: string }) {
  const thumbnail = useCadBundleThumbnail(fileVersionId)

  if (thumbnail.status === 'loading') return <HeroLoader />
  if (thumbnail.status === 'none') return <HeroEmpty icon={Box} label={fileName} />

  return (
    <div className="flex h-full min-h-[260px] w-full items-center justify-center p-6">
      <img
        alt={fileName}
        className="max-h-full max-w-full object-contain"
        draggable={false}
        onError={thumbnail.onImageError}
        src={thumbnail.url}
      />
    </div>
  )
}

/** The part's 2D drawing, rendered view-only from its latest version's original artifact. */
function DrawingSurface({ surface }: { surface: TracingSurface }) {
  const { data: artifacts, isLoading } = useProcessingArtifacts(surface.version.id)
  const url = artifacts
    ? (getOriginalArtifact(artifacts)?.artifactUrl ?? getDisplayArtifact(artifacts)?.artifactUrl ?? null)
    : null

  if (isLoading) return <HeroLoader />
  if (!url) return <HeroEmpty icon={FileText} label="No 2D drawing in this record yet" />

  return (
    <TracingDrawingPreview
      // Remount on a new version so zoom/pan reset to the default fit.
      key={surface.version.id}
      url={url}
      fileType={surface.file.file_type === 'image' ? 'image' : 'pdf'}
      fileName={surface.file.name}
      className="h-full min-h-[260px] w-full"
    />
  )
}

function ViewToggle({ view, onChange }: { view: SurfaceView; onChange: (next: SurfaceView) => void }) {
  return (
    <div
      role="group"
      aria-label="Preview view"
      // Top-center, clear of the preview's own corners.
      className="absolute left-1/2 top-3 z-10 inline-flex -translate-x-1/2 items-center rounded-lg border border-border bg-background/90 p-0.5 shadow-sm backdrop-blur-sm"
    >
      {(['2d', '3d'] as const).map((option) => {
        const active = view === option
        return (
          <button
            key={option}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(option)}
            className={cn(
              'rounded-md px-2.5 py-1 text-xs font-semibold transition-colors',
              active ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-primary',
            )}
          >
            {option.toUpperCase()}
          </button>
        )
      })}
    </div>
  )
}

export function TracingHero({ payload, generatedAt, projectId }: TracingHeroProps) {
  const { data: files, isLoading: filesLoading } = useFiles(projectId)
  const surfaces = useMemo(() => resolveTracingSurfaces(files ?? []), [files])
  const has3d = !!surfaces.model
  const has2d = !!surfaces.drawing

  // The user's selected view; `effectiveView` falls back to whatever surface
  // actually exists so the pane never renders an empty view it could avoid.
  const [view, setView] = useState<SurfaceView>('2d')
  const effectiveView: SurfaceView = view === '3d'
    ? (has3d ? '3d' : has2d ? '2d' : '3d')
    : (has2d ? '2d' : has3d ? '3d' : '2d')

  const activeSurface = effectiveView === '3d' ? surfaces.model : surfaces.drawing
  const showToggle = has3d && has2d

  const projectName = text(payload.project.name) ?? 'Project'
  const ownerName = payload.participants.requester?.name ?? null
  const currentMilestone = payload.milestonePlan?.current

  return (
    <section aria-label="Part overview" className="grid gap-0 overflow-hidden rounded-2xl border border-border bg-background md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <div className="relative min-h-[260px] bg-muted">
        {showToggle && <ViewToggle view={effectiveView} onChange={setView} />}

        {/* The surface fills a fixed-size window (absolute inset-0): the pane height
            is driven by the 3D min-height / the meta column, never by the 2D
            document, so a large/multi-page drawing is fit + clipped, not grown. */}
        <div className="absolute inset-0">
          {filesLoading ? (
            <HeroLoader />
          ) : effectiveView === '3d' && surfaces.model ? (
            <ModelSurface fileVersionId={surfaces.model.version.id} fileName={surfaces.model.file.name} />
          ) : effectiveView === '2d' && surfaces.drawing ? (
            <DrawingSurface surface={surfaces.drawing} />
          ) : (
            <HeroEmpty icon={Box} label="No model or drawing in this record yet" />
          )}
        </div>
      </div>

      <div className="flex flex-col gap-4 border-t border-border p-6 md:border-l md:border-t-0">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">Part</p>
          <h1 className="mt-1 text-xl font-semibold tracking-tight text-foreground">{projectName}</h1>
          {currentMilestone && (
            <span className="mt-2 inline-flex items-center gap-1.5 rounded-full border border-border bg-muted px-2.5 py-0.5 text-xs font-semibold text-foreground">
              Milestone: {currentMilestone.code}
            </span>
          )}
        </div>

        <dl>
          {activeSurface && (
            <MetaRow label="File"><span className="font-mono text-xs">{activeSurface.file.name}</span></MetaRow>
          )}
          {activeSurface && (
            <MetaRow label="File version"><span className="font-mono text-xs">v{activeSurface.version.version_number}</span></MetaRow>
          )}
          <MetaRow label="Snapshot">{formatTimestamp(payload.snapshotAt)}</MetaRow>
          {generatedAt && <MetaRow label="Generated">{formatTimestamp(generatedAt)}</MetaRow>}
          {ownerName && <MetaRow label="Owner">{ownerName}</MetaRow>}
          {text(payload.project.status) && <MetaRow label="Status"><span className="capitalize">{text(payload.project.status)}</span></MetaRow>}
        </dl>
      </div>
    </section>
  )
}
