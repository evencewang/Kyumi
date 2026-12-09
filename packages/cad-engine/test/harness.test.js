// The harness on its own (adopt-cad-engine-source task 4.2): the stand-in mounts the engine, and the service spies
// cover every service the viewer asks of its host.
import fs from 'node:fs'
import path from 'node:path'
import * as THREE from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { mountViewer } from './support/mount.js'
import { createServiceSpies, serviceCalls } from './support/services.js'
import { callsTo, Display, resetStandIn, standIn, Viewer } from './support/three-cad-viewer-stand-in.js'

vi.mock('three-cad-viewer', () => import('./support/three-cad-viewer-stand-in.js'))

let mounted = null
afterEach(() => {
  mounted?.unmount()
  mounted = null
})

describe('the engine harness', () => {
  it('mounts the engine on the stand-in, which puts the real three on window.THREE as the library does', async () => {
    mounted = mountViewer()
    await mounted.viewer.ready
    expect(standIn.displays).toHaveLength(1)
    expect(standIn.viewers).toHaveLength(1)
    expect(callsTo('Viewer.constructor')).toHaveLength(1)
    expect(window.THREE).toBe(THREE)
    expect(mounted.root.classList.contains('kcv')).toBe(true)
    expect(mounted.root.querySelector('#lab-body')).not.toBeNull()
    expect(callsTo('Viewer.render')).toHaveLength(0)
    expect(mounted.events).toEqual([])
    expect(mounted.errors).toEqual([])
  })

  it('moves the stand-in camera as the library does: a target as a Vector3 or a tuple, the camera following it', () => {
    resetStandIn()
    const viewer = () => new Viewer(new Display(document.createElement('div'), {}), { ortho: true }, () => {})
    const byVector = viewer()
    const byTuple = viewer()
    const before = byVector.getCameraPosition()
    byVector.setCameraTarget(new THREE.Vector3(12.7, 25.4, 38.1), false)
    byTuple.setCameraTarget([12.7, 25.4, 38.1], false)
    for (const read of ['getCameraPosition', 'getCameraTarget', 'getCameraQuaternion']) {
      expect(byVector[read]().every(Number.isFinite)).toBe(true)
      expect(byVector[read]()).toEqual(byTuple[read]())
    }
    expect(byVector.getCameraTarget()).toEqual([12.7, 25.4, 38.1])
    // The camera kept its offset from the target (it was at `before`, looking at the origin).
    expect(byVector.getCameraPosition()).toEqual([before[0] + 12.7, before[1] + 25.4, before[2] + 38.1])
  })

  it('builds a spy for every member of every service index.d.ts declares, none called yet', () => {
    const services = createServiceSpies()
    const types = fs.readFileSync(path.join(__dirname, '..', 'index.d.ts'), 'utf8')
    const block = types.slice(types.indexOf('export interface ViewerServices {'), types.indexOf('export interface ViewerOptions'))
    for (const service of ['model', 'geometry', 'pins', 'annotations', 'measurements', 'settings', 'theme', 'host']) {
      expect(block).toMatch(new RegExp(`\\n  ${service}: \\{`))
      for (const fn of Object.values(services[service])) expect(vi.isMockFunction(fn)).toBe(true)
    }
    for (const member of ['load', 'health', 'measure', 'move', 'saveDrawings', 'requestDelete', 'save', 'remove', 'person', 'file',
      'patch', 'patchFile', 'current', 'subscribe', 'setMode', 'close', 'askDiscard', 'user', 'keyScope', 'toggleFullScreen']) {
      expect(Object.values(services).some((members) => typeof members[member] === 'function')).toBe(true)
    }
    expect(services.options).toMatchObject({ labChrome: false, test: true })
    expect(serviceCalls(services)).toEqual({})
  })
})
