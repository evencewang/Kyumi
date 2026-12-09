import { useEffect, useRef, useState } from 'react'
// App toasts go through the open viewer's lane first (5.8b, CC102).
import { appToast as toast } from '@/features/cad-viewer-toasts'
import type { IssuePinSeverityWire } from '@/features/_shared'

import { askEndedLine } from './lib/uprev-words'
import {
  approveUprevRuntime,
  askEndedDetails,
  newUprevCommandIdentity,
  sendBackUprevRuntime,
  uprevAnswerLost,
  UprevRuntimeError,
  type UprevCommandIdentity,
  type UprevRequest,
} from './uprev-runtime-client'

export type UprevDecision = 'approved' | 'sent_back'

// Words §2.6 (reviews/final-surfaces-words.md:149, option c).
const ANSWER_FAILED = 'Couldn’t save your answer. Try again.'
const ALREADY_ANSWERED = 'You already answered this up-rev.'
const ANSWER_FORBIDDEN = 'Only the people asked can answer this up-rev.'

/**
 * Where an answer stands after a refusal: `ended` keeps the read-back and
 * says the ended ask's sentence (Q3 a), `closed` keeps its line and leaves
 * Close alone (`already_answered`, `UPREV_ANSWER_FORBIDDEN`), `retry` keeps
 * its line and the same button sends again (R83).
 */
export type UprevAnswerRefusal =
  | { kind: 'ended'; line: string }
  | { kind: 'closed'; line: string }
  | { kind: 'retry'; line: string }

/** How an answer landed: which it was, and whether its host had already closed. */
export interface UprevAnswerLanding {
  decision: UprevDecision
  closed: boolean
}

/**
 * An approver's answer (contract §4.4), one hook for the Review window and
 * the docked review so both commit alike: approve, or send back with the
 * line typed in "What has to change?". One command identity across retries
 * of the same answer; a refusal worded as §6 words it. An answer the host
 * outlived still lands: a success reaches `onAnswered` with `closed`, and a
 * refusal says its line once as a toast, as the Send window does.
 */
export function useUprevAnswer(
  requestId: string | null,
  onAnswered: (ask: UprevRequest, landing: UprevAnswerLanding) => void,
) {
  const [running, setRunning] = useState(false)
  const [refusal, setRefusal] = useState<UprevAnswerRefusal | null>(null)
  const [answered, setAnswered] = useState<{ ask: UprevRequest; decision: UprevDecision } | null>(null)
  const identity = useRef<{ key: string; identity: UprevCommandIdentity } | null>(null)
  const open = useRef(true)
  useEffect(() => {
    open.current = true
    return () => { open.current = false }
  }, [])

  const answer = async (decision: UprevDecision, note: string, severity?: IssuePinSeverityWire | null) => {
    if (!requestId || running || answered) return
    if (decision === 'sent_back' && !severity) {
      setRefusal({ kind: 'retry', line: 'Pick a severity.' })
      return
    }
    const key = JSON.stringify([requestId, decision, decision === 'sent_back' ? note.trim() : '', severity ?? null])
    if (identity.current?.key !== key) identity.current = { key, identity: newUprevCommandIdentity() }
    setRunning(true)
    setRefusal(null)
    try {
      const ask = decision === 'approved'
        ? await approveUprevRuntime({ requestId, identity: identity.current.identity })
        : await sendBackUprevRuntime({ requestId, note: note.trim(), severity: severity!, identity: identity.current.identity })
      identity.current = null
      setAnswered({ ask, decision })
      onAnswered(ask, { decision, closed: !open.current })
    } catch (error) {
      if (!uprevAnswerLost(error)) identity.current = null
      const over = askEndedDetails(error)
      const code = error instanceof UprevRuntimeError ? error.code : null
      const next: UprevAnswerRefusal = over ? { kind: 'ended', line: askEndedLine(over) }
        : code === 'already_answered' ? { kind: 'closed', line: ALREADY_ANSWERED }
          : code === 'UPREV_ANSWER_FORBIDDEN' ? { kind: 'closed', line: ANSWER_FORBIDDEN }
            : { kind: 'retry', line: ANSWER_FAILED }
      if (open.current) setRefusal(next)
      else toast.error(next.line)
    } finally {
      setRunning(false)
    }
  }

  return { answer, running, refusal, answered }
}
