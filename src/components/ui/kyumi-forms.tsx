import { Checkbox } from '@base-ui/react/checkbox'
import type { CheckboxRootProps } from '@base-ui/react/checkbox'
import { Check } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import type { ComponentProps, KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react'

import { Input } from '@/components/ui/input'
import { KyumiIcon, type KyumiGlyphName } from '@/design-system'
import { cn } from '@/lib/utils'

export type KyumiInputProps = ComponentProps<typeof Input>

export function KyumiInput({ className, ...props }: KyumiInputProps) {
  return <Input className={cn('k-input', className)} data-kyumi="input" {...props} />
}

export type KyumiFieldProps = KyumiInputProps & {
  error?: string
  helpText?: string
  label: string
  /** Renders a quiet "(optional)" after the label. */
  optional?: boolean
  /** A value offered under the field as a "Use 'X'" chip (G3A). Nothing
   *  fills by itself: the chip fills and selects the field, and hides once the
   *  field has text. */
  suggestion?: string
  /** Called with the suggestion when its chip is used. A controlled field
   *  sets its value here; an uncontrolled one is filled directly. */
  onUseSuggestion?: (value: string) => void
}

/** The Enter key mark that ends a dialog's primary button (EKB): the return
 *  arrow drawn at 9px so it sits centred in the key, aria-hidden. */
export const ENTER_KEYCAP = (
  <svg aria-hidden="true" height="9" viewBox="0 0 10 10" width="9">
    <path
      d="M8.5 1.5v3.25a1 1 0 0 1-1 1H2"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.4"
    />
    <path
      d="M4 3.75 2 5.75l2 2"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.4"
    />
  </svg>
)

// Inputs that are not single-line text fields keep Enter for themselves.
const KEEPS_OWN_ENTER = new Set(['button', 'checkbox', 'file', 'image', 'radio', 'reset', 'submit'])

/**
 * A keydown handler for a dialog or form: Enter in a single-line field presses
 * the primary button, and Cmd or Ctrl with Enter does from any control (a
 * textarea included). Plain Enter on a button, checkbox or textarea keeps its
 * own action. With `textareaEnter` (the up-rev windows only, Jimmy 7 Oct),
 * plain Enter in a textarea presses the primary too, and Shift+Enter adds a
 * line.
 */
export function pressPrimaryOnEnter<T extends HTMLElement>(
  press: (event: ReactKeyboardEvent<T>) => void,
  options: { textareaEnter?: boolean } = {},
) {
  return (event: ReactKeyboardEvent<T>) => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.defaultPrevented) return
    const chord = event.metaKey || event.ctrlKey
    const inField = event.target instanceof HTMLInputElement && !KEEPS_OWN_ENTER.has(event.target.type)
    const inTextarea = Boolean(options.textareaEnter) && event.target instanceof HTMLTextAreaElement && !event.shiftKey
    if (!chord && !inField && !inTextarea) return
    event.preventDefault()
    press(event)
  }
}

/** The error line's 12px mark: a filled circle with an exclamation. */
export function FieldAlertGlyph() {
  return (
    <svg aria-hidden="true" fill="currentColor" focusable="false" viewBox="0 0 16 16">
      <path
        d="M8 1.4a6.6 6.6 0 1 1 0 13.2A6.6 6.6 0 0 1 8 1.4zM7.2 4.3v5h1.6v-5zm0 6.2v1.6h1.6v-1.6z"
        fillRule="evenodd"
      />
    </svg>
  )
}

function hasText(value: unknown) {
  return value !== undefined && value !== null && String(value).length > 0
}

/**
 * The message slot under a field (G4A): the error line with its 12px mark,
 * opening in 140ms and gone at once when cleared. The line's id is what the
 * field names in `aria-describedby`; the slot reads politely. A warning
 * (`tone="warning"`) takes the same shape in amber and never blocks.
 */
export function KyumiFieldSlot({
  id,
  error,
  tone = 'error',
}: {
  id: string
  error?: string | null
  tone?: 'error' | 'warning'
}) {
  return (
    <div className={cn('k-field__slot', error && 'is-open')}>
      <div aria-live="polite">
        {error ? (
          <p className={cn('k-field__message', `k-field__message--${tone}`)} id={id}>
            <FieldAlertGlyph />
            <span>{error}</span>
          </p>
        ) : null}
      </div>
    </div>
  )
}

