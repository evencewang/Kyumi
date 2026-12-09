import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react'

import {
  HOVER_PICTURE_DELAY_MS,
  HOVER_PICTURE_DWELL_MS,
  HOVER_PICTURE_GAP_PX,
  HOVER_PICTURE_OUT_MS,
  type MasterNodeTreeHoverPictureLoad,
} from './lib/hover-picture'

/**
 * `mounting` draws the preview at opacity 0 for one layout pass, where its side is measured (JC2); `shown` fades it
 * in; `leaving` keeps it mounted through the 100 ms way out.
 */
type CardHoverPicturePhase = 'hidden' | 'mounting' | 'shown' | 'leaving'

interface CardHoverPictureState {
  phase: CardHoverPicturePhase
  url: string | null
  /** JC2: no room above the card inside the stage, so the preview opens below it with the same gap. */
  below: boolean
  /**
   * The card's layout box on the stage plane (unscaled, before its hover lift), measured when the picture mounts.
   * The picture is drawn in the stage's picture layer and placed from it, so the card keeps its own z-index.
   */
  box: { width: number; height: number } | null
}

const HIDDEN: CardHoverPictureState = { phase: 'hidden', url: null, below: false, box: null }

/** The picture is decoded before it shows, so the fade never runs over an empty box. */
async function preloadPicture(url: string): Promise<void> {
  if (typeof Image === 'undefined') return
  const image = new Image()
  image.src = url
  if (typeof image.decode !== 'function') return
  await image.decode().catch(() => undefined)
}

/**
 * The hover rule of 49.6 (picked.js `wireHover`), with the timing a host read brings: the picture is read once the
 * pointer has rested 200 ms on the card (a sweep across the tree reads nothing), and shows once both the 800 ms wait
 * is over and the picture is ready. Only a mouse with no button held starts it: a drag passing over a card, a touch
 * or a pen shows nothing. Leaving, a press, a drag of the card, the switch turning off, or the card going away
 * cancels the wait and drops any answer still on its way; a picture that arrives after the pointer left never shows.
 * Round 72 (card 5.20): while one of the card's menus is open (`menuOpen`), a shown picture goes at once, a wait or a
 * read under way is dropped, and a hover shows nothing. Closing the menu starts nothing: the picture comes back only on
 * a fresh hover, with the whole wait again.
 */
