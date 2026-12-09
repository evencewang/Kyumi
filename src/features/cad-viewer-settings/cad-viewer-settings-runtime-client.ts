import type { FileSettings, PersonSettings } from '@kyumi-ai/cad-engine'

import {
  createCommandTransport,
  createSupabaseTransportAuthPort,
  type CommandTransport,
  type TransportFailure,
} from '@/features/_shared'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'

// cad-lab-port-v2 card 4.2 (R4-5A, D9, 27.7A): the CAD viewer's settings over the API of card 3.10.
// Per person: `GET`/`PATCH /cad-viewer-preferences/current` (the fields the person has set; an absent
// field is the viewer's default, 21.8C). Per person per file version: the `cad` key of
// `/file-versions/{id}/viewer-preferences`, merged field by field by the server (21.2C, 21.3A; PK7 A,
// R4-5A's own words). The keys are the lab viewer's own (its settings contract after card 2.11).
// Card 4.0b (56.2 A): the settings are typed as the package's own `PersonSettings` and `FileSettings`, checked once here
// as they come off the wire, so the viewer takes them as they are (no casts at `services.settings` or `settings.apply`).

// Every key of the package's types has a check here, and no other key does: a field the package adds or renames fails
// the typecheck here, and the key lists below are these tables' keys. Each check is the value's kind only; the lab
// normalises what it reads (preferences.js), so a value of the right kind that the lab does not know reads as its default.
type Check = (value: unknown) => boolean
const isBoolean: Check = (value) => typeof value === 'boolean'
const isNumber: Check = (value) => typeof value === 'number' && Number.isFinite(value)
const isString: Check = (value) => typeof value === 'string'
const isStringOrNull: Check = (value) => value === null || typeof value === 'string'
const isRecordValue: Check = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)
const isStringList: Check = (value) => Array.isArray(value) && value.every((item) => typeof item === 'string')

/** The person's fields (the API's CadViewerSettingsPatch; the package's PersonSettings). */
const PERSON_CHECKS: { readonly [K in keyof PersonSettings]-?: Check } = {
  mouseScheme: isString, inputDevice: isString, pivotChoice: isString, rotateStyle: isString, reverseZoom: isBoolean,
  transparentPicking: isBoolean, units: isString, precision: isString, openIn: isString, smoothCamera: isBoolean,
  orbitSpeed: isNumber, zoomSpeed: isNumber, keptLimit: isNumber, gdtStandard: isString, planeColours: isRecordValue,
  legs: isBoolean, runningDistance: isBoolean, traceLine: isBoolean, lineColour: isStringOrNull, tagPickNames: isBoolean,
  tagPartNames: isBoolean, snapping: isBoolean, snapKinds: isStringList,
  viewNames: isBoolean, viewPillOpen: isBoolean, partsTreeOpen: isBoolean, sideCardOpen: isBoolean,
  // Card 4.16 (batch 9): Measure's last mode (2.61, R4 4A) and the Keyboard choice (2.62, R1 6A). Neither clears:
  // the lab sends a word ('inspect', 'auto'), never null.
  measureMode: isString, keyboard: isString,
  // view-cube-axes (design.md 3): the view cube's arrows, X, Y, Z and Size slider value (-1 to 1).
  cubeArrows: isBoolean, cubeAxes: isBoolean, cubeSize: isNumber,
}

/** The per-file fields (the API's CadViewerFileSettingsPatch; the package's FileSettings). */
const FILE_CHECKS: { readonly [K in keyof FileSettings]-?: Check } = {
  displayMode: isString, modelColour: isStringOrNull, treeGround: isString, drawingsShown: isString, gdtShown: isBoolean,
  calloutsShown: isBoolean, density: (value) => value === null || isRecordValue(value),
}

export type CadViewerPersonKey = keyof PersonSettings
export type CadViewerFileKey = keyof FileSettings
export const CAD_VIEWER_PERSON_KEYS: readonly CadViewerPersonKey[] = Object.freeze(Object.keys(PERSON_CHECKS) as CadViewerPersonKey[])
export const CAD_VIEWER_FILE_KEYS: readonly CadViewerFileKey[] = Object.freeze(Object.keys(FILE_CHECKS) as CadViewerFileKey[])

/**
 * The lab's own value of every file key, for a file version that has saved none (the next model in one viewer takes
 * them, 2.11 D9): a copy of the lab's preferences.js DEFAULT_PREFERENCES (displayMode, drawingsShown, gdtShown,
 * calloutsShown, treeGround), the model colour Original (null) and no density. Up axis left the file settings
 * (view-cube-axes): Up and Front are the file revision's, shared (`@/features/cad-orientation`). A known survivor of the 2.19
 * removal list (CC169): the package exports no defaults and `applyFile` takes no null as "the lab's default", and a new
 * export would grow contract v1 and the final lab tip. Keep it in step with the lab's preferences.js.
 */
