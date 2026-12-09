export const KYUMI_MNT_V1_9_TOKEN_GROUPS = {
  color: ['progress-ground', 'status-warning', 'text-placeholder'],
  geometry: [
    'w-rail',
    'w-node',
    'w-region',
    'h-region',
    'w-menu-max',
    'w-dialog-scoped',
  ],
  spacing: ['space-2'],
  effect: ['soft-blur', 'soft-opacity'],
  motion: ['speed-gesture', 'speed-camera', 'ease-settle'],
  zIndex: ['z-overlay-nested'],
} as const

export const KYUMI_MNT_V1_9_GLYPHS = [
  'thread',
  'share',
  'view-options',
  'up-rev',
  'view-3d',
  'viewer-orbit',
  'viewer-pan',
  'viewer-comment',
  // 01g (fix pass 2 Oct 2026): the right-click menus' rows.
  'move',
  'path',
  'fit',
  'reset',
  'locate',
  'arrange',
] as const

export type KyumiMntV19GlyphName = (typeof KYUMI_MNT_V1_9_GLYPHS)[number]

export const KYUMI_MNT_V1_9_RECIPES = [
  'header',
  'breadcrumb',
  'rail',
  'stage',
  'card',
  'connector',
  'list-node',
  'region',
  'takeover',
  'nested-overlay',
  'viewer-frame',
  'loading',
  'empty',
  'responsive',
] as const
