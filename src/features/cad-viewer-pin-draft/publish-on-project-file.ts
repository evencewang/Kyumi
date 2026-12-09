/**
 * Publish on a project file (card 5.3; D7 "Place Pin": "for a project file the app creates the issue with its existing
 * route and then `PUT /issues/{id}/pin`; no new route", rung 5, R7 S4). A revision's model publishes the issue and its
 * head together through the app's New issue publication (`POST /parts/{id}/revisions/{n}/pins`); a project file has no
 * such route, so the issue is raised first (`POST /projects/{id}/issues`) and the pin placed on it through the pins
 * service's own pin command (card 5.1: `PUT /issues/{id}/pin` with the Issue's severity and version). The pin view the
 * service answers is what `commitDraft` takes.
 */
import { createProjectIssue, type IssuePinSeverityWire, type IssueProjectionWire } from '@/features/_shared'
import type { PinView, ViewerServices } from '@kyumi-ai/cad-engine'

import type { CadPinDraftGeometry } from './lib/pin-draft-geometry'

export interface CadPinProjectFileInput {
  projectId: string
  geometry: CadPinDraftGeometry
  title: string
  body: string
  issueType: 'question' | 'finding' | 'blocker' | 'note'
  severity: IssuePinSeverityWire
  mentions: readonly string[]
  /** The form's own identity, held across its retries. */
  operationId: string
  /** The pins service's `services.pins` (card 5.1): its `move` places the pin on the new issue. */
  pins: Pick<ViewerServices['pins'], 'move'>
  /** Stand-in for the app's create route (tests). */
  createIssue?: typeof createProjectIssue
  signal?: AbortSignal
}

export async function publishCadPinOnProjectFile(
  input: CadPinProjectFileInput,
): Promise<{ issue: IssueProjectionWire; view: PinView }> {
  const create = input.createIssue ?? createProjectIssue
  const issue = await create({
    projectId: input.projectId,
    operationId: input.operationId,
    signal: input.signal,
    command: {
      file_version_id: input.geometry.fileVersionId,
      title: input.title,
      body: input.body,
      thread_type: input.issueType,
      severity: input.severity,
      mentions: [...input.mentions],
      message_type: 'comment',
      workflow_status: 'open',
      annotation_page_number: 1,
    },
  })
  const { geometry } = input
  // The spot as the lab's Move spot sends it; the pins service writes its cut and camera too (`spotWire`), and the
  // callout a Raise issue came from, which `PUT /issues/{id}/pin` keeps in the pin (5.13; 3.11f).
  const spot = {
    position: geometry.position,
    normal: geometry.normal,
    anchor: geometry.anchor,
    savedCut: geometry.savedCut,
    ...(geometry.cameraState ? { cameraState: geometry.cameraState } : {}),
    ...(geometry.calloutId ? { calloutId: geometry.calloutId } : {}),
  }
  const view = await input.pins.move(issue.id, spot, issue.updated_at)
  return { issue, view }
}
