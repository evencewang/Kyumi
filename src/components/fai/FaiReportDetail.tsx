import { useMemo, useState, type ReactNode } from 'react'
import {
  Loader2,
  Plus,
  Trash2,
  Save,
  AlertCircle,
  Check,
  X,
  Send,
} from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { EMPTY_DISPLAY } from '@/lib/ui-copy'
import {
  useFaiReport,
  useFaiRealtime,
  useUpsertFaiCharacteristic,
  useDeleteFaiCharacteristic,
  useSubmitFaiMeasurement,
  useSubmitFaiReport,
  useDecideFaiReport,
  type FaiStatus,
  type FaiDecision,
  type FaiCharacteristicWithMeasurement,
} from '@/hooks/use-fai'
import { useFiles } from '@/hooks/use-files'
import { useVersionDisplayMap } from '@/hooks/use-version-display'
import {
  FAI_DECISION_PERMISSION_REASON,
  FAI_WRITE_PERMISSION_REASON,
  DisabledReasonTooltip,
  isProjectPermissionDeniedError,
  PermissionButton,
  projectPermissionErrorMessage,
  resolveVersionDisplay,
  useProjectPermissionContext,
} from '@/features/_shared'

interface FaiReportDetailProps {
  projectId: string
  reportId: string
}

const STATUS_LABEL: Record<FaiStatus, string> = {
  draft: 'Draft',
  submitted: 'Submitted',
  approved: 'Approved',
  rejected: 'Rejected',
  superseded: 'Superseded',
}

const STATUS_STYLE: Record<FaiStatus, string> = {
  draft: 'bg-muted text-muted-foreground',
  submitted: 'bg-[var(--k-sev-info-bg)] text-[var(--k-sev-info-rim)]',
  approved: 'bg-kyumi-resolved-bg text-kyumi-resolved',
  rejected: 'bg-kyumi-critical-bg text-kyumi-critical-text',
  superseded: 'bg-muted text-muted-foreground',
}

const DECISION_LABEL: Record<FaiDecision, string> = {
  pass: 'Pass',
  fail: 'Fail',
  pass_with_deviation: 'Pass with deviation',
  pass_with_waiver: 'Pass with waiver',
}

const DECISION_STYLE: Record<FaiDecision, string> = {
  pass: 'bg-kyumi-resolved-bg text-kyumi-resolved',
  fail: 'bg-kyumi-critical-bg text-kyumi-critical-text',
  pass_with_deviation: 'bg-kyumi-warning-bg text-kyumi-warning-text',
  pass_with_waiver: 'bg-kyumi-warning-bg text-kyumi-warning-text',
}

const inputCls =
  'w-full rounded-md border border-border bg-background px-2 py-1.5 text-xs text-foreground focus:border-primary focus:outline-none disabled:bg-muted disabled:text-muted-foreground'

function faiWriteErrorMessage(error: unknown, fallback: string) {
  return isProjectPermissionDeniedError(error)
    ? FAI_WRITE_PERMISSION_REASON
    : projectPermissionErrorMessage(error, 'threads.write', fallback)
}

