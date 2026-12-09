import type { AppToastType } from './viewer-toasts'

/**
 * The app's toast icon per type, as an SVG element for the lab's `renderToast` (5.8b review item 3; 40.3A: "the app's
 * words and icon"): the same lucide icons, at the same 16 px (`size-4`), as the app's own toaster
 * (`components/ui/sonner.tsx`: CircleCheck, Info, TriangleAlert, OctagonX). The shapes are lucide-react's own icon nodes
 * (0.577.0, ISC); a test draws each lucide-react icon and checks these match it.
 */
type IconNode = readonly (readonly [tag: 'circle' | 'path', attributes: Readonly<Record<string, string>>])[]

export const APP_TOAST_ICON_NODES: Record<AppToastType, { name: string; node: IconNode }> = {
  success: { name: 'circle-check', node: [
    ['circle', { cx: '12', cy: '12', r: '10' }],
    ['path', { d: 'm9 12 2 2 4-4' }],
  ] },
  info: { name: 'info', node: [
    ['circle', { cx: '12', cy: '12', r: '10' }],
    ['path', { d: 'M12 16v-4' }],
    ['path', { d: 'M12 8h.01' }],
  ] },
  warning: { name: 'triangle-alert', node: [
    ['path', { d: 'm21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3' }],
    ['path', { d: 'M12 9v4' }],
    ['path', { d: 'M12 17h.01' }],
  ] },
  error: { name: 'octagon-x', node: [
    ['path', { d: 'm15 9-6 6' }],
    ['path', { d: 'M2.586 16.726A2 2 0 0 1 2 15.312V8.688a2 2 0 0 1 .586-1.414l4.688-4.688A2 2 0 0 1 8.688 2h6.624a2 2 0 0 1 1.414.586l4.688 4.688A2 2 0 0 1 22 8.688v6.624a2 2 0 0 1-.586 1.414l-4.688 4.688a2 2 0 0 1-1.414.586H8.688a2 2 0 0 1-1.414-.586z' }],
    ['path', { d: 'm9 9 6 6' }],
  ] },
}

const SVG_NS = 'http://www.w3.org/2000/svg'

/** A new 16 px lucide icon for the type, drawn in the toast's colour (`currentColor`), as lucide-react draws it. */
export function appToastIcon(type: AppToastType, doc: Document = document): SVGElement {
  const { name, node } = APP_TOAST_ICON_NODES[type]
  const svg = doc.createElementNS(SVG_NS, 'svg')
  for (const [key, value] of Object.entries({
    width: '16', height: '16', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2',
    'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', class: `lucide lucide-${name} size-4`,
  })) svg.setAttribute(key, value)
  for (const [tag, attributes] of node) {
    const shape = doc.createElementNS(SVG_NS, tag)
    for (const [key, value] of Object.entries(attributes)) shape.setAttribute(key, value)
    svg.append(shape)
  }
  return svg
}
