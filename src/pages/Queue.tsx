import { useNavigate } from 'react-router-dom'

import { QueuePanel, useQueuePress } from '@/features/queue'

/** The Queue page. The shell's topbar is its header; a row presses through. */
export function Queue() {
  const navigate = useNavigate()
  const { press, pressingRowId } = useQueuePress(navigate)
  return (
    <QueuePanel
      onPress={(row) => { void press(row) }}
      pressingRowId={pressingRowId}
    />
  )
}
