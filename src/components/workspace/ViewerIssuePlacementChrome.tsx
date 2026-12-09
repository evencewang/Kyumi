import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type SyntheticEvent,
} from 'react'

import { KyumiButton } from '@/components/ui/kyumi-actions'
import { severityPinColor, severityWord } from '@/components/workspace/drawing-pins'
import type { IssuePinSeverityWire } from '@/features/_shared'
import { cn } from '@/lib/utils'

import './viewer-issue-placement-chrome.css'

interface ViewerIssuePlacementChromeProps {
  /** A new Issue shows no severity mark until one is chosen; an existing one always does. */
  kind?: 'new' | 'existing'
  title?: string
  severity: IssuePinSeverityWire | null
  instruction: string
  invalidHitMessage?: string | null
  /**
   * The invalid clicks the viewer has sent. While a miss is shown each new
   * count replays the flash, so the same message twice flashes twice.
   */
  invalidHitCount?: number
  /** The placement has ended: the chrome lifts and fades out and takes no input. */
  leaving?: boolean
  onActionStart?: () => void
  onCancel: () => void
}

/** How long an ended placement's chrome stays mounted while it lifts and fades. */
export const VIEWER_ISSUE_PLACEMENT_EXIT_MS = 160

export function ViewerIssuePlacementChrome({
  kind = 'existing',
  title,
  severity,
  instruction,
  invalidHitMessage,
  invalidHitCount = 0,
  leaving = false,
  onActionStart,
  onCancel,
}: ViewerIssuePlacementChromeProps) {
  const rootRef = useRef<HTMLDivElement>(null)
  // Flash 0 is the arrival pulse; each later one is a miss, on a fresh element
  // so its animation plays from the start.
  const missToken = invalidHitMessage ? invalidHitCount : null
  const [flash, setFlash] = useState(() => ({ generation: 0, missToken }))
  if (!leaving && missToken !== flash.missToken) {
    setFlash({
      generation: missToken === null ? flash.generation : flash.generation + 1,
      missToken,
    })
  }
  // A leaving chrome gives the focus up before the host's own effects run, so
  // the host returns it to where the placement started, as it did when the
  // chrome unmounted at once.
  useLayoutEffect(() => {
    if (!leaving) return
    const focused = document.activeElement
    if (focused instanceof HTMLElement && rootRef.current?.contains(focused)) focused.blur()
  }, [leaving])
  const severityLabel = severity ? severityWord[severity] : 'Unassessed'
  const severityColor = severity ? severityPinColor[severity] : 'var(--k-text-tertiary)'
  const handleKeyDownCapture = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Enter' || event.key === ' ') onActionStart?.()
  }
  // While leaving, the toast's box takes a pointer hit and does nothing with
  // it; its contents are inert, so the controls are out of focus and of the
  // accessibility tree.
  const swallowWhileLeaving = leaving
    ? (event: SyntheticEvent) => event.stopPropagation()
    : undefined

  return (
    <div
      className={cn('viewer-issue-placement-chrome', leaving && 'viewer-issue-placement-chrome--leaving')}
      ref={rootRef}
    >
      <div
        aria-hidden="true"
        className="viewer-issue-placement-chrome__decoration"
        data-testid="viewer-issue-placement-decoration"
      >
        <div className="viewer-issue-placement-chrome__hairline" />
        <div className="viewer-issue-placement-chrome__halo-far" />
        <div className="viewer-issue-placement-chrome__halo-near" />
        <div className="viewer-issue-placement-chrome__rim">
          <div className="viewer-issue-placement-chrome__rim-drift" />
          <div className="viewer-issue-placement-chrome__rim-tone" />
        </div>
        <div
          className={cn(
            'viewer-issue-placement-chrome__flash',
            flash.generation === 0
              ? 'viewer-issue-placement-chrome__flash--arrive'
              : 'viewer-issue-placement-chrome__flash--miss',
          )}
          key={flash.generation}
        />
      </div>

      <div
        className="viewer-issue-placement-chrome__toast-lane"
        onKeyDownCapture={handleKeyDownCapture}
      >
        <div
          className="viewer-issue-placement-chrome__toast"
          onClick={swallowWhileLeaving}
          onDoubleClick={swallowWhileLeaving}
          onPointerDown={swallowWhileLeaving}
          onPointerUp={swallowWhileLeaving}
        >
          <span aria-hidden="true" className="viewer-issue-placement-chrome__mark" inert={leaving}>
            <svg aria-hidden="true" fill="currentColor" focusable="false" viewBox="0 0 16 16">
              <path fillRule="evenodd" d="M8 1.4a4.3 4.3 0 0 0-4.3 4.3c0 3.1 4.3 8.9 4.3 8.9s4.3-5.8 4.3-8.9A4.3 4.3 0 0 0 8 1.4zm0 2.5a1.85 1.85 0 1 1 0 3.7 1.85 1.85 0 0 1 0-3.7z" />
            </svg>
          </span>
          <div className="viewer-issue-placement-chrome__text" inert={leaving}>
            <div className="viewer-issue-placement-chrome__summary">
              {title ? (
                <span className="viewer-issue-placement-chrome__title">
                  {title}
                </span>
              ) : null}
              {kind === 'new' && !severity ? null : (
                <span
                  aria-label={`Issue severity: ${severityLabel}`}
                  className="viewer-issue-placement-chrome__severity"
                >
                  <span
                    aria-hidden="true"
                    className="viewer-issue-placement-chrome__severity-mark"
                    style={{ background: severityColor }}
                  />
                  {severityLabel}
                </span>
              )}
            </div>
            {/* A miss replaces the instruction in place, on the same announced line. */}
            <span
              className={cn(
                'viewer-issue-placement-chrome__instruction',
                invalidHitMessage && 'viewer-issue-placement-chrome__instruction--invalid',
              )}
              role="status"
            >
              {invalidHitMessage || instruction}
            </span>
          </div>
          {/* The key hint sits outside the button, so its name stays "Stop placing". */}
          <div className="viewer-issue-placement-chrome__actions" inert={leaving}>
            <KyumiButton
              className="viewer-issue-placement-chrome__cancel"
              disabled={leaving}
              onClick={onCancel}
              variant="ghost"
            >
              Stop placing
            </KyumiButton>
            <kbd aria-hidden="true" className="viewer-issue-placement-chrome__key">Esc</kbd>
          </div>
        </div>
      </div>
    </div>
  )
}

