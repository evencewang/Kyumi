import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClientProvider } from '@tanstack/react-query'
import { pdfjs } from 'react-pdf'
import 'react-pdf/dist/Page/TextLayer.css'
import 'react-pdf/dist/Page/AnnotationLayer.css'
import './index.css'
import App from './App'
import { queryClient } from '@/lib/query-client'
import { AuthProvider } from '@/providers/AuthProvider'
import { OrganizationProvider } from '@/features/org-context'
import { ClientErrorBoundary } from '@/features/diagnostics'
import { applyFeatureDraftIdentity } from '@/app/draft-lifetime'
import { initAnalytics } from '@/lib/analytics'
import { startActiveTimeTracking } from '@/features/usage-analytics'

// Configure pdfjs worker globally so every page (viewer + auto-extract) uses
// the bundled worker, not a broken relative fallback.
pdfjs.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url,
).toString()

// Product analytics, only when this build has a key and is not a local run (add-product-analytics,
// refine-product-analytics D1): page views, identity and organization from the app, and one
// active-time tracker for this tab.
if (initAnalytics()) startActiveTimeTracking()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ClientErrorBoundary>
    <QueryClientProvider client={queryClient}>
      <AuthProvider onIdentityChange={applyFeatureDraftIdentity}>
        <OrganizationProvider>
          <App />
        </OrganizationProvider>
      </AuthProvider>
    </QueryClientProvider>
    </ClientErrorBoundary>
  </StrictMode>,
)
