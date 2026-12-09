// view-cube-axes G2b (tasks 2b.3 to 2b.6; design.md 2; spec model-orientation "Settings and Properties", "Live for
// everyone viewing"): Settings › Model between Navigation and Units with Up axis and Front as choice menus, Open in and
// the note; Reset to defaults resets Up and Front; Properties opens with the Orientation row; a live change from elsewhere
// waits for the camera to rest and says who changed it; a refused save puts the old value back.
import { afterEach, describe, expect, it, vi } from 'vitest'

import { orientationFrame, turnBetweenFrames } from '../src/camera-moves.js'
import { settle } from './support/indexing.js'
import { modelState, mountViewer, until } from './support/mount.js'
import { createServiceSpies, loadRequest } from './support/services.js'

vi.mock('three-cad-viewer', () => import('./support/three-cad-viewer-stand-in.js'))

let mounted = null
afterEach(async () => {
  if (mounted) await settle(60)
  mounted?.unmount()
  mounted = null
})

async function loadBox({ services = createServiceSpies(), request = {} } = {}) {
  mounted = mountViewer({ services })
  await mounted.viewer.ready
  await mounted.viewer.load(loadRequest(request))
  await until(() => modelState(mounted.events) === 'ready', { what: 'the box' })
  await settle(120)
  mounted.viewer.test.setSetting('smoothCamera', false)
  return mounted
}

const $ = (selector) => mounted.root.querySelector(selector)
const choose = (id, value) => {
  const select = $(id)
  select.value = value
  select.dispatchEvent(new Event('change', { bubbles: true }))
}
const orientationRow = () => {
  const row = $('#properties-results .property-row')
  return { label: row.querySelector('strong').textContent, text: row.querySelector('span').textContent, first: row.dataset.row }
}
const today = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })

describe('Settings › Model (2b.3)', () => {
  it('sits between Navigation and Units: Up axis and Front as choice menus, Open in and the note; no Z/Y switch', async () => {
    await loadBox()
    const groups = [...mounted.root.querySelectorAll('#settings-panel .settings-group')].map((group) => group.textContent.trim())
    expect(groups.slice(0, 3)).toEqual(['Navigation', 'Model', 'Units'])
    const model = $('#setting-up-axis-line').previousElementSibling
    expect(model.textContent).toBe('Model')
    expect($('#setting-up-axis-line').nextElementSibling.id).toBe('setting-front-line')
    // Checkpoint 3 fix: the view-only reason sits between Front and Open in, hidden here (the lab can edit).
    expect($('#setting-front-line').nextElementSibling.id).toBe('setting-orientation-reason')
    expect($('#setting-orientation-reason').hidden).toBe(true)
    expect($('#setting-orientation-reason').nextElementSibling.textContent).toContain('Open in')
    expect($('#setting-model-note').textContent).toBe('For everyone on this file.')
    expect($('#setting-model-note').nextElementSibling.textContent).toBe('Units')
    expect($('[data-setting="upAxis"]')).toBeNull()
    expect([...$('#setting-up-axis').options].map((option) => [option.value, option.textContent])).toEqual([
      ['+X', '+X'], ['-X', '−X'], ['+Y', '+Y'], ['-Y', '−Y'], ['+Z', '+Z'], ['-Z', '−Z']])
    expect($('#setting-up-axis-button .select-value').textContent).toBe('+Z')
    expect($('#setting-front-button .select-value').textContent).toBe('−Y')
    expect(mounted.errors).toEqual([])
  })

  it('the lab\'s own orientation: a new Up turns the view with its default Front, the Front list refills, Properties says who', async () => {
    await loadBox()
    const { viewer, services } = mounted
    expect($('#setting-up-axis').disabled).toBe(false)
    choose('#setting-up-axis', '+Y')
    expect(viewer.commands.orientation.get()).toMatchObject({ up: '+Y', front: '+Z', setBy: { id: 'person-1', name: 'Test Person' } })
    expect([...$('#setting-front').options].map((option) => option.value)).toEqual(['+X', '-X', '+Z', '-Z'])
    expect($('#setting-front-button .select-value').textContent).toBe('+Z')
    const { setAt } = viewer.commands.orientation.get()
    expect(orientationRow()).toEqual({ label: 'Orientation', text: `Up +Y, front +Z\nSet by you · ${today(setAt)}`, first: 'orientation' })
    choose('#setting-front', '-X')
    expect(viewer.commands.orientation.get()).toMatchObject({ up: '+Y', front: '-X' })
    // The camera turned into the new frame: up is +Y.
    expect(viewer.test.viewer.camera.camera.up.toArray()).toEqual([0, 1, 0])
    // Reset to defaults puts Up and Front back, with no line.
    const status = $('#status').textContent
    $('#settings-reset').click()
    expect(viewer.commands.orientation.get()).toMatchObject({ up: '+Z', front: '-Y', setBy: null, setAt: null })
    expect(orientationRow().text).toBe('Up +Z, front −Y\nDefault')
    expect($('#status').textContent).toBe(status)
    expect(services.settings.patch).toHaveBeenCalled()
    expect(mounted.errors).toEqual([])
  })
})

