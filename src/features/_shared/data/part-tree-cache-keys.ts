/**
 * The three cache keys for Part data, in the one place every feature can reach.
 *
 * The `part-tree` namespace holds two unrelated shapes: a Part's own detail is
 * `['part-tree', partId]`, and the project's containment tree is
 * `['part-tree', 'project', projectId]`. Neither is a prefix of the other, so
 * naming one never covers the other — and TanStack Query does not complain
 * about an invalidation that matches nothing, it simply does not invalidate.
 * Every instance of that bug has looked correct in review.
 *
 * They live in the kernel rather than in `features/parts` because two other
 * slices have to invalidate them and cannot import a feature. Both settled for
 * the bare `['part-tree']` namespace, which is honest — it is a prefix of both
 * shapes, so it cannot silently miss one — but it is also a prefix of
 * *everything*, so a change-request transition dropped the whole containment
 * tree along with the Part it touched. Cheap while the tree read was a shape;
 * not once it carries every Part's revision history.
 *
 * This is the kernel's stated purpose: "a genuinely neutral, deliberately small
 * shared contract" (docs/architecture/workspace-feature-slices.md, dependency
 * rule 2). Precedent is `_shared/lib/lineage-lanes.ts`, which holds
 * `ARCHIVED_CHANGE_STATES` — a change-lifecycle vocabulary, more domain-laden
 * than a key factory — for the identical reason.
 *
 * `test/features/parts/part-tree-cache-keys.test.ts` enforces that this file is
 * the only one that spells the literals.
 */

/** One Part's detail and version graph. */
export const partTreeKey = (partId: string) => ['part-tree', partId] as const

/**
 * The whole `part-tree` namespace — every Part detail AND the containment
 * tree. Reserved for coarse invalidations that genuinely mean "everything
 * structural" (the id-free `product-structure.changed.v1` event); targeted
 * paths keep using the two precise keys above.
 */
export const partTreeNamespace = ['part-tree'] as const

/** The project's containment tree. Not a prefix of, nor prefixed by, the above. */
export const projectTreeKey = (projectId: string) => (
  ['part-tree', 'project', projectId] as const
)

/** The project's flat Part list, with membership the tree read does not carry. */
export const projectPartsKey = (projectId: string) => ['parts', projectId] as const
