import { useState } from 'react'

import { KyumiSkeleton } from '@/components/ui/kyumi-content'
import { KyumiIcon } from '@/design-system'
import { initialsFor } from '@/lib/author-utils'

import './approver-picker.css'

/**
 * A person who may sign something. Deliberately structural rather than imported
 * from another slice: the up-rev window's Approvers step lists the org's
 * members through it, and a feature never imports another feature.
 */
export interface ApproverCandidate {
  userId: string
  name: string
  email: string | null
}

/**
 * The approver list (R42): everyone offered, searchable by name or email, a
 * press adding or taking a person off. On the sheet's menu rung: the search
 * field, then one row per person with their initials, name and email, and a
 * check on the picked. While the people are still being read, a loading row
 * stands where they will be, never the empty line.
 */
export function ApproverPicker({
  candidates,
  selectedIds,
  onChange,
  disabled = false,
  loading = false,
}: {
  candidates: ApproverCandidate[]
  selectedIds: readonly string[]
  onChange: (ids: string[]) => void
  disabled?: boolean
  /** The people are still being read. */
  loading?: boolean
}) {
  const [search, setSearch] = useState('')
  const selected = new Set(selectedIds)
  const query = search.trim().toLowerCase()
  const filtered = candidates.filter((candidate) => (
    `${candidate.name} ${candidate.email ?? ''}`.toLowerCase().includes(query)
  ))

  const toggle = (userId: string) => {
    onChange(selected.has(userId)
      ? selectedIds.filter((id) => id !== userId)
      : [...selectedIds, userId])
  }

  return (
    <div className="k-approver-picker">
      <label className="k-approver-picker__search">
        <KyumiIcon aria-hidden="true" name="search" />
        <span className="sr-only">Search people</span>
        <input
          autoFocus
          className="k-approver-picker__input"
          disabled={disabled}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Search people"
          value={search}
        />
      </label>
      <div className="k-approver-picker__list">
        {loading ? (
          <div aria-busy="true" aria-label="Loading people" className="k-approver-picker__loading" role="status">
            <KyumiSkeleton />
            <KyumiSkeleton />
          </div>
        ) : filtered.length === 0 ? (
          <p className="k-approver-picker__empty">Nobody found.</p>
        ) : filtered.map((candidate) => {
          const checked = selected.has(candidate.userId)
          return (
            <button
              aria-pressed={checked}
              className="k-menu__item k-approver-picker__row"
              disabled={disabled}
              key={candidate.userId}
              onClick={() => toggle(candidate.userId)}
              type="button"
            >
              <span aria-hidden="true" className="k-approver-picker__avatar">{initialsFor(candidate.name)}</span>
              <span className="k-approver-picker__text">
                <span className="k-approver-picker__name">{candidate.name}</span>
                {candidate.email ? <span className="k-approver-picker__email">{candidate.email}</span> : null}
              </span>
              {checked ? <KyumiIcon aria-hidden="true" className="k-approver-picker__check" name="check" /> : null}
            </button>
          )
        })}
      </div>
    </div>
  )
}
