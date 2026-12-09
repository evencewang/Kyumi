import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react'
import { CircleCheck, ScanSearch, Wrench } from 'lucide-react'

import { rovingIndex } from '../lib/roving'
import {
  MASTER_NODE_TREE_TASK_TYPES,
  taskTypeLabel,
  type MasterNodeTreeTaskType,
} from '../lib/tasks'

/*
 * The pieces every new-task form shares (E2): the type glyphs, the type
 * pills, a field's label with its required mark or "· optional", and the
 * three-line field that grows. The side card's form, the viewer's and the
 * canvas stage's compact form all draw from here, so they stay one form.
 */

/**
 * The task type's glyph (E2): a scanning magnifier for Investigate, a wrench
 * for Change, a check in a circle for Verify. The app's glyph set has none,
 * so they are lucide's, drawn at the icon size in the text's colour.
 */
export function TaskTypeGlyph({ className, type }: { className?: string; type: MasterNodeTreeTaskType }) {
  const Glyph = type === 'investigate' ? ScanSearch : type === 'change' ? Wrench : CircleCheck
  return <Glyph aria-hidden="true" className={`k-mnt-side-card__task-type-glyph${className ? ` ${className}` : ''}`}
    focusable="false" />
}

/** The red `*` of a required field, in the critical colour; not read aloud (E2, E3). */
export function RequiredMark({ shown = true }: { shown?: boolean }) {
  if (!shown) return null
  return <span aria-hidden="true" className="k-mnt-side-card__required">*</span>
}

/**
 * A field's label row: the label itself (only the field's name, so it names
 * the control), then "(pick below)" or "· optional" in the plain note, then
 * the required mark.
 */
export function TaskFieldLabel({ className = 'k-mnt-side-card__rail-label', htmlFor, id, label, note, required }: {
  className?: string
  htmlFor?: string
  id?: string
  label: string
  note?: ReactNode
  /** Whether the red `*` shows. */
  required?: boolean
}) {
  return <span className="k-mnt-side-card__label-row">
    {htmlFor
      ? <label className={className} htmlFor={htmlFor} id={id}>{label}</label>
      : <span className={className} id={id}>{label}</span>}
    {note ? <span className="k-mnt-side-card__label-note">{note}</span> : null}
    <RequiredMark shown={Boolean(required)} />
  </span>
}

/**
 * The three type pills (E2), each with its glyph; the picked one in the
 * primary button's filled ink, the others outlined. A radio group with one
 * tab stop, the arrows moving and picking.
 */
export function TaskTypePills({ disabled, labelledBy, onPick, required, type }: {
  disabled?: boolean
  labelledBy: string
  onPick: (type: MasterNodeTreeTaskType) => void
  /** `aria-required` on the group. */
  required?: boolean
  type: MasterNodeTreeTaskType | null
}) {
  return <div
    aria-labelledby={labelledBy}
    aria-required={required || undefined}
    className="k-mnt-side-card__kind-tabs k-mnt-side-card__task-types"
    role="radiogroup"
  >
    {MASTER_NODE_TREE_TASK_TYPES.map((candidate, index) => (
      <button
        aria-checked={type === candidate}
        className="k-mnt-side-card__kind-tab k-mnt-side-card__task-type"
        disabled={disabled}
        key={candidate}
        onClick={() => onPick(candidate)}
        onKeyDown={(event: ReactKeyboardEvent<HTMLButtonElement>) => {
          const next = rovingIndex(event, MASTER_NODE_TREE_TASK_TYPES.indexOf(type ?? candidate), MASTER_NODE_TREE_TASK_TYPES.length)
          if (next === null) return
          onPick(MASTER_NODE_TREE_TASK_TYPES[next]!)
          event.currentTarget.parentElement
            ?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next]
            ?.focus()
        }}
        role="radio"
        tabIndex={type === candidate || (!type && index === 0) ? 0 : -1}
        type="button"
      >
        <TaskTypeGlyph type={candidate} />
        {taskTypeLabel(candidate)}
      </button>
    ))}
  </div>
}

/** How many lines a task field shows at rest, and the most it grows to (E2). */
const FIELD_LINES_REST = 3
const FIELD_LINES_MOST = 8

/**
 * Whether the browser sizes a field to its content itself (EF-E8). When it
 * does, the stylesheet holds the 3 to 8 line bounds and no script measures.
 */
const SIZES_TO_CONTENT = typeof CSS !== 'undefined' && typeof CSS.supports === 'function'
  && CSS.supports('field-sizing', 'content')

/** The field and every box around it that is scrolled, with where it is. */
function scrollPlaces(field: HTMLElement): [HTMLElement, number][] {
  const places: [HTMLElement, number][] = []
  for (let node: HTMLElement | null = field; node; node = node.parentElement) {
    if (node.scrollTop) places.push([node, node.scrollTop])
  }
  return places
}

/**
 * A task field (E2): three lines at rest, growing with its text to about
 * eight, then scrolling. Where the browser cannot size it to its content,
 * it is measured on each change and on a change of width, keeping every
 * scroll place while it is (EF-E8).
 */
export function TaskGrowField({ className, disabled, id, onChange, placeholder, required, value }: {
  className?: string
  disabled?: boolean
  id: string
  onChange: (value: string) => void
  placeholder?: string
  required?: boolean
  value: string
}) {
  const ref = useRef<HTMLTextAreaElement>(null)
  const measure = useCallback(() => {
    const field = ref.current
    if (!field || SIZES_TO_CONTENT) return
    const style = getComputedStyle(field)
    const line = Number.parseFloat(style.lineHeight) || 16
    const edges = (Number.parseFloat(style.paddingTop) || 0) + (Number.parseFloat(style.paddingBottom) || 0)
    // The field family's 1px edge sits outside the scroll height.
    const rim = (Number.parseFloat(style.borderTopWidth) || 0) + (Number.parseFloat(style.borderBottomWidth) || 0)
    // Measuring collapses the field for a moment: hold every scroll place.
    const held = scrollPlaces(field)
    field.style.height = 'auto'
    const most = line * FIELD_LINES_MOST + edges
    const rest = line * FIELD_LINES_REST + edges
    field.style.height = `${Math.max(rest, Math.min(field.scrollHeight, most)) + rim}px`
    field.style.overflowY = field.scrollHeight > most ? 'auto' : 'hidden'
    for (const [node, top] of held) node.scrollTop = top
  }, [])
  useLayoutEffect(measure, [measure, value])
  useEffect(() => {
    const field = ref.current
    if (!field || SIZES_TO_CONTENT || typeof ResizeObserver === 'undefined') return
    let width = field.getBoundingClientRect().width
    const observer = new ResizeObserver(() => {
      const next = field.getBoundingClientRect().width
      if (next === width) return
      width = next
      measure()
    })
    observer.observe(field)
    return () => observer.disconnect()
  }, [measure])
  return <textarea
    aria-required={required || undefined}
    className={`k-input k-mnt-side-card__compose-textarea k-mnt-side-card__task-field${className ? ` ${className}` : ''}`}
    disabled={disabled}
    id={id}
    onChange={(event: ChangeEvent<HTMLTextAreaElement>) => onChange(event.target.value)}
    placeholder={placeholder}
    ref={ref}
    rows={FIELD_LINES_REST}
    value={value}
  />
}
