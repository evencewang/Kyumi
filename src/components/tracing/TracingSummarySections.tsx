import type { ReactNode } from 'react'
import { ArrowRight } from 'lucide-react'
import { cn } from '@/lib/utils'
import { severityTone, type AiSynthesisResult } from '@/lib/report-parsing'

export function SectionCard({
  title,
  sub,
  action,
  children,
  id,
}: {
  title: string
  sub?: string
  action?: ReactNode
  children: ReactNode
  id?: string
}) {
  return (
    <section id={id} aria-label={title} className="rounded-2xl border border-border bg-background p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold tracking-tight text-foreground">{title}</h2>
          {sub && <p className="mt-0.5 text-sm text-muted-foreground">{sub}</p>}
        </div>
        {action}
      </div>
      <div className="mt-4">{children}</div>
    </section>
  )
}

export function KeyEventsSection({ ai }: { ai: AiSynthesisResult }) {
  if (ai.key_events.length === 0) return null
  return (
    <SectionCard title="Key Events" sub={`${ai.key_events.length} highlights from the project record`}>
      <div className="space-y-3">
        {ai.key_events.map((event, index) => (
          <div key={index} className="rounded-xl border border-border bg-muted px-4 py-3">
            <p className="text-sm font-semibold leading-relaxed text-foreground">{event.summary}</p>
            <p className="mt-1 text-sm leading-relaxed text-muted-foreground">{event.significance}</p>
          </div>
        ))}
      </div>
    </SectionCard>
  )
}

export function OpenRisksSection({ ai }: { ai: AiSynthesisResult }) {
  if (ai.open_risks.length === 0) return null
  const counts = ai.open_risks.reduce<Record<string, number>>((acc, risk) => {
    acc[risk.severity] = (acc[risk.severity] ?? 0) + 1
    return acc
  }, {})

  return (
    <SectionCard
      title="Open Risks"
      sub="Sorted by severity"
      action={(
        <div className="flex items-center gap-1.5 text-[11px] font-semibold">
          {(['high', 'medium', 'low'] as const).map((severity) => (
            <span key={severity} className={cn('rounded-full border px-2 py-0.5', severityTone[severity])}>
              {counts[severity] ?? 0} {severity === 'medium' ? 'Med' : severity[0].toUpperCase() + severity.slice(1)}
            </span>
          ))}
        </div>
      )}
    >
      <div className="space-y-2.5">
        {ai.open_risks.map((risk, index) => (
          <div
            key={index}
            className={cn('flex items-start justify-between gap-3 rounded-xl border px-4 py-3', severityTone[risk.severity] ?? severityTone.low)}
          >
            <p className="text-sm leading-relaxed">{risk.description}</p>
            <span className="shrink-0 rounded-full border border-current px-2 py-0.5 text-[10px] font-bold uppercase">{risk.severity}</span>
          </div>
        ))}
      </div>
    </SectionCard>
  )
}

// One card merges the high-level overview (executive_summary) and the decision
// narrative (decision_summary) so they no longer read as two competing summary
// fields. It sits directly above the Engineering Decisions log, so the decision
// paragraph leads into that log and the "View all decisions" CTA jumps down to it.
export function ExecutiveSummarySection({ ai, onViewAllDecisions }: { ai: AiSynthesisResult; onViewAllDecisions?: () => void }) {
  return (
    <SectionCard
      title="Executive Summary"
      action={onViewAllDecisions && (
        <button
          type="button"
          onClick={onViewAllDecisions}
          className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:text-primary"
        >
          View all decisions <ArrowRight className="h-3.5 w-3.5" />
        </button>
      )}
    >
      <div className="space-y-3 text-sm leading-relaxed text-foreground">
        <p>{ai.executive_summary}</p>
        <p>{ai.decision_summary}</p>
      </div>
    </SectionCard>
  )
}

export function FollowUpsSection({ ai }: { ai: AiSynthesisResult }) {
  if (ai.follow_up_actions.length === 0) return null
  return (
    <SectionCard title="Next Steps" sub={`${ai.follow_up_actions.length} open item${ai.follow_up_actions.length === 1 ? '' : 's'}`}>
      <div className="space-y-2.5">
        {ai.follow_up_actions.map((action, index) => (
          <div key={index} className="flex items-start justify-between gap-3 rounded-xl border border-border bg-muted px-4 py-3">
            <div>
              <p className="text-sm leading-relaxed text-foreground">{action.action}</p>
              {action.owner_hint && <p className="mt-1 text-xs text-muted-foreground">Owner: {action.owner_hint}</p>}
            </div>
            <span className="shrink-0 rounded-full border border-border bg-background px-2 py-0.5 text-[10px] font-semibold uppercase text-muted-foreground">Open</span>
          </div>
        ))}
      </div>
    </SectionCard>
  )
}
