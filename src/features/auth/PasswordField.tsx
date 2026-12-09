import { useState, type ComponentProps } from 'react'
import { Eye, EyeOff } from 'lucide-react'

import { KyumiIconButton } from '@/components/ui/kyumi-actions'
import { KyumiInput } from '@/components/ui/kyumi-forms'

import './auth-card.css'

interface PasswordFieldProps extends Omit<ComponentProps<'input'>, 'type'> {
  visibilityLabel?: string
}

/** The shared input with its show and hide toggle at the end. */
export function PasswordField({
  disabled,
  visibilityLabel = 'password',
  ...props
}: PasswordFieldProps) {
  const [isVisible, setIsVisible] = useState(false)
  const action = isVisible ? 'Hide' : 'Show'

  return (
    <div className="k-password-field">
      <KyumiInput
        {...props}
        type={isVisible ? 'text' : 'password'}
        disabled={disabled}
      />
      <KyumiIconButton
        aria-pressed={isVisible}
        className="k-password-field__toggle"
        disabled={disabled}
        label={`${action} ${visibilityLabel}`}
        onClick={() => setIsVisible((visible) => !visible)}
        type="button"
      >
        {isVisible ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
      </KyumiIconButton>
    </div>
  )
}
