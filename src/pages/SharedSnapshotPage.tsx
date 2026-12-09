import { lazy, Suspense, useEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { SharedLinkEntry, SharedNodeWorkspace, type AcceptedProjectShare, type SharedModelRendererProps } from '@/features/anonymous-sharing'
import { useOrganization } from '@/features/org-context'
import { serializeOccurrencePath } from '@/features/_shared'
import { serializeWorkspaceLocation } from '@/features/workspace-navigation'
import type { OrgRoleKey } from '@/types'

const Model = lazy(() => import('@/components/workspace/SharedModelViewer').then((module) => ({ default: module.SharedModelViewer })))
const renderModel = (props: SharedModelRendererProps) => <Suspense fallback={<p role="status" className="p-6">Loading 3D viewer…</p>}><Model key={props.file.file_version_id} {...props} /></Suspense>

export function SharedSnapshotPage() {
  const organization = useOrganization()
  const navigate = useNavigate()
  const active = useRef(true)
  useEffect(() => { active.current = true; return () => { active.current = false } }, [])
  const openProject = async (share: AcceptedProjectShare) => {
    const memberships = await organization.rereadAccount()
    if (!active.current) return
    const joined = memberships?.find((item) => item.id === share.org_id)
    if (!joined) throw new Error('Could not load your project access. Try again.')
    await organization.joinOrganization({ id: joined.id, name: joined.name, slug: joined.slug, roleKey: share.role_key as OrgRoleKey })
    if (!active.current) return
    const occurrence = serializeOccurrencePath(share.role_key === 'org.guest' ? [] : share.occurrence_path)
    const params = serializeWorkspaceLocation(share.structure_mode === 'historical' && share.release_node_id
      ? { kind: 'node', partId: share.part_id, nodeId: share.release_node_id, occurrenceOrigin: occurrence }
      : { kind: 'parts', selectedPartId: share.part_id, selectedOccurrence: occurrence })
    await navigate(`/project/${encodeURIComponent(share.project_id)}?${params.toString()}`, { replace: true })
  }
  return <SharedLinkEntry onAccepted={openProject} legacy={<SharedNodeWorkspace renderModel={renderModel} />} />
}
