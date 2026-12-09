import { useEffect, useRef, useState } from 'react'

/**
 * The error lines of one form, timed as the field family's G4A: a problem
 * shows when its field is left or on submit; one marked `onSubmitOnly` (an
 * empty field) waits for submit. A shown line re-checks on every keystroke
 * and goes the moment its field is valid; if the field turns invalid again
 * while typed in, the line waits until the field is left. Submit shows every
 * problem and focuses the first invalid field in the form.
 */
export function useFieldLines<F extends string>(
  problems: Partial<Record<F, string | null>>,
  onSubmitOnly: Partial<Record<F, boolean>> = {},
) {
  const [shown, setShown] = useState<ReadonlySet<F>>(() => new Set())
  const [focusRequest, setFocusRequest] = useState(0)
  // The submitted form (or the element holding the fields), whose first invalid field takes focus after a submit.
  const formRef = useRef<HTMLElement | null>(null)

  const fixed = [...shown].filter((field) => !problems[field])
  if (fixed.length > 0) setShown(new Set([...shown].filter((field) => !fixed.includes(field))))

  useEffect(() => {
    if (focusRequest === 0) return
    formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus()
  }, [focusRequest])

  const fields = Object.keys(problems) as F[]

  return {
    /** The line on show for a field, or null. */
    line: (field: F) => (shown.has(field) ? problems[field] ?? null : null),
    /** The field's blur handler. */
    leave: (field: F) => () => {
      if (problems[field] && !onSubmitOnly[field] && !shown.has(field)) {
        setShown((current) => new Set([...current, field]))
      }
    },
    /** Shows a field's line now (a server's refusal). */
    show: (field: F) => setShown((current) => new Set([...current, field])),
    /** On submit: shows every problem and focuses the form's first invalid
     *  field; true if any. */
    showAll: (form: HTMLElement) => {
      const failing = fields.filter((field) => problems[field])
      if (failing.length === 0) return false
      formRef.current = form
      setShown((current) => new Set([...current, ...failing]))
      setFocusRequest((count) => count + 1)
      return true
    },
  }
}
