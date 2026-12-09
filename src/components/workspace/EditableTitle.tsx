import { useEffect, useRef, useState } from 'react'

interface EditableTitleProps {
  value: string
  /** Persist the new title. Throw to keep the editor open (e.g. on a failed save). */
  onCommit: (next: string) => void | Promise<void>
  canEdit: boolean
  displayClassName?: string
  inputClassName?: string
  ariaLabel?: string
  /** Tooltip shown on the editable text. */
  editHint?: string
  maxLength?: number
}

/**
 * Double-click-to-rename inline editor, shared by the DFM comment popover header
 * and the workspace sidebars. Mirrors the WorkspaceTopBar project-name pattern
 * (Enter / blur commit, Escape cancel, focus+select on open). All pointer/click
 * gestures inside the editor are stopped so it can live inside a clickable row
 * (the sidebar list item) without triggering selection. When `canEdit` is false
 * it renders a plain, non-interactive label.
 */
export function EditableTitle({
  value,
  onCommit,
  canEdit,
  displayClassName,
  inputClassName,
  ariaLabel = 'Title',
  editHint = 'Double-click to rename',
  maxLength = 200,
}: EditableTitleProps) {
  const inputRef = useRef<HTMLInputElement | null>(null)
  const skipBlurCommitRef = useRef(false)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(value)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus()
      inputRef.current?.select()
    }
  }, [editing])

  // Track external title changes while the field is idle.
  useEffect(() => {
    if (!editing) setDraft(value)
  }, [value, editing])

  if (!canEdit) {
    return <span className={displayClassName} title={value}>{value}</span>
  }

  const startEdit = () => {
    setDraft(value)
    setEditing(true)
  }

  const cancelEdit = (skipBlurCommit = false) => {
    skipBlurCommitRef.current = skipBlurCommit
    setDraft(value)
    setEditing(false)
  }

  const commitEdit = async () => {
    const next = draft.trim()
    if (!next || next === value.trim()) {
      cancelEdit(false)
      return
    }
    setSaving(true)
    try {
      await onCommit(next)
      setEditing(false)
    } catch {
      inputRef.current?.focus()
      inputRef.current?.select()
    } finally {
      setSaving(false)
    }
  }

  if (editing) {
    return (
      <input
        ref={inputRef}
        value={draft}
        disabled={saving}
        maxLength={maxLength}
        aria-label={ariaLabel}
        className={inputClassName}
        onChange={(event) => setDraft(event.target.value)}
        onClick={(event) => event.stopPropagation()}
        onPointerDown={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
        onBlur={() => {
          if (skipBlurCommitRef.current) {
            skipBlurCommitRef.current = false
            return
          }
          void commitEdit()
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.currentTarget.blur()
          } else if (event.key === 'Escape') {
            event.preventDefault()
            cancelEdit(true)
          }
        }}
      />
    )
  }

  return (
    <span
      className={displayClassName}
      title={editHint}
      onDoubleClick={(event) => {
        event.preventDefault()
        event.stopPropagation()
        startEdit()
      }}
    >
      {value}
    </span>
  )
}
