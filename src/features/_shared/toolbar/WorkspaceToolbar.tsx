import { useEffect, useRef, useState, type ReactNode, type Ref, type RefObject } from 'react'
import { ArrowUpRight, Check, Eraser, Highlighter, MousePointer2, Palette, PenLine, Redo2, Shapes, Type, Undo2 } from 'lucide-react'
import { KyumiButton, KyumiIconButton } from '@/components/ui/kyumi-actions'
import {
  KyumiDialog,
  KyumiDialogContent,
  KyumiDialogTitle,
  KyumiMenu,
  KyumiMenuCheckboxItem,
  KyumiMenuCheckboxItemIndicator,
  KyumiMenuContent,
  KyumiMenuItem,
  KyumiMenuSeparator,
  KyumiMenuTrigger,
} from '@/components/ui/kyumi-overlays'
import { KyumiIcon } from '@/design-system'
import { cn } from '@/lib/utils'
import type { WorkspaceTool } from '../types'
import {
  DEFAULT_VIEWER_MODEL_COLOR,
  VIEWER_MODEL_COLOR_PRESETS,
  viewerModelColorEquals,
  type ViewerModelColor,
} from '@/lib/viewer-model-color'
import './workspace-viewer-chrome.css'

// GD&T glyph - the circle-crosshair (true-position) mark from the Comment Box
// mockups. Exported for the dfm comment surfaces, which host the GD&T entry
// point since the toolbar button moved into the comment box footer.
export function GdtIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <circle cx={12} cy={12} r={5.5} />
      <line x1={12} y1={2.5} x2={12} y2={21.5} />
      <line x1={2.5} y1={12} x2={21.5} y2={12} />
    </svg>
  )
}

/** The pin tool's word everywhere but the internal node and revision viewer. */
const DEFAULT_COMMENT_LABEL = 'Comment'

interface WorkspaceToolbarProps {
  viewMode?: '2d' | '3d'
  activeTool: WorkspaceTool
  onToolChange: (tool: WorkspaceTool) => void
  submissionLocked?: boolean
  submissionLockMessage?: string
  annotationDisabledReason?: string
  /** The composition root supplies its existing annotation capability. */
  commentDisabled?: boolean
  /**
   * The pin tool's word. "Comment" by default; the internal node and
   * revision viewer calls it "Place Pin" (PIN-02).
   */
  commentLabel?: string
  /**
   * The node and revision viewer's Place Pin (PIN-02): the tool starts the
   * Issue placement and shows it while it is under way, in place of the
   * legacy pin tool. Absent keeps the legacy tool.
   */
  placePin?: {
    active: boolean
    disabledReason: string | null
    onStart?: () => void
    /** The control's span, so the focus can come back to it. */
    controlRef?: Ref<HTMLSpanElement>
  }
  /**
   * The node and revision viewer's toolbar shows icons only on a narrow
   * stage (Jimmy, 23 Sep 2026); every other viewer keeps its words.
   */
  iconsOnlyWhenNarrow?: boolean
  modelColor?: ViewerModelColor
  onModelColorChange?: (color: ViewerModelColor) => void
  modelColorChangePending?: boolean
}

/** The engineering viewport's narrow stage, as `workspace-viewer-chrome.css` queries it. */
const NARROW_STAGE_MAX_WIDTH = 600

/**
 * Whether the stage around the toolbar is narrow, read the way the CSS
 * container query reads it, so what the words hide the tooltip can say.
 */
