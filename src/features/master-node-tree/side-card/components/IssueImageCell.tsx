import { useEffect, useState } from 'react'

import type { MasterNodeTreeIssueAttachment } from '../issue-collaboration'
import { ImageGlyph } from './SideCardGlyphs'

export function IssueImageCell({
  image,
  onGetImageUrl,
}: {
  image: MasterNodeTreeIssueAttachment
  onGetImageUrl?: (attachmentId: string) => Promise<string>
}) {
  const [url, setUrl] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    if (onGetImageUrl) {
      void onGetImageUrl(image.attachment_id)
        .then((nextUrl) => {
          if (active) setUrl(nextUrl)
        })
        .catch(() => undefined)
    }
    return () => {
      active = false
    }
  }, [image.attachment_id, onGetImageUrl])

  const preview = (
    <span
      aria-label={image.file_name}
      className="k-mnt-side-card__thumb"
      role="img"
      title={image.file_name}
    >
      {url ? <img alt="" src={url} /> : <ImageGlyph />}
    </span>
  )

  if (!url) return preview
  return (
    <button
      aria-label={`Open image ${image.file_name}`}
      className="k-mnt-side-card__thumb-hit"
      onClick={() => window.open(url, '_blank', 'noopener,noreferrer')}
      type="button"
    >
      {preview}
    </button>
  )
}
