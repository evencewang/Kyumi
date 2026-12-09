// The two syncs while a view is on screen (attach-cad-index-after-view task 2.2; design Decisions 2 and 3): the kept
// measurements' sync closed (no list read or saved), and the callouts' sync told that it is closed (nothing a host pushes
// is recorded, nothing is sent). Without them a History change on a view would be saved under the previous model's
// bundle, and an Undo on a view would ask the host to remove every callout it had pushed.
import { describe, expect, it, vi } from 'vitest'

import { createAnnotationSync } from '../src/annotation-sync.js'
import { createKeptSync } from '../src/kept-sync.js'
import { datumView, keptRecord } from './support/indexing.js'
import { deferred } from './support/services.js'

// The microtasks and promise chains both syncs run on.
const flush = async () => { for (let turn = 0; turn < 6; turn += 1) await Promise.resolve() }

function keptSync({ load, history = () => [] } = {}) {
  const calls = { load: vi.fn(load ?? (async () => ({ bundleId: null, items: [] }))), save: vi.fn(async () => {}), restore: vi.fn(), report: vi.fn() }
  return { calls, sync: createKeptSync({ load: calls.load, save: calls.save, history, restore: calls.restore, report: calls.report }) }
}

describe('the kept measurements\' sync, closed for a view (kept-sync.js close)', () => {
  it('as shipped: open reads the list once, and a change is saved under the open bundle', async () => {
    const records = [keptRecord('bundle-a')]
    const { calls, sync } = keptSync({ load: async () => ({ bundleId: 'bundle-a', items: records }), history: () => records })
    sync.open('bundle-a')
    await flush()
    expect(calls.load).toHaveBeenCalledTimes(1)
    expect(calls.restore).toHaveBeenCalledWith(records)
    sync.changed()
    await flush()
    expect(calls.save).toHaveBeenCalledWith({ bundleId: 'bundle-a', items: records })
  })

  it('after close() a History change saves nothing, not under the previous model\'s bundle either', async () => {
    const { calls, sync } = keptSync({ history: () => [keptRecord('bundle-a')] })
    sync.open('bundle-a')
    await flush()
    sync.close()
    expect(sync.state).toEqual({ bundle: null, ready: false, waiting: false, off: false })
    sync.changed()
    sync.changed()
    await flush()
    expect(calls.save).not.toHaveBeenCalled()
    expect(calls.load).toHaveBeenCalledTimes(1)
  })

  it('a load answer still on its way when the sync closes restores nothing and saves nothing', async () => {
    const answer = deferred()
    const { calls, sync } = keptSync({ load: () => answer.promise })
    sync.open('bundle-a')
    await flush()
    sync.changed() // a change waiting for the answer
    sync.close()
    // The list holds an earlier conversion's record, which an open sync would save back without it.
    answer.resolve({ bundleId: 'bundle-a', items: [keptRecord('bundle-a'), keptRecord('an-earlier-bundle')] })
    await flush()
    expect(calls.restore).not.toHaveBeenCalled()
    expect(calls.save).not.toHaveBeenCalled()
    expect(calls.report).not.toHaveBeenCalled()
  })

  it('a refused load that answers after close() is not reported, and open() reads again afterwards', async () => {
    const refusal = deferred()
    const load = vi.fn().mockImplementationOnce(() => refusal.promise).mockImplementation(async () => ({ bundleId: 'bundle-b', items: [] }))
    const { calls, sync } = keptSync({ load, history: () => [keptRecord('bundle-b')] })
    sync.open('bundle-a')
    await flush()
    sync.close()
    refusal.reject(new Error('refused'))
    await flush()
    expect(calls.report).not.toHaveBeenCalled()
    sync.open('bundle-b')
    await flush()
    expect(calls.load).toHaveBeenCalledTimes(2)
    sync.changed()
    await flush()
    expect(calls.save).toHaveBeenCalledWith({ bundleId: 'bundle-b', items: [keptRecord('bundle-b')] })
  })
})