function useNarrowEngineeringStage(ref: RefObject<HTMLElement | null>, enabled: boolean): boolean {
  const [narrow, setNarrow] = useState(false)
  useEffect(() => {
    const stage = enabled ? ref.current?.closest('.k-engineering-viewport') : null
    if (!stage || typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(([entry]) => {
      const width = entry?.contentRect.width ?? 0
      setNarrow(width > 0 && width <= NARROW_STAGE_MAX_WIDTH)
    })
    observer.observe(stage)
    return () => observer.disconnect()
  }, [enabled, ref])
  return enabled && narrow
}

interface ToolButtonProps {
  children: ReactNode
  label: string
  /** The words are hidden (icons only): a disabled tool's tooltip names it too. */
  nameInReason?: boolean
  shortcut?: string
  active?: boolean
  onClick?: () => void
  disabledReason?: string
  showLabel?: boolean
  expanded?: boolean
  /** Ref on the `k-viewer-control` span, so a portal popover can anchor to it. */
  controlRef?: Ref<HTMLSpanElement>
  /** Rendered inside the `k-viewer-control` span, after the button. */
  popover?: ReactNode
}

function ToolButton({
  children,
  label,
  nameInReason = false,
  shortcut,
  active,
  onClick,
  disabledReason,
  showLabel = false,
  expanded,
  controlRef,
  popover,
}: ToolButtonProps) {
  const title = disabledReason
    ? nameInReason ? `${label} · ${disabledReason}` : disabledReason
    : shortcut ? `${label} (${shortcut})` : label
  return (
    <span ref={controlRef} className="k-viewer-control" title={title}>
      <KyumiButton
        aria-label={label}
        aria-description={disabledReason}
        aria-pressed={active}
        aria-expanded={expanded}
        className={cn('k-viewer-tool', showLabel ? 'k-viewer-tool--labelled' : 'k-icon-button')}
        disabled={!!disabledReason}
        onClick={onClick}
        title={title}
        variant="ghost"
      >
        {children}
        {showLabel && <span className="k-viewer-tool__label">{label}</span>}
      </KyumiButton>
      {popover}
    </span>
  )
}

interface ModelColorControlsProps {
  value: ViewerModelColor
  onChange: (color: ViewerModelColor) => void
  disabled?: boolean
}

function ModelColorControls({ value, onChange, disabled }: ModelColorControlsProps) {
  const customPresetSelected = VIEWER_MODEL_COLOR_PRESETS.some((preset) => viewerModelColorEquals(value, preset.color))
  const customSelected = value.mode === 'custom' && !customPresetSelected
  const customValue = value.mode === 'custom' ? value.value : DEFAULT_VIEWER_MODEL_COLOR.value

  return (
    <div aria-label="Model color" className="k-viewer-color-controls" role="group">
      {VIEWER_MODEL_COLOR_PRESETS.map((preset) => {
        const selected = viewerModelColorEquals(value, preset.color)
        return (
          <button
            key={preset.id}
            type="button"
            title={preset.label}
            aria-label={preset.label}
            aria-pressed={selected}
            onClick={() => onChange({ ...preset.color })}
            disabled={disabled}
            className="k-viewer-color-swatch"
            style={{ background: preset.swatch }}
          />
        )
      })}
      <span className="k-viewer-toolbar-separator" aria-hidden="true" />
      <label
        title="Custom color"
        aria-label="Custom color"
        className="k-viewer-color-swatch k-viewer-color-custom"
        data-selected={customSelected}
        data-disabled={disabled || undefined}
      >
        <span className="h-full w-full rounded-full" style={{ backgroundColor: customValue }} />
        <input
          type="color"
          aria-label="Custom model color"
          value={customValue}
          onChange={(event) => onChange({ mode: 'custom', value: event.target.value.toUpperCase() })}
          disabled={disabled}
          className="absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
        />
      </label>
    </div>
  )
}

export function WorkspaceToolbar({
  viewMode = '2d',
  activeTool,
  onToolChange,
  submissionLocked = false,
  submissionLockMessage,
  annotationDisabledReason,
  commentDisabled = true,
  commentLabel = DEFAULT_COMMENT_LABEL,
  placePin,
  iconsOnlyWhenNarrow = false,
  modelColor,
  onModelColorChange,
  modelColorChangePending = false,
}: WorkspaceToolbarProps) {
  const lockTitle = submissionLockMessage ?? 'This review package is under review'
  const annotationBlockedReason = submissionLocked ? lockTitle : annotationDisabledReason
  const commentBlockedReason = annotationBlockedReason
    ?? (commentDisabled ? 'Commenting is unavailable for this file.' : undefined)
  const [modelColorControlsOpen, setModelColorControlsOpen] = useState(false)
  const modelColorEnabled = !!modelColor && !!onModelColorChange
  const toolbarRef = useRef<HTMLDivElement>(null)
  // Icons only on a narrow stage: the labelled tools' tooltips carry the name.
  const labelsHidden = useNarrowEngineeringStage(toolbarRef, iconsOnlyWhenNarrow)

  return (
    <div
      aria-label="Viewer navigation"
      className={cn('k-viewer-navigation', iconsOnlyWhenNarrow && 'k-viewer-navigation--icons-when-narrow')}
      ref={toolbarRef}
      role="toolbar"
    >
      <div className="k-viewer-navigation__tools">
        <ToolButton
          label="Orbit"
          disabledReason={viewMode === '3d'
            ? 'Drag the model to orbit. Orbit mode switching is coming later.'
            : 'Orbit is available in 3D by dragging the model. Mode switching is coming later.'}
        >
          <KyumiIcon name="viewer-orbit" />
        </ToolButton>
        <ToolButton label="Select" shortcut="V" active={activeTool === 'cursor'} onClick={() => onToolChange('cursor')}>
          <MousePointer2 />
        </ToolButton>
        <ToolButton
          label="Pan"
          shortcut="H"
          active={viewMode === '2d' && activeTool === 'pan'}
          onClick={() => onToolChange('pan')}
          disabledReason={viewMode === '3d' ? 'Middle-drag the model to pan. Pan mode switching is coming later.' : undefined}
        >
          <KyumiIcon name="viewer-pan" />
        </ToolButton>
        <span className="k-viewer-toolbar-separator" aria-hidden="true" />
        <ToolButton label="Measure" showLabel nameInReason={labelsHidden} disabledReason="Measurement tools are coming later.">
          <KyumiIcon name="measure" />
        </ToolButton>
        {placePin ? (
          <ToolButton
            label={commentLabel}
            showLabel
            nameInReason={labelsHidden}
            active={placePin.active}
            onClick={placePin.onStart}
            disabledReason={commentBlockedReason ?? placePin.disabledReason ?? undefined}
            controlRef={placePin.controlRef}
          >
            <KyumiIcon name="viewer-comment" />
          </ToolButton>
        ) : (
          <ToolButton label={commentLabel} showLabel nameInReason={labelsHidden} active={activeTool === 'pin'} onClick={() => onToolChange('pin')} disabledReason={commentBlockedReason}>
            <KyumiIcon name="viewer-comment" />
          </ToolButton>
        )}
      </div>
      {viewMode === '3d' && (
        <div className="k-viewer-navigation__color">
          <span className="k-viewer-toolbar-separator" aria-hidden="true" />
          <ToolButton
            label="Color"
            active={modelColorControlsOpen && modelColorEnabled}
            expanded={modelColorControlsOpen && modelColorEnabled}
            onClick={() => setModelColorControlsOpen((open) => !open)}
            disabledReason={!modelColorEnabled ? 'Model colors are unavailable for this file.' : undefined}
          >
            <Palette />
          </ToolButton>
          {modelColorControlsOpen && modelColorEnabled && (
            <div className="k-viewer-color-popover">
              <ModelColorControls value={modelColor} onChange={onModelColorChange} disabled={modelColorChangePending} />
            </div>
          )}
        </div>
      )}
    </div>
  )
}

const COMING_SOON_REASON = 'Coming in the next update.'
const NO_SELECTION_DELETE_REASON = 'Select a markup, comment or GD&T callout to delete it.'
/** Nothing of this visit's ink is left to clear (Jimmy, 18 Sep 2026). */
const NOTHING_DRAWN_REASON = 'Nothing drawn this visit.'
/** The eraser and Delete act only on what is visible. */
const MARKUP_HIDDEN_REASON = 'Markup is hidden.'

/**
 * The viewer shortcuts the More menu lists, in the approved order. `C` names
 * the pin tool by the word its toolbar button shows.
 */
function viewerShortcuts(commentLabel: string): ReadonlyArray<readonly [string, string]> {
  return [
    ['V', 'Select'],
    ['H', 'Pan'],
    ['C', commentLabel],
    ['F', 'Fit drawing'],
    ['Esc', 'Close the viewer, or close an open dropdown'],
    ['⌘Z', 'Undo'],
    ['⌘⇧Z', 'Redo'],
  ]
}

/**
 * Escape inside an open viewer overlay closes only that overlay. The viewer
 * takeover listens for Escape on window and would otherwise close the whole
 * viewer behind the menu or dialog, so the key is swallowed in the capture
 * phase - the same guard the markup tool options use.
 */
function useEscapeClosesOverlay(open: boolean, setOpen: (open: boolean) => void) {
  useEffect(() => {
    if (!open) return
    const handleKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
    }
    document.addEventListener('keydown', handleKey, true)
    return () => document.removeEventListener('keydown', handleKey, true)
  }, [open, setOpen])
}

