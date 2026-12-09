export interface SseFrame {
  event: string
  data: string
  id?: string
  retry?: number
}

export class SseFrameParser {
  private readonly decoder = new TextDecoder()
  private buffer = ''

  feed(chunk: Uint8Array): SseFrame[] {
    this.buffer += this.decoder.decode(chunk, { stream: true })
    return this.drain(false)
  }

  finish(): SseFrame[] {
    this.buffer += this.decoder.decode()
    return this.drain(true)
  }

  private drain(flush: boolean): SseFrame[] {
    const frames: SseFrame[] = []
    while (true) {
      const separator = findFrameSeparator(this.buffer)
      if (!separator) break
      const block = this.buffer.slice(0, separator.index)
      this.buffer = this.buffer.slice(separator.index + separator.length)
      const frame = parseFrame(block)
      if (frame) frames.push(frame)
    }
    if (flush && this.buffer) {
      const frame = parseFrame(this.buffer)
      this.buffer = ''
      if (frame) frames.push(frame)
    }
    return frames
  }
}

function findFrameSeparator(value: string): { index: number; length: number } | null {
  const matches = [
    { index: value.indexOf('\r\n\r\n'), length: 4 },
    { index: value.indexOf('\n\n'), length: 2 },
    { index: value.indexOf('\r\r'), length: 2 },
  ].filter((match) => match.index >= 0)
  if (matches.length === 0) return null
  return matches.reduce((earliest, match) => (
    match.index < earliest.index ? match : earliest
  ))
}

function parseFrame(block: string): SseFrame | null {
  let event = 'message'
  let id: string | undefined
  let retry: number | undefined
  const data: string[] = []

  for (const line of block.split(/\r\n|\n|\r/)) {
    if (!line || line.startsWith(':')) continue
    const colon = line.indexOf(':')
    const field = colon < 0 ? line : line.slice(0, colon)
    const rawValue = colon < 0 ? '' : line.slice(colon + 1)
    const value = rawValue.startsWith(' ') ? rawValue.slice(1) : rawValue
    if (field === 'event') event = value || 'message'
    if (field === 'data') data.push(value)
    if (field === 'id' && !value.includes('\0')) id = value
    if (field === 'retry' && /^\d+$/.test(value)) retry = Number(value)
  }

  if (data.length === 0) return null
  return { event, data: data.join('\n'), ...(id === undefined ? {} : { id }), ...(retry === undefined ? {} : { retry }) }
}
