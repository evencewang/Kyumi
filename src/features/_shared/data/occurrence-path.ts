/**
 * The one occurrence-path codec (change 4).
 *
 * An occurrence path — the ordered Usage IDs from the Product Structure root
 * — is THE identity of one visible Product Tree row. Its serialized form is
 * versioned, URL-safe, and DOM-id-safe (dots join UUIDs; neither appears in
 * the other), and it doubles as the React key. It is never derived from Part
 * names, Part IDs, sibling indexes, or reference designators.
 *
 * It lives in the kernel because two features speak it: `parts` expands and
 * renders rows by it, and `workspace-navigation` carries it in the URL. A
 * feature cannot import a feature; both import this.
 */

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const OCCURRENCE_VERSION = 'o1'

/**
 * Deeper than the kernel will ever expand (its bound is 64), so anything
 * longer can never resolve and is refused at the door instead of being
 * carried through history state.
 */
const MAX_SEGMENTS = 64

/** The reserved root row: an empty path, serialized as the bare version tag. */
export const ROOT_OCCURRENCE_KEY = OCCURRENCE_VERSION

/**
 * Serialize is the codec's writing half and it enforces what parse accepts:
 * every segment must be a UUID, and the canonical form is lowercase. A
 * non-UUID segment is a programmer error — it would mint a row key whose URL
 * form can never round-trip — so it throws rather than emitting one.
 */
export function serializeOccurrencePath(path: readonly string[]): string {
  if (path.length === 0) return ROOT_OCCURRENCE_KEY
  const canonical = path.map((segment) => {
    if (!UUID_SHAPE.test(segment)) {
      throw new Error('occurrence path segments must be usage UUIDs')
    }
    return segment.toLowerCase()
  })
  return `${OCCURRENCE_VERSION}.${canonical.join('.')}`
}

/**
 * Parse one serialized occurrence value. `null` for anything that is not an
 * exact current-version path — a bare Part or Usage ID, an unknown version,
 * a malformed segment, or an impossible depth is an invalid explicit target,
 * never reinterpreted. Accepted segments are canonicalized to lowercase so
 * that parse-then-compare equals what serialize produces.
 */
export function parseOccurrencePath(raw: string): string[] | null {
  if (raw === ROOT_OCCURRENCE_KEY) return []
  if (!raw.startsWith(`${OCCURRENCE_VERSION}.`)) return null
  const segments = raw.slice(OCCURRENCE_VERSION.length + 1).split('.')
  if (segments.length === 0 || segments.length > MAX_SEGMENTS) return null
  const canonical: string[] = []
  for (const segment of segments) {
    if (!UUID_SHAPE.test(segment)) return null
    canonical.push(segment.toLowerCase())
  }
  return canonical
}

/** The unique row key for a path — the serialized form itself. */
export function occurrenceRowKey(path: readonly string[]): string {
  return serializeOccurrencePath(path)
}

/**
 * Whether a value can be an occurrence-path segment — the codec's alphabet
 * test. Consumers that build paths from server data check this up front so
 * a malformed id becomes their own explicit refusal, never serialize's
 * programmer-error throw.
 */
export function isOccurrenceSegment(value: string): boolean {
  return UUID_SHAPE.test(value)
}
