// Annotation query/mutation hooks shared across workspace feature slices
// (threads + their backing annotations). Part of the shared kernel; consumed
// via the @/features/_shared barrel. See docs/architecture/workspace-feature-slices.md.
export * from './use-issues'
export * from './project-comment-target-cache'
export * from './part-tree-cache-keys'
export * from './occurrence-path'
export * from './occurrence-projection'
