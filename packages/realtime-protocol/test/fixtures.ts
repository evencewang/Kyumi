import { readFileSync } from 'node:fs'

/** Reads a committed fixture next to the package (tests only). */
export function readFixture<T>(name: string): T {
  return JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8')) as T
}
