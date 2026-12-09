import { useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { AlertTriangle } from 'lucide-react'
import { toast } from 'sonner'

import { Dialog, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { KyumiButton } from '@/components/ui/kyumi-actions'
import { ENTER_KEYCAP, KyumiFieldSlot } from '@/components/ui/kyumi-forms'
import { KyumiMntDialogContent } from '@/components/ui/kyumi-mnt-overlays'
import { partTreeKey, projectPartsKey, projectTreeKey } from '@/features/_shared'
import { useConfirm } from '@/hooks/use-confirm'

import type { StructureReadDefinition } from './lib/occurrences'
import { parsePlacementQuantity } from './lib/placement-quantity'
import { PART_NUMBER_TAKEN_COPY, isPartNumberTakenInTree, normalizePartNumber } from './lib/part-number'
import { fetchProductStructureRuntime } from './part-runtime-client'
import { editPartPlacementRuntime, isPartNumberTaken, NodeRuntimeError, updateNodeRuntime } from './node-runtime-client'

/** The node kinds a person sees: the master, a component, a part (R217). */
export type EditNodeKind = 'master' | 'component' | 'part'

export interface EditNodeTarget {
  partId: string
  name: string
  partNumber: string | null
  kind: EditNodeKind
  placement?: {
    usageId: string
    quantity: number
    rowVersion: number
    identityVersion: string
    parentPartId: string
    parentName: string
    usagePath: readonly string[]
  }
}

// The three kind words (R331): Master, Sub-assembly, Part.
const KIND_LABEL: Record<EditNodeKind, string> = {
  master: 'Master',
  component: 'Sub-assembly',
  part: 'Part',
}

const EDIT_TITLE: Record<EditNodeKind, string> = {
  master: 'Edit Master Node',
  component: 'Edit Sub Assembly Node',
  part: 'Edit Part Node',
}

// The fields whose lines show (G4A): on leaving the field, and at once for the
// server's refusal of a number; each goes the moment its field is valid.
type LinedField = 'number' | 'quantity'
const LINED_FIELDS: readonly LinedField[] = ['number', 'quantity']

function message(error: unknown) {
  return error instanceof Error && error.message ? error.message : 'The changes could not be saved.'
}

/**
 * Edit node (R54, R106): one node's name and part number, shown under every
 * parent it sits in; the kind shows and never changes (R53). A number another
 * node of the project holds is refused as typed, and by the server as the
 * backstop, with the same line (R200).
 */
export function PartNameDialog({
  projectId,
  node,
  definitions,
  onClose,
}: {
  projectId: string
  node: EditNodeTarget
  definitions: readonly Pick<StructureReadDefinition, 'partId' | 'partNumber'>[]
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const confirm = useConfirm()
  const [name, setName] = useState(node.name)
  const [partNumber, setPartNumber] = useState(node.partNumber ?? '')
  const [quantityText, setQuantityText] = useState(node.placement?.quantity.toString() ?? '')
  // The lines on show (G4A).
  const [shown, setShown] = useState<ReadonlySet<LinedField>>(() => new Set())
  const [review, setReview] = useState<{
    identityVersion: string
    rowVersion: number
    name: string
    partNumber: string | null
    quantity: number
  } | null>(null)
  const [reviewing, setReviewing] = useState(false)
  const [versions, setVersions] = useState({
    identityVersion: node.placement?.identityVersion ?? '',
    rowVersion: node.placement?.rowVersion ?? 0,
  })
  const [refusedNumber, setRefusedNumber] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [guarding, setGuarding] = useState(false)
  const nameRef = useRef<HTMLInputElement>(null)
  const operation = useRef<{ key: string; id: string } | null>(null)
  const uncertainAttempt = useRef<{
    id: string
    body: Parameters<typeof editPartPlacementRuntime>[0]['body']
  } | null>(null)

  const nextName = name.trim()
  const nextNumber = partNumber.trim() || null
  const parsedQuantity = node.placement ? parsePlacementQuantity(quantityText) : null
  const dirty = nextName !== node.name.trim() || nextNumber !== (node.partNumber?.trim() || null)
    || Boolean(node.placement && parsedQuantity?.quantity !== node.placement.quantity)
  const numberTaken = isPartNumberTakenInTree(definitions, partNumber, node.partId)
    || (refusedNumber !== null && normalizePartNumber(refusedNumber) === normalizePartNumber(partNumber))
  const canSave = (dirty || Boolean(uncertainAttempt.current)) && Boolean(nextName) && !numberTaken
    && !parsedQuantity?.error && !saving && !guarding && !reviewing && !review

  const problems: Partial<Record<LinedField, string>> = {}
  if (numberTaken) problems.number = PART_NUMBER_TAKEN_COPY
  if (parsedQuantity?.error) problems.quantity = parsedQuantity.error
  // A shown line goes the moment its field is valid; if it turns invalid again
  // while typed in, it waits until the field is left (G4A).
  const fixed = LINED_FIELDS.filter((field) => shown.has(field) && !problems[field])
  if (fixed.length > 0) setShown(new Set([...shown].filter((field) => !fixed.includes(field))))
  const visibleLine = (field: LinedField) => (shown.has(field) ? problems[field] ?? null : null)
  const showLine = (field: LinedField) => {
    setShown((current) => new Set([...current, field]))
  }
  const showOnLeave = (field: LinedField) => () => {
    if (problems[field] && !shown.has(field)) showLine(field)
  }
  const numberLine = visibleLine('number')
  const quantityLine = visibleLine('quantity')

  const cancel = async () => {
    if (saving || guarding) return
    if (uncertainAttempt.current) {
      setError('The result is unknown. Retry the same save before closing.')
      return
    }
    if (dirty) {
      setGuarding(true)
      const discard = await confirm({
        title: 'Discard your changes?',
        confirmLabel: 'Discard',
        cancelLabel: 'Keep editing',
        variant: 'destructive',
      })
      setGuarding(false)
      if (!discard) return
    }
    onClose()
  }

  const save = async () => {
    if (!canSave) return
    setError(null)
    const input = { partId: node.partId, name: nextName, partNumber: nextNumber }
    // The same change keeps its operation id, so a retry after an unknown
    // outcome is the same command.
    const key = JSON.stringify(input)
    if (operation.current?.key !== key) operation.current = { key, id: crypto.randomUUID() }
    setSaving(true)
    try {
      if (node.placement && parsedQuantity?.quantity) {
        const retryingUnknown = uncertainAttempt.current !== null
        const body = uncertainAttempt.current?.body ?? {
          name: nextName,
          part_number: nextNumber,
          quantity: parsedQuantity.quantity,
          parent_assembly_part_id: node.placement.parentPartId,
          occurrence_context: [...node.placement.usagePath],
          expected_identity_version: versions.identityVersion,
          expected_usage_row_version: versions.rowVersion,
        }
        const id = uncertainAttempt.current?.id ?? operation.current.id
        // Freeze command and UUID before the network can lose its response.
        uncertainAttempt.current = { id, body }
        try {
          await editPartPlacementRuntime({
            partId: node.partId,
            usageId: node.placement.usageId,
            operationId: id,
            body,
          })
        } catch (cause) {
          // A refusal on a replay cannot settle the earlier lost response.
          // A first-attempt refusal has no earlier unknown command to retain.
          if (retryingUnknown && cause instanceof NodeRuntimeError
            && (['auth', 'cancelled'].includes(cause.kind)
              || cause.status === 401 || cause.status === 403)) {
            setError('The result is unknown. Retry the same save to confirm what happened.')
            return
          }
          throw cause
        }
        uncertainAttempt.current = null
      } else {
        await updateNodeRuntime({ ...input, operationId: operation.current.id })
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: projectTreeKey(projectId) }),
        queryClient.invalidateQueries({ queryKey: projectPartsKey(projectId) }),
        queryClient.invalidateQueries({ queryKey: partTreeKey(node.partId) }),
        queryClient.invalidateQueries({ queryKey: ['project-view-catalog'] }),
        queryClient.invalidateQueries({ queryKey: ['project-view-details'] }),
      ])
      toast.success('Changes saved.')
      onClose()
    } catch (cause) {
      if (cause instanceof NodeRuntimeError && cause.certainty === 'uncertain' && node.placement) {
        setError('The result is unknown. Retry the same save to confirm what happened.')
        return
      }
      uncertainAttempt.current = null
      if (node.placement && cause instanceof NodeRuntimeError && [
        'PLACEMENT_EDIT_STALE', 'PLACEMENT_CHANGED', 'STALE_OCCURRENCE_CONTEXT',
      ].includes(cause.code.toUpperCase())) {
        setError('This node or placement changed. Review the latest values before saving.')
        setReviewing(true)
        try {
          const latest = await fetchProductStructureRuntime(projectId)
          const definition = latest.definitions.find((entry) => entry.partId === node.partId)
          const usage = latest.usages.find((entry) => entry.usageId === node.placement?.usageId)
          let pathParent = latest.rootPartId
          const exactPath = node.placement.usagePath.every((usageId) => {
            const step = latest.usages.find((entry) => entry.usageId === usageId)
            if (!step || step.parentAssemblyPartId !== pathParent) return false
            pathParent = step.childPartId
            return true
          }) && pathParent === node.partId
          if (definition && usage && exactPath && usage.parentAssemblyPartId === node.placement.parentPartId) {
            setReview({
              identityVersion: definition.identityVersion,
              rowVersion: usage.rowVersion,
              name: definition.name,
              partNumber: definition.partNumber,
              quantity: usage.quantity,
            })
          } else setError('The selected placement moved. Close and select it again.')
        } catch { setError('The latest values could not be loaded. Try again before saving.') }
        finally { setReviewing(false) }
      }
      if (isPartNumberTaken(cause) && input.partNumber) {
        setRefusedNumber(input.partNumber)
        showLine('number')
      }
      else if (!(cause instanceof NodeRuntimeError && [
        'PLACEMENT_EDIT_STALE', 'PLACEMENT_CHANGED', 'STALE_OCCURRENCE_CONTEXT',
      ].includes(cause.code.toUpperCase()))) setError(message(cause))
    } finally {
      setSaving(false)
    }
  }

  // Enter in a single-line field presses Save; Cmd or Ctrl with Enter does
  // from any control. Enter on a button keeps its own action.
  const onFormKeyDown = (event: KeyboardEvent<HTMLFormElement>) => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
    const chord = event.metaKey || event.ctrlKey
    if (!chord && !(event.target instanceof HTMLInputElement)) return
    event.preventDefault()
    void save()
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) void cancel() }}>
      <KyumiMntDialogContent className="k-mnt-compact-dialog k-edit-node-dialog" initialFocus={nameRef} showCloseButton={false}>
        <DialogHeader className="k-mnt-compact-dialog__header">
          <DialogTitle className="k-mnt-compact-dialog__title">{EDIT_TITLE[node.kind]}</DialogTitle>
          <DialogDescription className="sr-only">{node.name}</DialogDescription>
        </DialogHeader>

        <form
          className="k-mnt-compact-dialog__body"
          id="edit-node-form"
          onKeyDown={onFormKeyDown}
          onSubmit={(event) => {
            event.preventDefault()
            void save()
          }}
        >
          <div className="k-mnt-uprev-dialog__field">
            <label className="k-mnt-uprev-dialog__label" htmlFor="edit-node-name">Name</label>
            <input
              aria-required="true"
              autoComplete="off"
              className="k-mnt-uprev-dialog__input"
              disabled={saving || Boolean(uncertainAttempt.current)}
              id="edit-node-name"
              maxLength={300}
              onChange={(event) => {
                setName(event.target.value)
                setError(null)
              }}
              ref={nameRef}
              value={name}
            />
          </div>
          <div className="k-mnt-uprev-dialog__field">
            <label className="k-mnt-uprev-dialog__label" htmlFor="edit-node-number">Part number</label>
            <input
              aria-describedby={numberLine ? 'edit-node-number-taken' : undefined}
              aria-invalid={numberLine ? true : undefined}
              autoComplete="off"
              className="k-mnt-uprev-dialog__input"
              disabled={saving || Boolean(uncertainAttempt.current)}
              id="edit-node-number"
              maxLength={100}
              onBlur={showOnLeave('number')}
              onChange={(event) => {
                setPartNumber(event.target.value)
                setError(null)
              }}
              value={partNumber}
            />
            <KyumiFieldSlot error={numberLine} id="edit-node-number-taken" />
          </div>
          {node.placement ? (
            <div className="k-mnt-uprev-dialog__field">
              <label className="k-mnt-uprev-dialog__label" htmlFor="edit-node-quantity">Quantity</label>
              <input
                aria-describedby={quantityLine ? 'edit-node-quantity-error edit-node-quantity-context' : 'edit-node-quantity-context'}
                aria-invalid={quantityLine ? true : undefined}
                autoComplete="off"
                className="k-mnt-uprev-dialog__input"
                disabled={saving || Boolean(uncertainAttempt.current)}
                id="edit-node-quantity"
                inputMode="numeric"
                onBlur={showOnLeave('quantity')}
                onChange={(event) => { setQuantityText(event.target.value); setError(null) }}
                value={quantityText}
              />
              <KyumiFieldSlot error={quantityLine} id="edit-node-quantity-error" />
              <p id="edit-node-quantity-context">This placement under {node.placement.parentName}. Name and part number change everywhere this node is used; quantity changes only here. Reused sub-assembly contents remain shared.</p>
            </div>
          ) : (
            <div className="k-mnt-uprev-dialog__field">
              <label className="k-mnt-uprev-dialog__label" htmlFor="edit-node-kind">Kind</label>
              {/* The kind never changes (R53): locked, on the muted fill. */}
              <input
                aria-readonly="true"
                className="k-mnt-uprev-dialog__input"
                id="edit-node-kind"
                readOnly
                value={KIND_LABEL[node.kind]}
              />
            </div>
          )}
          {review ? <div role="status">
            Latest: {review.name} · {review.partNumber ?? 'No part number'} · quantity {review.quantity}.
            Your entries are preserved. Review both sets before retrying.
            <KyumiButton onClick={() => {
              setVersions({ identityVersion: review.identityVersion, rowVersion: review.rowVersion })
              setReview(null)
              setError(null)
              operation.current = null
            }} type="button" variant="ghost">Use latest versions</KyumiButton>
          </div> : null}
          {error ? (
            <p className="k-mnt-compact-dialog__error" role="alert">
              <AlertTriangle aria-hidden="true" />
              {error}
            </p>
          ) : null}
        </form>

        <footer className="k-mnt-compact-dialog__footer">
          <KyumiButton disabled={saving} onClick={() => void cancel()} variant="ghost">Cancel</KyumiButton>
          {/* Save ends with the Enter key (EKB). */}
          <KyumiButton
            aria-keyshortcuts="Enter"
            disabled={!canSave}
            form="edit-node-form"
            type="submit"
            variant="primary"
          >
            <span>{saving ? 'Saving…' : uncertainAttempt.current ? 'Retry same save' : 'Save'}</span>
            <span aria-hidden="true" className="k-button-key">{ENTER_KEYCAP}</span>
          </KyumiButton>
        </footer>
      </KyumiMntDialogContent>
    </Dialog>
  )
}
