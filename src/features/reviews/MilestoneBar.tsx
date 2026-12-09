import { Check } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

export interface Milestone {
  code: string
  label: string
  status: 'completed' | 'active' | 'upcoming'
}

interface MilestoneBarProps {
  milestones: Milestone[]
  onMilestoneClick?: (code: string) => void
  variant?: 'full' | 'compact'
  expandedCode?: string | null
  milestoneNames?: Record<string, string>
}

const MILESTONE_NAMES: Record<string, string> = {
  EVT: 'Engineering Validation',
  DVT: 'Design Validation',
  PVT: 'Production Validation',
  MP: 'Mass Production',
  FVT: 'Final Validation',
}

export function MilestoneBar({
  milestones,
  onMilestoneClick,
  variant = 'full',
  expandedCode,
  milestoneNames = MILESTONE_NAMES,
}: MilestoneBarProps) {
  const compact = variant === 'compact'
  const n = milestones.length
  const activeIdx = milestones.findIndex((milestone) => milestone.status === 'active')
  const lastCompletedIdx = milestones.reduce(
    (acc, p, i) => (p.status === 'completed' ? i : acc),
    -1,
  )

  const allCompleted = milestones.every((milestone) => milestone.status === 'completed')
  let progressPct: number
  if (allCompleted) {
    progressPct = 100
  } else if (activeIdx >= 0 && n > 1) {
    progressPct = (activeIdx / (n - 1)) * 100
  } else if (lastCompletedIdx >= 0 && n > 1) {
    progressPct = (lastCompletedIdx / (n - 1)) * 100
  } else {
    progressPct = 0
  }

  // Vertical center of the dot - positions the track rail at the dot midpoint.
  const dotVCenter = compact ? '0.875rem' : '1.75rem'
  // Horizontal inset: center of first/last grid column, not dot radius.
  // Each column is 1/n wide; center of the first column = 1/(2n) from the edge.
  const trackInset = `calc(100% / ${2 * n})`
  const trackSpan = `calc(100% * ${(n - 1) / n})`

  return (
    <div
      className={cn(
        'flex w-full justify-center',
        compact ? 'px-2 py-0' : 'mb-8 px-4 py-6',
      )}
    >
      <div
        className="relative grid w-full"
        style={{
          gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))`,
          maxWidth: compact ? '720px' : '48rem',
        }}
      >
        {/* Track background */}
        <div
          className="pointer-events-none absolute h-[3px] rounded-full bg-border"
          style={{
            top: `calc(${dotVCenter} - 1.5px)`,
            left: trackInset,
            right: trackInset,
          }}
          aria-hidden
        />
        {/* Track fill */}
        <div
          className="pointer-events-none absolute h-[3px] rounded-full bg-gradient-to-r from-[#0D9488] via-[#14B8A6] to-[#14B8A6]/70 transition-[width] duration-700 ease-[cubic-bezier(0.65,0.05,0.36,1)]"
          style={{
            top: `calc(${dotVCenter} - 1.5px)`,
            left: trackInset,
            width: `calc(${trackSpan} * ${progressPct / 100})`,
            maxWidth: trackSpan,
          }}
          aria-hidden
        />

        {milestones.map((milestone) => {
          const isCompleted = milestone.status === 'completed'
          const isActive = milestone.status === 'active'
          const fullName = milestoneNames[milestone.code] ?? milestone.label
          const isExpanded = expandedCode === milestone.code

          return (
            <Tooltip key={milestone.code}>
              <TooltipTrigger
                type="button"
                aria-label={`${milestone.code}: ${fullName}`}
                onClick={() => onMilestoneClick?.(milestone.code)}
                disabled={!onMilestoneClick}
                className={cn(
                  'group relative flex flex-col items-center bg-transparent text-center focus:outline-none',
                  onMilestoneClick && 'cursor-pointer',
                )}
              >
              <span
                className={cn(
                  'relative z-[1] flex items-center justify-center rounded-full border-2 font-semibold tracking-wide transition-all duration-300',
                  compact
                    ? 'h-7 w-7 text-[9px]'
                    : 'h-14 w-14 text-[13.5px]',
                  'group-focus-visible:ring-2 group-focus-visible:ring-kyumi-teal group-focus-visible:ring-offset-2 group-focus-visible:ring-offset-background',
                  isCompleted &&
                    'border-kyumi-teal bg-kyumi-teal text-white shadow-[0_4px_12px_-4px_rgba(13,148,136,0.4)]',
                  isActive &&
                    !compact &&
                    'scale-[1.08] border-kyumi-teal bg-background text-kyumi-teal shadow-[0_0_0_6px_rgba(13,148,136,0.08),0_8px_22px_-10px_rgba(13,148,136,0.18)]',
                  isActive &&
                    compact &&
                    'scale-[1.04] border-kyumi-teal bg-background text-kyumi-teal shadow-[0_0_0_3px_rgba(13,148,136,0.10)]',
                  !isCompleted &&
                    !isActive &&
                    'border-border bg-background text-muted-foreground',
                  onMilestoneClick &&
                    !isActive &&
                    'group-hover:-translate-y-px group-hover:border-border group-hover:text-muted-foreground',
                  onMilestoneClick &&
                    isCompleted &&
                    'group-hover:-translate-y-px group-hover:scale-[1.02]',
                  isExpanded &&
                    'ring-2 ring-kyumi-teal/40 ring-offset-2 ring-offset-background',
                )}
              >
                {/* Animated check that swaps in for the code on completion */}
                <span
                  className={cn(
                    'absolute inset-0 flex items-center justify-center transition-all duration-300 ease-[cubic-bezier(0.34,1.56,0.64,1)]',
                    isCompleted
                      ? 'scale-100 opacity-100'
                      : 'scale-50 opacity-0',
                  )}
                  aria-hidden
                >
                  <Check
                    className={compact ? 'h-3 w-3' : 'h-5 w-5'}
                    strokeWidth={3}
                  />
                </span>
                <span
                  className={cn(
                    'transition-all duration-200',
                    isCompleted ? 'scale-50 opacity-0' : 'scale-100 opacity-100',
                  )}
                >
                  {milestone.code}
                </span>

                {/* Pulse ring for active state */}
                {isActive && (
                  <span
                    className="kyumi-milestone-pulse pointer-events-none absolute -inset-0.5 rounded-full border-2 border-kyumi-teal"
                    aria-hidden
                  />
                )}
              </span>

              {!compact && (
                <span className="mt-4 flex flex-col items-center gap-[3px] text-center">
                  <span
                    className={cn(
                      'text-[12.5px] font-semibold tracking-[0.06em] uppercase transition-colors duration-300',
                      isActive || isCompleted
                        ? 'text-kyumi-teal'
                        : 'text-muted-foreground',
                    )}
                  >
                    {milestone.code}
                  </span>
                  <span
                    className={cn(
                      'max-w-[110px] text-[11.5px] leading-snug transition-colors duration-300',
                      isActive ? 'text-foreground' : 'text-muted-foreground',
                    )}
                  >
                    {fullName}
                  </span>
                  <span
                    className={cn(
                      'mt-1 rounded-full px-2 py-0.5 text-[10.5px] font-semibold tracking-[0.06em] uppercase transition-all duration-300',
                      isActive && 'bg-kyumi-teal/10 text-kyumi-teal opacity-100',
                      isCompleted && 'bg-muted text-muted-foreground opacity-100',
                      !isActive && !isCompleted && 'opacity-0',
                    )}
                    aria-hidden={!isActive && !isCompleted}
                  >
                    {isActive
                      ? 'In progress'
                      : isCompleted
                        ? 'Completed'
                        : '\u00a0'}
                  </span>
                </span>
              )}
              </TooltipTrigger>
              <TooltipContent side="bottom">{fullName}</TooltipContent>
            </Tooltip>
          )
        })}
      </div>
    </div>
  )
}
