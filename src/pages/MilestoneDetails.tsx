import { useMemo, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { Check, Loader2, MousePointerClick } from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { BreadcrumbNav } from '@/components/layout/BreadcrumbNav'
import { MilestoneBar, type Milestone } from '@/features/reviews'
import { FaiReportList } from '@/components/fai/FaiReportList'
import { NewFaiReportModal } from '@/components/fai/NewFaiReportModal'
import { useProject } from '@/hooks/use-projects'
import {
  useMilestones,
  useSubMilestones,
  useToggleMilestoneCheck,
  type MilestoneRow,
  type SubMilestoneRow,
} from '@/features/reviews'
import {
  FAI_WRITE_PERMISSION_REASON,
  MILESTONE_CHECK_PERMISSION_REASON,
  PermissionButton,
  projectPermissionErrorMessage,
  useProjectPermissionContext,
} from '@/features/_shared'

const FAI_MILESTONE_CODES = new Set(['DVT', 'PVT', 'FVT'])

export function MilestoneDetails() {
  const { projectId, milestone: milestoneParam } = useParams<{ projectId: string; milestone: string }>()
  const navigate = useNavigate()

  const { data: project } = useProject(projectId)
  const { data: milestones = [], isLoading: milestonesLoading } = useMilestones(projectId)
  const projectPermissions = useProjectPermissionContext()
  const canManageReviews = projectPermissions.can('reviews.manage')
  const milestoneCheckDisabledReason = canManageReviews ? undefined : MILESTONE_CHECK_PERMISSION_REASON
  const canWriteFai = projectPermissions.can('threads.write')
  const faiWriteDisabledReason = canWriteFai ? undefined : FAI_WRITE_PERMISSION_REASON

  // milestoneParam can be either a milestone code (for example, DVT) or UUID.
  const currentMilestone: MilestoneRow | undefined = useMemo(() => {
    if (!milestoneParam) return milestones[0]
    return milestones.find((item) => (
      item.id === milestoneParam || item.code === milestoneParam
    )) ?? milestones[0]
  }, [milestones, milestoneParam])

  const { data: subMilestones = [], isLoading: subMilestonesLoading } = useSubMilestones(currentMilestone?.id)
  const toggleCheck = useToggleMilestoneCheck()

  const [activeSubMilestoneId, setActiveSubMilestoneId] = useState<string | null>(null)
  const [showNewFaiModal, setShowNewFaiModal] = useState(false)

  const milestoneBarItems: Milestone[] = milestones.map((item) => ({
    code: item.code,
    label: item.label,
    status:
      item.status === 'completed'
        ? 'completed'
        : item.status === 'active'
          ? 'active'
          : 'upcoming',
  }))

  // Default the active sub-milestone to the first in_progress (or first overall).
  const activeSubMilestone: SubMilestoneRow | undefined = useMemo(() => {
    if (!subMilestones.length) return undefined
    if (activeSubMilestoneId) {
      return subMilestones.find((item) => item.id === activeSubMilestoneId) ?? subMilestones[0]
    }
    return (
      subMilestones.find((item) => item.status === 'in_progress') ?? subMilestones[0]
    )
  }, [subMilestones, activeSubMilestoneId])

  const checkedCount =
    activeSubMilestone?.checks.filter((check) => check.completed).length ?? 0
  const totalCount = activeSubMilestone?.checks.length ?? 0

  const showFaiList = currentMilestone ? FAI_MILESTONE_CODES.has(currentMilestone.code) : false

  const handleMilestoneClick = (code: string) => {
    if (!projectId) return
    navigate(`/project/${projectId}/milestone/${code}`)
    setActiveSubMilestoneId(null)
  }

  return (
    <>
      <BreadcrumbNav
        items={[
          { label: 'kyumi', href: '/' },
          { label: 'Projects', href: '/projects' },
          {
            label: project?.name ?? 'Project',
            href: projectId ? `/project/${projectId}` : '/projects',
          },
          { label: currentMilestone ? `${currentMilestone.label} Milestone` : 'Milestone' },
        ]}
      />

      <div className="flex-1 overflow-auto p-6">
        {milestonesLoading ? (
          <div className="flex items-center justify-center py-12 text-sm text-muted-foreground">
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            Loading milestones…
          </div>
        ) : milestones.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border bg-muted p-10 text-center">
            <p className="text-sm text-muted-foreground">No milestones configured for this project.</p>
          </div>
        ) : (
          <>
            <MilestoneBar
              milestones={milestoneBarItems}
              onMilestoneClick={handleMilestoneClick}
            />

            {/* Sub-milestones stepper */}
            {subMilestonesLoading ? (
              <div className="flex items-center justify-center py-6 text-xs text-muted-foreground">
                <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />
                Loading sub-milestones…
              </div>
            ) : subMilestones.length > 0 ? (
              <div className="mb-8 flex items-center justify-center gap-0 py-4">
                {subMilestones.map((subMilestone, index) => {
                  const isCompleted = subMilestone.status === 'completed'
                  const isActive = subMilestone.status === 'in_progress'
                  const isFilled = isCompleted || isActive
                  const isSelected = subMilestone.id === activeSubMilestone?.id

                  const previous = index > 0 ? subMilestones[index - 1] : null
                  const prevFilled =
                    previous?.status === 'completed' || previous?.status === 'in_progress'
                  const lineFilled = prevFilled && isFilled

                  return (
                    <button
                      key={subMilestone.id}
                      type="button"
                      onClick={() => setActiveSubMilestoneId(subMilestone.id)}
                      className="flex flex-col items-center"
                    >
                      <div className="flex items-center">
                        {index > 0 && (
                          <div
                            className={cn(
                              'h-0.5 w-16',
                              lineFilled ? 'bg-kyumi-teal' : 'bg-border',
                            )}
                          />
                        )}
                        <div
                          className={cn(
                            'flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold transition-all',
                            isCompleted && 'bg-kyumi-teal text-white',
                            isActive &&
                              'bg-kyumi-teal text-white ring-2 ring-kyumi-teal/30 ring-offset-2 ring-offset-background',
                            !isFilled &&
                              'border-2 border-border bg-background text-muted-foreground',
                            isSelected &&
                              !isActive &&
                              'ring-2 ring-kyumi-teal/40 ring-offset-2 ring-offset-background',
                          )}
                        >
                          {isCompleted ? <Check className="h-4 w-4" /> : subMilestone.code}
                        </div>
                      </div>
                      <span
                        className={cn(
                          'mt-2 text-xs',
                          isFilled
                            ? 'font-medium text-foreground'
                            : 'text-muted-foreground',
                          isSelected && 'underline decoration-[#0D9488]/50 underline-offset-4',
                        )}
                      >
                        {subMilestone.code} {subMilestone.label}
                        {isCompleted && ' \u2713'}
                      </span>
                    </button>
                  )
                })}
              </div>
            ) : null}

            {/* Sub-milestone detail card */}
            {activeSubMilestone ? (
              <div className="mx-auto max-w-3xl rounded-xl border border-border bg-background p-6">
                <div className="mb-4 flex items-start justify-between">
                  <h2 className="text-lg font-semibold text-foreground">
                    {activeSubMilestone.code}: {activeSubMilestone.label}
                  </h2>
                  <span
                    className={cn(
                      'rounded-full px-3 py-1 text-xs font-medium',
                      activeSubMilestone.status === 'completed' &&
                        'bg-kyumi-resolved-bg text-kyumi-resolved',
                      activeSubMilestone.status === 'in_progress' &&
                        'bg-kyumi-warning-bg text-kyumi-warning-text',
                      activeSubMilestone.status === 'upcoming' &&
                        'bg-muted text-muted-foreground',
                    )}
                  >
                    {activeSubMilestone.status === 'completed'
                      ? 'Completed'
                      : activeSubMilestone.status === 'in_progress'
                        ? 'In Progress'
                        : 'Upcoming'}
                  </span>
                </div>

                <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-kyumi-teal">
                  Milestone checks
                </h3>

                {activeSubMilestone.checks.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No checks defined for this milestone.</p>
                ) : (
                  <div className="space-y-3">
                    {activeSubMilestone.checks.map((check) => (
                      <label
                        key={check.id}
                        className="flex cursor-pointer items-start gap-3"
                      >
                        <PermissionButton
                            type="button"
                            permission="reviews.manage"
                            aria-label={`${check.completed ? 'Mark incomplete' : 'Mark complete'}: ${check.label}`}
                            onClick={() => {
                              if (!canManageReviews) {
                                toast.error(milestoneCheckDisabledReason ?? MILESTONE_CHECK_PERMISSION_REASON)
                                return
                              }
                              toggleCheck.mutate({
                                id: check.id,
                                completed: !check.completed,
                                milestoneId: activeSubMilestone.milestone_id,
                              }, {
                                onError: (error) => toast.error(projectPermissionErrorMessage(error, 'reviews.manage', 'Could not update this milestone check.', MILESTONE_CHECK_PERMISSION_REASON)),
                              })
                            }}
                            disabled={toggleCheck.isPending || !canManageReviews}
                            disabledReason={!canManageReviews ? milestoneCheckDisabledReason : undefined}
                            deniedReason={milestoneCheckDisabledReason}
                            className={cn(
                              'mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded border transition-colors',
                              check.completed
                                ? 'border-kyumi-teal bg-kyumi-teal text-white'
                                : 'border-border bg-background hover:border-kyumi-teal/40',
                            )}
                          >
                            {check.completed && <Check className="h-3.5 w-3.5" />}
                        </PermissionButton>
                        <span
                          className={cn(
                            'text-sm',
                            check.completed ? 'text-foreground' : 'text-muted-foreground',
                          )}
                        >
                          {check.label}
                        </span>
                      </label>
                    ))}
                  </div>
                )}

                <div className="mt-6 flex flex-wrap items-center gap-6 border-t border-border pt-4 text-sm">
                  <div>
                    <span className="text-muted-foreground">Progress </span>
                    <span className="font-medium text-kyumi-teal">
                      {checkedCount}/{totalCount}
                    </span>
                  </div>
                  {activeSubMilestone.started && (
                    <div className="text-muted-foreground">
                      Started{' '}
                      <span className="text-foreground">
                        {new Date(activeSubMilestone.started).toLocaleDateString()}
                      </span>
                    </div>
                  )}
                  {activeSubMilestone.target && (
                    <div className="text-muted-foreground">
                      Target{' '}
                      <span className="text-foreground">
                        {new Date(activeSubMilestone.target).toLocaleDateString()}
                      </span>
                    </div>
                  )}
                  {activeSubMilestone.owner && (
                    <div className="flex items-center gap-2">
                      <span className="text-muted-foreground">Owner</span>
                      <span className="text-foreground">{activeSubMilestone.owner}</span>
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div className="mx-auto mt-6 flex max-w-3xl flex-col items-center justify-center rounded-xl border border-dashed border-border bg-muted/50 py-12">
                <MousePointerClick className="mb-3 h-8 w-8 text-muted-foreground" />
                <p className="text-sm text-muted-foreground">
                  No sub-milestones configured. Use the milestone bar above to navigate.
                </p>
              </div>
            )}

            {/* FAI report list (only on inspection-bearing milestones). */}
            {showFaiList && currentMilestone && projectId && (
              <div className="mx-auto mt-6 max-w-6xl">
                <FaiReportList
                  projectId={projectId}
                  milestoneId={currentMilestone.id}
                  onCreateNew={() => {
                    if (!canWriteFai) {
                      toast.error(faiWriteDisabledReason ?? FAI_WRITE_PERMISSION_REASON)
                      return
                    }
                    setShowNewFaiModal(true)
                  }}
                  createPermission="threads.write"
                  canCreate={canWriteFai}
                  createDisabledReason={faiWriteDisabledReason}
                  onSelectReport={(rid) => navigate(`/project/${projectId}/fai/${rid}`)}
                />
              </div>
            )}
          </>
        )}
      </div>

      {showNewFaiModal && currentMilestone && projectId && (
        <NewFaiReportModal
          projectId={projectId}
          milestoneId={currentMilestone.id}
          createPermission="threads.write"
          canCreate={canWriteFai}
          createDisabledReason={faiWriteDisabledReason}
          onClose={() => setShowNewFaiModal(false)}
          onCreated={(rid) => {
            setShowNewFaiModal(false)
            navigate(`/project/${projectId}/fai/${rid}`)
          }}
        />
      )}
    </>
  )
}
