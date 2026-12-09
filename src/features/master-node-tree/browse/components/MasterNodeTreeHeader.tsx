import type { ReactNode, Ref } from 'react'
import { Menu as MenuPrimitive } from '@base-ui/react/menu'
import {
  Fragment,
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'

import {
  KyumiMenu,
  KyumiMenuItem,
  KyumiMenuTrigger,
  KyumiTooltip,
  KyumiTooltipProvider,
  KyumiTooltipTrigger,
} from '@/components/ui/kyumi-overlays'
import { KyumiMntMenuContent, KyumiMntTooltipContent } from '@/components/ui/kyumi-mnt-overlays'
import { KyumiIcon } from '@/design-system'
import { cn } from '@/lib/utils'

import type { MasterNodeTreeNodeKind } from '../../types'
import type {
  MasterNodeTreeBreadcrumbItem,
  MasterNodeTreeBreadcrumbModel,
} from '../types'
import type { MasterNodeTreeCardIntentVerb } from './MasterNodeTreeCard'
import { MasterNodeTreeKindGlyph } from './MasterNodeTreeKindGlyph'

type HeaderVerb = Exclude<MasterNodeTreeCardIntentVerb, 'revisions'>

/** The greyed Up-rev's reason below the bar verb (03d, tt300), as the card's above its arrow. */
const REVISION_REASON_DELAY = 300
const REVISION_REASON_OFFSET = 6

/**
 * The rev tag after the breadcrumb (R40, R41): "Rev 3" on the latest
 * revision, "Rev 2" in the warning tone on an older one, and on a draft bold
 * "Draft" with its pair, then "· lighter gusset", "· In review", or
 * "· Sent back" (R327).
 */
export type MasterNodeTreeHeaderTag =
  | { kind: 'latest' | 'older'; label: string }
  | {
      kind: 'draft'
      pair: string
      suffix: string | null
      /** A draft whose last ask came back: the tag opens its Sent back window (20-uprev F3, R241). */
      onOpen?: () => void
    }

/**
 * The header's verb zone (spec mnt-header): drawn while a node is selected,
 * right of the breadcrumb and before the adjuster. Open, the revision verb and
 * Issue fire the same actions the card's verbs do; Share returns with
 * 31-share. A visitor sees Open alone.
 */
export interface MasterNodeTreeHeaderZone {
  partId: string
  kind: MasterNodeTreeNodeKind
  /** Open alone: the user may not raise issues. */
  visitor: boolean
  /**
   * The revision verb (R78, 03a): Up-rev on the latest revision and on an
   * open draft, In review on a sent one; none on an older revision.
   */
  revision: 'Up-rev' | 'In review' | null
  /** A start is on its way: the revision verb is busy and dead until it lands. */
  revisionBusy?: boolean
  /**
   * Why Up-rev is greyed (03d: a part's first revision with no model yet): still focusable and pressable, the reason
   * in the app tooltip below it after 300 ms.
   */
  revisionReason?: string | null
  tag: MasterNodeTreeHeaderTag | null
  /** The verb the runtime declined last, with its reason, drawn as the verb's title. */
  declined: { verb: HeaderVerb; reason: string } | null
  onVerb: (verb: HeaderVerb) => void
}

function zoneVerbs(zone: MasterNodeTreeHeaderZone): { verb: HeaderVerb; label: string }[] {
  if (zone.visitor) return [{ verb: 'open', label: 'Open' }]
  return [
    { verb: 'open', label: 'Open' },
    ...(zone.revision ? [{ verb: 'up-rev' as const, label: zone.revision }] : []),
    { verb: 'thread', label: 'Issue' },
  ]
}

export interface MasterNodeTreeHeaderProps {
  /** Composed in by the page (live presence's avatar stack), first in the header's actions. */
  accessory?: ReactNode
  breadcrumb: MasterNodeTreeBreadcrumbModel
  className?: string
  onBreadcrumbSelect: (item: MasterNodeTreeBreadcrumbItem) => void
  onHiddenBreadcrumbSelect: (item: MasterNodeTreeBreadcrumbItem) => void
  onFitGraph?: () => void
  childCountPreference?: {
    childrenPerParent: number
    isSaving: boolean
    setChildrenPerParent: (value: number) => void
  }
  onOpenStructure?: () => void
  /**
   * "Picture on hover" (49.6 toggle A, 58.14 A): the switch row first under TREE VIEW. On by default; Reset all
   * to default turns it back on.
   */
  pictureOnHover?: {
    on: boolean
    setOn: (on: boolean) => void
  }
  onResetCardPositions?: () => void
  onResetChildChoices?: () => void
  /**
   * "Issues on the stage" (R125), a canvas setting: in this panel since 01g
   * (ref 7, option B), no longer in the rail's View options.
   */
  stageIssues?: {
    on: boolean
    setOn: (on: boolean) => void
  }
  /**
   * The empty canvas's "View settings…" (01g): the same panel, opened at the
   * pointer. A new request key opens it again.
   */
  viewSettingsAt?: { x: number; y: number; requestKey: number } | null
  projectName: string
  showStructureTrigger?: boolean
  structureTriggerRef?: Ref<HTMLButtonElement>
  zone?: MasterNodeTreeHeaderZone | null
}

function BreadcrumbSeparator() {
  return <span aria-hidden="true">›</span>
}

function BreadcrumbEntry({
  item,
  onSelect,
}: {
  item: MasterNodeTreeBreadcrumbItem
  onSelect: (item: MasterNodeTreeBreadcrumbItem) => void
}) {
  return (
    <Fragment key={item.key}>
      <BreadcrumbSeparator />
      {item.current ? (
        <span aria-current="page" className="k-mnt-breadcrumb__current">
          {item.label}
        </span>
      ) : (
        <button
          className="mnt-browse-breadcrumb__button"
          onClick={() => onSelect(item)}
          type="button"
        >
          {item.label}
        </button>
      )}
    </Fragment>
  )
}

function cssPixels(value: string): number {
  const parsed = Number.parseFloat(value)
  return Number.isFinite(parsed) ? parsed : 0
}

export function MasterNodeTreeHeader({
  breadcrumb,
  childCountPreference,
  className,
  onBreadcrumbSelect,
  onHiddenBreadcrumbSelect,
  onFitGraph,
  onOpenStructure,
  onResetCardPositions,
  onResetChildChoices,
  stageIssues,
  viewSettingsAt = null,
  pictureOnHover,
  projectName,
  showStructureTrigger = false,
  structureTriggerRef,
  zone = null,
  accessory,
}: MasterNodeTreeHeaderProps) {
  const [confirmResetChoices, setConfirmResetChoices] = useState(false)
  const revisionReasonId = useId()
  const [countMenuOpen, setCountMenuOpen] = useState(false)
  const [viewSettingsOpen, setViewSettingsOpen] = useState(false)
  // Opened from the canvas menu, the panel hangs at the pointer rather than
  // under the header's button (01g); the button opens it in its usual place.
  const [pointAnchor, setPointAnchor] = useState<{ x: number; y: number } | null>(null)
  const [handledViewRequest, setHandledViewRequest] = useState<number | null>(null)
  if (viewSettingsAt && viewSettingsAt.requestKey !== handledViewRequest) {
    setHandledViewRequest(viewSettingsAt.requestKey)
    setPointAnchor({ x: viewSettingsAt.x, y: viewSettingsAt.y })
    setViewSettingsOpen(true)
  }
  const virtualAnchor = useMemo(() => (pointAnchor ? {
    getBoundingClientRect: () => DOMRect.fromRect({ x: pointAnchor.x, y: pointAnchor.y, width: 0, height: 0 }),
  } : undefined), [pointAnchor])
  const cancelResetRef = useRef<HTMLButtonElement | null>(null)
  const resetChoicesRef = useRef<HTMLDivElement | null>(null)
  const restoreResetFocusRef = useRef(false)
  const hiddenCount = breadcrumb.hidden.length
  const fullBreadcrumb = useMemo(() => hiddenCount > 0
    ? [
        ...breadcrumb.visible.slice(0, 1),
        ...breadcrumb.hidden,
        ...breadcrumb.visible.slice(1),
      ]
    : [...breadcrumb.visible], [breadcrumb.hidden, breadcrumb.visible, hiddenCount])
  const [shouldElide, setShouldElide] = useState(hiddenCount > 0)
  const headerRef = useRef<HTMLElement | null>(null)
  const actionsRef = useRef<HTMLDivElement | null>(null)
  const tagRef = useRef<HTMLSpanElement | null>(null)
  const tag = zone?.tag ?? null
  const tagText = !tag ? '' : tag.kind === 'draft' ? `Draft ${tag.pair} ${tag.suffix ?? ''}` : tag.label
  const measurementRef = useRef<HTMLSpanElement | null>(null)
  const isElided = shouldElide && hiddenCount > 0
  const leadingVisible = isElided ? breadcrumb.visible.slice(0, 1) : []
  const trailingVisible = isElided
    ? breadcrumb.visible.slice(1)
    : fullBreadcrumb
  const measureBreadcrumb = useCallback(() => {
    const header = headerRef.current
    const actions = actionsRef.current
    const measurement = measurementRef.current
    if (!header || !actions || !measurement) return
    const headerWidth = header.clientWidth
    const fullPathWidth = measurement.scrollWidth
    if (headerWidth <= 0 || fullPathWidth <= 0) {
      setShouldElide(hiddenCount > 0)
      return
    }
    const style = window.getComputedStyle(header)
    const gap = cssPixels(style.columnGap || style.gap)
    // The tag sits between the breadcrumb and the actions, so it is reserved too.
    const tagWidth = tagRef.current ? tagRef.current.offsetWidth + gap : 0
    const reservedWidth = actions.clientWidth
      + tagWidth
      + cssPixels(style.paddingLeft)
      + cssPixels(style.paddingRight)
      + gap
    setShouldElide(fullPathWidth > Math.max(0, headerWidth - reservedWidth))
  }, [hiddenCount])

  useLayoutEffect(() => {
    let active = true
    const measure = () => {
      if (active) measureBreadcrumb()
    }
    queueMicrotask(measure)
    const header = headerRef.current
    const actions = actionsRef.current
    if (typeof ResizeObserver === 'undefined' || !header || !actions) {
      window.addEventListener('resize', measure)
      return () => {
        active = false
        window.removeEventListener('resize', measure)
      }
    }
    const observer = new ResizeObserver(measure)
    observer.observe(header)
    observer.observe(actions)
    if (tagRef.current) observer.observe(tagRef.current)
    return () => {
      active = false
      observer.disconnect()
    }
  }, [fullBreadcrumb, measureBreadcrumb, tagText])

  useLayoutEffect(() => {
    if (confirmResetChoices) {
      cancelResetRef.current?.focus()
    } else if (restoreResetFocusRef.current) {
      restoreResetFocusRef.current = false
      resetChoicesRef.current?.focus()
    }
  }, [confirmResetChoices])

  return (
    <header
      className={cn('k-mnt-header mnt-browse-header', className)}
      ref={headerRef}
    >
      <h1 className="mnt-browse-header__title">{projectName}</h1>

      <span
        aria-hidden="true"
        className="mnt-browse-breadcrumb__measure"
        ref={measurementRef}
      >
        {['Projects', ...fullBreadcrumb.map((item) => item.label)].join(' › ')}
      </span>

      <nav aria-label="Breadcrumb" className="k-mnt-breadcrumb">
        <span className="mnt-browse-breadcrumb__projects">Projects</span>

        {leadingVisible.map((item) => (
          <BreadcrumbEntry
            item={item}
            key={item.key}
            onSelect={onBreadcrumbSelect}
          />
        ))}

        {isElided ? (
          <>
            <BreadcrumbSeparator />
            <KyumiMenu>
              <KyumiMenuTrigger
                aria-label={`Show ${hiddenCount} hidden breadcrumb ${hiddenCount === 1 ? 'ancestor' : 'ancestors'}`}
                className="mnt-browse-breadcrumb__ellipsis"
                type="button"
              >
                <KyumiIcon name="more" />
              </KyumiMenuTrigger>
              <KyumiMntMenuContent
                aria-label="Hidden breadcrumb ancestors"
                aria-labelledby=""
                align="start"
              >
                {breadcrumb.hidden.map((item) => (
                  <KyumiMenuItem
                    key={item.key}
                    onClick={() => onHiddenBreadcrumbSelect(item)}
                  >
                    {item.label}
                  </KyumiMenuItem>
                ))}
              </KyumiMntMenuContent>
            </KyumiMenu>
          </>
        ) : null}

        {trailingVisible.map((item) => (
          <BreadcrumbEntry
            item={item}
            key={item.key}
            onSelect={onBreadcrumbSelect}
          />
        ))}

        {breadcrumb.visible.length === 0 ? (
          <>
            <BreadcrumbSeparator />
            <span aria-current="page" className="k-mnt-breadcrumb__current">
              {projectName}
            </span>
          </>
        ) : null}
      </nav>

      {tag ? (
        <span className="k-mnt-header__tag" data-kind={tag.kind} data-testid="master-node-tree-header-tag" ref={tagRef}>
          {tag.kind === 'draft' && tag.onOpen ? (
            <button className="k-mnt-header__tag-door" onClick={tag.onOpen} type="button">
              <span className="k-mnt-header__tag-word">Draft</span>
              <span>{tag.pair}</span>
              {tag.suffix ? <span>{tag.suffix}</span> : null}
            </button>
          ) : tag.kind === 'draft' ? (
            <>
              <span className="k-mnt-header__tag-word">Draft</span>
              <span>{tag.pair}</span>
              {tag.suffix ? <span>{tag.suffix}</span> : null}
            </>
          ) : tag.label}
        </span>
      ) : null}

      <div className="k-mnt-header__actions" ref={actionsRef}>
        {accessory ? <div className="k-mnt-header__accessory flex items-center">{accessory}</div> : null}
        {zone ? (
          <div className="k-mnt-header__zone" data-testid="master-node-tree-header-zone">
            {zoneVerbs(zone).map(({ verb, label }) => {
              const reason = zone.declined?.verb === verb ? zone.declined.reason : null
              const busy = verb === 'up-rev' && Boolean(zone.revisionBusy)
              // 03d (A): greyed with its reason, never `disabled`; a press still asks (B).
              const inactiveReason = verb === 'up-rev' && label === 'Up-rev' && !busy
                ? zone.revisionReason ?? null
                : null
              const button = (
                <button
                  aria-busy={busy || undefined}
                  aria-describedby={inactiveReason ? revisionReasonId : undefined}
                  aria-disabled={busy || inactiveReason ? true : undefined}
                  className="k-mnt-header__verb"
                  data-declined={reason || inactiveReason ? true : undefined}
                  data-kind={verb === 'open' ? zone.kind : undefined}
                  data-verb={verb}
                  key={verb}
                  onClick={() => {
                    if (busy) return
                    zone.onVerb(verb)
                  }}
                  title={inactiveReason ? undefined : reason ?? undefined}
                  type="button"
                >
                  {verb === 'open' ? <MasterNodeTreeKindGlyph kind={zone.kind} />
                    // In review is a word alone; Up-rev wears its arrow (03a).
                    : verb === 'up-rev' ? (label === 'Up-rev' ? <KyumiIcon name="up-rev" /> : null)
                      : <KyumiIcon name={verb === 'view-2d' ? 'drawing' : verb} />}
                  <span>{label}</span>
                  {inactiveReason ? <span hidden id={revisionReasonId}>{inactiveReason}</span> : null}
                </button>
              )
              if (!inactiveReason) return button
              // Its own delay group: the app's provider (delay 0) would otherwise open it at once.
              return (
                <KyumiTooltipProvider delay={REVISION_REASON_DELAY} key={verb}>
                  <KyumiTooltip>
                    <KyumiTooltipTrigger delay={REVISION_REASON_DELAY} render={button} />
                    <KyumiMntTooltipContent role="tooltip" side="bottom" sideOffset={REVISION_REASON_OFFSET}>
                      {inactiveReason}
                    </KyumiMntTooltipContent>
                  </KyumiTooltip>
                </KyumiTooltipProvider>
              )
            })}
            <span aria-hidden="true" className="k-mnt-header__sep" />
          </div>
        ) : null}
        {onFitGraph && onResetCardPositions ? (
          <KyumiMenu
            onOpenChange={(open) => {
              setViewSettingsOpen(open)
              if (open) setPointAnchor(null)
              if (!open) {
                setCountMenuOpen(false)
                restoreResetFocusRef.current = false
                setConfirmResetChoices(false)
              }
            }}
            open={viewSettingsOpen}
          >
            <KyumiMenuTrigger
              aria-label="View settings"
              className="mnt-browse-header__view-settings"
              type="button"
            >
              <KyumiIcon name="view-options" />
            </KyumiMenuTrigger>
            <KyumiMntMenuContent
              aria-label="View settings"
              align={virtualAnchor ? 'start' : 'end'}
              anchor={virtualAnchor}
              className="mnt-tree-view-menu"
            >
              {confirmResetChoices && childCountPreference && onResetChildChoices ? (
                <div
                  className="mnt-tree-view-menu__confirm"
                  onKeyDown={(event) => {
                    if (event.key === 'Tab') event.stopPropagation()
                  }}
                >
                  <div className="mnt-tree-view-menu__confirm-title">
                    Reset all parents to the default?
                  </div>
                  <div className="mnt-tree-view-menu__help">
                    Every parent you have set by hand goes back to showing{' '}
                    {childCountPreference.childrenPerParent}. Card positions are not affected.
                  </div>
                  <div className="mnt-tree-view-menu__confirm-actions">
                    <button
                      className="mnt-tree-view-menu__button"
                      onClick={() => {
                        restoreResetFocusRef.current = true
                        setConfirmResetChoices(false)
                      }}
                      ref={cancelResetRef}
                      type="button"
                    >
                      Cancel
                    </button>
                    <button
                      className="mnt-tree-view-menu__button mnt-tree-view-menu__button--danger"
                      onClick={() => {
                        onResetChildChoices()
                        // 58.14 A: Reset all turns "Picture on hover" back on.
                        pictureOnHover?.setOn(true)
                        setConfirmResetChoices(false)
                        setViewSettingsOpen(false)
                      }}
                      type="button"
                    >
                      Reset all
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <div className="mnt-tree-view-menu__title">TREE VIEW</div>
                  {pictureOnHover ? (
                    // A plain switch, not a menu item: flipping it keeps the popover open (the rail's switches).
                    <div className="mnt-tree-view-menu__field mnt-tree-view-menu__field--switch">
                      <div className="mnt-tree-view-menu__switch-line">
                        <span className="mnt-tree-view-menu__label">Picture on hover</span>
                        <button
                          aria-checked={pictureOnHover.on}
                          aria-label="Picture on hover"
                          className="mnt-browse-rail__switch"
                          onClick={() => pictureOnHover.setOn(!pictureOnHover.on)}
                          role="switch"
                          type="button"
                        >
                          <span aria-hidden="true" className="mnt-browse-rail__switch-knob" />
                        </button>
                      </div>
                      {/* 62.28 B: the help line's words. */}
                      <span className="mnt-tree-view-menu__help">
                        Show the model picture when you rest on a card.
                      </span>
                    </div>
                  ) : null}
                  {childCountPreference ? (
                    <div className="mnt-tree-view-menu__field">
                      <span className="mnt-tree-view-menu__label">
                        Children shown per parent
                      </span>
                      <MenuPrimitive.SubmenuRoot
                        onOpenChange={setCountMenuOpen}
                        open={countMenuOpen}
                      >
                        <MenuPrimitive.SubmenuTrigger
                          className="mnt-tree-view-menu__select"
                          disabled={childCountPreference.isSaving}
                        >
                          <span>{childCountPreference.childrenPerParent}</span>
                          <KyumiIcon name="chevron" />
                        </MenuPrimitive.SubmenuTrigger>
                        <MenuPrimitive.Portal>
                          <MenuPrimitive.Positioner
                            align="start"
                            className="isolate z-(--k-z-overlay-nested)"
                            side="bottom"
                          >
                            <MenuPrimitive.Popup className="k-mnt-v1-9 k-mnt-nested-overlay mnt-tree-view-menu__count-menu">
                              <MenuPrimitive.RadioGroup
                                disabled={childCountPreference.isSaving}
                                onValueChange={(value) => {
                                  childCountPreference.setChildrenPerParent(Number(value))
                                  queueMicrotask(() => setCountMenuOpen(false))
                                }}
                                value={childCountPreference.childrenPerParent}
                              >
                                {[2, 3, 4, 5, 6, 7, 8].map((count) => (
                                  <MenuPrimitive.RadioItem
                                    className="mnt-tree-view-menu__count"
                                    key={count}
                                    value={count}
                                  >
                                    <span>{count}</span>
                                    <MenuPrimitive.RadioItemIndicator>
                                      <KyumiIcon name="check" />
                                    </MenuPrimitive.RadioItemIndicator>
                                  </MenuPrimitive.RadioItem>
                                ))}
                              </MenuPrimitive.RadioGroup>
                            </MenuPrimitive.Popup>
                          </MenuPrimitive.Positioner>
                        </MenuPrimitive.Portal>
                      </MenuPrimitive.SubmenuRoot>
                      <span className="mnt-tree-view-menu__help">
                        The count each parent draws before the rest collapse into a list node.
                      </span>
                    </div>
                  ) : null}
                  {stageIssues ? (
                    // The stage's own work (R125, prototype R53): off until asked.
                    <div className="mnt-tree-view-menu__field mnt-tree-view-menu__field--switch">
                      <div className="mnt-tree-view-menu__switch-line">
                        <span className="mnt-tree-view-menu__label">Issues on the stage</span>
                        <button
                          aria-checked={stageIssues.on}
                          aria-label="Issues on the stage"
                          className="mnt-browse-rail__switch"
                          onClick={() => stageIssues.setOn(!stageIssues.on)}
                          role="switch"
                          type="button"
                        >
                          <span aria-hidden="true" className="mnt-browse-rail__switch-knob" />
                        </button>
                      </div>
                    </div>
                  ) : null}
                  {childCountPreference && onResetChildChoices ? (
                    <KyumiMenuItem
                      closeOnClick={false}
                      onClick={() => setConfirmResetChoices(true)}
                      ref={resetChoicesRef}
                    >
                      Reset all to default
                    </KyumiMenuItem>
                  ) : null}
                </>
              )}
            </KyumiMntMenuContent>
          </KyumiMenu>
        ) : null}
        {showStructureTrigger && onOpenStructure ? (
          <button
            aria-label="Open project structure"
            className="mnt-browse-header__structure-trigger"
            onClick={onOpenStructure}
            ref={structureTriggerRef}
            type="button"
          >
            <KyumiIcon name="queue" />
            <span>Structure</span>
          </button>
        ) : null}
      </div>
    </header>
  )
}
