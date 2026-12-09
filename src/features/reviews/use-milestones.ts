import { useRef } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import type { QueryClient } from '@tanstack/react-query'
import type { MilestoneCode } from '@/types'
import {
  fetchReviewConfiguration,
  reviewCommandIntentKey,
  setMilestoneCheck,
  type ReviewCommandIdentity,
  type ReviewConfigurationWire,
} from './review-runtime-client'

export interface MilestoneRow {
  id: string
  project_id: string
  code: MilestoneCode
  label: string
  status: 'completed' | 'active' | 'upcoming'
  sort_order: number
}

export interface SubMilestoneRow {
  id: string
  milestone_id: string
  code: string
  label: string
  status: 'completed' | 'in_progress' | 'upcoming'
  started: string | null
  target: string | null
  owner: string | null
  checks: MilestoneCheckRow[]
}

export interface MilestoneCheckRow {
  id: string
  sub_milestone_id: string
  label: string
  completed: boolean
}

type MilestoneWire = NonNullable<ReviewConfigurationWire['milestones']>[number]
type SubMilestoneWire = NonNullable<MilestoneWire['sub_milestones']>[number]

interface MilestoneCheckCommandState {
  projectId: string
  expectedEtag: string
  identity: ReviewCommandIdentity
}

const reviewConfigurationKey = (projectId: string) => (
  ['review-configuration', projectId] as const
)

function rememberReviewConfiguration(
  queryClient: QueryClient,
  configuration: ReviewConfigurationWire,
): void {
  queryClient.setQueryData(reviewConfigurationKey(configuration.project_id), configuration)
  for (const milestone of configuration.milestones ?? []) {
    queryClient.setQueryData(
      ['sub-milestones', milestone.id],
      (milestone.sub_milestones ?? []).map(mapSubMilestone),
    )
  }
}

function findReviewConfiguration(
  queryClient: QueryClient,
  predicate: (configuration: ReviewConfigurationWire) => boolean,
): ReviewConfigurationWire | undefined {
  return queryClient
    .getQueriesData<ReviewConfigurationWire>({ queryKey: ['review-configuration'] })
    .map(([, configuration]) => configuration)
    .find((configuration): configuration is ReviewConfigurationWire => (
      Boolean(configuration) && predicate(configuration!)
    ))
}

function mapSubMilestone(row: SubMilestoneWire): SubMilestoneRow {
  return {
    id: row.id,
    milestone_id: row.milestone_id,
    code: row.code,
    label: row.label,
    status: row.status,
    started: row.started ?? null,
    target: row.target ?? null,
    owner: row.owner ?? null,
    checks: (row.checks ?? []).map((check) => ({
      id: check.id,
      sub_milestone_id: check.sub_milestone_id,
      label: check.label,
      completed: check.completed,
    })),
  }
}

/** Fetch milestones for a project. */
export function useMilestones(projectId: string | undefined) {
  const queryClient = useQueryClient()
  return useQuery({
    queryKey: ['milestones', projectId],
    queryFn: async ({ signal }): Promise<MilestoneRow[]> => {
      const configuration = await fetchReviewConfiguration(projectId!, signal)
      rememberReviewConfiguration(queryClient, configuration)
      return (configuration.milestones ?? [])
        .filter((milestone) => milestone.code !== 'TOOL' && milestone.code !== 'DFM')
        .map((milestone) => ({
          id: milestone.id,
          project_id: milestone.project_id,
          code: milestone.code as MilestoneCode,
          label: milestone.label,
          status: milestone.status,
          sort_order: milestone.sort_order,
        }))
    },
    enabled: !!projectId,
  })
}

/** Fetch sub-milestones with checks for a specific milestone. */
export function useSubMilestones(milestoneId: string | undefined) {
  const queryClient = useQueryClient()
  return useQuery({
    queryKey: ['sub-milestones', milestoneId],
    queryFn: async (): Promise<SubMilestoneRow[]> => {
      const cachedConfiguration = findReviewConfiguration(
        queryClient,
        (candidate) => (candidate.milestones ?? []).some((milestone) => milestone.id === milestoneId),
      )
      const milestone = cachedConfiguration?.milestones?.find((candidate) => candidate.id === milestoneId)
      if (!milestone) {
        throw new Error('Review configuration must load before its milestone details.')
      }
      return (milestone.sub_milestones ?? []).map(mapSubMilestone)
    },
    enabled: !!milestoneId,
  })
}

/** Toggle a milestone check's completed status. */
export function useToggleMilestoneCheck() {
  const queryClient = useQueryClient()
  const commandsRef = useRef(new Map<string, MilestoneCheckCommandState>())

  return useMutation({
    mutationFn: async ({ id, completed, milestoneId }: { id: string; completed: boolean; milestoneId: string }) => {
      const cachedConfiguration = findReviewConfiguration(
        queryClient,
        (candidate) => (candidate.milestones ?? []).some((milestone) => (
          (milestone.sub_milestones ?? []).some((subMilestone) => (
            (subMilestone.checks ?? []).some((check) => check.id === id)
          ))
        )),
      )
      if (!cachedConfiguration) {
        throw new Error('Review configuration must load before changing a milestone check.')
      }
      const intentKey = reviewCommandIntentKey('review.milestone_check', { id, completed })
      let command = commandsRef.current.get(intentKey)
      if (!command) {
        const operationId = crypto.randomUUID()
        command = {
          projectId: cachedConfiguration.project_id,
          expectedEtag: cachedConfiguration.etag,
          identity: { operationId, idempotencyKey: operationId },
        }
        commandsRef.current.set(intentKey, command)
      }
      const updatedConfiguration = await setMilestoneCheck({
        projectId: command.projectId,
        milestoneCheckId: id,
        completed,
        expectedEtag: command.expectedEtag,
        identity: command.identity,
      })
      rememberReviewConfiguration(queryClient, updatedConfiguration)
      commandsRef.current.delete(intentKey)
      return { milestoneId }
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ['sub-milestones', data.milestoneId] })
    },
  })
}