describe('a host\'s orientation (2b.1, 2b.4, 2b.5)', () => {
  function hostServices(save = vi.fn(async (pair) => ({ ...pair, canEdit: true, setBy: { id: 'person-1', name: 'Test Person' }, setAt: '2026-10-19T09:00:00Z' }))) {
    const services = createServiceSpies()
    services.orientation = { save }
    return services
  }

  it('greys Up axis and Front and reads "Loading…" until the host says it; then saves the person\'s change and shows the answer', async () => {
    const services = hostServices()
    mounted = mountViewer({ services })
    await mounted.viewer.ready
    expect(orientationRow()).toMatchObject({ label: 'Orientation', text: 'Loading…' })
    expect($('#setting-up-axis').disabled).toBe(true)
    expect($('#setting-up-axis-line').classList.contains('x-line-off')).toBe(true)
    expect($('#setting-up-axis-button').disabled).toBe(true)
    await mounted.viewer.load(loadRequest({ orientation: { up: '+Z', front: '-Y', canEdit: true, setBy: null, setAt: null } }))
    await until(() => modelState(mounted.events) === 'ready', { what: 'the box' })
    expect(orientationRow().text).toBe('Up +Z, front −Y\nDefault')
    expect($('#setting-up-axis').disabled).toBe(false)
    expect($('#setting-front-line').classList.contains('x-line-off')).toBe(false)
    choose('#setting-up-axis', '-X')
    expect(mounted.viewer.commands.orientation.get()).toMatchObject({ up: '-X', front: '+Y' })
    await settle(10)
    expect(services.orientation.save).toHaveBeenCalledWith({ up: '-X', front: '+Y' })
    expect(mounted.viewer.commands.orientation.get()).toMatchObject({ up: '-X', front: '+Y', setAt: '2026-10-19T09:00:00Z' })
    expect(orientationRow().text).toBe(`Up −X, front +Y\nSet by you · ${today('2026-10-19T09:00:00Z')}`)
    // Someone else's name, and the year when it is not this one.
    mounted.viewer.commands.orientation.set({ up: '+Y', front: '+Z', canEdit: true, setBy: { id: 'u2', name: 'Sam Lee' }, setAt: '2024-03-02T09:00:00Z' })
    expect(orientationRow().text).toBe('Up +Y, front +Z\nSet by Sam Lee · 2 Mar 2024')
    // A failed read (canEdit false): greyed again, and a change from code never saves.
    mounted.viewer.commands.orientation.set({ up: '+Z', front: '-Y', canEdit: false })
    expect($('#setting-front').disabled).toBe(true)
    expect(mounted.viewer.test.changeOrientation({ up: '+Y', front: '+Z' })).toBe(false)
    expect(services.orientation.save).toHaveBeenCalledOnce()
    expect(mounted.errors).toEqual([])
  })

  it('a refused save puts the old value back and says so in red', async () => {
    const save = vi.fn(async () => { throw new Error('refused') })
    await loadBox({ services: hostServices(save), request: { orientation: { up: '+Z', front: '-Y', canEdit: true } } })
    choose('#setting-up-axis', '+Y')
    expect(mounted.viewer.commands.orientation.get()).toMatchObject({ up: '+Y' })
    await settle(10)
    expect(mounted.viewer.commands.orientation.get()).toMatchObject({ up: '+Z', front: '-Y' })
    expect($('#setting-up-axis-button .select-value').textContent).toBe('+Z')
    expect($('#status').textContent).toBe('Could not save Up and Front. They are back as they were.')
    expect(mounted.errors.flat().some((item) => item instanceof Error && item.message === 'refused')).toBe(true)
  })

  it('Reset to defaults resets Up and Front for everyone (saved), with no line', async () => {
    const services = hostServices(vi.fn(async () => undefined))
    await loadBox({ services, request: { orientation: { up: '+Y', front: '+Z', canEdit: true, setBy: { id: 'u2', name: 'Sam Lee' }, setAt: '2026-10-19T09:00:00Z' } } })
    $('#settings-reset').click()
    await settle(10)
    expect(services.orientation.save).toHaveBeenCalledWith({ up: '+Z', front: '-Y' })
    expect(mounted.viewer.commands.orientation.get()).toMatchObject({ up: '+Z', front: '-Y', setBy: null })
    expect($('#status').textContent).not.toContain('changed by')
  })

  it('a live change waits for the camera to rest, turns it, says who changed it, and an open Up list redraws', async () => {
    await loadBox({ services: hostServices(), request: { orientation: { up: '+Z', front: '-Y', canEdit: true } } })
    const { viewer } = mounted
    // The Up list open in Settings.
    $('#tool-settings').click()
    $('#setting-up-axis-button').click()
    await settle(10)
    const checked = () => $('#setting-up-axis-menu [aria-checked="true"]')?.textContent.trim()
    expect(checked()).toBe('+Z')
    // The camera is not at rest (the wheel just turned): the change waits until it is.
    const stage = viewer.test.viewer.getCanvas()
    stage.dispatchEvent(new WheelEvent('wheel', { deltaY: 10, bubbles: true, cancelable: true }))
    expect(viewer.test.cameraResting()).toBe(false)
    const following = viewer.commands.orientation.follow({ up: '+Y', front: '+Z', canEdit: true, setBy: { id: 'u2', name: 'Sam Lee' }, setAt: '2026-10-21T09:00:00Z' })
    expect(viewer.commands.orientation.get()).toMatchObject({ up: '+Z', front: '-Y' })
    await expect(following).resolves.toBe(true)
    expect(viewer.commands.orientation.get()).toMatchObject({ up: '+Y', front: '+Z', setBy: { name: 'Sam Lee' } })
    expect($('#status').textContent).toBe('Up and front changed by Sam Lee')
    expect(checked()).toBe('+Y')
    // A reset by someone else names them through byName (no setBy on the default).
    await expect(viewer.commands.orientation.follow({ up: '+Z', front: '-Y', canEdit: true, setBy: null }, { byName: 'Ana Ruiz' })).resolves.toBe(true)
    expect($('#status').textContent).toBe('Up and front changed by Ana Ruiz')
    // A newer change overtakes one still waiting; the same value changes nothing and says nothing.
    const older = viewer.commands.orientation.follow({ up: '-X', front: '+Y', canEdit: true })
    const newer = viewer.commands.orientation.follow({ up: '+Z', front: '-Y', canEdit: true })
    await expect(older).resolves.toBe(false)
    await expect(newer).resolves.toBe(false)
    expect(viewer.commands.orientation.get()).toMatchObject({ up: '+Z', front: '-Y' })
  })
})

