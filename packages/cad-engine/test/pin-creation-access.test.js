import { afterEach, describe, expect, it, vi } from 'vitest'

import { clickTreeRow, openGroundMenu, pressKey, settle } from './support/indexing.js'
import { modelState, mountViewer, until } from './support/mount.js'
import { createServiceSpies, loadRequest } from './support/services.js'

vi.mock('three-cad-viewer', () => import('./support/three-cad-viewer-stand-in.js'))

describe('live issue creation access in the embedded viewer', () => {
  let mounted
  afterEach(() => { mounted?.unmount(); mounted = null })

  async function load(canCreateIssue) {
    const submitDraft = vi.fn()
    mounted = mountViewer({ services: createServiceSpies({ host: { canCreateIssue, submitDraft } }) })
    await mounted.viewer.ready
    await mounted.viewer.load(loadRequest())
    await until(() => modelState(mounted.events) === 'ready')
    await settle(80)
    return { ...mounted, submitDraft }
  }

  it('View access disables Place Pin and refuses the toolbar, C, host command and context menu', async () => {
    const { viewer, root } = await load(() => false)
    const drafts = vi.fn()
    viewer.on('pindraft', drafts)
    const place = root.querySelector('#pill-place')
    expect(place.getAttribute('aria-disabled')).toBe('true')
    expect(place.dataset.reason).toContain('permission to create issues')
    place.click()
    pressKey('c')
    viewer.commands.pins.startPlace()
    clickTreeRow(root)
    openGroundMenu(root)
    const contextPlace = root.querySelector('[data-action="comment"]')
    expect(contextPlace.getAttribute('aria-disabled')).toBe('true')
    contextPlace.click()
    expect(viewer.test.commentArmed).toBe(false)
    expect(viewer.test.pinDraft).toBeNull()
    expect(drafts).not.toHaveBeenCalled()
  })

  it('a creator can arm placement, and revocation disarms it and blocks Enter and later C', async () => {
    let allowed = true
    const { viewer, root, submitDraft } = await load(() => allowed)
    clickTreeRow(root)
    pressKey('c')
    expect(viewer.test.commentArmed).toBe(true)
    allowed = false
    viewer.commands.pins.refreshAccess()
    expect(viewer.test.commentArmed).toBe(false)
    expect(viewer.test.pinDraft).toBeNull()
    expect(root.querySelector('#pill-place').getAttribute('aria-disabled')).toBe('true')
    pressKey('Enter')
    pressKey('c')
    expect(submitDraft).not.toHaveBeenCalled()
    expect(viewer.test.commentArmed).toBe(false)
    expect(viewer.test.pinDraft).toBeNull()
    allowed = true
    viewer.commands.pins.refreshAccess()
    root.querySelector('#pill-place').click()
    expect(viewer.test.commentArmed).toBe(true)
  })

  it('reads permission again on a key before a host refresh has happened', async () => {
    let allowed = true
    const { viewer, root, submitDraft } = await load(() => allowed)
    clickTreeRow(root)
    pressKey('c')
    expect(viewer.test.commentArmed).toBe(true)
    allowed = false
    pressKey('c')
    pressKey('c')
    pressKey('Enter')
    expect(submitDraft).not.toHaveBeenCalled()
    expect(viewer.test.commentArmed).toBe(false)
    expect(viewer.test.pinDraft).toBeNull()
  })
})
