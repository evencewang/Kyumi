import { KyumiIcon } from '@/design-system'
import { cn } from '@/lib/utils'

import type { MasterNodeTreeNodeKind } from '../../types'

// R331 (which reverses R217): the kinds are Master, Sub-assembly and Part.
// "Component" means anything you add, and never names a kind.
const KIND_LABEL: Record<MasterNodeTreeNodeKind, string> = {
  master: 'Master',
  component: 'Sub-assembly',
  part: 'Part',
}

/**
 * A node's kind glyph (R104, R217): the master draws the assembly glyph, a
 * component the prototype's inner hexagon, a part the cube. The locked sheet
 * has no component glyph, so its path is drawn here in the icon's own frame.
 * `labelled` names the kind for assistive technology.
 */
export function MasterNodeTreeKindGlyph({
  className,
  kind,
  labelled = false,
}: {
  className?: string
  kind: MasterNodeTreeNodeKind
  labelled?: boolean
}) {
  const label = labelled ? KIND_LABEL[kind] : undefined
  if (kind !== 'component') {
    return (
      <KyumiIcon
        className={className}
        data-kind={kind}
        label={label}
        name={kind === 'master' ? 'assembly' : 'part'}
      />
    )
  }
  return (
    <svg
      aria-hidden={label ? undefined : true}
      aria-label={label}
      className={cn('k-icon', className)}
      data-kind="component"
      fill="currentColor"
      focusable="false"
      role={label ? 'img' : undefined}
      viewBox="0 0 16 16"
    >
      <path
        d="M8 .9 1.6 4.6v6.8L8 15.1l6.4-3.7V4.6zM8 2.75l4.8 2.77v4.96L8 13.25l-4.8-2.77V5.52z"
        fillRule="evenodd"
      />
      <path d="M8 4.05 11.35 6 8 7.95 4.65 6z" />
    </svg>
  )
}
