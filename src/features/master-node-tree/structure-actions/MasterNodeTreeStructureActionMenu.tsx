import type { MasterNodeTreeActionCapability, MasterNodeTreeActionId } from './types'

export function MasterNodeTreeStructureActionMenu({
  actions,
  ariaLabel,
  onAction,
}: {
  actions: readonly MasterNodeTreeActionCapability[]
  ariaLabel: string
  onAction: (action: MasterNodeTreeActionId) => void
}) {
  return (
    <div aria-label={ariaLabel} className="k-mnt-structure-actions" role="menu">
      {actions.filter((action) => action.visible).map((action) => {
        const enabled = action.availability === 'enabled'
        return (
          <button
            className="k-mnt-structure-actions__item"
            disabled={!enabled}
            key={action.id}
            onClick={() => {
              if (enabled) onAction(action.id)
            }}
            role="menuitem"
            title={action.disabledReason ?? undefined}
            type="button"
          >
            <span>{action.label}</span>
            {action.disabledReason ? (
              <small>{action.disabledReason}</small>
            ) : null}
          </button>
        )
      })}
    </div>
  )
}