export const CAD_VIEWER_FILE_DEFAULTS: Readonly<Required<FileSettings>> = Object.freeze({
  displayMode: 'shaded-with-edges',
  modelColour: null,
  treeGround: 'transparent',
  drawingsShown: 'with-pin',
  gdtShown: true,
  calloutsShown: true,
  density: null,
})

/** The first reads and a file switch's read wait at most this long, then open on the lab's defaults (CC93). */
export const CAD_VIEWER_SETTINGS_READ_TIMEOUT_MS = 5_000

/** The person's saved settings: only the fields they have set (2.25 handover: a field never set is left out). */
export type CadViewerPersonSettings = Partial<PersonSettings>
/** One file version's saved Display and density: only the fields set. */
export type CadViewerFileSettings = Partial<FileSettings>
/** What a person patch sends to the API (the wire's names; values as the viewer keeps them). */
export type CadViewerPersonWire = Partial<Record<CadViewerPersonKey, unknown>>
/** What a file patch sends in the `cad` key (density as the API's text, model colour Original as null). */
export type CadViewerFileWire = Partial<Record<CadViewerFileKey, unknown>>

/** The one check (56.2 A): the known fields whose value is of the package's kind; any other is left out (the lab's
 * default). */
function checked<T extends object>(source: Record<string, unknown>, checks: Record<string, Check>): Partial<T> {
  const out: Record<string, unknown> = {}
  for (const [key, check] of Object.entries(checks)) {
    if (key in source && source[key] !== undefined && check(source[key])) out[key] = source[key]
  }
  return out as Partial<T>
}

/** A patch from the viewer or another tab, as the package's type: only the known fields of the right kind. */
export function checkedPersonSettings(source: Record<string, unknown>): CadViewerPersonSettings {
  return checked<PersonSettings>(source, PERSON_CHECKS)
}
export function checkedFileSettings(source: Record<string, unknown>): CadViewerFileSettings {
  return checked<FileSettings>(source, FILE_CHECKS)
}

export class CadViewerSettingsRuntimeError extends Error {
  readonly status: number | null
  readonly code: string

  constructor(message: string, status: number | null, code = 'cad_viewer_settings_failed') {
    super(message)
    this.name = 'CadViewerSettingsRuntimeError'
    this.status = status
    this.code = code
  }
}

function defaultTransport(): CommandTransport {
  return createCommandTransport({
    baseUrl: getBackendApiBaseUrl(),
    auth: createSupabaseTransportAuthPort(),
  })
}

function runtimeFailure(failure: TransportFailure): CadViewerSettingsRuntimeError {
  return new CadViewerSettingsRuntimeError(failure.message, failure.status, failure.code)
}

const isRecord = (value: unknown): value is Record<string, unknown> => (
  typeof value === 'object' && value !== null && !Array.isArray(value)
)

function pick<K extends string>(source: Record<string, unknown>, keys: readonly K[]): Partial<Record<K, unknown>> {
  const out: Partial<Record<K, unknown>> = {}
  for (const key of keys) if (key in source && source[key] !== undefined) out[key] = source[key]
  return out
}

// Density: the viewer keeps `{value, unit: 'kg/m3'}` (the lab's properties.js parseDensity); the API keeps
// a short string. The wire carries the number as text, always in kg/m³.
function densityToWire(value: unknown): string | undefined {
  if (!isRecord(value) || value.unit !== 'kg/m3') return undefined
  const number = Number(value.value)
  return Number.isFinite(number) && number > 0 ? String(number) : undefined
}
function densityFromWire(value: unknown): { value: number; unit: 'kg/m3' } | undefined {
  const number = Number(value)
  return typeof value === 'string' && Number.isFinite(number) && number > 0 ? { value: number, unit: 'kg/m3' } : undefined
}

// The fields whose default is "none" and which a null clears on the server (3.10b, 3.10c: the read then leaves the key
// out): the line colour (none picked, the line follows the theme), the density (none typed) and the model colour
// (the Display menu's Original).
export const CAD_VIEWER_CLEARABLE_PERSON_KEYS: readonly CadViewerPersonKey[] = ['lineColour']
export const CAD_VIEWER_CLEARABLE_FILE_KEYS: readonly CadViewerFileKey[] = ['density', 'modelColour']
/** The model colour's default, a mode rather than a colour: stored as no value. */
export const MODEL_COLOUR_ORIGINAL = 'original'