interface MarkupMoreMenuProps {
  /** Remove this visit's own ink in one step. Absent means the row is disabled. */
  onClearVisitInk?: () => void
  /** Why Clear is unavailable; the default covers "nothing drawn this visit". */
  clearVisitInkDisabledReason?: string
  markupHidden: boolean
  onMarkupHiddenChange?: (hidden: boolean) => void
  /** The pin tool's word, for the `C` shortcut row. */
  commentLabel: string
}

/**
 * The markup row's More menu (Jimmy, 18 Sep 2026): clear this visit's ink, hide
 * or show all markup, and the keyboard shortcuts. The shared kernel must not
 * import a feature slice, so the workspace surface passes plain callbacks.
 */
function MarkupMoreMenu({
  onClearVisitInk,
  clearVisitInkDisabledReason,
  markupHidden,
  onMarkupHiddenChange,
  commentLabel,
}: MarkupMoreMenuProps) {
  const [menuOpen, setMenuOpen] = useState(false)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  useEscapeClosesOverlay(menuOpen, setMenuOpen)
  useEscapeClosesOverlay(shortcutsOpen, setShortcutsOpen)

  const clearReason = onClearVisitInk
    ? clearVisitInkDisabledReason
    : (clearVisitInkDisabledReason ?? NOTHING_DRAWN_REASON)
  const hideLabel = markupHidden ? 'Show all markup' : 'Hide all markup'

  return (
    <span className="k-viewer-control">
      <KyumiMenu onOpenChange={setMenuOpen} open={menuOpen}>
        <KyumiMenuTrigger
          render={(
            <KyumiIconButton className="k-viewer-tool" label="More" title="More">
              <KyumiIcon name="more" />
            </KyumiIconButton>
          )}
        />
        <KyumiMenuContent aria-label="More markup actions">
          <KyumiMenuItem
            disabled={!!clearReason}
            onClick={() => onClearVisitInk?.()}
            title={clearReason}
          >
            Clear my ink from this visit
          </KyumiMenuItem>
          <KyumiMenuCheckboxItem
            checked={markupHidden}
            disabled={!onMarkupHiddenChange}
            onCheckedChange={(checked) => onMarkupHiddenChange?.(checked)}
          >
            <KyumiMenuCheckboxItemIndicator>
              <Check aria-hidden="true" className="h-3.5 w-3.5" />
            </KyumiMenuCheckboxItemIndicator>
            {hideLabel}
          </KyumiMenuCheckboxItem>
          <KyumiMenuSeparator />
          <KyumiMenuItem onClick={() => setShortcutsOpen(true)}>
            Keyboard shortcuts
          </KyumiMenuItem>
        </KyumiMenuContent>
      </KyumiMenu>
      <KyumiDialog onOpenChange={setShortcutsOpen} open={shortcutsOpen}>
        <KyumiDialogContent className="k-viewer-shortcuts">
          <KyumiDialogTitle>Keyboard shortcuts</KyumiDialogTitle>
          <dl className="k-viewer-shortcuts__list">
            {viewerShortcuts(commentLabel).map(([key, description]) => (
              <div className="k-viewer-shortcuts__row" key={key}>
                <dt><kbd>{key}</kbd></dt>
                <dd>{description}</dd>
              </div>
            ))}
          </dl>
        </KyumiDialogContent>
      </KyumiDialog>
    </span>
  )
}

