import { clampProjectViewPage, projectViewPageItems, PROJECT_VIEW_PAGE_SIZE } from './project-view-pagination'

export function ProjectViewPagination({
  currentPage,
  onChange,
  totalItems,
}: {
  currentPage: number
  onChange: (page: number) => void
  totalItems: number
}) {
  const pageCount = Math.ceil(totalItems / PROJECT_VIEW_PAGE_SIZE)
  if (pageCount <= 1) return null
  const page = clampProjectViewPage(currentPage, totalItems)
  const first = (page - 1) * PROJECT_VIEW_PAGE_SIZE + 1
  const last = Math.min(page * PROJECT_VIEW_PAGE_SIZE, totalItems)

  return (
    <div className="k-project-view-pagination-foot" data-testid="project-view-pagination">
      <nav aria-label="Pages" className="k-project-view-pagination">
        <button
          aria-label="Previous page"
          className="k-project-view-page"
          disabled={page === 1}
          onClick={() => onChange(page - 1)}
          type="button"
        >
          ‹
        </button>
        {projectViewPageItems(page, pageCount).map((item, index) => item === 'gap' ? (
          <button aria-hidden="true" className="k-project-view-page" disabled key={`gap-${index}`} tabIndex={-1} type="button">…</button>
        ) : (
          <button
            aria-current={item === page ? 'page' : undefined}
            aria-label={`Page ${item}`}
            className={`k-project-view-page${item === page ? ' s-selected' : ''}`}
            key={item}
            onClick={() => onChange(item)}
            type="button"
          >
            {item}
          </button>
        ))}
        <button
          aria-label="Next page"
          className="k-project-view-page"
          disabled={page === pageCount}
          onClick={() => onChange(page + 1)}
          type="button"
        >
          ›
        </button>
      </nav>
      <span className="k-project-view-page-range">{first}–{last} of {totalItems}</span>
    </div>
  )
}
