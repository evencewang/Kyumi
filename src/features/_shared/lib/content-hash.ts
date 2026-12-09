/** Return the lowercase SHA-256 used by upload reservations and file versions. */
export async function sha256Hex(content: Blob): Promise<string> {
  if (!globalThis.crypto?.subtle) {
    throw new Error('SHA-256 is not available in this browser.')
  }
  const buffer = typeof content.arrayBuffer === 'function'
    ? await content.arrayBuffer()
    : await new Promise<ArrayBuffer>((resolve, reject) => {
        const reader = new FileReader()
        reader.addEventListener('load', () => {
          if (reader.result instanceof ArrayBuffer) resolve(reader.result)
          else reject(new Error('The selected file could not be read.'))
        })
        reader.addEventListener('error', () => reject(
          reader.error ?? new Error('The selected file could not be read.'),
        ))
        reader.readAsArrayBuffer(content)
      })
  const bytes = Uint8Array.from(new Uint8Array(buffer))
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}
