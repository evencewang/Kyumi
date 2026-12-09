import { useMemo, useState } from 'react'
import { CursorTooltip } from '@/components/ui/cursor-tooltip'
import { cn } from '@/lib/utils'
import {
  type TimelineMarker,
  type TimelineMarkerKind,
  type MilestonePlanSnapshot,
  formatDate,
} from '@/lib/report-parsing'

// Milestone color family mirrors the approved mockup tokens (EVT teal, DVT blue,
// PVT violet, MP green, FVT slate). Unknown codes fall back to teal.
const MILESTONE_COLORS: Record<string, string> = {
  EVT: '#0D9488',
  DVT: '#2563EB',
  PVT: '#7C3AED',
  MP: '#16A34A',
  FVT: '#475569',
}

const TIMELINE_MARKER_LABEL: Record<TimelineMarkerKind, string> = {
  file: 'File submission',
  review: 'Review session',
  decision: 'Decision',
}

function milestoneColor(code: string): string {
  return MILESTONE_COLORS[code] ?? '#0D9488'
}

interface MilestoneTimelineProps {
  milestonePlan: MilestonePlanSnapshot
  markers: TimelineMarker[]
  onMarkerClick?: (eventId: string) => void
}

interface ScaledMilestone {
  id: string
  code: string
  label: string
  status: string
  owner: string | null
  plannedStart: string | null
  plannedEnd: string | null
  leftPct: number
  widthPct: number
  isCurrent: boolean
}

function buildScale(milestones: MilestonePlanSnapshot['milestones']) {
  const dated = milestones.filter((milestone) => (
    milestone.plannedStart && milestone.plannedEnd
  ))
  if (dated.length === 0) return null

  const starts = dated.map((milestone) => new Date(milestone.plannedStart!).getTime())
  const ends = dated.map((milestone) => new Date(milestone.plannedEnd!).getTime())
  const min = Math.min(...starts)
  const max = Math.max(...ends)
  if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) return null

  const pad = (max - min) * 0.015
  const lo = min - pad
  const hi = max + pad
  const pctOf = (ms: number) => ((ms - lo) / (hi - lo)) * 100

  const months: { label: string; pct: number }[] = []
  const cursor = new Date(lo)
  cursor.setDate(1)
  while (cursor.getTime() <= hi) {
    months.push({
      label: cursor.toLocaleDateString('en-US', { month: 'short' }),
      pct: pctOf(cursor.getTime()),
    })
    cursor.setMonth(cursor.getMonth() + 1)
  }

  return { pctOf, months }
}

