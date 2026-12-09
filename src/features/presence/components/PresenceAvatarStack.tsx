import { useEffect, useState } from 'react'
import { Settings2 } from 'lucide-react'
import { TIMING, type PresenceLocation } from '@kyumi-ai/realtime-protocol'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuCheckboxItemIndicator,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import { usePresenceSnapshot } from '../presence-context'
import { PresenceBoundary } from './PresenceBoundary'
import type { PresenceParticipant } from '../types'

const MAX_FACES = 4

/** "Bracket.pdf, sheet 2", "Housing.step (3D)", and "another revision" when they look at another version of the file
 * this person has open. The names come from the project's file list; nothing beyond ids crosses the realtime plane. */
function locationText(
  loc: PresenceLocation | null,
  own: PresenceLocation | null,
  fileName: (fileId: string) => string | null,
): string {
  if (!loc) return 'In the project'
  const name = fileName(loc.file) ?? (loc.surf === '3d' ? 'a 3D model' : 'a drawing')
  const where = loc.surf === '3d' ? `${name} (3D)` : `${name}, sheet ${loc.page ?? 1}`
  const revision = own && own.file === loc.file && own.fv !== loc.fv ? ', another revision' : ''
  return `Viewing ${where}${revision}`
}

function statusText(participant: PresenceParticipant): string {
  if (participant.st === 'away') return 'Away'
  if (participant.st === 'idle') return 'Idle'
  return 'Active'
}

/**
 * True once the session has been off for the debounce, so a short blip never shows. The clock only moves when the
 * debounce timer fires; nothing is set while the effect runs.
 */
function usePausedNotice(notLiveSince: number | null, active: boolean): boolean {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active || notLiveSince === null) return undefined
    const wait = notLiveSince + TIMING.PAUSED_CHIP_DEBOUNCE_MS - Date.now()
    if (wait <= 0) return undefined
    const timer = window.setTimeout(() => setNow(Date.now()), wait)
    return () => window.clearTimeout(timer)
  }, [notLiveSince, active])
  return active && notLiveSince !== null && Math.max(now, notLiveSince) - notLiveSince >= TIMING.PAUSED_CHIP_DEBOUNCE_MS
}

/**
 * Who else is in the project right now (spec live-presence). Renders nothing outside a PresenceProvider or where
 * presence is off; never shows a stale roster as live.
 */
export function PresenceAvatarStack({ className }: { className?: string }) {
  return (
    <PresenceBoundary>
      <AvatarStack className={className} />
    </PresenceBoundary>
  )
}

function AvatarStack({ className }: { className?: string }) {
  const { store, snapshot } = usePresenceSnapshot()
  const status = snapshot?.session.status ?? 'off'
  const stopReason = snapshot?.session.stopReason ?? null
  const reconnecting = status === 'connecting' || status === 'paused'
  const showPaused = usePausedNotice(snapshot?.session.notLiveSince ?? null, reconnecting)

  if (!store || !snapshot || status === 'off') return null
  if (status === 'stopped' && stopReason !== 'protocol_unsupported') return null

  const participants = status === 'live' ? store.participants(snapshot) : []
  const faces = participants.slice(0, MAX_FACES)
  const extra = participants.length - faces.length
  const { hideCursors, sharePointer } = snapshot.preferences

  return (
    <div
      aria-label="People in this project"
      className={cn('flex items-center gap-1.5', className)}
      data-presence-status={status}
      role="group"
    >
      {stopReason === 'protocol_unsupported' ? (
        <span className="text-xs text-[var(--k-text-secondary)]" role="status">Reload to see who is here</span>
      ) : showPaused ? (
        <span className="text-xs text-[var(--k-text-secondary)]" role="status">Live presence paused</span>
      ) : null}
      {faces.length > 0 ? (
        <ul className="flex items-center -space-x-1.5" aria-label={`${participants.length} other ${participants.length === 1 ? 'person' : 'people'} here`}>
          {faces.map((participant) => {
            const where = locationText(participant.loc, snapshot.location, (fileId) => store.fileName(fileId))
            const description = `${participant.label} · ${statusText(participant)} · ${where}`
            return (
              <li key={participant.uid}>
                <span
                  aria-label={description}
                  className={cn(
                    'flex h-7 w-7 items-center justify-center rounded-full border-2 border-[var(--k-bg-surface)] text-[11px] font-semibold text-white',
                    participant.st !== 'active' && 'opacity-60',
                  )}
                  data-presence-uid={participant.uid}
                  role="img"
                  style={{ backgroundColor: participant.color }}
                  title={description}
                >
                  {participant.initials}
                </span>
              </li>
            )
          })}
          {extra > 0 ? (
            <li>
              <span
                aria-label={`${extra} more`}
                className="flex h-7 min-w-7 items-center justify-center rounded-full border-2 border-[var(--k-bg-surface)] bg-[var(--k-fill-subtle)] px-1 text-[11px] font-semibold"
                role="img"
              >
                +{extra}
              </span>
            </li>
          ) : null}
        </ul>
      ) : null}
      {status === 'live' ? (
        <DropdownMenu>
          <DropdownMenuTrigger
            aria-label="Live cursor settings"
            className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--k-text-secondary)] hover:bg-[var(--k-fill-subtle)]"
            title="Live cursor settings"
          >
            <Settings2 aria-hidden="true" className="h-4 w-4" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="k-menu">
            <DropdownMenuCheckboxItem checked={!hideCursors} onCheckedChange={(checked) => store.setHideCursors(!checked)}>
              <DropdownMenuCheckboxItemIndicator>✓</DropdownMenuCheckboxItemIndicator>
              Show others&apos; cursors
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={sharePointer} onCheckedChange={(checked) => store.setSharePointer(checked)}>
              <DropdownMenuCheckboxItemIndicator>✓</DropdownMenuCheckboxItemIndicator>
              Share my pointer
            </DropdownMenuCheckboxItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </div>
  )
}
