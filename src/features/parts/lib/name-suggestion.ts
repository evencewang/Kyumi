/**
 * The New part window's suggestions from a file's name (02a, G3A): a "Use
 * 'Name'" chip under Name and a "Use 'SW-417'" chip under Part number. Nothing
 * fills by itself; this only works out what the chips offer.
 *
 * Cleaning (forms research 6): known extensions and wrappers go (`.step.zip`),
 * copy markers ("Copy of", "(1)", "- Copy"), a version, revision or final
 * tail joined by `_` or `-` (`_v2`, `-rev3`, `_RevB`, `_r2`, `_final`; a spaced
 * word such as Engine V8 stays), a date tail; a drawing also drops a DWG /
 * drawing / sheet word. Underscores become spaces only when the name has
 * none. Case stays as written. A CAD default such as Part1 gives nothing.
 *
 * Split (Jimmy, 5 Oct): a first word that is a part number, letters-hyphen-2+
 * digits with optional more `-digit` groups (SW-418, AF-100-02) or hyphen-
 * joined digit groups (100-2034-01), followed by the end, a space, `_` or `-`,
 * is offered under Part number; the rest is the name. No hyphen, no split
 * (M3x10, V12, A380 stay in the name).
 */

export type SuggestionSource = 'model' | 'drawing'

export interface FileNameSuggestion {
  /** The Name chip's value, or null when nothing is left to offer. */
  name: string | null
  /** The Part number chip's value, or null when the name starts with none. */
  number: string | null
}

/** Wrapper extensions taken off before the file's own (`Bracket.step.zip`). */
const WRAPPER_EXTENSIONS = new Set(['zip', 'gz', 'bak', 'tmp', '7z', 'rar'])
/** The CAD and drawing extensions a name may end in; any other dot stays (M6.5 Spacer). */
const FILE_EXTENSIONS = new Set([
  'step', 'stp', 'sldprt', 'sldasm', 'slddrw', 'iges', 'igs', 'x_t', 'x_b', 'stl',
  'pdf', 'png', 'jpg', 'jpeg', 'dwg', 'dxf',
])
const SEPARATOR = '[\\s_.-]+'
/** How a version, revision or final word joins the name: `_` or `-` only. */
const VERSION_JOIN = '\\s*[_-][\\s_-]*'
/** A CAD tool's default name: no real name to offer. */
const CAD_DEFAULT = /^(part|assem|assembly|drawing|draft|sheet|untitled|new part)\s*\d*$/i
/** A leading part number, then the end or a separator. */
const LEADING_PART_NUMBER = /^((?:[a-z]+-\d{2,}(?:-\d+)*)|(?:\d+(?:-\d+)+))(?=$|[\s_-])/i
/** The Name field's maxLength. */
const NAME_LIMIT = 255

const TAILS: readonly RegExp[] = [
  /\s*\(\d+\)$/, // Bracket (1)
  /\s*-\s*copy(\s*\d+)?$/i, // Bracket - Copy
  /[\s_]copy$/i, // Bracket copy
  // Version, revision and final words only when joined by `_` or `-`: a
  // spaced word is part of the name (Engine V8, Bearing R8, Bike Revo).
  new RegExp(`${VERSION_JOIN}v\\d+$`, 'i'), // Bracket_v2
  new RegExp(`${VERSION_JOIN}rev\\s?(\\d+|[A-Z])$`, 'i'), // Bracket-rev3, Bracket_RevB
  new RegExp(`${VERSION_JOIN}r\\d+$`, 'i'), // Bracket_r2
  new RegExp(`${VERSION_JOIN}final$`, 'i'), // Bracket_final
  new RegExp(`${SEPARATOR}\\d{4}[-_.]?\\d{2}[-_.]?\\d{2}$`), // Bracket_2026-10-04
]
const DRAWING_TAIL = new RegExp(`${SEPARATOR}(dwg|drw|drawing|sheet)$`, 'i') // Bracket_DWG

/** The file's name cleaned to a name, or null when nothing real is left. */
export function cleanFileName(fileName: string, source: SuggestionSource): string | null {
  let name = fileName.normalize('NFC').trim()
  // Known extensions only, any case, wrappers first.
  for (;;) {
    const match = /\.([A-Za-z0-9_]+)$/.exec(name)
    if (!match) break
    const extension = match[1]!.toLowerCase()
    if (!WRAPPER_EXTENSIONS.has(extension) && !FILE_EXTENSIONS.has(extension)) break
    name = name.slice(0, -match[0].length)
  }
  name = name.replace(/^copy of\s+/i, '')
  const tails = source === 'drawing' ? [...TAILS, DRAWING_TAIL] : TAILS
  let before: string
  do {
    before = name
    for (const tail of tails) name = name.replace(tail, '')
  } while (name !== before)
  // Underscores read as spaces only when the name has no spaces of its own.
  if (!/\s/.test(name)) name = name.replace(/_+/g, ' ')
  name = name.replace(/\s+/g, ' ').replace(/^[\s._-]+|[\s._-]+$/g, '')
  if (!name || CAD_DEFAULT.test(name)) return null
  if (name.length > NAME_LIMIT) {
    name = name.slice(0, NAME_LIMIT)
    const space = name.lastIndexOf(' ')
    if (space > 200) name = name.slice(0, space)
  }
  return name
}

/** A cleaned name split into its leading part number and the rest. */
export function splitPartNumber(cleaned: string): FileNameSuggestion {
  const match = LEADING_PART_NUMBER.exec(cleaned)
  if (!match) return { name: cleaned, number: null }
  const number = match[1]!
  const rest = cleaned.slice(number.length).replace(/^[\s_-]+|[\s_-]+$/g, '')
  return { name: rest && !CAD_DEFAULT.test(rest) ? rest : null, number }
}

/** What a file's name offers, or null when it offers nothing. */
export function suggestFromFileName(fileName: string, source: SuggestionSource): FileNameSuggestion | null {
  const cleaned = cleanFileName(fileName, source)
  if (!cleaned) return null
  const split = splitPartNumber(cleaned)
  return split.name || split.number ? split : null
}

/**
 * The suggestion for the window's files: the model's name when a model is in
 * (both in included), else the drawing's.
 */
export function suggestFromFiles(
  files: readonly { slot: SuggestionSource; name: string }[],
): (FileNameSuggestion & { from: string }) | null {
  const source = files.find((file) => file.slot === 'model') ?? files.find((file) => file.slot === 'drawing')
  if (!source) return null
  const suggestion = suggestFromFileName(source.name, source.slot)
  return suggestion ? { ...suggestion, from: source.name } : null
}
