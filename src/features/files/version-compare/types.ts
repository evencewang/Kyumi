export type FileKind = 'pdf' | 'image' | 'cad'

export function resolveFileKind(fileName: string, mimeType?: string): FileKind {
  const ext = fileName.split('.').pop()?.toLowerCase() ?? ''
  if (ext === 'dwg' || ext === 'dxf') return 'cad'
  if (mimeType?.startsWith('image/') || ['png', 'jpg', 'jpeg', 'webp'].includes(ext)) return 'image'
  return 'pdf'
}