// Checkpoint 3 fixes (verify/cp3/interaction t5, t6, t7; cells/302-settings-view-only-*): the view-only reason in Settings ›
// Model, a refused save in the Model note while Settings is open, a second turn during a running turn, and the same notice
// heard twice.
describe('checkpoint 3 fixes', () => {
  function hostServices({ save = vi.fn(async (pair) => ({ ...pair, canEdit: true, setBy: { id: 'person-1', name: 'Test Person' }, setAt: '2026-10-21T09:00:00Z' })), canEdit = () => true } = {}) {
    const services = createServiceSpies({ host: { canEdit } })
    services.orientation = { save }
    return services
  }
  const reason = () => $('#setting-orientation-reason')
  const note = () => $('#setting-model-note')

  it('Settings › Model tells a view-only person why Up axis and Front are greyed, between Front and Open in; a failed read says nothing', async () => {
    let writer = false
    mounted = mountViewer({ services: hostServices({ canEdit: () => writer }) })
    await mounted.viewer.ready
    // Still on its way: greyed, no line.
    expect($('#setting-up-axis').disabled).toBe(true)
    expect(reason().hidden).toBe(true)
    await mounted.viewer.load(loadRequest({ orientation: { up: '+Z', front: '-Y', canEdit: false } }))
    await until(() => modelState(mounted.events) === 'ready', { what: 'the box' })
    expect(reason().hidden).toBe(false)
    expect(reason().textContent).toBe('Only people who can edit this file can change Up axis and Front.')
    expect(reason().className).toBe('x-note-line')
    expect(reason().previousElementSibling.id).toBe('setting-front-line')
    expect(reason().nextElementSibling.textContent).toContain('Open in')
    expect(note().textContent).toBe('For everyone on this file.')
    // The person can edit, but the orientation could not be read: greyed without the line.
    writer = true
    mounted.viewer.commands.orientation.set({ up: '+Z', front: '-Y', canEdit: false })
    expect($('#setting-front').disabled).toBe(true)
    expect(reason().hidden).toBe(true)
    // Editable: no line.
    mounted.viewer.commands.orientation.set({ up: '+Z', front: '-Y', canEdit: true })
    expect(reason().hidden).toBe(true)
    // The edit right read live when Settings opens (it can arrive after the orientation).
    mounted.viewer.commands.orientation.set({ up: '+Z', front: '-Y', canEdit: false })
    writer = false
    $('#tool-settings').click()
    await settle(10)
    expect(reason().hidden).toBe(false)
    expect(mounted.errors).toEqual([])
  })

  it('a refused save while Settings is open shows in the Model note in red until Settings closes; the notice and #status as before', async () => {
    let refuse = true
    const save = vi.fn(async (pair) => { if (refuse) throw new Error('refused'); return { ...pair, canEdit: true, setBy: null, setAt: null } })
    await loadBox({ services: hostServices({ save }), request: { orientation: { up: '+Z', front: '-Y', canEdit: true } } })
    $('#tool-settings').click()
    await settle(10)
    choose('#setting-up-axis', '+Y')
    await settle(10)
    expect($('#status').textContent).toBe('Could not save Up and Front. They are back as they were.')
    expect(note().textContent).toBe('Could not save Up and Front. They are back as they were.')
    expect(note().classList.contains('is-error')).toBe(true)
    // Closing Settings puts the note back.
    $('[data-dd-close="settings"]').click()
    await settle(10)
    expect(note().textContent).toBe('For everyone on this file.')
    expect(note().classList.contains('is-error')).toBe(false)
    // Again, then the next change saves: the note is back.
    $('#tool-settings').click()
    await settle(10)
    choose('#setting-front', '+X')
    await settle(10)
    expect(note().classList.contains('is-error')).toBe(true)
    refuse = false
    choose('#setting-front', '+X')
    await settle(10)
    expect(mounted.viewer.commands.orientation.get()).toMatchObject({ up: '+Z', front: '+X' })
    expect(note().textContent).toBe('For everyone on this file.')
    expect(note().classList.contains('is-error')).toBe(false)
    // A refused save with Settings closed leaves the note alone.
    $('[data-dd-close="settings"]').click()
    await settle(10)
    refuse = true
    mounted.viewer.test.changeOrientation({ up: '+Y', front: '+Z' })
    await settle(10)
    // The same words as the last refusal, within 4 s: heard again (#status clears, then says it).
    await until(() => $('#status').textContent === 'Could not save Up and Front. They are back as they were.', { what: 'the line' })
    expect(note().textContent).toBe('For everyone on this file.')
  })

  describe('a turn that starts during a running turn ends where one turn would (t7)', () => {
    const DEFAULT = { up: '+Z', front: '-Y' }
    const near = (a, b) => Math.max(...a.map((value, index) => Math.abs(value - b[index])))
    async function fromIso(services) {
      await loadBox({ services, request: { orientation: { ...DEFAULT, canEdit: true } } })
      const { test } = mounted.viewer
      test.runAction('view-default')
      await until(() => test.cameraResting(), { what: 'rest' })
      test.setSetting('smoothCamera', true)
      return { position: test.viewer.getCameraPosition(), target: test.viewer.getCameraTarget() }
    }
    const camera = () => ({ position: mounted.viewer.test.viewer.getCameraPosition(), target: mounted.viewer.test.viewer.getCameraTarget(),
      up: mounted.viewer.test.viewer.camera.camera.up.toArray() })

    it('a save refused at once turns back to exactly where it started', async () => {
      const start = await fromIso(hostServices({ save: vi.fn(async () => { throw new Error('refused') }) }))
      const { test } = mounted.viewer
      expect(test.changeOrientation({ up: '+Y', front: '+Z' })).toBe(true)
      await settle(5)
      expect(test.orientation).toMatchObject(DEFAULT)
      await until(() => test.cameraResting() && !test.viewGlide.running, { what: 'rest' })
      const end = camera()
      expect(near(end.position, start.position)).toBeLessThan(1e-6)
      expect(near(end.target, start.target)).toBeLessThan(1e-6)
      expect(end.up).toEqual([0, 0, 1])
    })

    for (const gap of [40, 120]) {
      it(`two changes ${gap} ms apart end at the second's view`, async () => {
        const start = await fromIso(hostServices())
        const { test } = mounted.viewer
        const want = turnBetweenFrames(start, orientationFrame(DEFAULT), orientationFrame({ up: '-X', front: '+Y' }))
        test.changeOrientation({ up: '+Y', front: '+Z' })
        await new Promise((resolve) => setTimeout(resolve, gap))
        expect(test.viewGlide.running).toBe(true)
        test.changeOrientation({ up: '-X', front: '+Y' })
        await until(() => test.cameraResting() && !test.viewGlide.running, { what: 'rest' })
        const end = camera()
        expect(near(end.position, want.position)).toBeLessThan(1e-6)
        expect(near(end.target, want.target)).toBeLessThan(1e-6)
        expect(end.up).toEqual([-1, 0, 0])
      })
    }
  })

  it('the same notice twice is heard twice: #status clears, then says it again', async () => {
    await loadBox({ services: hostServices(), request: { orientation: { up: '+Z', front: '-Y', canEdit: true } } })
    const { viewer } = mounted
    const status = $('#status')
    await expect(viewer.commands.orientation.follow({ up: '+Y', front: '+Z', canEdit: true, setBy: { id: 'u2', name: 'Alex Kim' } })).resolves.toBe(true)
    expect(status.textContent).toBe('Up and front changed by Alex Kim')
    await expect(viewer.commands.orientation.follow({ up: '+Z', front: '-Y', canEdit: true, setBy: null }, { byName: 'Alex Kim' })).resolves.toBe(true)
    expect(status.textContent).toBe('')
    await until(() => status.textContent === 'Up and front changed by Alex Kim', { what: 'the line again' })
    // Different words are set at once, as before.
    await expect(viewer.commands.orientation.follow({ up: '+Y', front: '+Z', canEdit: true, setBy: { id: 'u3', name: 'Dana Ole' } })).resolves.toBe(true)
    expect(status.textContent).toBe('Up and front changed by Dana Ole')
    expect(mounted.errors).toEqual([])
  })
})

