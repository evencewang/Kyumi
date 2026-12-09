import { useEffect, useRef, type RefObject } from 'react'

const MIRROR = 'data-mirror-hover'
const ROW = '.mnt-browse-rail-row[data-occurrence-path]'
const CARD = '.k-mnt-browse-card[data-part-id]'

/**
 * Mirrored hover (01f, G2A), both ways: the pointer on a rail row marks the
 * card(s) that row is drawn on, and the pointer on a card marks the row of the
 * place the card is drawn for, with `data-mirror-hover`. Presentation only:
 * it is never a selection and never reaches the URL. It is written straight
 * onto the elements, so a pass of the pointer over the rail never re-renders
 * the surface.
 */
export function useMasterNodeTreeMirroredHover({
  surfaceRef,
  cardKeyForPlace,
  placeForCard,
}: {
  surfaceRef: RefObject<HTMLElement | null>
  cardKeyForPlace: (occurrencePath: string) => string | null
  placeForCard: (cardKey: string) => string | null
}): void {
  const lookups = useRef({ cardKeyForPlace, placeForCard })
  useEffect(() => {
    lookups.current = { cardKeyForPlace, placeForCard }
  }, [cardKeyForPlace, placeForCard])

  useEffect(() => {
    const root = surfaceRef.current
    if (!root) return undefined
    let hovered: string | null = null
    let marked: Element[] = []
    const clear = () => {
      for (const element of marked) element.removeAttribute(MIRROR)
      marked = []
    }
    const mark = (selector: string) => {
      marked = [...root.querySelectorAll(selector)]
      for (const element of marked) element.setAttribute(MIRROR, 'true')
    }
    const onOver = (event: Event) => {
      const target = event.target instanceof Element ? event.target : null
      const row = target?.closest<HTMLElement>(ROW) ?? null
      const card = row ? null : target?.closest<HTMLElement>(CARD) ?? null
      const path = row?.dataset.occurrencePath ?? null
      const key = card?.dataset.partId ?? null
      const next = path ? `row:${path}` : key ? `card:${key}` : null
      if (next === hovered) return
      hovered = next
      clear()
      if (path) {
        const cardKey = lookups.current.cardKeyForPlace(path)
        if (cardKey) mark(`.k-mnt-browse-card[data-part-id="${CSS.escape(cardKey)}"]`)
      } else if (key) {
        const place = lookups.current.placeForCard(key)
        if (place) mark(`.mnt-browse-rail-row[data-occurrence-path="${CSS.escape(place)}"]`)
      }
    }
    const onLeave = () => {
      hovered = null
      clear()
    }
    root.addEventListener('pointerover', onOver)
    root.addEventListener('pointerleave', onLeave)
    return () => {
      root.removeEventListener('pointerover', onOver)
      root.removeEventListener('pointerleave', onLeave)
      clear()
    }
  }, [surfaceRef])
}
