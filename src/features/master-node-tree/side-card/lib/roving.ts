import type { KeyboardEvent } from 'react'

/**
 * The arrow keys on a rung of tabs or radios: the index the press moves to,
 * or null when the key is not one of the four. The caller focuses that one
 * and selects it, which is what both roles ask for (G4 fix 13). The bucket
 * pill, the issue view's faces and the Tasks filter all read it.
 */
export function rovingIndex(
  event: KeyboardEvent<HTMLElement>,
  current: number,
  length: number,
): number | null {
  const key = event.key
  if (key !== 'ArrowLeft' && key !== 'ArrowRight' && key !== 'Home' && key !== 'End') return null
  event.preventDefault()
  if (key === 'Home') return 0
  if (key === 'End') return length - 1
  return (current + (key === 'ArrowRight' ? 1 : -1) + length) % length
}