/**
 * The "Use 'X'" chip under a field (G3A). Nothing fills by itself: the
 * caller fills and selects its field when the chip is used.
 */
export function KyumiSuggestionChip({
  value,
  onUse,
  accessibleName,
  title,
  glyph = 'drawing',
}: {
  value: string
  onUse: () => void
  /** The chip's name read aloud, when it should say more than its text. */
  accessibleName?: string
  title?: string
  /** The chip's glyph: the drawing by default, the up-rev arrow in the New draft window (03b). */
  glyph?: KyumiGlyphName
}) {
  return (
    <div className="k-field__suggestion">
      <button
        aria-label={accessibleName}
        className="k-suggestion-chip"
        onClick={onUse}
        title={title}
        type="button"
      >
        <KyumiIcon name={glyph} />
        <span className="k-suggestion-chip__text">
          Use ‘<b>{value}</b>’
        </span>
      </button>
    </div>
  )
}

export function KyumiField({
  'aria-describedby': describedBy,
  defaultValue,
  error,
  helpText,
  id,
  label,
  onChange,
  onUseSuggestion,
  optional,
  suggestion,
  value,
  ...inputProps
}: KyumiFieldProps) {
  const generatedId = useId()
  const inputId = id ?? `kyumi-field-${generatedId}`
  const inputRef = useRef<HTMLInputElement>(null)
  const [uncontrolledHasText, setUncontrolledHasText] = useState(() => hasText(defaultValue))
  const selectAfterUse = useRef(false)
  const errorId = error ? `${inputId}-error` : undefined
  const hintId = helpText ? `${inputId}-hint` : undefined
  const describedByIds = [errorId, hintId, describedBy].filter(Boolean).join(' ') || undefined
  const fieldHasText = value !== undefined ? hasText(value) : uncontrolledHasText
  const showSuggestion = Boolean(suggestion) && !fieldHasText

  // After a chip fills the field, the next commit focuses and selects it.
  useEffect(() => {
    if (!selectAfterUse.current) return
    selectAfterUse.current = false
    inputRef.current?.focus()
    inputRef.current?.select()
  })

  const applySuggestion = () => {
    if (!suggestion) return
    if (value === undefined && inputRef.current) {
      inputRef.current.value = suggestion
      setUncontrolledHasText(true)
    }
    selectAfterUse.current = true
    onUseSuggestion?.(suggestion)
  }

  return (
    <div className="k-field">
      <label className="k-field__label" htmlFor={inputId}>
        {label}
        {optional ? (
          <>
            {' '}
            <span className="k-field__optional">(optional)</span>
          </>
        ) : null}
      </label>
      <KyumiInput
        aria-describedby={describedByIds}
        aria-invalid={error ? true : undefined}
        defaultValue={defaultValue}
        id={inputId}
        onChange={(event) => {
          if (value === undefined) setUncontrolledHasText(event.currentTarget.value.length > 0)
          onChange?.(event)
        }}
        ref={inputRef}
        value={value}
        {...inputProps}
      />
      <div className={cn('k-field__slot', (error || helpText) && 'is-open')}>
        <div aria-live="polite">
          {error ? (
            <p className="k-field__message k-field__message--error" id={errorId}>
              <FieldAlertGlyph />
              <span>{error}</span>
            </p>
          ) : null}
          {helpText ? (
            <p className="k-field__message" hidden={Boolean(error)} id={hintId}>
              {helpText}
            </p>
          ) : null}
        </div>
      </div>
      {showSuggestion && suggestion ? (
        <KyumiSuggestionChip onUse={applySuggestion} value={suggestion} />
      ) : null}
    </div>
  )
}

export type KyumiCheckboxProps = CheckboxRootProps & {
  label: ReactNode
}

export function KyumiCheckbox({ className, label, ...props }: KyumiCheckboxProps) {
  return (
    <label className={cn('k-checkbox-label', props.disabled && 'k-checkbox-label--disabled')}>
      <span className="k-checkbox-hit">
        <Checkbox.Root className={cn('k-checkbox', className)} {...props}>
          <Checkbox.Indicator className="k-checkbox__indicator">
            <Check aria-hidden="true" />
          </Checkbox.Indicator>
        </Checkbox.Root>
      </span>
      <span>{label}</span>
    </label>
  )
}
