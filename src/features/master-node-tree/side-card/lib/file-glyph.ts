// The glyph rule lives in the shared kernel (03c-1), so New part, the commit
// window and the side card read a file the same way; re-exported here so no
// caller moves.
export { fileGlyphName } from '@/features/_shared'