export function FaiReportDetail({ projectId, reportId }: FaiReportDetailProps) {
  useFaiRealtime(projectId, reportId)

  const { data: report, isLoading, error } = useFaiReport(reportId)
  const { data: files = [] } = useFiles(projectId)
  const projectPermissions = useProjectPermissionContext()
  // Version-identity contract: the anchored revision shows the pinning node label
  // ("Rev B") when one exists, else the neutral save identity — never a raw save counter.
  const versionDisplayMap = useVersionDisplayMap(projectId).data

  const upsertChar = useUpsertFaiCharacteristic()
  const submitMeas = useSubmitFaiMeasurement()
  const submitReport = useSubmitFaiReport()
  const decideReport = useDecideFaiReport()

  const versionLabel = useMemo(() => {
    if (!report) return EMPTY_DISPLAY
    for (const f of files) {
      for (const v of f.versions ?? []) {
        if (v.id === report.file_version_id) {
          return `${f.name} · ${resolveVersionDisplay(v.id, versionDisplayMap, v).label}`
        }
      }
    }
    return EMPTY_DISPLAY
  }, [files, report, versionDisplayMap])

  if (isLoading) {
    return (
      <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
        Loading FAI report…
      </div>
    )
  }

  if (error || !report) {
    return (
      <div className="flex flex-1 items-center justify-center text-sm text-kyumi-critical-text">
        <AlertCircle className="mr-2 h-4 w-4" />
        {error instanceof Error ? error.message : 'Could not load report.'}
      </div>
    )
  }

  const isLocked = report.status !== 'draft'
  const isReadOnly =
    report.status === 'approved' ||
    report.status === 'rejected' ||
    report.status === 'superseded'
  const canWriteFai = projectPermissions.can('threads.write')
  const canDecideFai = projectPermissions.can('reviews.manage')
  const faiWriteDisabledReason = canWriteFai ? undefined : FAI_WRITE_PERMISSION_REASON
  const faiDecisionDisabledReason = canDecideFai ? undefined : FAI_DECISION_PERMISSION_REASON
  const rowInputsLocked = isLocked || !canWriteFai

  const handleAddRow = async () => {
    if (!canWriteFai) {
      toast.error(faiWriteDisabledReason ?? FAI_WRITE_PERMISSION_REASON)
      return
    }
    const nextSeq =
      (report.characteristics
        .map((c) => c.sequence)
        .reduce((a, b) => Math.max(a, b), 0) ?? 0) + 1
    try {
      await upsertChar.mutateAsync({
        reportId: report.id,
        sequence: nextSeq,
        featureLabel: `Feature ${nextSeq}`,
      })
    } catch (err) {
      toast.error(faiWriteErrorMessage(err, 'Could not add row.'))
    }
  }

  const handleSubmit = async () => {
    if (!canWriteFai) {
      toast.error(faiWriteDisabledReason ?? FAI_WRITE_PERMISSION_REASON)
      return
    }
    try {
      await submitReport.mutateAsync({ reportId: report.id, projectId })
      toast.success('Report submitted for review.')
    } catch (err) {
      toast.error(faiWriteErrorMessage(err, 'Could not submit report.'))
    }
  }

  const handleDecide = async (decision: FaiDecision) => {
    if (!canDecideFai) {
      toast.error(faiDecisionDisabledReason ?? FAI_DECISION_PERMISSION_REASON)
      return
    }
    try {
      await decideReport.mutateAsync({ reportId: report.id, projectId, decision })
      toast.success(`Report ${DECISION_LABEL[decision].toLowerCase()}.`)
    } catch (err) {
      toast.error(projectPermissionErrorMessage(err, 'reviews.manage', 'Could not decide report.', FAI_DECISION_PERMISSION_REASON))
    }
  }

  return (
    <div className="flex-1 overflow-auto p-6">
      <div className="mx-auto max-w-6xl space-y-4">
        {/* Header card */}
        <div className="rounded-xl border border-border bg-background p-5">
          <div className="flex items-start justify-between gap-4">
            <div>
              <div className="flex items-center gap-3">
                <h2 className="text-lg font-semibold text-foreground">
                  FAI Report #{report.report_number}
                </h2>
                <span
                  className={cn(
                    'inline-flex rounded-md px-2 py-0.5 text-xs font-medium',
                    STATUS_STYLE[report.status],
                  )}
                >
                  {STATUS_LABEL[report.status]}
                </span>
                {report.decision && (
                  <span
                    className={cn(
                      'inline-flex rounded-md px-2 py-0.5 text-xs font-medium',
                      DECISION_STYLE[report.decision],
                    )}
                  >
                    {DECISION_LABEL[report.decision]}
                  </span>
                )}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                First Article Inspection · created{' '}
                {new Date(report.created_at).toLocaleDateString()}
              </p>
            </div>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-4 border-t border-border pt-4 sm:grid-cols-3">
            <div>
              <div className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                Drawing revision
              </div>
              <div className="mt-1 text-sm text-foreground">{versionLabel}</div>
            </div>
            <div>
              <div className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                Tool version
              </div>
              <div className="mt-1 text-sm text-foreground">{report.tool_version}</div>
            </div>
          </div>
        </div>

        {isReadOnly && (
          <div
            className={cn(
              'flex items-center gap-2 rounded-lg border px-4 py-3 text-sm',
              report.status === 'approved' &&
                'border-kyumi-resolved bg-kyumi-resolved-bg text-kyumi-resolved',
              report.status === 'rejected' && 'border-kyumi-critical bg-kyumi-critical-bg text-kyumi-critical-text',
              report.status === 'superseded' &&
                'border-border bg-muted text-muted-foreground',
            )}
          >
            <AlertCircle className="h-4 w-4" />
            {report.status === 'approved' &&
              'This report has been approved and is read-only.'}
            {report.status === 'rejected' &&
              'This report was rejected. Create a new report to re-inspect.'}
            {report.status === 'superseded' &&
              'This report has been superseded by a newer revision.'}
          </div>
        )}

        {/* Characteristics table */}
        <div className="rounded-xl border border-border bg-background">
          <div className="flex items-center justify-between border-b border-border px-5 py-4">
            <div>
              <h3 className="text-sm font-semibold text-foreground">
                Characteristics ({report.characteristics.length})
              </h3>
              <p className="mt-0.5 text-xs text-muted-foreground">
                CTQ feature definitions and measured results
              </p>
            </div>
            {report.status === 'draft' && (
              <PermissionButton
                type="button"
                permission="threads.write"
                onClick={handleAddRow}
                disabled={upsertChar.isPending || !canWriteFai}
                disabledReason={faiWriteDisabledReason}
                deniedReason={faiWriteDisabledReason}
                className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground transition-colors hover:bg-[var(--k-accent-hover)] disabled:cursor-not-allowed disabled:opacity-60"
              >
                {upsertChar.isPending ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Plus className="h-3.5 w-3.5" />
                )}
                Add row
              </PermissionButton>
            )}
          </div>

          {report.characteristics.length === 0 ? (
            <div className="px-5 py-10 text-center">
              <p className="text-sm text-muted-foreground">No characteristics defined yet.</p>
              <p className="mt-1 text-xs text-muted-foreground">
                Add a row to define the first CTQ feature.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-muted text-muted-foreground">
                  <tr>
                    <th className="w-10 px-3 py-2 text-left">#</th>
                    <th className="px-3 py-2 text-left">Feature</th>
                    <th className="px-3 py-2 text-left">Zone</th>
                    <th className="px-3 py-2 text-left">Nominal</th>
                    <th className="px-3 py-2 text-left">+ Tol</th>
                    <th className="px-3 py-2 text-left">- Tol</th>
                    <th className="px-3 py-2 text-left">Unit</th>
                    <th className="px-3 py-2 text-left">Method</th>
                    <th className="px-3 py-2 text-left">CTQ</th>
                    <th className="px-3 py-2 text-left">Measured</th>
                    <th className="px-3 py-2 text-left">Pass</th>
                    <th className="px-3 py-2 text-left">Deviation</th>
                    <th className="w-16 px-3 py-2"></th>
                  </tr>
                </thead>
                <tbody>
                  {report.characteristics.map((c) => (
                    <CharacteristicRow
                      key={c.id}
                      reportId={report.id}
                      characteristic={c}
                      isLocked={rowInputsLocked}
                      showActions={report.status === 'draft'}
                      writeDisabledReason={!canWriteFai ? faiWriteDisabledReason : undefined}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Footer actions */}
        <div className="flex items-center justify-end gap-2 rounded-xl border border-border bg-background px-5 py-4">
          {report.status === 'draft' && (
            <PermissionButton
              type="button"
              permission="threads.write"
              onClick={handleSubmit}
              disabled={submitReport.isPending || report.characteristics.length === 0 || !canWriteFai}
              disabledReason={!canWriteFai ? faiWriteDisabledReason : undefined}
              deniedReason={faiWriteDisabledReason}
              className={cn(
                'inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition-colors',
                report.characteristics.length === 0 || submitReport.isPending || !canWriteFai
                  ? 'cursor-not-allowed bg-muted text-muted-foreground'
                  : 'bg-primary text-primary-foreground hover:bg-[var(--k-accent-hover)]',
              )}
            >
              {submitReport.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Send className="h-4 w-4" />
              )}
              Submit for review
            </PermissionButton>
          )}

          {report.status === 'submitted' && (
            <>
              <PermissionButton
                type="button"
                permission="reviews.manage"
                onClick={() => handleDecide('fail')}
                disabled={decideReport.isPending || submitMeas.isPending || !canDecideFai}
                disabledReason={!canDecideFai ? faiDecisionDisabledReason : undefined}
                deniedReason={faiDecisionDisabledReason}
                className="inline-flex items-center gap-2 rounded-lg border border-kyumi-critical bg-background px-4 py-2 text-sm font-medium text-kyumi-critical-text transition-colors hover:bg-kyumi-critical-bg disabled:opacity-60"
              >
                <X className="h-4 w-4" />
                Reject
              </PermissionButton>
              <PermissionButton
                type="button"
                permission="reviews.manage"
                onClick={() => handleDecide('pass_with_waiver')}
                disabled={decideReport.isPending || !canDecideFai}
                disabledReason={!canDecideFai ? faiDecisionDisabledReason : undefined}
                deniedReason={faiDecisionDisabledReason}
                className="inline-flex items-center gap-2 rounded-lg border border-kyumi-warning bg-background px-4 py-2 text-sm font-medium text-kyumi-warning-text transition-colors hover:bg-kyumi-warning-bg disabled:opacity-60"
              >
                Approve with waiver
              </PermissionButton>
              <PermissionButton
                type="button"
                permission="reviews.manage"
                onClick={() => handleDecide('pass_with_deviation')}
                disabled={decideReport.isPending || !canDecideFai}
                disabledReason={!canDecideFai ? faiDecisionDisabledReason : undefined}
                deniedReason={faiDecisionDisabledReason}
                className="inline-flex items-center gap-2 rounded-lg border border-kyumi-warning bg-background px-4 py-2 text-sm font-medium text-kyumi-warning-text transition-colors hover:bg-kyumi-warning-bg disabled:opacity-60"
              >
                Approve with deviation
              </PermissionButton>
              <PermissionButton
                type="button"
                permission="reviews.manage"
                onClick={() => handleDecide('pass')}
                disabled={decideReport.isPending || !canDecideFai}
                disabledReason={!canDecideFai ? faiDecisionDisabledReason : undefined}
                deniedReason={faiDecisionDisabledReason}
                className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-[var(--k-accent-hover)] disabled:opacity-60"
              >
                {decideReport.isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Check className="h-4 w-4" />
                )}
                Approve
              </PermissionButton>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

interface CharacteristicRowProps {
  reportId: string
  characteristic: FaiCharacteristicWithMeasurement
  isLocked: boolean
  showActions: boolean
  writeDisabledReason?: string
}

function CharacteristicRow({
  reportId,
  characteristic,
  isLocked,
  showActions,
  writeDisabledReason,
}: CharacteristicRowProps) {
  const upsertChar = useUpsertFaiCharacteristic()
  const deleteChar = useDeleteFaiCharacteristic()
  const submitMeas = useSubmitFaiMeasurement()

  const [featureLabel, setFeatureLabel] = useState(characteristic.feature_label)
  const [drawingZone, setDrawingZone] = useState(characteristic.drawing_zone ?? '')
  const [nominal, setNominal] = useState(
    characteristic.nominal != null ? String(characteristic.nominal) : '',
  )
  const [tolPlus, setTolPlus] = useState(
    characteristic.tolerance_plus != null ? String(characteristic.tolerance_plus) : '',
  )
  const [tolMinus, setTolMinus] = useState(
    characteristic.tolerance_minus != null ? String(characteristic.tolerance_minus) : '',
  )
  const [unit, setUnit] = useState(characteristic.unit)
  const [method, setMethod] = useState(characteristic.measurement_method ?? '')
  const [isCritical, setIsCritical] = useState(characteristic.is_critical)

  const measurement = characteristic.measurement
  const [measuredValue, setMeasuredValue] = useState(
    measurement?.measured_value != null ? String(measurement.measured_value) : '',
  )
  const [isPass, setIsPass] = useState<boolean | null>(measurement?.is_pass ?? null)
  const [deviationNote, setDeviationNote] = useState(measurement?.deviation_note ?? '')

  // Re-sync local state when the upstream snapshot identity changes (e.g. realtime
  // updates from another collaborator). Uses React's "deriving state from props"
  // pattern (see https://react.dev/learn/you-might-not-need-an-effect) instead of
  // useEffect, which would trigger a cascading render.
  const [charSnap, setCharSnap] = useState(characteristic)
  if (characteristic !== charSnap) {
    setCharSnap(characteristic)
    setFeatureLabel(characteristic.feature_label)
    setDrawingZone(characteristic.drawing_zone ?? '')
    setNominal(characteristic.nominal != null ? String(characteristic.nominal) : '')
    setTolPlus(
      characteristic.tolerance_plus != null ? String(characteristic.tolerance_plus) : '',
    )
    setTolMinus(
      characteristic.tolerance_minus != null ? String(characteristic.tolerance_minus) : '',
    )
    setUnit(characteristic.unit)
    setMethod(characteristic.measurement_method ?? '')
    setIsCritical(characteristic.is_critical)
  }

  const [measSnap, setMeasSnap] = useState(measurement)
  if (measurement !== measSnap) {
    setMeasSnap(measurement)
    setMeasuredValue(
      measurement?.measured_value != null ? String(measurement.measured_value) : '',
    )
    setIsPass(measurement?.is_pass ?? null)
    setDeviationNote(measurement?.deviation_note ?? '')
  }

  const charDirty =
    featureLabel !== characteristic.feature_label ||
    drawingZone !== (characteristic.drawing_zone ?? '') ||
    nominal !== (characteristic.nominal != null ? String(characteristic.nominal) : '') ||
    tolPlus !==
      (characteristic.tolerance_plus != null
        ? String(characteristic.tolerance_plus)
        : '') ||
    tolMinus !==
      (characteristic.tolerance_minus != null
        ? String(characteristic.tolerance_minus)
        : '') ||
    unit !== characteristic.unit ||
    method !== (characteristic.measurement_method ?? '') ||
    isCritical !== characteristic.is_critical

  const measDirty =
    measuredValue !==
      (measurement?.measured_value != null ? String(measurement.measured_value) : '') ||
    isPass !== (measurement?.is_pass ?? null) ||
    deviationNote !== (measurement?.deviation_note ?? '')

  const isDirty = charDirty || measDirty
  const isPending = upsertChar.isPending || deleteChar.isPending || submitMeas.isPending
  const withWriteReason = (control: ReactNode) => (
    <DisabledReasonTooltip reason={writeDisabledReason} className="w-full">
      {control}
    </DisabledReasonTooltip>
  )

  const parseNum = (s: string): number | null => {
    if (!s.trim()) return null
    const n = Number(s)
    return Number.isFinite(n) ? n : null
  }

  const handleSave = async () => {
    if (writeDisabledReason) {
      toast.error(writeDisabledReason)
      return
    }
    try {
      if (charDirty) {
        await upsertChar.mutateAsync({
          reportId,
          id: characteristic.id,
          sequence: characteristic.sequence,
          featureLabel,
          drawingZone: drawingZone || null,
          nominal: parseNum(nominal),
          tolerancePlus: parseNum(tolPlus),
          toleranceMinus: parseNum(tolMinus),
          unit,
          measurementMethod: method || null,
          isCritical,
        })
      }
      if (measDirty) {
        await submitMeas.mutateAsync({
          characteristicId: characteristic.id,
          reportId,
          id: measurement?.id,
          measuredValue: parseNum(measuredValue),
          isPass,
          deviationNote: deviationNote || null,
        })
      }
      toast.success('Saved.')
    } catch (err) {
      toast.error(faiWriteErrorMessage(err, 'Could not save row.'))
    }
  }

  const handleDelete = async () => {
    if (writeDisabledReason) {
      toast.error(writeDisabledReason)
      return
    }
    if (!confirm(`Delete characteristic #${characteristic.sequence}?`)) return
    try {
      await deleteChar.mutateAsync({ id: characteristic.id, reportId })
    } catch (err) {
      toast.error(faiWriteErrorMessage(err, 'Could not delete row.'))
    }
  }

  return (
    <tr className="border-t border-border">
      <td className="px-3 py-2 font-medium text-foreground">{characteristic.sequence}</td>
      <td className="px-3 py-2">
        {withWriteReason(<input
          type="text"
          className={inputCls}
          value={featureLabel}
          onChange={(e) => setFeatureLabel(e.target.value)}
          disabled={isLocked}
        />)}
      </td>
      <td className="px-3 py-2">
        {withWriteReason(<input
          type="text"
          className={inputCls}
          value={drawingZone}
          onChange={(e) => setDrawingZone(e.target.value)}
          disabled={isLocked}
          placeholder="A3"
        />)}
      </td>
      <td className="px-3 py-2">
        {withWriteReason(<input
          type="number"
          step="any"
          className={inputCls}
          value={nominal}
          onChange={(e) => setNominal(e.target.value)}
          disabled={isLocked}
        />)}
      </td>
      <td className="px-3 py-2">
        {withWriteReason(<input
          type="number"
          step="any"
          className={inputCls}
          value={tolPlus}
          onChange={(e) => setTolPlus(e.target.value)}
          disabled={isLocked}
        />)}
      </td>
      <td className="px-3 py-2">
        {withWriteReason(<input
          type="number"
          step="any"
          className={inputCls}
          value={tolMinus}
          onChange={(e) => setTolMinus(e.target.value)}
          disabled={isLocked}
        />)}
      </td>
      <td className="px-3 py-2">
        {withWriteReason(<input
          type="text"
          className={cn(inputCls, 'w-16')}
          value={unit}
          onChange={(e) => setUnit(e.target.value)}
          disabled={isLocked}
        />)}
      </td>
      <td className="px-3 py-2">
        {withWriteReason(<input
          type="text"
          className={inputCls}
          value={method}
          onChange={(e) => setMethod(e.target.value)}
          disabled={isLocked}
          placeholder="CMM"
        />)}
      </td>
      <td className="px-3 py-2">
        {withWriteReason(<input
          type="checkbox"
          checked={isCritical}
          onChange={(e) => setIsCritical(e.target.checked)}
          disabled={isLocked}
          className="h-4 w-4 cursor-pointer accent-[#0D9488] disabled:cursor-not-allowed"
        />)}
      </td>
      <td className="px-3 py-2">
        {withWriteReason(<input
          type="number"
          step="any"
          className={inputCls}
          value={measuredValue}
          onChange={(e) => setMeasuredValue(e.target.value)}
          disabled={isLocked}
        />)}
      </td>
      <td className="px-3 py-2">
        {withWriteReason(<select
          value={isPass === null ? '' : isPass ? 'pass' : 'fail'}
          onChange={(e) => {
            const v = e.target.value
            setIsPass(v === '' ? null : v === 'pass')
          }}
          disabled={isLocked}
          className={inputCls}
        >
          <option value="">{EMPTY_DISPLAY}</option>
          <option value="pass">Pass</option>
          <option value="fail">Fail</option>
        </select>)}
      </td>
      <td className="px-3 py-2">
        {withWriteReason(<input
          type="text"
          className={inputCls}
          value={deviationNote}
          onChange={(e) => setDeviationNote(e.target.value)}
          disabled={isLocked}
          placeholder="Note…"
        />)}
      </td>
      <td className="px-3 py-2">
        {showActions && (
          <div className="flex items-center justify-end gap-1">
            <PermissionButton
              type="button"
              permission="threads.write"
              onClick={handleSave}
              disabled={!isDirty || isPending || !!writeDisabledReason}
              disabledReason={writeDisabledReason}
              deniedReason={writeDisabledReason}
              className={cn(
                'rounded p-1.5 transition-colors',
                !isDirty || isPending
                  ? 'cursor-not-allowed text-muted-foreground'
                  : 'text-primary hover:bg-accent',
              )}
            >
              {upsertChar.isPending || submitMeas.isPending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Save className="h-3.5 w-3.5" />
              )}
            </PermissionButton>
            <PermissionButton
              type="button"
              permission="threads.write"
              onClick={handleDelete}
              disabled={isPending || !!writeDisabledReason}
              disabledReason={writeDisabledReason}
              deniedReason={writeDisabledReason}
              className="rounded p-1.5 text-muted-foreground transition-colors hover:bg-kyumi-critical-bg hover:text-kyumi-critical-text disabled:opacity-40"
            >
              {deleteChar.isPending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Trash2 className="h-3.5 w-3.5" />
              )}
            </PermissionButton>
          </div>
        )}
      </td>
    </tr>
  )
}
