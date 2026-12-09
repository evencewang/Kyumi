/**
 * The New draft window's skip line (03b, `picked.js` `skipLine`, skB): only
 * when Becomes skips numbers past the latest release.
 */
export function newDraftSkipLine(latest: number, to: number): string {
  if (!(to > latest + 1)) return ''
  const first = latest + 1
  const last = to - 1
  const list = last === first ? `Rev ${first}` : last === first + 1 ? `Rev ${first} and ${last}` : `Rev ${first} to ${last}`
  return `Skips ${list}.`
}
