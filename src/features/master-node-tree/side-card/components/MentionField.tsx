import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react'

import { useOrganizationMembers } from '@/features/org-context'

import {
  applyMentionPick,
  deriveMentions,
  mentionInitials,
  mentionMatchAtCaret,
  mentionRows,
  reconcileMentionRanges,
  seedMentionRanges,
  type MentionMatch,
  type MentionPerson,
  type MentionRecord,
  type MentionSeed,
} from '../lib/mentions'

/** The menu's head, in the app's menu-label style (H:1171). */
const MENTION_MENU_LABEL = 'COLLABORATORS'

type MentionFieldElement = HTMLInputElement | HTMLTextAreaElement

/**
 * The people the menu can offer: the org's members, which is a read of the
 * org alone, so a guest is never among them (R194). The viewer is dropped by
 * the rows themselves.
 */
export function useMentionPeople(orgId: string | null | undefined): MentionPerson[] | undefined {
  const members = useOrganizationMembers(orgId)
  return useMemo(
    () => members.data?.map((member) => ({ userId: member.userId, name: member.name })),
    [members.data],
  )
}

export interface MentionFieldInput {
  /** The org's members, read once by the card and handed to every field. */
  people: readonly MentionPerson[] | undefined
  /** The viewer, who is never a row. */
  viewerId: string | null | undefined
  value: string
  onChange: (value: string) => void
  /** The people already named, for an edit that starts from the served list. */
  initialRecords?: readonly (MentionSeed | MentionRecord)[]
  disabled?: boolean
}

export interface MentionFieldProps {
  'aria-activedescendant': string | undefined
  'aria-autocomplete': 'list'
  'aria-controls': string | undefined
  'aria-expanded': boolean
  role: 'combobox'
  onBlur: () => void
  onChange: (event: { target: { value: string; selectionStart: number | null } }) => void
  onKeyDown: (event: ReactKeyboardEvent<MentionFieldElement>) => void
  onKeyUp: (event: ReactKeyboardEvent<MentionFieldElement>) => void
  onClick: () => void
  ref: (element: MentionFieldElement | null) => void
}

export interface MentionFieldState {
  /** Spread onto the input or textarea. */
  fieldProps: MentionFieldProps
  /** The menu, anchored under the field; null while it is closed. */
  menu: ReactNode
  /** The exact mention ranges, shown as tokens while they remain valid. */
  tokens: ReactNode
  /** True while the menu is open: a submit must wait for the pick. */
  open: boolean
  /** The ids a send carries, read from the current text. */
  mentions: string[]
  /** The people the field has recorded, for a draft that is kept (R287). */
  records: readonly MentionRecord[]
  /** After a post: the text went, so the record goes with it. */
  resetRecords: () => void
}

/**
 * One people menu for the three fields that take an "@" (the raise
 * composer's body, the reply composer, and a comment's edit textarea). The
 * field keeps focus the whole time: the menu is a `listbox` the field points
 * at through `aria-activedescendant`, arrows move within it, Enter or Tab
 * picks, Escape closes and keeps the text, and a mouse pick never blurs the
 * field. It is anchored under the field, which is enough: the caret is not
 * followed.
 */
