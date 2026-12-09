import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '@/hooks/use-auth'
import { isCurrentAuthUser as hasCurrentAuthUser } from '@/lib/auth-identity'
import type { Annotation } from '@/types'
import {
  deleteCollaborationMarkup,
  deleteCollaborationIssue,
  saveCollaborationMarkup,
} from '@/features/_shared'
import { createMarkupGeometry, parseMarkupGeometry } from './lib/markup-geometry'
import type { Stroke } from './types'

function validGeometryOrThrow(geometry: unknown) {
  const parsed = parseMarkupGeometry(geometry)
  if (!parsed) throw new Error('Markup geometry is invalid or exceeds the supported size.')
  return parsed
}

async function isCurrentAuthUser(expectedUserId: string | null): Promise<boolean> {
  return hasCurrentAuthUser(expectedUserId)
}

function sameGeometry(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right)
}

/**
 * Update a 2D markup annotation's `geometry` (its `{ strokes, hasCaption }`),
 * keyed by `thread_id`. The DFM-pin variant (`useUpdateAnnotationGeometry`)
 * optimistically patches the `dfm-items` / 3D caches; markups instead live in
 * the `['annotations', null, fileVersionId]` caches, so this writes there and
 * leaves the 3D annotation caches untouched. Used by the eraser and by undo/redo
 * to remove or restore individual strokes of a saved markup.
 */
export function useUpdateMarkupGeometry() {
  const queryClient = useQueryClient()
  const { user } = useAuth()
  const initiatingUserId = user?.id ?? null

  return useMutation({
    mutationFn: async ({
      threadId,
      expectedGeometry,
      geometry,
    }: {
      threadId: string
      projectId: string
      expectedGeometry: Record<string, unknown>
      geometry: Record<string, unknown>
    }) => {
      if (!await isCurrentAuthUser(initiatingUserId)) {
        throw new Error('Your account changed. Reopen the markup before editing it.')
      }
      const parsedExpectedGeometry = validGeometryOrThrow(expectedGeometry)
      const parsedGeometry = validGeometryOrThrow(geometry)
      const operationId = crypto.randomUUID()
      const annotationId = (await saveCollaborationMarkup({
        issueId: threadId,
        operationId,
        command: {
          mode: 'replace',
          expected_geometry: parsedExpectedGeometry,
          geometry: parsedGeometry,
        },
      })).id
      return { threadId, geometry: parsedGeometry, annotationId }
    },
    onMutate: async ({ threadId, geometry }) => {
      if (!await isCurrentAuthUser(initiatingUserId)) {
        throw new Error('Your account changed. Reopen the markup before editing it.')
      }
      const parsedGeometry = validGeometryOrThrow(geometry)
      await queryClient.cancelQueries({ queryKey: ['annotations'] })
      if (!await isCurrentAuthUser(initiatingUserId)) {
        throw new Error('Your account changed. Reopen the markup before editing it.')
      }

      // Only the 2D markup caches (key[1] !== '3d') hold plain Annotation[]; the
      // 3D caches hold a different shape and never contain this thread_id.
      const annotationQueries = queryClient
        .getQueriesData<Annotation[]>({ queryKey: ['annotations'] })
        .filter(([key]) => key[1] !== '3d')

      for (const [queryKey, annotations] of annotationQueries) {
        if (!annotations) continue
        queryClient.setQueryData<Annotation[]>(
          queryKey,
          annotations.map((annotation) =>
            annotation.thread_id === threadId && annotation.shape === 'freehand'
              ? { ...annotation, geometry: parsedGeometry }
              : annotation,
          ),
        )
      }

      return { annotationQueries, optimisticGeometry: parsedGeometry, userId: initiatingUserId }
    },
    onError: async (_error, variables, context) => {
      if (!context || !await isCurrentAuthUser(context.userId)) return
      for (const [queryKey, annotations] of context?.annotationQueries ?? []) {
        if (!annotations) continue
        const original = annotations.find((annotation) =>
          annotation.thread_id === variables.threadId && annotation.shape === 'freehand',
        )
        if (!original) continue
        queryClient.setQueryData<Annotation[]>(queryKey, (current) => current?.map((annotation) =>
          annotation.thread_id === variables.threadId
            && annotation.shape === 'freehand'
            && sameGeometry(annotation.geometry, context.optimisticGeometry)
            ? original
            : annotation,
        ))
      }
    },
    onSettled: async (_data, _error, variables, context) => {
      if (!context || !await isCurrentAuthUser(context.userId)) return
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['annotations'] }),
        queryClient.invalidateQueries({ queryKey: ['dfm-items', variables.projectId] }),
        queryClient.invalidateQueries({ queryKey: ['issues', variables.projectId] }),
      ])
    },
  })
}

