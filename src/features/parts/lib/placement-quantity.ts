const QUANTITY_MAX = '2147483647'
const QUANTITY_MIN_ERROR = 'Enter a whole number of 1 or more.'
const QUANTITY_MAX_ERROR = 'Enter a quantity of 2,147,483,647 or less.'

export function parsePlacementQuantity(value: string): { quantity: number | null; error: string | null } {
  const digits = value.trim()
  if (!/^[0-9]+$/.test(digits) || !/[1-9]/.test(digits)) {
    return { quantity: null, error: QUANTITY_MIN_ERROR }
  }
  const normalized = digits.replace(/^0+/, '')
  if (normalized.length > QUANTITY_MAX.length
    || (normalized.length === QUANTITY_MAX.length && normalized > QUANTITY_MAX)) {
    return { quantity: null, error: QUANTITY_MAX_ERROR }
  }
  return { quantity: Number(normalized), error: null }
}
