import { Component, type ErrorInfo, type ReactNode } from 'react'
import { AlertTriangle, RefreshCw } from 'lucide-react'

import {
  buildClientErrorReport,
  createClientIncidentId,
} from './client-error-report'
import { reportClientError } from './client-error-runtime-client'
import type { ClientErrorReport } from './types'

interface ClientErrorBoundaryProps {
  children: ReactNode
  reportError?: (report: ClientErrorReport) => void | Promise<void>
}

interface ClientErrorBoundaryState {
  error: Error | null
  incidentId: string | null
}

export class ClientErrorBoundary extends Component<
  ClientErrorBoundaryProps,
  ClientErrorBoundaryState
> {
  state: ClientErrorBoundaryState = { error: null, incidentId: null }

  static getDerivedStateFromError(error: Error): ClientErrorBoundaryState {
    return { error, incidentId: createClientIncidentId() }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    const incidentId = this.state.incidentId ?? createClientIncidentId()
    const report = buildClientErrorReport({
      error,
      componentStack: info.componentStack ?? undefined,
      incidentId,
    })

    try {
      const pending = (this.props.reportError ?? reportClientError)(report)
      void Promise.resolve(pending).catch(() => undefined)
    } catch {
      // Reporting must never replace the recovery screen with another crash.
    }
  }

  render(): ReactNode {
    if (!this.state.error) return this.props.children

    return (
      <main className="flex min-h-screen items-center justify-center bg-muted px-6 py-12">
        <section className="w-full max-w-lg rounded-2xl border border-border bg-background p-8 shadow-sm">
          <div className="mb-5 flex h-12 w-12 items-center justify-center rounded-full bg-kyumi-warning-bg text-kyumi-warning-text">
            <AlertTriangle aria-hidden="true" className="h-6 w-6" />
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">
            Kyumi hit an unexpected error
          </h1>
          <p className="mt-3 text-sm leading-6 text-muted-foreground">
            Reload Kyumi to recover, or return to your projects and continue from the latest saved state.
          </p>
          <p className="mt-4 rounded-lg bg-muted px-3 py-2 font-mono text-xs text-muted-foreground">
            Incident ID: {this.state.incidentId}
          </p>
          <div className="mt-6 flex flex-wrap gap-3">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
            >
              <RefreshCw aria-hidden="true" className="h-4 w-4" />
              Reload Kyumi
            </button>
            <a
              href="/projects"
              className="inline-flex items-center rounded-lg border border-border bg-background px-4 py-2.5 text-sm font-semibold text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
            >
              Return to projects
            </a>
          </div>
        </section>
      </main>
    )
  }
}
