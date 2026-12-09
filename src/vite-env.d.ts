/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_BASE_URL: string
  /** Model structure POC flag — 'true' enables it; anything else (or unset) is off. */
  readonly VITE_ASSEMBLY_VIEW_ENABLED?: string
  /** PostHog project key; unset means no analytics at all (add-product-analytics). */
  readonly VITE_POSTHOG_KEY?: string
  /** PostHog ingest host, e.g. the managed proxy; defaults to PostHog Cloud US. */
  readonly VITE_POSTHOG_HOST?: string
  /** 'true' lets a local run (the dev server or a local host) send analytics, for a deliberate live
   * check; anything else (or unset) keeps a local run silent (refine-product-analytics). */
  readonly VITE_POSTHOG_ALLOW_LOCAL?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
