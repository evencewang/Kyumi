/**
 * A tile of the viewer's issue list on show, by its Issue: the app's own tile (`data-viewer-issue-id`), or on a 3D
 * screen the lab's row (`.pin-row`, card 5.11), whose open button takes the focus.
 */
export function viewerIssueTile(list: ParentNode | null | undefined, issueId: string | null): HTMLElement | null {
  if (!list || !issueId) return null
  const own = [...list.querySelectorAll<HTMLElement>('[data-viewer-issue-id]')]
    .find((row) => row.dataset.viewerIssueId === issueId)
  if (own) return own
  const lab = [...list.querySelectorAll<HTMLElement>('.pin-row[data-pin-id]')].find((row) => row.dataset.pinId === issueId)
  return lab?.querySelector<HTMLElement>('.pin-row-open') ?? lab ?? null
}
