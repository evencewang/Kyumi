import type { MasterNodeTreeBrowseSurfaceProps } from '../../MasterNodeTreeBrowseSurface.types'
import { MasterNodeTreeHeader } from './MasterNodeTreeHeader'

const EMPTY_BREADCRUMB = { hidden: [], visible: [] } as const

function StaticBrowseHeader({ projectName }: { projectName: string }) {
  return (
    <MasterNodeTreeHeader
      breadcrumb={EMPTY_BREADCRUMB}
      onBreadcrumbSelect={() => undefined}
      onHiddenBreadcrumbSelect={() => undefined}
      projectName={projectName}
    />
  )
}

export function MasterNodeTreeBrowseReadState({
  error,
  onRetry,
  projectName,
  status,
}: Pick<
  MasterNodeTreeBrowseSurfaceProps,
  'error' | 'onRetry' | 'projectName' | 'status'
>) {
  const isError = status === 'error'
  return (
    <section
      aria-label={`${projectName} Master Node Tree`}
      className="k-mnt-v1-9 mnt-browse-surface"
      data-testid="master-node-tree-browse"
    >
      <StaticBrowseHeader projectName={projectName} />
      <div className="mnt-browse-state" role={isError ? 'alert' : 'status'}>
        <p className="mnt-browse-state__title">
          {isError ? 'Project structure unavailable' : 'Loading project structure'}
        </p>
        <p className="mnt-browse-state__copy">
          {isError
            ? error?.message ?? 'The project structure could not be loaded.'
            : 'Preparing the Master Node Tree.'}
        </p>
        {isError && onRetry ? (
          <button className="k-button k-button--secondary" onClick={onRetry} type="button">
            Try again
          </button>
        ) : null}
      </div>
    </section>
  )
}
