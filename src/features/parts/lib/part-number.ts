import type { StructureReadDefinition } from './occurrences'

/**
 * The line a taken number shows, typed live and refused by the server alike
 * (R200, R207): the server's own §6 words, so the dialog says the same thing
 * before and after the command (R341).
 */
export const PART_NUMBER_TAKEN_COPY = 'That part number is already used in this project.'

/** The server compares numbers trimmed and without case. */
export function normalizePartNumber(value: string): string {
  return value.trim().toLocaleLowerCase()
}

/**
 * Whether another live node of the project already holds this number, read
 * from the tree the person is looking at. A removed node's number is free
 * again (R248). The server stays the judge.
 */
export function isPartNumberTakenInTree(
  definitions: readonly (Pick<StructureReadDefinition, 'partId' | 'partNumber'> & { archived?: boolean })[],
  value: string,
  exceptPartId?: string,
): boolean {
  const number = normalizePartNumber(value)
  if (!number) return false
  return definitions.some((definition) => (
    definition.partId !== exceptPartId
    && !definition.archived
    && definition.partNumber !== null
    && normalizePartNumber(definition.partNumber) === number
  ))
}
