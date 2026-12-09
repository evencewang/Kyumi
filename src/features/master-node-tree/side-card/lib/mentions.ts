/**
 * The people menu and the range-backed mentions shared by Issue bodies,
 * replies and comment edits (21-issues-tasks F5, G5 fix 8).
 */

/** A person that can be offered by the field. */
export interface MentionPerson {
  userId: string
  name: string
}

/** A served mention has identity but, on the wire, no text range. */
export interface MentionSeed {
  name: string
  userId: string
}

/** A picked or hydrated mention owns this exact half-open range in the text. */
export interface MentionRecord extends MentionSeed {
  start: number
  end: number
}

/** The open menu's place in the text. */
export interface MentionMatch {
  /** The index of the `@`. */
  start: number
  /** The name prefix typed after it, which filters the rows. */
  query: string
}

/**
 * A name may have more than one word. A trailing space is deliberately not
 * part of the run: the space inserted after a pick closes the menu.
 */
const MENTION_AT_CARET = /(?:^|\s)@([\p{L}\p{N}'’._-]+(?: [\p{L}\p{N}'’._-]+)*|)$/u
const NAME_CHARACTER = /[\p{L}\p{N}'’._-]/u

/** The `@…` run the caret sits at the end of, or null when there is none. */
export function mentionMatchAtCaret(text: string, caret: number): MentionMatch | null {
  const before = text.slice(0, Math.max(0, Math.min(caret, text.length)))
  const match = MENTION_AT_CARET.exec(before)
  if (!match) return null
  const query = match[1] ?? ''
  return { start: before.length - query.length - 1, query }
}

/** A name's initials for the row's avatar, as the card's own helper reads them. */
export function mentionInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return ''
  const first = parts[0]![0] ?? ''
  const last = parts.length > 1 ? parts[parts.length - 1]![0] ?? '' : ''
  return `${first}${last}`.toUpperCase()
}

/**
 * The rows: org members only, the viewer left out, filtered by a typed name
 * prefix. A one-word query can still find a later name, as before.
 */
export function mentionRows(
  members: readonly MentionPerson[],
  input: { query: string; viewerId: string | null },
): MentionPerson[] {
  const query = input.query.trim().replace(/\s+/g, ' ').toLowerCase()
  return members
    .filter((member) => member.userId !== input.viewerId)
    .filter((member) => member.name.trim().length > 0)
    .filter((member) => {
      if (!query) return true
      const name = member.name.trim().replace(/\s+/g, ' ').toLowerCase()
      if (name.startsWith(query)) return true
      if (query.includes(' ')) return false
      return name.split(' ').some((word) => word.startsWith(query))
    })
    .toSorted((left, right) => left.name.localeCompare(right.name))
}

/** A pick: the open run becomes `@Full Name ` and the caret follows it. */
export function applyMentionPick(
  text: string,
  match: MentionMatch,
  person: MentionPerson,
): { text: string; caret: number; range: MentionRecord } {
  const head = text.slice(0, match.start)
  const tail = text.slice(match.start + 1 + match.query.length)
  const token = `@${person.name}`
  const inserted = `${token} `
  return {
    text: `${head}${inserted}${tail}`,
    caret: head.length + inserted.length,
    range: {
      end: head.length + token.length,
      name: person.name,
      start: head.length,
      userId: person.userId,
    },
  }
}

function isRange(record: MentionSeed | MentionRecord): record is MentionRecord {
  return 'start' in record && 'end' in record
}

function isExactRange(text: string, record: MentionRecord): boolean {
  return record.start >= 0
    && record.end > record.start
    && text.slice(record.start, record.end) === `@${record.name}`
}

/**
 * Give identity-only records from the server exact visible ranges. The scan
 * compares complete known names longest-first at each `@`; it never assigns
 * an id merely because a shorter name occurs inside a longer one.
 */
export function seedMentionRanges(
  text: string,
  seeds: readonly (MentionSeed | MentionRecord)[],
  knownPeople: readonly MentionPerson[] = seeds,
): MentionRecord[] {
  const exact = seeds.filter(isRange).filter((record) => isExactRange(text, record))
  // A saved draft already says which exact runs were picked. Only the
  // server's identity-only records need hydration; scanning for a ranged
  // seed would turn a manually typed duplicate into a second recipient.
  const identities = new Set(
    seeds.filter((seed) => !isRange(seed)).map((seed) => `${seed.userId}\u0000${seed.name}`),
  )
  const people = knownPeople
    .filter((person) => person.name.trim())
    .toSorted((left, right) => right.name.length - left.name.length || left.name.localeCompare(right.name))
  const ranges = [...exact]

  for (let start = 0; start < text.length; start += 1) {
    if (text[start] !== '@') continue
    if (ranges.some((record) => record.start === start)) continue
    const matches = people.filter((candidate) => {
      const token = `@${candidate.name}`
      if (!text.startsWith(token, start)) return false
      const after = text[start + token.length]
      return after === undefined || !NAME_CHARACTER.test(after)
    })
    const longest = matches[0]?.name.length
    const person = matches.find((candidate) => (
      candidate.name.length === longest
      && identities.has(`${candidate.userId}\u0000${candidate.name}`)
    ))
    if (!person) continue
    const end = start + person.name.length + 1
    ranges.push({ end, name: person.name, start, userId: person.userId })
    start = end - 1
  }

  return ranges.toSorted((left, right) => left.start - right.start || left.end - right.end)
}

/**
 * Carry ranges through one text edit. Work before a token shifts it; work
 * after it leaves it alone; any edit that intersects its visible characters
 * invalidates it immediately.
 */
export function reconcileMentionRanges(
  previous: string,
  next: string,
  records: readonly MentionRecord[],
): MentionRecord[] {
  if (previous === next) return records.filter((record) => isExactRange(next, record))

  let prefix = 0
  while (prefix < previous.length && prefix < next.length && previous[prefix] === next[prefix]) prefix += 1
  let suffix = 0
  while (
    suffix < previous.length - prefix
    && suffix < next.length - prefix
    && previous[previous.length - 1 - suffix] === next[next.length - 1 - suffix]
  ) suffix += 1

  const previousEnd = previous.length - suffix
  const nextEnd = next.length - suffix
  const delta = nextEnd - previousEnd
  const carried: MentionRecord[] = []
  for (const record of records) {
    let candidate: MentionRecord | null = null
    if (record.end <= prefix) candidate = record
    else if (record.start >= previousEnd) {
      candidate = { ...record, start: record.start + delta, end: record.end + delta }
    }
    if (candidate && isExactRange(next, candidate)) carried.push(candidate)
  }
  return carried.toSorted((left, right) => left.start - right.start || left.end - right.end)
}

/** Send each id represented by a valid current range once, in text order. */
export function deriveMentions(text: string, recorded: readonly MentionRecord[]): string[] {
  const seen = new Set<string>()
  const ids: string[] = []
  for (const record of recorded.toSorted((left, right) => left.start - right.start)) {
    if (seen.has(record.userId) || !isExactRange(text, record)) continue
    seen.add(record.userId)
    ids.push(record.userId)
  }
  return ids
}
