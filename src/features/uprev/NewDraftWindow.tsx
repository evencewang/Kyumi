import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'

import { KyumiButton } from '@/components/ui/kyumi-actions'
import {
  ENTER_KEYCAP,
  KyumiFieldSlot,
  KyumiSuggestionChip,
  pressPrimaryOnEnter,
} from '@/components/ui/kyumi-forms'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { KyumiIcon } from '@/design-system'
// The Based on trigger and menu wear the Parent assembly field's look (03b), shared from here.
import '@/features/_shared'
import {
  DraftRuntimeError,
  draftRefusalLine,
  usePartRevisions,
  type RevisionRecord,
} from '@/features/drafts'
import { dayMonthWord } from '@/lib/format-time'

import { newDraftSkipLine } from './lib/new-draft-words'
import { UprevReadState, UprevWindowFrame, type UprevFootLine } from './UprevWindowFrame'

const START_FAILED = 'Couldn’t start a draft. Try again.'
/** What Create draft sends (03g): the base the draft records as its parent, the number it becomes, its name. */
export interface NewDraftValues {
  fromReleaseNodeId: string
  toRevision: number
  name: string | null
}

/** A start's answer: landed, or refused with the error the window words. */
export type NewDraftOutcome = { landed: true } | { landed: false; error: unknown }

/** The latest number a `target_taken` refusal names (`details.latest`), if it names one. */
function takenLatest(error: unknown): number | null {
  if (!(error instanceof DraftRuntimeError) || error.code !== 'target_taken') return null
  const details = error.details
  const latest = typeof details === 'object' && details !== null ? (details as { latest?: unknown }).latest : undefined
  return typeof latest === 'number' && Number.isInteger(latest) ? latest : NaN
}

export interface NewDraftWindowProps {
  projectId: string
  partId: string
  nodeName: string
  partNumber: string | null
  onClose: () => void
  /** Starts the draft; null when a start is already on its way. */
  onCreate: (values: NewDraftValues) => Promise<NewDraftOutcome | null>
  /** Where focus lands once the draft is made: the draft's card. */
  landingFocus?: () => HTMLElement | null
  /** Where focus lands on Cancel or Escape when the opener is gone; else the opener. */
  dismissFocus?: () => HTMLElement | null
}

/**
 * The New draft window (03b, pick S1; Jimmy 7 and 8 Oct): one small step on
 * the up-rev frame, no rail, movable by its head. Name (optional) with the
 * "Use ‘Rev 3 draft’" chip; Based on, a real picker of the node's releases
 * (latest preselected), which the draft records as its parent and which brings
 * no files; Becomes, the number the draft will take (latest + 1 by default,
 * gaps allowed). Create draft starts it and lands on it; files and approvers
 * wait for the commit window.
 */
export function NewDraftWindow(props: NewDraftWindowProps) {
  const { projectId, partId, nodeName, partNumber, onClose } = props
  const revisions = usePartRevisions(projectId, partId)
  const read = revisions.data?.partId === partId ? revisions.data : undefined
  const records = read
    ? [...read.revisions].sort((left, right) => right.revisionNumber - left.revisionNumber)
    : []
  const subtitle = partNumber ? `${nodeName} · ${partNumber}` : nodeName

  if (records.length > 0) return <NewDraftForm {...props} records={records} subtitle={subtitle} />

  // The read is on its way (Up-rev waits for it, so this is rare), or failed.
  return (
    <UprevWindowFrame
      className="k-new-draft"
      closeLabel="Close"
      current={0}
      foot={<KyumiButton onClick={onClose} variant="ghost">Cancel</KyumiButton>}
      fromRevision={null}
      movable
      onDismiss={onClose}
      rail={false}
      steps={[]}
      subtitle={subtitle}
      title="New draft"
      toRevision={null}
    >
      <UprevReadState
        goneLine={START_FAILED}
        onRetry={() => { void revisions.refetch() }}
        status={revisions.isError || read ? 'error' : 'loading'}
      />
    </UprevWindowFrame>
  )
}