/** The fields a patch can carry to the API, and those it cannot: a null where the API keeps no empty value, and a
 * density it cannot write. Unknown keys are left out (the API forbids them). */
export function personPatchToWire(fields: Record<string, unknown>): { wire: CadViewerPersonWire; dropped: string[] } {
  const known = pick(fields, CAD_VIEWER_PERSON_KEYS)
  const wire: CadViewerPersonWire = {}
  const dropped: string[] = []
  for (const [key, value] of Object.entries(known)) {
    if (value === null && !CAD_VIEWER_CLEARABLE_PERSON_KEYS.includes(key as CadViewerPersonKey)) dropped.push(key)
    else wire[key as CadViewerPersonKey] = value
  }
  return { wire, dropped }
}

export function filePatchToWire(fields: Record<string, unknown>): { wire: CadViewerFileWire; dropped: string[] } {
  const known = pick(fields, CAD_VIEWER_FILE_KEYS)
  const wire: CadViewerFileWire = {}
  const dropped: string[] = []
  for (const [key, value] of Object.entries(known)) {
    let sent: unknown = value
    if (key === 'density') sent = value === null ? null : densityToWire(value)
    if (key === 'modelColour' && value === MODEL_COLOUR_ORIGINAL) sent = null
    if (sent === undefined || (sent === null && !CAD_VIEWER_CLEARABLE_FILE_KEYS.includes(key as CadViewerFileKey))) dropped.push(key)
    else wire[key as CadViewerFileKey] = sent
  }
  return { wire, dropped }
}

export function personFromWire(value: unknown): CadViewerPersonSettings {
  if (!isRecord(value) || !isRecord(value.settings)) {
    throw new CadViewerSettingsRuntimeError('The saved viewer settings are invalid.', 500, 'invalid_response')
  }
  return checkedPersonSettings(value.settings)
}

export function fileFromWire(value: unknown): CadViewerFileSettings {
  if (!isRecord(value) || !(value.viewer_prefs === null || value.viewer_prefs === undefined || isRecord(value.viewer_prefs))) {
    throw new CadViewerSettingsRuntimeError('The saved viewer settings are invalid.', 500, 'invalid_response')
  }
  const cad = isRecord(value.viewer_prefs) && isRecord(value.viewer_prefs.cad) ? value.viewer_prefs.cad : {}
  const out: Record<string, unknown> = { ...cad }
  if ('density' in out) {
    const density = densityFromWire(out.density)
    if (density) out.density = density
    else delete out.density
  }
  return checkedFileSettings(out)
}

export async function fetchCadViewerPersonSettings(
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
  { timeoutMs }: { timeoutMs?: number } = {},
): Promise<CadViewerPersonSettings> {
  const result = await transport.request<unknown>({
    method: 'GET', path: '/cad-viewer-preferences/current', signal, ...(timeoutMs ? { timeoutMs } : {}),
  })
  if (!result.ok) throw runtimeFailure(result)
  return personFromWire(result.data)
}

export async function patchCadViewerPersonSettings(
  fields: CadViewerPersonWire,
  transport: CommandTransport = defaultTransport(),
): Promise<CadViewerPersonSettings> {
  const result = await transport.request<unknown, CadViewerPersonWire>({
    method: 'PATCH', path: '/cad-viewer-preferences/current', body: fields,
  })
  if (!result.ok) throw runtimeFailure(result)
  return personFromWire(result.data)
}

export async function fetchCadViewerFileSettings(
  fileVersionId: string,
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
  { timeoutMs }: { timeoutMs?: number } = {},
): Promise<CadViewerFileSettings> {
  const result = await transport.request<unknown>({
    method: 'GET', path: `/file-versions/${encodeURIComponent(fileVersionId)}/viewer-preferences`, signal,
    ...(timeoutMs ? { timeoutMs } : {}),
  })
  if (!result.ok) throw runtimeFailure(result)
  return fileFromWire(result.data)
}

/** Only the `cad` key is sent: the server merges it field by field and keeps every other key. */
export async function patchCadViewerFileSettings(
  fileVersionId: string,
  fields: CadViewerFileWire,
  transport: CommandTransport = defaultTransport(),
): Promise<CadViewerFileSettings> {
  const body = { viewer_prefs: { cad: fields } }
  const result = await transport.request<unknown, typeof body>({
    method: 'PUT', path: `/file-versions/${encodeURIComponent(fileVersionId)}/viewer-preferences`, body,
  })
  if (!result.ok) throw runtimeFailure(result)
  return fileFromWire(result.data)
}
