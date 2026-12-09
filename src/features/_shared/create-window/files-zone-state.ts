import { useEffect, useState, type DragEvent } from 'react'

/** How long a new file row glows once it lands, model, drawing or related (01c, 02a). */
export const FILES_ZONE_ROW_GLOW_MS = 750

/**
 * The rows among `keys` that arrived since the last render, glowing for
 * FILES_ZONE_ROW_GLOW_MS however they came (a drop, Browse, a replaced file).
 * The keys there on first render never glow.
 */
export function useArrivalGlow(keys: readonly string[]): ReadonlySet<string> {
  const signature = keys.join('\n')
  const [seen, setSeen] = useState(() => ({ signature, keys }))
  const [glowing, setGlowing] = useState<ReadonlySet<string>>(() => new Set())
  if (seen.signature !== signature) {
    const before = new Set(seen.keys)
    const fresh = keys.filter((key) => !before.has(key))
    setSeen({ signature, keys })
    if (fresh.length > 0) setGlowing(new Set([...glowing, ...fresh]))
  }
  useEffect(() => {
    if (glowing.size === 0) return
    const timer = window.setTimeout(() => setGlowing(new Set()), FILES_ZONE_ROW_GLOW_MS)
    return () => window.clearTimeout(timer)
  }, [glowing])
  return glowing
}

/** A drag that carries files from the desktop, not text or a link. */
export function carriesFiles(event: DragEvent): boolean {
  return Array.from(event.dataTransfer?.types ?? []).includes('Files')
}