function NewDraftForm({
  records,
  subtitle,
  onClose,
  onCreate,
  landingFocus,
  dismissFocus,
}: NewDraftWindowProps & { records: readonly RevisionRecord[]; subtitle: string }) {
  const latest = records[0]!.revisionNumber
  const labelId = useId()
  const valueId = useId()
  const toId = useId()
  const skipId = useId()
  const toLineId = useId()
  const nameId = useId()
  const nameRef = useRef<HTMLInputElement>(null)
  const toRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  const [name, setName] = useState('')
  const [baseId, setBaseId] = useState(records[0]!.releaseNodeId)
  const [toText, setToText] = useState(String(latest + 1))
  // The last good Becomes: the head and the chip hold it while the field is not a number.
  const [lastTo, setLastTo] = useState(latest + 1)
  const [toLineShown, setToLineShown] = useState(false)
  // The latest a `target_taken` refusal named: the number must now pass it.
  const [taken, setTaken] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [footLine, setFootLine] = useState<UprevFootLine | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const menuOpenRef = useRef(false)
  const [active, setActive] = useState(-1)
  const selectName = useRef(false)
  const landed = useRef(false)
  // Set in the effect body as well as cleared in its cleanup, so StrictMode's
  // mount, unmount, mount leaves it true (a ref kept false closed nothing).
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  // The chip fills Name and selects it (G3A), once the value is in.
  useEffect(() => {
    if (!selectName.current) return
    selectName.current = false
    nameRef.current?.focus()
    nameRef.current?.select()
  })

  const base = records.find((record) => record.releaseNodeId === baseId) ?? records[0]!
  const floor = Math.max(latest, taken ?? latest)
  // Four digits at most (the field and this test), so never past the server's 9999.
  const toNumber = /^\d{1,4}$/.test(toText) ? Number(toText) : Number.NaN
  const toValid = toNumber > floor
  const to = toValid ? toNumber : lastTo
  const toLine = toLineShown && !toValid ? `Use Rev ${floor + 1} or later` : null
  const skip = toValid ? newDraftSkipLine(floor, toNumber) : ''
  const chip = `Rev ${to} draft`

  const openMenu = (open: boolean) => {
    menuOpenRef.current = open
    setMenuOpen(open)
    setActive(open ? records.findIndex((record) => record.releaseNodeId === base.releaseNodeId) : -1)
  }

  const pick = (record: RevisionRecord) => {
    setBaseId(record.releaseNodeId)
    setFootLine(null)
    openMenu(false)
  }

  const dismiss = () => {
    // Escape inside the Based on menu closes that menu alone.
    if (busy || menuOpenRef.current) return
    onClose()
  }

  const create = async () => {
    if (busy) return
    if (!toValid) {
      setToLineShown(true)
      toRef.current?.focus()
      return
    }
    setFootLine(null)
    setBusy(true)
    const outcome = await onCreate({
      fromReleaseNodeId: base.releaseNodeId,
      toRevision: toNumber,
      name: name.trim() || null,
    })
    if (!alive.current) return
    setBusy(false)
    if (!outcome) return
    if (outcome.landed) {
      landed.current = true
      onClose()
      return
    }
    const named = takenLatest(outcome.error)
    if (named !== null) {
      // Someone took the number: the field says so with the latest the server names.
      setTaken(Number.isNaN(named) ? toNumber : named)
      setToLineShown(true)
      toRef.current?.focus()
      return
    }
    setFootLine({ tone: 'error', text: draftRefusalLine(outcome.error, START_FAILED) })
  }

  const rows = () => [...(listRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? [])]
  const moveTo = (index: number) => {
    const all = rows()
    if (all.length === 0) return
    const next = (index + all.length) % all.length
    setActive(next)
    all[next]?.focus({ preventScroll: true })
  }
  const onListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const from = active >= 0 ? active : records.findIndex((record) => record.releaseNodeId === base.releaseNodeId)
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      moveTo(active < 0 ? from : from + (event.key === 'ArrowDown' ? 1 : -1))
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      moveTo(event.key === 'Home' ? 0 : records.length - 1)
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      event.stopPropagation()
      const record = records[from]
      if (record) pick(record)
    } else if (event.key === 'Tab') {
      event.preventDefault()
      openMenu(false)
    }
  }

  // Enter in Name or Becomes presses Create draft; the menu's own keys never do.
  const onStepKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    pressPrimaryOnEnter<HTMLDivElement>(() => { void create() })(event)
  }

  const toDescribedBy = [toLine ? toLineId : null, skip ? skipId : null].filter(Boolean).join(' ') || undefined

  return (
    <UprevWindowFrame
      className="k-new-draft"
      closeLabel="Close"
      current={0}
      finalFocus={() => (landed.current ? landingFocus?.() : dismissFocus?.()) ?? true}
      foot={(
        <>
          <KyumiButton disabled={busy} onClick={dismiss} variant="ghost">Cancel</KyumiButton>
          <div className="k-mnt-uprev-dialog__footer-actions">
            <KyumiButton
              aria-busy={busy || undefined}
              aria-keyshortcuts="Enter"
              disabled={!toValid}
              onClick={() => { void create() }}
              variant="primary"
            >
              <span>Create draft</span>
              <span aria-hidden="true" className="k-button-key">{ENTER_KEYCAP}</span>
            </KyumiButton>
          </div>
        </>
      )}
      footLine={footLine}
      fromRevision={base.revisionNumber}
      initialFocus={nameRef}
      movable
      onDismiss={dismiss}
      rail={false}
      steps={[]}
      subtitle={subtitle}
      title="New draft"
      toRevision={to}
    >
      <div
        className="k-new-draft__step"
        onKeyDown={onStepKeyDown}
      >
        <div className="k-mnt-uprev-dialog__field">
          <label className="k-mnt-uprev-dialog__label" htmlFor={nameId}>Name (optional)</label>
          <input
            autoComplete="off"
            className="k-mnt-uprev-dialog__input"
            id={nameId}
            maxLength={200}
            onChange={(event) => {
              setName(event.target.value)
              setFootLine(null)
            }}
            ref={nameRef}
            value={name}
          />
          {name ? null : (
            <KyumiSuggestionChip
              glyph="up-rev"
              onUse={() => {
                setName(chip)
                selectName.current = true
              }}
              value={chip}
            />
          )}
        </div>

        <div className="k-create-window__number-row k-new-draft__pair">
          <div className="k-mnt-uprev-dialog__field k-create-window__parent">
            <span className="k-mnt-uprev-dialog__label" id={labelId}>Based on</span>
            <Popover onOpenChange={openMenu} open={menuOpen}>
              <PopoverTrigger
                aria-haspopup="listbox"
                aria-labelledby={`${labelId} ${valueId}`}
                className="k-create-window__parent-trigger"
                disabled={busy}
                onKeyDown={(event) => {
                  // A select's keys (WAI-ARIA select-only combobox): either arrow
                  // opens the menu on the picked row, as Enter and Space do.
                  if (menuOpenRef.current) return
                  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
                  event.preventDefault()
                  openMenu(true)
                }}
                type="button"
              >
                <KyumiIcon aria-hidden="true" className="k-create-window__parent-glyph" name="recent" />
                <span className="k-create-window__parent-value" id={valueId}>
                  Rev {base.revisionNumber}
                  {base.revisionNumber === latest ? <span className="k-new-draft__tail"> · latest</span> : null}
                </span>
                <KyumiIcon aria-hidden="true" className="k-create-window__parent-chevron" name="chevron" />
              </PopoverTrigger>
              <PopoverContent
                align="start"
                className="k-create-window__parent-menu"
                initialFocus={() => rows()[Math.max(0, records.findIndex((record) => record.releaseNodeId === base.releaseNodeId))] ?? true}
                onKeyDown={(event) => {
                  if (event.key !== 'Escape') return
                  // The menu closes, and the window's own dismiss never hears it.
                  event.stopPropagation()
                  openMenu(false)
                }}
                positionerClassName="k-mnt-v1-9 k-mnt-uprev-popover k-new-draft__menu"
                side="bottom"
                sideOffset={4}
              >
                <div
                  aria-label="Revisions"
                  className="k-create-window__parent-list"
                  onKeyDown={onListKeyDown}
                  onPointerLeave={() => setActive(-1)}
                  ref={listRef}
                  role="listbox"
                >
                  {records.map((record, index) => {
                    const meta = [record.releasedAt ? dayMonthWord(record.releasedAt) || null : null, record.releasedByName]
                      .filter(Boolean)
                      .join(' · ')
                    return (
                      <button
                        aria-selected={record.releaseNodeId === base.releaseNodeId}
                        className="k-create-window__parent-row"
                        data-active={index === active || undefined}
                        key={record.releaseNodeId}
                        onClick={() => pick(record)}
                        onPointerMove={(event) => {
                          if (index === active) return
                          setActive(index)
                          event.currentTarget.focus({ preventScroll: true })
                        }}
                        role="option"
                        tabIndex={-1}
                        type="button"
                      >
                        <KyumiIcon aria-hidden="true" className="k-create-window__parent-glyph" name="recent" />
                        <span className="k-create-window__parent-text">
                          <span className="k-create-window__parent-name">
                            Rev {record.revisionNumber}
                            {record.revisionNumber === latest ? <span className="k-new-draft__tail"> · latest</span> : null}
                          </span>
                          {meta ? <span className="k-create-window__parent-number">{meta}</span> : null}
                        </span>
                        <span aria-hidden="true" className="k-new-draft__check">
                          <KyumiIcon name="check" />
                        </span>
                      </button>
                    )
                  })}
                </div>
              </PopoverContent>
            </Popover>
          </div>

          <div className="k-mnt-uprev-dialog__field k-create-window__revision">
            <label className="k-mnt-uprev-dialog__label" htmlFor={toId}>Becomes</label>
            <input
              aria-describedby={toDescribedBy}
              aria-invalid={toLine ? true : undefined}
              autoComplete="off"
              className="k-mnt-uprev-dialog__input"
              id={toId}
              inputMode="numeric"
              maxLength={4}
              onBlur={() => { if (!toValid) setToLineShown(true) }}
              onChange={(event) => {
                // Digits only, as typed (the Starting revision field's rule).
                const text = event.target.value.replace(/\D/g, '')
                setToText(text)
                setFootLine(null)
                const value = /^\d{1,4}$/.test(text) ? Number(text) : Number.NaN
                if (value > floor) {
                  setLastTo(value)
                  setToLineShown(false)
                }
              }}
              ref={toRef}
              value={toText}
            />
            <KyumiFieldSlot error={toLine} id={toLineId} />
          </div>
        </div>
        <p aria-live="polite" className="k-uprev-window__help k-new-draft__skip" hidden={!skip} id={skipId}>
          {skip}
        </p>
      </div>
    </UprevWindowFrame>
  )
}