export function useMentionField({
  disabled,
  initialRecords,
  onChange,
  people,
  value,
  viewerId,
}: MentionFieldInput): MentionFieldState {
  const ids = useId()
  const listId = `${ids}-mentions`
  const [recordState, setRecordState] = useState<{
    /** Picked ranges and served identities whose member read has resolved. */
    stable: readonly MentionRecord[]
    /** Served identities held at their current ranges while members load. */
    provisional: readonly MentionRecord[]
  }>(() => {
    const seeds = initialRecords ?? []
    const exact = seeds.filter((seed): seed is MentionRecord => 'start' in seed && 'end' in seed)
    const identities = seeds.filter((seed): seed is MentionSeed => !('start' in seed) || !('end' in seed))
    const stableExact = seedMentionRanges(value, exact)
    if (identities.length === 0) return { stable: stableExact, provisional: [] }
    if (people === undefined) {
      return {
        stable: stableExact,
        provisional: seedMentionRanges(value, identities, identities),
      }
    }
    return {
      stable: [
        ...stableExact,
        ...seedMentionRanges(value, identities, [...people, ...identities]),
      ].toSorted((left, right) => left.start - right.start || left.end - right.end),
      provisional: [],
    }
  })
  const records = useMemo(() => {
    if (recordState.provisional.length === 0 || people === undefined) {
      return [...recordState.stable, ...recordState.provisional]
        .toSorted((left, right) => left.start - right.start || left.end - right.end)
    }
    // Resolve each still-valid provisional range at its current position.
    // Looking only at that range avoids rescanning text and therefore cannot
    // resurrect a token that an edit already invalidated.
    const resolved = recordState.provisional.flatMap((record) => {
      const tail = value.slice(record.start)
      const local = seedMentionRanges(tail, [
        { name: record.name, userId: record.userId },
      ], [...people, { name: record.name, userId: record.userId }])
        .find((candidate) => candidate.start === 0)
      return local
        ? [{ ...local, end: local.end + record.start, start: record.start }]
        : []
    })
    return [...recordState.stable, ...resolved]
      .toSorted((left, right) => left.start - right.start || left.end - right.end)
  }, [people, recordState, value])
  const [match, setMatch] = useState<MentionMatch | null>(null)
  const [active, setActive] = useState(0)
  const fieldRef = useRef<MentionFieldElement | null>(null)
  // A pick moves the caret, which only the element can do, and only once the
  // controlled value has landed.
  const pendingCaret = useRef<number | null>(null)

  const rows = useMemo(
    () => (match ? mentionRows(people ?? [], { query: match.query, viewerId: viewerId ?? null }) : []),
    [match, people, viewerId],
  )
  // With nobody matching the menu closes: no empty words are drawn.
  const open = Boolean(match) && rows.length > 0 && !disabled
  // The highlight is clamped as the rows narrow, never corrected by an effect.
  const activeIndex = rows.length > 0 ? Math.min(active, rows.length - 1) : 0
  useEffect(() => {
    const caret = pendingCaret.current
    if (caret === null) return
    pendingCaret.current = null
    const element = fieldRef.current
    if (!element) return
    element.setSelectionRange(caret, caret)
  }, [value])
  useEffect(() => {
    if (!open) return
    document.getElementById(`${listId}-${activeIndex}`)?.scrollIntoView?.({ block: 'nearest' })
  }, [activeIndex, listId, open])

  // The letters the rows were last filtered by: fresh letters start the
  // highlight at the first row again.
  const lastQuery = useRef<string | null>(null)
  // Escape closed the menu on text that still matches, so the key's own keyup
  // must not open it again; a fresh keystroke or a click does.
  const dismissed = useRef(false)

  const close = useCallback(() => {
    lastQuery.current = null
    setMatch(null)
    setActive(0)
  }, [])

  const readCaret = useCallback((text: string, caret: number | null) => {
    if (disabled || dismissed.current) {
      close()
      return
    }
    const point = caret ?? text.length
    // A range already carrying identity is not a fresh query. This also
    // keeps a click at the end of an existing token from reopening its menu.
    if (records.some((record) => point > record.start && point <= record.end)) {
      close()
      return
    }
    const next = mentionMatchAtCaret(text, point)
    const query = next ? next.query : null
    if (query !== lastQuery.current) {
      lastQuery.current = query
      setActive(0)
    }
    setMatch(next)
  }, [close, disabled, records])

  const pick = useCallback((person: MentionPerson) => {
    if (!match) return
    dismissed.current = true
    const applied = applyMentionPick(value, match, person)
    pendingCaret.current = applied.caret
    setRecordState({
      stable: [
        ...reconcileMentionRanges(value, applied.text, records),
        applied.range,
      ].toSorted((left, right) => left.start - right.start || left.end - right.end),
      provisional: [],
    })
    onChange(applied.text)
    close()
    fieldRef.current?.focus()
  }, [close, match, onChange, records, value])

  const fieldProps: MentionFieldProps = {
    'aria-activedescendant': open ? `${listId}-${activeIndex}` : undefined,
    'aria-autocomplete': 'list',
    'aria-controls': open ? listId : undefined,
    'aria-expanded': open,
    role: 'combobox',
    onBlur: () => {
      dismissed.current = false
      close()
    },
    onChange: (event) => {
      dismissed.current = false
      const next = event.target.value
      setRecordState((current) => people === undefined
        ? {
            stable: reconcileMentionRanges(value, next, current.stable),
            provisional: reconcileMentionRanges(value, next, current.provisional),
          }
        : {
            stable: reconcileMentionRanges(value, next, records),
            provisional: [],
          })
      onChange(next)
      readCaret(next, event.target.selectionStart)
    },
    onClick: () => {
      dismissed.current = false
      readCaret(value, fieldRef.current?.selectionStart ?? null)
    },
    onKeyUp: (event) => {
      if (event.nativeEvent.isComposing) return
      readCaret(value, fieldRef.current?.selectionStart ?? null)
    },
    onKeyDown: (event) => {
      if (event.nativeEvent.isComposing) return
      if (!open) return
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        setActive((activeIndex + 1) % rows.length)
        return
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        setActive((activeIndex - 1 + rows.length) % rows.length)
        return
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        // Enter picks: it must neither post the form nor add a newline.
        event.preventDefault()
        event.stopPropagation()
        const person = rows[activeIndex]
        if (person) pick(person)
        return
      }
      if (event.key === 'Escape') {
        // The text stays; the composer's own Escape guard must not hear it.
        event.preventDefault()
        event.stopPropagation()
        dismissed.current = true
        close()
      }
    },
    ref: (element) => { fieldRef.current = element },
  }

  const menu = open ? (
    <div className="k-mnt-side-card__mention-menu k-menu" role="presentation">
      <div className="k-mnt-side-card__rail-label">{MENTION_MENU_LABEL}</div>
      <ul aria-label={MENTION_MENU_LABEL} className="k-mnt-side-card__mention-rows" id={listId} role="listbox">
        {rows.map((person, index) => (
          <li
            aria-selected={index === activeIndex}
            className="k-menu__item k-mnt-side-card__mention-row"
            data-highlighted={index === activeIndex ? 'true' : undefined}
            id={`${listId}-${index}`}
            key={person.userId}
            // The field keeps focus: the press never reaches the blur.
            onMouseDown={(event) => { event.preventDefault() }}
            onClick={() => pick(person)}
            role="option"
          >
            <span aria-hidden="true" className="k-mnt-side-card__avatar">
              {mentionInitials(person.name)}
            </span>
            <span className="k-mnt-side-card__mention-name">{person.name}</span>
          </li>
        ))}
      </ul>
    </div>
  ) : null

  const tokens = records.length > 0 ? (
    <div aria-label="Mentions" className="k-mnt-side-card__mention-tokens">
      {records.map((record) => (
        <span
          aria-label={`Mention ${record.name}`}
          className="k-mnt-side-card__mention-token"
          data-mention-end={record.end}
          data-mention-start={record.start}
          key={`${record.userId}:${record.start}:${record.end}`}
        >
          @{record.name}
        </span>
      ))}
    </div>
  ) : null

  return {
    fieldProps,
    menu,
    open,
    mentions: deriveMentions(value, records),
    records,
    resetRecords: useCallback(() => setRecordState({ stable: [], provisional: [] }), []),
    tokens,
  }
}