/**
 * The stroke tools, in the approved row order (Jimmy, 18 Sep 2026). Each one the
 * surface supplies a slot for is selectable and carries its own options
 * dropdown; one without a slot stays disabled.
 */
const MARKUP_STROKE_TOOLS = [
  { id: 'pen', label: 'Pen', icon: PenLine },
  { id: 'arrow', label: 'Arrow', icon: ArrowUpRight },
  { id: 'text', label: 'Text', icon: Type },
  { id: 'shape', label: 'Shape', icon: Shapes },
  { id: 'highlighter', label: 'Highlighter', icon: Highlighter },
] as const

/** The stroke tools that own an options dropdown. */
export type MarkupToolbarToolId = 'pen' | 'arrow' | 'text' | 'shape' | 'highlighter'

export interface MarkupToolbarToolSlot {
  /** The tool is the active markup mode. */
  active?: boolean
  /** Select the tool, or - when it is already selected - open its options. */
  onSelect?: () => void
  optionsOpen?: boolean
  /** Ref for the control span the options dropdown anchors to. */
  optionsAnchorRef?: Ref<HTMLSpanElement>
  /**
   * The tool's options dropdown, composed in by the workspace surface: the
   * shared kernel must not import the markup feature.
   */
  options?: ReactNode
}

export interface WorkspaceMarkupToolbarProps {
  activeTool?: WorkspaceTool
  /** The markup mode, as a plain string so the kernel stays free of the slice. */
  markupMode?: string
  /** Per-tool selection + options slots, keyed by tool. */
  tools?: Partial<Record<MarkupToolbarToolId, MarkupToolbarToolSlot>>
  onEraser?: () => void
  gdtActive?: boolean
  /**
   * The GD&T symbol grid, composed in by the workspace surface: the shared kernel
   * must not import the gdt feature. It anchors its portal to `gdtAnchorRef`,
   * which the toolbar puts on the Datum button's control span.
   */
  gdtPicker?: ReactNode
  gdtPickerOpen?: boolean
  gdtAnchorRef?: Ref<HTMLSpanElement>
  onGdtToggle?: () => void
  canDelete?: boolean
  deleteDisabledReason?: string
  onDelete?: () => void
  canUndo?: boolean
  canRedo?: boolean
  onUndo?: () => void
  onRedo?: () => void
  annotationDisabledReason?: string
  /** More menu: clear this visit's own ink. */
  onClearVisitInk?: () => void
  clearVisitInkDisabledReason?: string
  /** More menu: the visit's hide-all-markup flag, owned by the viewer. */
  markupHidden?: boolean
  onMarkupHiddenChange?: (hidden: boolean) => void
  /** The pin tool's word in the shortcut list; "Comment" by default. */
  commentLabel?: string
}

