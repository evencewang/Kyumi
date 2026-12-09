/** Feature flag for the Model structure POC (backend half: ASSEMBLY_VIEW_ENABLED in
 * kyumi-restapi-main; both default off). Off ⇒ nothing model-structure-related mounts and
 * the app is byte-for-byte today's behavior. Build-time env — restart dev/build to
 * flip. */
export const ASSEMBLY_VIEW_ENABLED = import.meta.env.VITE_ASSEMBLY_VIEW_ENABLED === 'true'
