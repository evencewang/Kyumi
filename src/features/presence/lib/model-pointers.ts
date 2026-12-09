/**
 * 3D pointers between the CAD viewer and the wire (add-live-presence D7, D12; spec live-cursors). The viewer reports
 * where this tab's pointer is on the model and draws the others' pointers; these turn one into the other. Pure.
 */
import { readCursor, type Cursor3d } from '@kyumi-ai/realtime-protocol'
import type { ModelPointerReport, ModelRemotePointer, RemoteCursor } from '../types'

/**
 * This tab's pointer report as a 3D cursor on file version `fv`, or null when it is off the model. A part path or
 * generation the wire does not carry (too long, or not printable ASCII) is left out rather than refused by the relay:
 * the receivers then place the model point.
 */
export function cursorFromPointerReport(report: ModelPointerReport | null, fv: string): Cursor3d | null {
  if (!report) return null
  const withPart: Cursor3d = {
    surf: '3d',
    fv,
    gen: report.generation,
    w: report.pointMm,
    ...(report.partId ? { part: report.partId } : {}),
    ...(report.partId && report.entity ? { k: report.entity.kind, i: report.entity.index } : {}),
    ...(report.partId && report.pointLocalMm ? { pl: report.pointLocalMm } : {}),
  }
  const candidates: Cursor3d[] = [withPart, { surf: '3d', fv, gen: report.generation, w: report.pointMm }, { surf: '3d', fv, gen: null, w: report.pointMm }]
  return candidates.find((candidate) => readCursor(candidate)) ?? null
}

/** The others' 3D cursors as the viewer draws them. */
export function remotePointersFrom(cursors: readonly RemoteCursor[]): ModelRemotePointer[] {
  const pointers: ModelRemotePointer[] = []
  for (const { key, label, color, cursor } of cursors) {
    if (cursor.surf !== '3d') continue
    const part = cursor.part ?? null
    pointers.push({
      key,
      label,
      colour: color,
      generation: cursor.gen,
      partId: part,
      entity: part && cursor.k !== undefined && cursor.i !== undefined ? { kind: cursor.k, index: cursor.i } : null,
      pointLocalMm: part && cursor.pl ? cursor.pl : null,
      pointMm: cursor.w,
    })
  }
  return pointers
}

/** Whether two lists draw the same: the same senders, labels and cursor frames, in order. */
export function sameRemoteCursors(a: readonly RemoteCursor[], b: readonly RemoteCursor[]): boolean {
  if (a.length !== b.length) return false
  return a.every((entry, index) => {
    const other = b[index]
    return entry.key === other.key && entry.cursor === other.cursor && entry.label === other.label && entry.color === other.color
  })
}
