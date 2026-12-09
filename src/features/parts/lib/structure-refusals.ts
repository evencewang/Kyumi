/** A refused structure command's code, upper-cased as the preview's blockers read. */
export function refusalCode(error: unknown): string | null {
  return error && typeof error === 'object' && 'code' in error
    ? String((error as { code: unknown }).code).toLocaleUpperCase()
    : null
}

/** The command may have landed: the next press sends the same command again. */
export function lostAnswer(error: unknown): boolean {
  return Boolean(error && typeof error === 'object'
    && (error as { certainty?: unknown }).certainty === 'uncertain')
}
