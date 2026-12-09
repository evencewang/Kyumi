// view-cube-axes G5a (tasks 5a.2): the right-click menus every context-menus.js caller builds, drawn by context-menu.js,
// pinned as markup. The snapshot was recorded on the code before G5a's row kinds (f3275952), so a new row kind that
// changes how an existing row draws, where its parts sit or what it says to a screen reader fails here.
import { afterEach, describe, expect, it } from 'vitest'

import { createContextMenu } from '../src/context-menu.js'
import {
  annotationMenuItems,
  calloutIssuesItems,
  geometryMenuItems,
  groundMenuItems,
  pinMenuItems,
  selectOtherRows,
  withoutIsolate,
} from '../src/context-menus.js'
import { treeMenuItems } from '../src/tree.js'

const menus = []
afterEach(() => {
  for (const menu of menus.splice(0)) menu.close({ focus: false })
  document.body.replaceChildren()
})

function mount({ isMac = false, onSubmenu } = {}) {
  const host = document.createElement('div')
  host.className = 'selection-context-menu panel menu'
  host.setAttribute('role', 'menu')
  host.hidden = true
  document.body.append(host)
  const actions = []
  const menu = createContextMenu({ host, isMac, onAction: (item, modifiers) => actions.push({ id: item.id, modifiers }), onSubmenu })
  menus.push(menu)
  return { host, menu, actions }
}

// The menu's markup without where it sits (jsdom measures nothing, so left and top are 8 px either way).
const markup = (host) => host.outerHTML.replace(/ style="[^"]*"/g, '')

const hits = [
  { entity: { partId: 'p1', kind: 'face', index: 2 } },
  { entity: { partId: 'p2', kind: 'edge', index: 0 } },
  { entity: { partId: 'p1', kind: 'vertex', index: 4 } },
]

const MENUS = {
  'geometry, everything on': () => geometryMenuItems({ measureEnabled: true, comment: { id: 'comment', label: 'Comment', enabled: true }, visibleCount: 2,
    partCount: 3, normal: { enabled: true, reason: '' }, candidateCount: 3, anyHidden: true, hiddenCount: 1, percents: [40, 100], title: 'Bracket',
    selectPart: true }),
  'geometry, at rest': () => geometryMenuItems(),
  'geometry, one part isolated': () => geometryMenuItems({ onePart: true, isolated: true, percents: [60] }),
  'ground, nothing selected': () => groundMenuItems({ canFit: true, anyHidden: false }),
  'ground, with a selection': () => groundMenuItems({ anyHidden: true, selection: { visibleCount: 1, hiddenCount: 1, measureSeedCount: 2,
    comment: { id: 'comment', label: 'Comment', enabled: true }, isolated: false, selectPart: true } }),
  'ground, without Isolate': () => withoutIsolate(groundMenuItems({ selection: { visibleCount: 1 } })),
  'pin, author': () => pinMenuItems({ title: 'Burr on the edge', severity: 'critical', severityLabel: 'Critical', kind: 'question', kindLabel: 'Question',
    spot: 'Face 3, Bracket', headAtRest: false, seeInside: true, canRemove: true }),
  'pin, view only': () => pinMenuItems({ canMove: false }),
  'annotation, datum on a Mac': () => annotationMenuItems({ title: 'Datum A', isMac: true, openIssues: 2, moveAnchor: true, leaderEnd: 'dot' }),
  'annotation, no rights': () => annotationMenuItems({ title: 'Frame', atHome: true, canDelete: false }),
  'callout issues': () => calloutIssuesItems({ name: 'Datum A', issues: [
    { id: 'i1', title: 'Minor one', kind: 'finding', severity: 'minor', raiser: { name: 'Ana' } },
    { id: 'i2', title: 'Critical one', kind: 'question', severity: 'critical' },
  ] }),
  'tree row, shown': () => treeMenuItems({ name: 'Bracket', state: 'shown', percents: [100] }),
  'tree row, hidden and isolated': () => treeMenuItems({ name: 'Assembly', state: 'hidden', isolated: true, percents: [30, 70] }),
}

describe('the existing menus draw as before (5a.2)', () => {
  for (const [name, build] of Object.entries(MENUS)) {
    it(name, () => {
      const { host, menu } = mount()
      menu.show(build(), { x: 20, y: 20 })
      expect(markup(host)).toMatchSnapshot()
    })
  }

  it('Select Other opens its rows beside it, as before', () => {
    const rows = selectOtherRows(hits, { partName: (id) => (id === 'p1' ? 'Bracket' : 'Plate') })
    const { host, menu } = mount({ onSubmenu: () => ({ label: 'Select Other', items: rows }) })
    menu.show(MENUS['geometry, everything on'](), { x: 20, y: 20 })
    host.querySelector('[data-action="select-other"]').click()
    expect(menu.submenuOpen).toBe(true)
    expect(markup(menu.submenu)).toMatchSnapshot()
    expect(host.querySelector('[data-action="select-other"]').getAttribute('aria-expanded')).toBe('true')
  })

  it('a row runs once and closes the menu; a keepOpen row keeps it', () => {
    const { host, menu, actions } = mount()
    menu.show(MENUS['geometry, everything on'](), { x: 20, y: 20 })
    host.querySelector('[data-action="make-transparent"]').click()
    expect(menu.open).toBe(true)
    host.querySelector('[data-action="hide"]').click()
    expect(menu.open).toBe(false)
    expect(actions.map((a) => a.id)).toEqual(['make-transparent', 'hide'])
  })

  it('arrows walk the rows, the Opacity field and slider included, skipping nothing', () => {
    const { host, menu } = mount()
    menu.show(MENUS['tree row, shown'](), { x: 20, y: 20 })
    const order = []
    for (let i = 0; i < 7; i += 1) {
      host.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
      const at = document.activeElement
      order.push(at.dataset.action || at.className)
    }
    // Opened from the keyboard, Hide (the first row) has focus; the seventh step wraps back to it.
    expect(order).toEqual(['isolate', 'make-transparent', 'x-pct-input', 'x-op-range', 'zoom-selection', 'properties', 'hide'])
  })
})
