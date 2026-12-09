import { useId } from 'react'

import { KyumiFieldSlot, KyumiInput } from '@/components/ui/kyumi-forms'

import {
  INVITE_LIFETIME_UNITS,
  inviteLifetimeUnitLabel,
  type InviteLifetimeUnit,
} from './lib/invite-lifetime'

/**
 * "Link expires in [number] [unit]" on the organization invite card (#126). The
 * caller holds the raw number and the unit and reads them with
 * `readInviteLifetime` when it sends.
 */
export function InviteLifetimeField({
  value,
  unit,
  error,
  disabled,
  onBlur,
  onValueChange,
  onUnitChange,
}: {
  value: string
  unit: InviteLifetimeUnit
  error?: string | null
  disabled?: boolean
  /** Called when the number or the unit is left (the field family's G4A). */
  onBlur?: () => void
  onValueChange: (value: string) => void
  onUnitChange: (unit: InviteLifetimeUnit) => void
}) {
  const id = useId()
  const errorId = `${id}-error`
  const count = Number(value.trim())

  return (
    <div className="k-field">
      <label className="k-field__label" htmlFor={id}>
        Link expires in
      </label>
      <div className="flex gap-2">
        <KyumiInput
          aria-describedby={error ? errorId : undefined}
          aria-invalid={error ? true : undefined}
          autoComplete="off"
          className="w-20"
          disabled={disabled}
          id={id}
          inputMode="numeric"
          onBlur={onBlur}
          onChange={(event) => onValueChange(event.target.value)}
          value={value}
        />
        <select
          aria-label="Expiry unit"
          className="k-input min-w-0 flex-1"
          disabled={disabled}
          onBlur={onBlur}
          onChange={(event) => onUnitChange(event.target.value as InviteLifetimeUnit)}
          value={unit}
        >
          {INVITE_LIFETIME_UNITS.map((option) => (
            <option key={option} value={option}>
              {inviteLifetimeUnitLabel(option, count)}
            </option>
          ))}
        </select>
      </div>
      <KyumiFieldSlot error={error} id={errorId} />
    </div>
  )
}
