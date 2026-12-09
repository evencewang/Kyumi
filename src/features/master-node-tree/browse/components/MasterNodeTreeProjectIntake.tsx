import { useId } from 'react'

import { KyumiButton } from '@/components/ui/kyumi-actions'
import { KyumiMntMenuContent } from '@/components/ui/kyumi-mnt-overlays'
import {
  KyumiMenu,
  KyumiMenuItem,
  KyumiMenuTrigger,
} from '@/components/ui/kyumi-overlays'
import { KyumiIcon } from '@/design-system'
import type { MasterNodeTreeActionCapability } from '../../structure-actions'
import { MasterNodeTreeKindGlyph } from './MasterNodeTreeKindGlyph'

/**
 * The rail's foot: "Add Component" opens the stack of three tiles, New part ·
 * New sub-assembly · Use existing component (R216), with no explanatory text.
 * The surface resolves where the node lands before any tile is pressed.
 */
export function MasterNodeTreeRailProjectActions({
  createAction,
  onCreate,
  useExistingAction,
  onUseExisting,
}: {
  createAction?: MasterNodeTreeActionCapability
  onCreate?: (kind: 'part' | 'assembly') => void
  useExistingAction?: MasterNodeTreeActionCapability
  onUseExisting?: () => void
}) {
  const createReasonId = useId()
  const canCreate = createAction?.availability === 'enabled'
  const canUseExisting = useExistingAction?.visible && useExistingAction.availability === 'enabled'
  return (
    <div aria-label="Project actions" className="mnt-browse-rail__footer">
      {createAction?.visible && onCreate ? (
        <div className="mnt-browse-rail__footer-action">
          <KyumiMenu>
            <KyumiMenuTrigger
              aria-describedby={createAction.disabledReason ? createReasonId : undefined}
              disabled={!canCreate && !canUseExisting}
              render={<KyumiButton className="mnt-browse-rail__add" variant="secondary" />}
            >
              <KyumiIcon name="plus" />
              Add Component
            </KyumiMenuTrigger>
            <KyumiMntMenuContent
              align="start"
              aria-label="Add Component"
              className="mnt-browse-rail__add-menu"
              side="top"
            >
              <KyumiMenuItem disabled={!canCreate} onClick={() => onCreate('part')}>
                <MasterNodeTreeKindGlyph kind="part" />
                New part
              </KyumiMenuItem>
              <KyumiMenuItem disabled={!canCreate} onClick={() => onCreate('assembly')}>
                <MasterNodeTreeKindGlyph kind="component" />
                New sub-assembly
              </KyumiMenuItem>
              {useExistingAction?.visible && onUseExisting ? (
                <KyumiMenuItem disabled={!canUseExisting} onClick={onUseExisting}>
                  <KyumiIcon name="connector" />
                  Use existing component
                </KyumiMenuItem>
              ) : null}
            </KyumiMntMenuContent>
          </KyumiMenu>
          {createAction.disabledReason ? (
            <small className="mnt-project-action__reason" id={createReasonId}>
              {createAction.disabledReason}
            </small>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