export function WorkspaceMarkupToolbar({
  activeTool,
  markupMode,
  tools,
  onEraser,
  gdtActive = false,
  gdtPicker,
  gdtPickerOpen = false,
  gdtAnchorRef,
  onGdtToggle,
  canDelete = false,
  deleteDisabledReason,
  onDelete,
  canUndo = false,
  canRedo = false,
  onUndo,
  onRedo,
  annotationDisabledReason,
  onClearVisitInk,
  clearVisitInkDisabledReason,
  markupHidden = false,
  onMarkupHiddenChange,
  commentLabel = DEFAULT_COMMENT_LABEL,
}: WorkspaceMarkupToolbarProps = {}) {
  const markupActive = activeTool === 'markup'
  const blockedReason = (handler: unknown) => annotationDisabledReason ?? (handler ? undefined : COMING_SOON_REASON)
  // Hidden markup is not erasable or deletable: both act on what is visible.
  const hiddenReason = markupHidden ? MARKUP_HIDDEN_REASON : undefined

  return (
    <div aria-label="Markup tools" className="k-viewer-markup-toolbar" role="toolbar">
      <div className="k-viewer-markup-toolbar__tools">
        {MARKUP_STROKE_TOOLS.map(({ id, label, icon: Icon }) => {
          const slot = tools?.[id]
          return (
            <ToolButton
              key={id}
              label={label}
              active={markupActive && !!slot?.active}
              expanded={slot?.onSelect ? !!slot.optionsOpen : undefined}
              onClick={slot?.onSelect}
              disabledReason={blockedReason(slot?.onSelect)}
              controlRef={slot?.optionsAnchorRef}
              popover={slot?.options}
            >
              <Icon />
            </ToolButton>
          )
        })}
        <ToolButton
          label="Datum"
          active={gdtActive}
          expanded={onGdtToggle ? gdtPickerOpen : undefined}
          onClick={onGdtToggle}
          disabledReason={blockedReason(onGdtToggle)}
          controlRef={gdtAnchorRef}
          popover={gdtPicker}
        >
          <GdtIcon />
        </ToolButton>
        <ToolButton
          label="Eraser"
          active={markupActive && markupMode === 'erase'}
          onClick={onEraser}
          disabledReason={blockedReason(onEraser) ?? hiddenReason}
        >
          <Eraser />
        </ToolButton>
      </div>
      <div className="k-viewer-markup-toolbar__actions">
        <span className="k-viewer-toolbar-separator" aria-hidden="true" />
        <ToolButton
          label="Undo"
          shortcut="⌘Z"
          onClick={onUndo}
          disabledReason={canUndo && onUndo ? undefined : 'Nothing to undo.'}
        >
          <Undo2 />
        </ToolButton>
        <ToolButton
          label="Redo"
          shortcut="⌘⇧Z"
          onClick={onRedo}
          disabledReason={canRedo && onRedo ? undefined : 'Nothing to redo.'}
        >
          <Redo2 />
        </ToolButton>
        <ToolButton
          label="Delete"
          onClick={onDelete}
          disabledReason={hiddenReason
            ?? (canDelete && onDelete ? undefined : (deleteDisabledReason ?? NO_SELECTION_DELETE_REASON))}
        >
          <KyumiIcon name="trash" />
        </ToolButton>
        <span className="k-viewer-toolbar-separator" aria-hidden="true" />
        <MarkupMoreMenu
          commentLabel={commentLabel}
          clearVisitInkDisabledReason={clearVisitInkDisabledReason}
          markupHidden={markupHidden}
          onClearVisitInk={onClearVisitInk}
          onMarkupHiddenChange={onMarkupHiddenChange}
        />
      </div>
    </div>
  )
}