// view-cube-axes review fixes 2, 4 and 5: a refused save the host marks expected is not reported; a live change followed
// while a save is on its way stands; the person's own save settled by the stream turns with no line.
describe('review fixes: quiet refusals, the save race, the quiet follow', () => {
  function held() {
    const calls = []
    const save = vi.fn((pair) => new Promise((resolve, reject) => calls.push({ pair, resolve, reject })))
    const services = createServiceSpies()
    services.orientation = { save }
    return { services, calls }
  }
  const refusal = (expected) => Object.assign(new Error('refused'), expected ? { expected: true } : {})

  it('a refusal marked expected turns back and says so, and is not reported', async () => {
    const services = createServiceSpies()
    services.orientation = { save: vi.fn(async () => { throw refusal(true) }) }
    await loadBox({ services, request: { orientation: { up: '+Z', front: '-Y', canEdit: true } } })
    choose('#setting-up-axis', '+Y')
    await settle(10)
    expect(mounted.viewer.commands.orientation.get()).toMatchObject({ up: '+Z', front: '-Y' })
    expect($('#status').textContent).toBe('Could not save Up and Front. They are back as they were.')
    expect(mounted.errors).toEqual([])
  })

  it('a change followed while the save is on its way stands, whether the save is answered or refused', async () => {
    const { services, calls } = held()
    await loadBox({ services, request: { orientation: { up: '+Z', front: '-Y', canEdit: true } } })
    const { viewer } = mounted
    choose('#setting-up-axis', '+Y')
    await settle(5)
    expect(calls).toHaveLength(1)
    await expect(viewer.commands.orientation.follow({ up: '-X', front: '+Y', canEdit: true, setBy: { id: 'u2', name: 'Sam Lee' } })).resolves.toBe(true)
    calls[0].resolve({ up: '+Y', front: '+Z', canEdit: true, setBy: { id: 'person-1', name: 'Test Person' }, setAt: '2026-10-21T09:00:00Z' })
    await settle(10)
    expect(viewer.commands.orientation.get()).toMatchObject({ up: '-X', front: '+Y', setBy: { name: 'Sam Lee' } })
    // Refused this time: Sam's newer change stays, and no "back as they were" line.
    choose('#setting-up-axis', '+Z')
    await settle(5)
    await expect(viewer.commands.orientation.follow({ up: '-Y', front: '-Z', canEdit: true, setBy: { id: 'u2', name: 'Sam Lee' } })).resolves.toBe(true)
    calls[1].reject(refusal(true))
    await settle(10)
    expect(viewer.commands.orientation.get()).toMatchObject({ up: '-Y', front: '-Z' })
    // The same words as the first notice are said again after #status clears (checkpoint 3's re-announce).
    await settle(150)
    expect($('#status').textContent).toBe('Up and front changed by Sam Lee')
    expect(mounted.errors).toEqual([])
  })

  it('a quiet follow turns with no line', async () => {
    const { services } = held()
    await loadBox({ services, request: { orientation: { up: '+Z', front: '-Y', canEdit: true } } })
    const { viewer } = mounted
    const before = $('#status').textContent
    await expect(viewer.commands.orientation.follow({ up: '+Y', front: '+Z', canEdit: true, setBy: { id: 'person-1', name: 'Test Person' } }, { quiet: true })).resolves.toBe(true)
    expect(viewer.commands.orientation.get()).toMatchObject({ up: '+Y', front: '+Z' })
    expect($('#status').textContent).toBe(before)
    expect($('#status').textContent).not.toContain('changed by')
  })
})
