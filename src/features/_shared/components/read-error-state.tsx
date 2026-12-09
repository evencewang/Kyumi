import { AlertCircle, RefreshCw } from 'lucide-react'

interface ReadErrorStateProps {
  title?: string
  error?: unknown
  retrying?: boolean
  onRetry: () => void
  compact?: boolean
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message
    ? error.message
    : 'The latest information could not be loaded.'
}

export function ReadErrorState({
  title = 'Could not load this information',
  error,
  retrying = false,
  onRetry,
  compact = false,
}: ReadErrorStateProps) {
  return (
    <div
      className={`rounded-xl border border-kyumi-critical bg-kyumi-critical-bg text-kyumi-critical-text ${
        compact ? 'px-3 py-3 text-xs' : 'px-5 py-4 text-sm'
      }`}
      role="alert"
    >
      <div className="flex items-start gap-3">
        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <div className="min-w-0">
          <p className="font-semibold">{title}</p>
          <p className="mt-1 text-kyumi-critical-text">{errorMessage(error)}</p>
          <button
            type="button"
            onClick={onRetry}
            disabled={retrying}
            className="mt-3 inline-flex h-8 items-center gap-1.5 rounded-lg border border-kyumi-critical bg-background px-3 font-semibold text-kyumi-critical-text transition-colors hover:bg-kyumi-critical-bg disabled:cursor-not-allowed disabled:opacity-60"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${retrying ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            {retrying ? 'Retrying…' : 'Retry'}
          </button>
        </div>
      </div>
    </div>
  )
}