type ViewerIssuePlacementContent = Pick<
  ViewerIssuePlacementChromeProps,
  'kind' | 'title' | 'severity' | 'instruction' | 'invalidHitMessage'
>

interface ViewerIssuePlacementPresenceState {
  /** One per placement shown; a new one remounts the chrome. */
  generation: number
  content: ViewerIssuePlacementContent
  leaving: boolean
}

function placementContent(placement: ViewerIssuePlacementContent): ViewerIssuePlacementContent {
  return {
    kind: placement.kind,
    title: placement.title,
    severity: placement.severity,
    instruction: placement.instruction,
    invalidHitMessage: placement.invalidHitMessage ?? null,
  }
}

function samePlacementContent(
  shown: ViewerIssuePlacementContent,
  next: ViewerIssuePlacementContent,
): boolean {
  return shown.kind === next.kind
    && shown.title === next.title
    && shown.severity === next.severity
    && shown.instruction === next.instruction
    && shown.invalidHitMessage === (next.invalidHitMessage ?? null)
}

/**
 * The placement chrome's presence at a viewer mount: shown while a placement
 * is armed, then kept for VIEWER_ISSUE_PLACEMENT_EXIT_MS in a leaving state
 * (no input) with the last content it showed. A placement that starts while
 * one is leaving replaces it at once.
 */
export function ViewerIssuePlacementPresence({
  placement,
  invalidHitCount,
  onActionStart,
  onCancel,
}: {
  placement: ViewerIssuePlacementContent | null
  /** Bumped by the viewer on each invalid placement click it sends. */
  invalidHitCount?: number
  onActionStart?: () => void
  onCancel: () => void
}) {
  const [presence, setPresence] = useState<ViewerIssuePlacementPresenceState | null>(() => (
    placement ? { generation: 1, content: placementContent(placement), leaving: false } : null
  ))
  // Derived from the previous render's presence, so the chrome never unmounts
  // for a frame between placing and leaving.
  if (placement) {
    if (!presence || presence.leaving) {
      setPresence({
        generation: (presence?.generation ?? 0) + 1,
        content: placementContent(placement),
        leaving: false,
      })
    } else if (!samePlacementContent(presence.content, placement)) {
      setPresence({ ...presence, content: placementContent(placement) })
    }
  } else if (presence && !presence.leaving) {
    setPresence({ ...presence, leaving: true })
  }
  useEffect(() => {
    if (!presence?.leaving) return
    const timer = window.setTimeout(() => {
      setPresence((current) => (current === presence ? null : current))
    }, VIEWER_ISSUE_PLACEMENT_EXIT_MS)
    return () => window.clearTimeout(timer)
  }, [presence])

  if (!presence) return null
  return (
    <ViewerIssuePlacementChrome
      key={presence.generation}
      {...presence.content}
      invalidHitCount={invalidHitCount}
      leaving={presence.leaving}
      onActionStart={onActionStart}
      onCancel={onCancel}
    />
  )
}