export function useCardHoverPicture({
  cardRef,
  load,
  menuOpen = false,
  previewRef,
}: {
  cardRef: RefObject<HTMLElement | null>
  /** Null while "Picture on hover" is off. */
  load: MasterNodeTreeHoverPictureLoad | null
  /** One of the card's control menus is open (the revision dropdown, the plus's dialog): no picture (72.1, 72.2). */
  menuOpen?: boolean
  previewRef: RefObject<HTMLElement | null>
}) {
  const [state, setState] = useState<CardHoverPictureState>(HIDDEN)
  // Every hover is one generation; an answer from an older one is dropped.
  const generation = useRef(0)
  const waitTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const dwellTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const outTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const waited = useRef(false)
  const readyUrl = useRef<string | null>(null)
  const loadRef = useRef(load)
  useLayoutEffect(() => {
    loadRef.current = load
  }, [load])
  const menuOpenRef = useRef(menuOpen)

  const clearTimers = useCallback(() => {
    if (waitTimer.current !== null) clearTimeout(waitTimer.current)
    if (dwellTimer.current !== null) clearTimeout(dwellTimer.current)
    if (outTimer.current !== null) clearTimeout(outTimer.current)
    waitTimer.current = null
    dwellTimer.current = null
    outTimer.current = null
  }, [])

  const showIfReady = useCallback((hover: number) => {
    if (hover !== generation.current || !waited.current || !readyUrl.current) return
    const url = readyUrl.current
    setState({ phase: 'mounting', url, below: false, box: null })
  }, [])

  const hide = useCallback(() => {
    generation.current += 1
    const hover = generation.current
    clearTimers()
    waited.current = false
    readyUrl.current = null
    setState((current) => {
      if (current.phase === 'hidden' || current.phase === 'leaving') return current
      // Drawn but not faded in yet: nothing to fade out.
      if (current.phase === 'mounting') return HIDDEN
      return { ...current, phase: 'leaving' }
    })
    outTimer.current = setTimeout(() => {
      outTimer.current = null
      if (hover === generation.current) setState(HIDDEN)
    }, HOVER_PICTURE_OUT_MS)
  }, [clearTimers])

  const onPointerEnter = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    // A mouse at rest only: a card dragged across this one (drags do not capture the pointer), a touch or a pen.
    if (event.buttons !== 0 || event.pointerType !== 'mouse') return
    if (!loadRef.current || menuOpenRef.current) return
    generation.current += 1
    const hover = generation.current
    clearTimers()
    waited.current = false
    readyUrl.current = null
    // Back on the card while the last picture fades out: it finishes leaving, and the wait starts again.
    setState((current) => (current.phase === 'shown' || current.phase === 'mounting'
      ? { ...current, phase: 'leaving' }
      : current))
    outTimer.current = setTimeout(() => {
      outTimer.current = null
      setState((current) => (current.phase === 'leaving' ? HIDDEN : current))
    }, HOVER_PICTURE_OUT_MS)
    waitTimer.current = setTimeout(() => {
      waitTimer.current = null
      waited.current = true
      showIfReady(hover)
    }, HOVER_PICTURE_DELAY_MS)
    // The read starts after a short rest, still well inside the wait, so the picture is ready at 800 ms and a pointer
    // sweeping across the cards sends nothing.
    dwellTimer.current = setTimeout(() => {
      dwellTimer.current = null
      const read = loadRef.current
      if (!read || hover !== generation.current) return
      let answer: Promise<string | null>
      try {
        answer = read()
      } catch {
        return
      }
      void answer.then(
        async (url) => {
          if (hover !== generation.current || !url) return
          await preloadPicture(url)
          if (hover !== generation.current) return
          readyUrl.current = url
          showIfReady(hover)
        },
        () => undefined,
      )
    }, HOVER_PICTURE_DWELL_MS)
  }, [clearTimers, showIfReady])

  // The switch turned off: a wait is cancelled and a shown picture fades out.
  const enabled = load !== null
  // Corrected during render (the card's own pattern for its hopper): a shown picture starts its way out.
  const [seenEnabled, setSeenEnabled] = useState(enabled)
  if (seenEnabled !== enabled) {
    setSeenEnabled(enabled)
    if (!enabled && state.phase !== 'hidden') {
      setState(state.phase === 'shown' || state.phase === 'leaving' ? { ...state, phase: 'leaving' } : HIDDEN)
    }
  }
  useEffect(() => {
    if (enabled) return
    generation.current += 1
    const hover = generation.current
    clearTimers()
    waited.current = false
    readyUrl.current = null
    outTimer.current = setTimeout(() => {
      outTimer.current = null
      if (hover === generation.current) setState(HIDDEN)
    }, HOVER_PICTURE_OUT_MS)
  }, [clearTimers, enabled])

  // 72.1: a menu opening takes the picture away at once, with no fade, so it never lies over the menu. Corrected
  // during render, as the switch is, so no frame draws the two together.
  const [seenMenuOpen, setSeenMenuOpen] = useState(menuOpen)
  if (seenMenuOpen !== menuOpen) {
    setSeenMenuOpen(menuOpen)
    if (menuOpen && state.phase !== 'hidden') setState(HIDDEN)
  }
  // Before the paint, and before any timer or answer can land: the wait, the read and a pending fade are all dropped.
  // Closing starts nothing; only the next pointer enter does (72.1).
  useLayoutEffect(() => {
    menuOpenRef.current = menuOpen
    if (!menuOpen) return
    generation.current += 1
    clearTimers()
    waited.current = false
    readyUrl.current = null
  }, [clearTimers, menuOpen])

  // Gone with the card: no timer outlives it and no late answer lands.
  useEffect(() => () => {
    generation.current += 1
    clearTimers()
  }, [clearTimers])

  // JC2 and the placement: measured before the first paint, then the fade starts from opacity 0 (the forced layout
  // commits it).
  useLayoutEffect(() => {
    if (state.phase !== 'mounting') return
    const card = cardRef.current
    const preview = previewRef.current
    let below = false
    const stage = card?.closest('.k-mnt-stage')
    if (card && preview && stage) {
      const cardBox = card.getBoundingClientRect()
      const stageBox = stage.getBoundingClientRect()
      // The camera's zoom scales the card and its preview together.
      const scale = card.offsetWidth > 0 ? cardBox.width / card.offsetWidth : 1
      const needed = (preview.offsetHeight + HOVER_PICTURE_GAP_PX) * scale
      below = cardBox.top - stageBox.top < needed
    }
    const box = card ? { width: card.offsetWidth, height: card.offsetHeight } : null
    void preview?.offsetWidth
    setState((current) => (current.phase === 'mounting' ? { ...current, phase: 'shown', below, box } : current))
  }, [cardRef, previewRef, state.phase])

  return { state, hide, onPointerEnter, onPointerLeave: hide }
}