/**
 * Attach markup strokes to an EXISTING thread (a DFM comment) as an extra
 * `freehand` annotation row — the association path, vs. `persist`'s standalone
 * note-thread path. The comment then owns the ink: it cascades on delete and
 * renders through the same savedMarkups derivation as any other markup.
 */
export function useAddMarkupToThread() {
  const queryClient = useQueryClient()
  const { user } = useAuth()
  const initiatingUserId = user?.id ?? null

  return useMutation({
    mutationFn: async (input: {
      threadId: string
      fileVersionId: string
      projectId: string
      batchId: string
      strokes: Stroke[]
    }) => {
      if (!await isCurrentAuthUser(initiatingUserId)) {
        throw new Error('Your account changed. Reopen the comment before adding markup.')
      }
      const geometry = createMarkupGeometry(input.strokes, false)
      if (!geometry || geometry.strokes.length === 0) {
        throw new Error('Markup geometry is invalid or exceeds the supported size.')
      }

      const annotationId = (await saveCollaborationMarkup({
        issueId: input.threadId,
        operationId: input.batchId,
        command: { mode: 'append', batch_id: input.batchId, strokes: geometry.strokes },
      })).id
      return { ...input, strokes: geometry.strokes, annotationId }
    },
    onMutate: () => ({ userId: initiatingUserId }),
    onSettled: async (_data, _error, variables, context) => {
      if (!context || !await isCurrentAuthUser(context.userId)) return
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['annotations'] }),
        queryClient.invalidateQueries({ queryKey: ['dfm-items', variables.projectId] }),
      ])
    },
  })
}

/**
 * Delete ONLY the freehand ink rows on a thread — used when the markup being
 * deleted belongs to a DFM comment, whose thread must survive.
 */
export function useDeleteMarkupInk() {
  const queryClient = useQueryClient()
  const { user } = useAuth()
  const initiatingUserId = user?.id ?? null

  return useMutation({
    mutationFn: async (input: {
      threadId: string
      projectId: string
      expectedGeometry: Record<string, unknown>
      operationId: string
    }) => {
      if (!await isCurrentAuthUser(initiatingUserId)) {
        throw new Error('Your account changed. Reopen the comment before deleting markup.')
      }
      const expectedGeometry = validGeometryOrThrow(input.expectedGeometry)
      await deleteCollaborationMarkup({
        issueId: input.threadId,
        expectedGeometry,
        operationId: input.operationId,
      })
      return input
    },
    onMutate: () => ({ userId: initiatingUserId }),
    onSettled: async (_data, _error, variables, context) => {
      if (!context || !await isCurrentAuthUser(context.userId)) return
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['annotations'] }),
        queryClient.invalidateQueries({ queryKey: ['dfm-items', variables.projectId] }),
      ])
    },
  })
}

/** Delete a standalone markup's owning thread through the replay-safe cleanup RPC. */
export function useDeleteStandaloneMarkup() {
  const queryClient = useQueryClient()
  const { user } = useAuth()
  const initiatingUserId = user?.id ?? null

  return useMutation({
    mutationFn: async (input: { threadId: string; projectId: string; operationId: string }) => {
      if (!await isCurrentAuthUser(initiatingUserId)) {
        throw new Error('Your account changed. Reopen the markup before deleting it.')
      }
      await deleteCollaborationIssue({
        issueId: input.threadId,
        operationId: input.operationId,
      })
      return input
    },
    onMutate: () => ({ userId: initiatingUserId }),
    onSettled: async (_data, _error, variables, context) => {
      if (!context || !await isCurrentAuthUser(context.userId)) return
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['annotations'] }),
        queryClient.invalidateQueries({ queryKey: ['issues', variables.projectId] }),
        queryClient.invalidateQueries({ queryKey: ['dfm-items', variables.projectId] }),
      ])
    },
  })
}
