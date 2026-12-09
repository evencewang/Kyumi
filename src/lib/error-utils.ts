type ErrorRecord = Record<string, unknown>

function readNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

function asErrorRecord(value: unknown): ErrorRecord | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as ErrorRecord
    : null
}

export function getErrorCode(error: unknown): string | null {
  const record = asErrorRecord(error)
  if (!record) return null

  const nested = asErrorRecord(record.error)

  return readNonEmptyString(record.code)
    ?? readNonEmptyString(nested?.code)
    ?? null
}

export function getErrorMessage(error: unknown, fallback = 'Something went wrong.'): string {
  if (error instanceof Error) {
    return readNonEmptyString(error.message) ?? fallback
  }

  if (typeof error === 'string') {
    return readNonEmptyString(error) ?? fallback
  }

  const record = asErrorRecord(error)
  if (!record) return fallback

  const nested = asErrorRecord(record.error)
  const message =
    readNonEmptyString(record.message)
    ?? readNonEmptyString(record.error_description)
    ?? readNonEmptyString(record.description)
    ?? readNonEmptyString(nested?.message)
  const details = readNonEmptyString(record.details) ?? readNonEmptyString(nested?.details)
  const hint = readNonEmptyString(record.hint) ?? readNonEmptyString(nested?.hint)

  const parts = [message, details].filter((part, index, all) => part && all.indexOf(part) === index)
  if (parts.length > 0) {
    return hint && !parts.includes(hint)
      ? `${parts.join(' ')} Hint: ${hint}`
      : parts.join(' ')
  }

  return fallback
}

export function toAppError(error: unknown, fallback = 'Something went wrong.'): Error {
  if (error instanceof Error && readNonEmptyString(error.message)) {
    return error
  }

  const wrapped = new Error(getErrorMessage(error, fallback)) as Error & {
    code?: string
    cause?: unknown
  }
  wrapped.name = 'KyumiError'

  const code = getErrorCode(error)
  if (code) wrapped.code = code
  wrapped.cause = error

  return wrapped
}
