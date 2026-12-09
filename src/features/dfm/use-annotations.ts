import { useQuery } from '@tanstack/react-query'
import type { Annotation, Annotation3dGeometry, Annotation3dVector, LabelOffset } from '@/types'
import { fetchProjectCollaboration } from '@/features/_shared'
import type { SnapshotDfmScope } from './lib/dfm-scope'

interface UseAnnotationsOptions {
  projectId?: string
  threadId?: string
  fileVersionId?: string
  snapshotScope?: SnapshotDfmScope
}

function mapAnnotation(annotation: {
  id: string
  thread_id: string
  file_version_id: string
  created_by?: string | null
  page_number: number
  shape: Annotation['shape']
  x_percent?: number | null
  y_percent?: number | null
  geometry?: Record<string, unknown>
  created_at: string
  updated_at: string
}): Annotation {
  return {
    id: annotation.id,
    thread_id: annotation.thread_id,
    file_version_id: annotation.file_version_id,
    created_by: annotation.created_by ?? undefined,
    page_number: annotation.page_number,
    shape: annotation.shape,
    x_percent: annotation.x_percent ?? undefined,
    y_percent: annotation.y_percent ?? undefined,
    geometry: annotation.geometry ?? {},
    created_at: annotation.created_at,
    updated_at: annotation.updated_at,
  }
}

export interface ParsedAnnotation3d extends Omit<Annotation, 'geometry' | 'shape'> {
  shape: 'pin_3d'
  geometry: Annotation3dGeometry
}

function parseVector3(value: unknown): Annotation3dVector | null {
  if (!value || typeof value !== 'object') return null
  const candidate = value as Record<string, unknown>
  const { x, y, z } = candidate
  if (typeof x !== 'number' || typeof y !== 'number' || typeof z !== 'number') return null
  return { x, y, z }
}

function parseLabelOffset(value: unknown): LabelOffset | undefined {
  if (!value || typeof value !== 'object') return undefined
  const candidate = value as Record<string, unknown>
  const { x, y } = candidate
  if (typeof x !== 'number' || typeof y !== 'number') return undefined
  return { x, y }
}

export function parseAnnotation3dGeometry(geometry: unknown): Annotation3dGeometry | null {
  if (!geometry || typeof geometry !== 'object') return null
  const candidate = geometry as Record<string, unknown>
  const position = parseVector3(candidate.position)
  const normal = parseVector3(candidate.normal)
  if (!position || !normal) return null

  const cameraCandidate = candidate.cameraState as Record<string, unknown> | undefined
  const cameraPosition = parseVector3(cameraCandidate?.position)
  const cameraTarget = parseVector3(cameraCandidate?.target)
  const cameraState = cameraPosition && cameraTarget
    ? {
        position: cameraPosition,
        target: cameraTarget,
        zoom: typeof cameraCandidate?.zoom === 'number' ? cameraCandidate.zoom : undefined,
      }
    : undefined

  const labelOffset = parseLabelOffset(candidate.labelOffset)

  return {
    position,
    normal,
    ...(cameraState ? { cameraState } : {}),
    ...(labelOffset ? { labelOffset } : {}),
  }
}

export function useAnnotations(options: UseAnnotationsOptions) {
  const { projectId, threadId, fileVersionId, snapshotScope } = options

  return useQuery({
    queryKey: [
      'annotations',
      threadId ?? null,
      fileVersionId ?? null,
      projectId ?? null,
      snapshotScope ?? null,
    ],
    enabled: !!projectId && (!!threadId || !!fileVersionId),
    queryFn: async ({ signal }): Promise<Annotation[]> => {
      const projection = await fetchProjectCollaboration({
        projectId: projectId!,
        fileVersionId,
        partId: snapshotScope?.partId,
        releaseNodeId: snapshotScope?.releaseNodeId,
        signal,
      })
      // `standalone_annotations` repeats the annotations of every thread without
      // a DFM detail (markup records among them), which the thread list already
      // carries. Keep one row per annotation id or every freehand record renders
      // twice.
      const seen = new Set<string>()
      return [
        ...(projection.threads ?? []).flatMap((thread) => thread.annotations ?? []),
        ...(projection.standalone_annotations ?? []),
      ]
        .filter((annotation) => {
          if (seen.has(annotation.id)) return false
          seen.add(annotation.id)
          return !threadId || annotation.thread_id === threadId
        })
        .map(mapAnnotation)
    },
  })
}