export function MilestoneTimeline({
  milestonePlan,
  markers,
  onMarkerClick,
}: MilestoneTimelineProps) {
  // Captured once per mount so render stays pure; a today line doesn't need to tick.
  const [nowMs] = useState(() => Date.now())

  const scale = useMemo(
    () => buildScale(milestonePlan.milestones),
    [milestonePlan.milestones],
  )

  const scaledMilestones = useMemo<ScaledMilestone[]>(() => {
    const milestones = milestonePlan.milestones
    return milestones.map((milestone, index) => {
      const base = {
        id: milestone.id,
        code: milestone.code,
        label: milestone.label,
        status: milestone.status,
        owner: milestone.owner,
        plannedStart: milestone.plannedStart,
        plannedEnd: milestone.plannedEnd,
        isCurrent: milestone.status === 'active',
      }
      if (scale && milestone.plannedStart && milestone.plannedEnd) {
        const left = scale.pctOf(new Date(milestone.plannedStart).getTime())
        const right = scale.pctOf(new Date(milestone.plannedEnd).getTime())
        return { ...base, leftPct: left, widthPct: Math.max(right - left, 2) }
      }
      // Dateless fallback: even segments across the track.
      const width = 100 / Math.max(milestones.length, 1)
      return { ...base, leftPct: index * width, widthPct: width }
    })
  }, [milestonePlan.milestones, scale])

  const scaledMarkers = useMemo(() => {
    if (!scale) return []
    return markers
      .map((marker) => {
        const ms = new Date(marker.date).getTime()
        if (!Number.isFinite(ms)) return null
        const pct = scale.pctOf(ms)
        if (pct < 0 || pct > 100) return null
        return { ...marker, pct }
      })
      .filter((entry): entry is TimelineMarker & { pct: number } => !!entry)
  }, [markers, scale])

  const todayPct = useMemo(() => {
    if (!scale) return null
    const pct = scale.pctOf(nowMs)
    return pct >= 0 && pct <= 100 ? pct : null
  }, [scale, nowMs])

  const current = milestonePlan.current

  return (
    <section aria-label="Project timeline" className="rounded-2xl border border-border bg-background p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold tracking-tight text-foreground">Project Timeline</h2>
          <p className="mt-0.5 text-sm text-muted-foreground">
            {milestonePlan.milestones.map((milestone) => milestone.code).join(' → ') || 'Milestone plan'} · milestone plan
            {scale ? ' with planned dates' : ''}
          </p>
        </div>
        {current && (
          <span className="inline-flex items-center gap-2 rounded-full border border-border bg-muted px-3 py-1 text-xs font-semibold text-foreground">
            <span className="h-2 w-2 rounded-sm" style={{ background: milestoneColor(current.code) }} />
            Current: {current.code}
          </span>
        )}
      </div>

      <div className="relative mt-5 overflow-x-auto">
        <div className="relative min-w-[560px] px-1" data-testid="milestone-timeline-plot">
          {scale && (
            <div className="relative h-5 border-b border-border">
              {scale.months.map((month, index) => (
                <span
                  key={`${month.label}-${index}`}
                  className="absolute top-0 text-[10px] font-medium uppercase tracking-wide text-muted-foreground"
                  style={{ left: `${month.pct}%` }}
                >
                  {month.label}
                </span>
              ))}
            </div>
          )}

          <div className="relative mt-2 space-y-1.5 py-1" data-testid="milestone-timeline-rows">
            {scale && (
              <div aria-hidden className="pointer-events-none absolute inset-0">
                {scale.months.map((month, index) => (
                  <span
                    key={index}
                    className="absolute bottom-0 top-0 w-px bg-muted"
                    style={{ left: `${month.pct}%` }}
                  />
                ))}
              </div>
            )}

            {scaledMilestones.map((milestone) => (
              <div key={milestone.id} className="relative h-9">
                <CursorTooltip
                  content={(
                    <span className="flex w-56 flex-col items-stretch">
                      <span className="flex items-center gap-1.5 font-semibold">
                        <span className="h-2 w-2 rounded-sm" style={{ background: milestoneColor(milestone.code) }} />
                        {milestone.label}
                      </span>
                      {milestone.plannedStart && milestone.plannedEnd && (
                        <span className="mt-1 opacity-80">{formatDate(milestone.plannedStart)} – {formatDate(milestone.plannedEnd)}</span>
                      )}
                      {milestone.owner && <span className="mt-0.5 opacity-80">Owner · {milestone.owner}</span>}
                      <span className="mt-0.5 capitalize opacity-80">Status · {milestone.status}</span>
                    </span>
                  )}
                >
                  <button
                    type="button"
                    data-testid={`milestone-timeline-item-${milestone.code}`}
                    aria-label={`${milestone.label} (${milestone.status})`}
                    className={cn(
                      'absolute top-0 flex h-9 items-center gap-2 overflow-hidden rounded-lg border px-3 text-left',
                      milestone.isCurrent && 'ring-2 ring-offset-1',
                    )}
                    style={{
                      left: `${milestone.leftPct}%`,
                      width: `${milestone.widthPct}%`,
                      background: `color-mix(in oklab, ${milestoneColor(milestone.code)} 14%, var(--k-bg-surface))`,
                      borderColor: `color-mix(in oklab, ${milestoneColor(milestone.code)} 36%, var(--k-border-default))`,
                      ...(milestone.isCurrent ? { ['--tw-ring-color' as string]: milestoneColor(milestone.code) } : {}),
                    }}
                  >
                    <span className="truncate text-xs font-semibold" style={{ color: `color-mix(in oklab, ${milestoneColor(milestone.code)} 70%, var(--k-text-primary))` }}>
                      {milestone.code}
                    </span>
                    {milestone.owner && <span className="truncate text-[11px] text-muted-foreground">{milestone.owner}</span>}
                  </button>
                </CursorTooltip>
              </div>
            ))}

            {todayPct !== null && (
              <div aria-hidden className="pointer-events-none absolute bottom-0 top-0 z-10" style={{ left: `${todayPct}%` }}>
                <span className="absolute -top-0.5 -translate-x-1/2 rounded bg-red-600 px-1.5 py-0.5 text-[9px] font-bold uppercase text-white">Today</span>
                <span className="absolute bottom-0 top-3 w-px border-l border-dashed border-red-500" />
              </div>
            )}
          </div>

          {scaledMarkers.length > 0 && (
            <div className="relative mt-2 h-6 border-t border-border" data-testid="timeline-markers">
              {scaledMarkers.map((marker) => (
                <button
                  key={marker.eventId}
                  type="button"
                  title={`${TIMELINE_MARKER_LABEL[marker.kind]} · ${marker.label} · ${formatDate(marker.date)}`}
                  aria-label={`${TIMELINE_MARKER_LABEL[marker.kind]}: ${marker.label}`}
                  onClick={() => onMarkerClick?.(marker.eventId)}
                  className="absolute top-1.5 -translate-x-1/2"
                  style={{ left: `${marker.pct}%` }}
                >
                  <span className="block h-2.5 w-2.5 rotate-45 rounded-[2px] bg-[#3A332C] transition-transform hover:scale-125" />
                </button>
              ))}
            </div>
          )}

        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-border pt-3 text-[11px] text-muted-foreground">
        {milestonePlan.milestones.map((milestone) => (
          <span key={milestone.id} className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-sm" style={{ background: milestoneColor(milestone.code) }} />
            {milestone.code}
          </span>
        ))}
        <span aria-hidden className="h-3 w-px bg-border" />
        {(Object.keys(TIMELINE_MARKER_LABEL) as TimelineMarkerKind[]).map((kind) => (
          <span key={kind} className="inline-flex items-center gap-1.5">
            <span className="h-1.5 w-1.5 rotate-45 bg-[#3A332C]" />
            {TIMELINE_MARKER_LABEL[kind]}
          </span>
        ))}
        {!scale && (
          <span className="ml-auto italic">No milestone plan dates yet - milestones shown evenly spaced.</span>
        )}
      </div>
    </section>
  )
}