function annotationSync({ closed } = {}) {
  const lab = { items: [] }
  const calls = { save: vi.fn(async (item) => ({ ...item, version: 'saved' })), remove: vi.fn(async () => {}), report: vi.fn() }
  const sync = createAnnotationSync({ items: () => lab.items, save: calls.save, remove: calls.remove, report: calls.report, ...(closed ? { closed } : {}) })
  return { lab, calls, sync }
}

describe('the callouts\' sync, closed for a view (annotation-sync.js closed)', () => {
  it('while closed, seen records nothing: a later change asks the host to remove none of what it pushed', async () => {
    let view = true
    const { lab, calls, sync } = annotationSync({ closed: () => view })
    // The host pushes a callout during the view; the lab's store is closed and keeps none (lab.items stays empty).
    sync.seen([datumView('datum-a')], { replace: true })
    sync.seen([datumView('datum-b')])
    sync.changed({ cause: 7 }) // an Undo on the view
    await flush()
    // Still nothing once the view ends: the pushed items were never recorded as the host's.
    view = false
    sync.changed()
    await flush()
    expect(calls.remove).not.toHaveBeenCalled()
    expect(calls.save).not.toHaveBeenCalled()
    expect(sync.pending).toBe(0)
  })

  it('while closed, changed sends nothing', async () => {
    let view = false
    const { lab, calls, sync } = annotationSync({ closed: () => view })
    lab.items = [datumView('datum-a')]
    sync.seen(lab.items, { replace: true })
    view = true
    lab.items = [datumView('datum-a', 'B'), datumView('datum-new')]
    sync.changed()
    await flush()
    lab.items = []
    sync.changed()
    await flush()
    expect(calls.save).not.toHaveBeenCalled()
    expect(calls.remove).not.toHaveBeenCalled()
  })

  it('while closed, a replace still forgets the earlier model\'s items', async () => {
    let view = false
    const { lab, calls, sync } = annotationSync({ closed: () => view })
    lab.items = [datumView('datum-a')]
    sync.seen(lab.items, { replace: true })
    // A view loads: the earlier model's items are forgotten (replace), and nothing of the view is recorded.
    view = true
    lab.items = []
    sync.seen([], { replace: true })
    view = false
    sync.changed()
    await flush()
    expect(calls.remove).not.toHaveBeenCalled()
  })

  it('once it answers false again, seen records and changed sends, with no state left from the view', async () => {
    let view = true
    const { lab, calls, sync } = annotationSync({ closed: () => view })
    sync.seen([datumView('datum-a')], { replace: true })
    view = false
    // The attach: the model's items are the host's, then the host pushes; a later removal by the person is sent.
    lab.items = [datumView('datum-a')]
    sync.seen(lab.items, { replace: true })
    lab.items = [datumView('datum-a'), datumView('datum-b', 'B')]
    sync.changed()
    await flush()
    expect(calls.save).toHaveBeenCalledTimes(1)
    expect(calls.save.mock.calls[0][0]).toMatchObject({ id: 'datum-b' })
    lab.items = [datumView('datum-b', 'B')]
    sync.changed()
    await flush()
    expect(calls.remove).toHaveBeenCalledWith('datum-a', 'v1')
  })

  it('without the option the sync is today\'s: a pushed item is the host\'s, and its removal is sent', async () => {
    const { lab, calls, sync } = annotationSync()
    lab.items = [datumView('datum-a')]
    sync.seen(lab.items, { replace: true })
    sync.changed()
    await flush()
    expect(calls.save).not.toHaveBeenCalled()
    lab.items = []
    sync.changed()
    await flush()
    expect(calls.remove).toHaveBeenCalledWith('datum-a', 'v1')
    // The case the option exists for: recorded while the store keeps nothing, the next change removes it from the host.
    sync.seen([datumView('datum-c')])
    sync.changed()
    await flush()
    expect(calls.remove).toHaveBeenCalledWith('datum-c', 'v1')
  })
})
