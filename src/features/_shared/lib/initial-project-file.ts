export type InitialProjectFileType = 'pdf' | 'image' | 'cad'

export const INITIAL_PROJECT_FILE_EXTENSIONS = {
  pdf: ['.pdf'],
  image: ['.png', '.jpg', '.jpeg'],
  cad: ['.step', '.stp'],
} as const

export const INITIAL_PROJECT_FILE_ACCEPT = Object.values(INITIAL_PROJECT_FILE_EXTENSIONS)
  .flat()
  .join(',')

/** The New project wizard takes the assembly as a STEP file only (R139). */
export const PROJECT_ASSEMBLY_FILE_ACCEPT = INITIAL_PROJECT_FILE_EXTENSIONS.cad.join(',')

export function isProjectAssemblyFile(file: File): boolean {
  const name = file.name.trim().toLowerCase()
  return INITIAL_PROJECT_FILE_EXTENSIONS.cad.some((extension) => name.endsWith(extension))
}

/**
 * The filename extension decides, for every family. The server checks the
 * extension against the declared `file_type`, so a `.step` whose browser MIME
 * happens to be `application/pdf` or `image/*` must still be reserved as CAD.
 * A browser MIME is only consulted for a name that carries no listed extension.
 */
export function initialProjectFileType(file: File): InitialProjectFileType | null {
  const name = file.name.trim().toLowerCase()
  for (const [fileType, extensions] of Object.entries(INITIAL_PROJECT_FILE_EXTENSIONS)) {
    if (extensions.some((extension) => name.endsWith(extension))) {
      return fileType as InitialProjectFileType
    }
  }
  if (file.type === 'application/pdf') return 'pdf'
  if (file.type.startsWith('image/')) return 'image'
  return null
}
