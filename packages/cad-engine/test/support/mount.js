// Mounting the engine for a harness test: createViewer on a jsdom root with the service spies, as the app mounts it
// (`labChrome: false`), with the test handle (`options.test`). The test file puts the stand-in in place first:
//   vi.mock('three-cad-viewer', () => import('./support/three-cad-viewer-stand-in.js'))

import { vi } from 'vitest'

import { createViewer } from '../../src/index.js'
import { createServiceSpies } from './services.js'
import { resetStandIn } from './three-cad-viewer-stand-in.js'

/**
 * Mounts a viewer. Returns {viewer, services, root, events, errors, unmount}: `events` lists every `model` event in
 * order; `errors` every console.error call the viewer made (a test that expects none asserts it is empty).
 */
export function mountViewer({ services = createServiceSpies() } = {}) {
  resetStandIn()
  const errors = []
  const consoleError = vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args) })
  const root = document.createElement('div')
  document.body.append(root)
  const viewer = createViewer(root, services)
  const events = []
  viewer.on('model', (event) => events.push(event))
  return {
    viewer,
    services,
    root,
    events,
    errors,
    unmount() {
      viewer.dispose()
      root.remove()
      consoleError.mockRestore()
    },
  }
}

/** Waits until `check()` holds, polling on real timers (the viewer's own timers and promises run meanwhile). */
export async function until(check, { timeout = 3000, step = 10, what = 'the condition' } = {}) {
  const started = Date.now()
  while (!check()) {
    if (Date.now() - started > timeout) throw new Error(`Timed out waiting for ${what}.`)
    await new Promise((resolve) => setTimeout(resolve, step))
  }
}

/** The last `model` event's state ('loading', 'ready', 'failed', 'preparing'), or null. */
export const modelState = (events) => events.at(-1)?.state ?? null
