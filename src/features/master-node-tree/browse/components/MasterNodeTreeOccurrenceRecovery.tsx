import { KyumiButton } from '@/components/ui/kyumi-actions'
import { KyumiIcon } from '@/design-system'

import type {
  MasterNodeTreeOccurrenceRouteResolution,
} from '../lib/occurrence-route'

type Recovery = Extract<MasterNodeTreeOccurrenceRouteResolution, { status: 'recovery' }>

export function MasterNodeTreeOccurrenceRecovery({
  onBack,
  onOccurrenceSelect,
  recovery,
}: {
  onBack: () => void
  onOccurrenceSelect: (occurrencePath: string) => void
  recovery: Recovery
}) {
  const unavailable = recovery.kind === 'unavailable'
  return (
    <div className="mnt-browse-occurrence-recovery">
      <div className="mnt-browse-occurrence-recovery__notice" role="alert">
        <KyumiIcon aria-hidden="true" name="assembly" />
        <div>
          <h2>
            {unavailable
              ? 'This location is no longer available'
              : 'Choose where this Part is used'}
          </h2>
          <p>
            {unavailable
              ? 'The selected placement was removed or is no longer available to you.'
              : `${recovery.partName} is used in more than one place.`}
          </p>
        </div>
      </div>

      <section aria-labelledby="mnt-occurrence-recovery-heading">
        <div className="mnt-browse-occurrence-recovery__heading">
          <h3 id="mnt-occurrence-recovery-heading">Structure / Where Used</h3>
          <span>
            {recovery.choices.length} {recovery.choices.length === 1
              ? 'occurrence'
              : 'occurrences'} in this project
          </span>
        </div>
        {recovery.choices.length > 0 ? (
          <div className="mnt-browse-occurrence-recovery__choices">
            {recovery.choices.map((choice) => (
              <button
                aria-label={`Select ${choice.label}: ${choice.pathLabel}`}
                className="mnt-browse-occurrence-recovery__choice"
                data-occurrence-path={choice.occurrencePath}
                key={choice.occurrencePath}
                onClick={() => onOccurrenceSelect(choice.occurrencePath)}
                type="button"
              >
                <KyumiIcon aria-hidden="true" name="part" />
                <span>
                  <strong>{choice.label}</strong>
                  <small>{choice.pathLabel}</small>
                </span>
                <KyumiIcon aria-hidden="true" name="chevron" />
              </button>
            ))}
          </div>
        ) : (
          <p className="mnt-browse-occurrence-recovery__empty">
            No authorized occurrences of this Part are available.
          </p>
        )}
      </section>

      <KyumiButton onClick={onBack} variant="secondary">
        Back to Master Node Tree
      </KyumiButton>
    </div>
  )
}
