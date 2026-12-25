import { useId, useState } from 'react'
import { useCommand, useUnits } from '@/app/hooks'
import { dexaBodyFatPct } from '@/domain/dexa'
import { formatMassWithUnit } from '@/domain/units'
import type { LocalDate, UnitSystem } from '@/domain/types'
import { restoreDexaScan, saveDexaScan, voidDexaScan } from '@/services/nutrition/dexa'
import type { DexaScanView } from '@/services/nutrition/queries'
import { formatDateWithYear, formatPoints } from '@/ui/format'
import { Button, Card, Field } from '@/ui/kit'
import kit from '@/ui/kit.module.css'
import MassInput from '@/ui/MassInput'
import NumberStepper from '@/ui/NumberStepper'
import styles from './body.module.css'

/** DEXA scans: the reference the scale's body fat is corrected to. */
export default function DexaCard({
  scans,
  voidedDates,
  today,
}: {
  scans: readonly DexaScanView[]
  voidedDates: readonly LocalDate[]
  today: LocalDate
}) {
  /** The scan being edited, 'new' for a blank form, null when closed. */
  const [form, setForm] = useState<DexaScanView | 'new' | null>(null)
  const restore = useCommand(restoreDexaScan)

  return (
    <Card title="DEXA scans">
      {scans.length === 0 ? (
        <p className={styles.muted}>
          Add a scan and the scale’s body fat is corrected to match it. Lean mass, FFMI, the
          body-fat checks that end a bulk or cut, and your next phase’s targets all follow.
        </p>
      ) : null}
      <ul className={styles.entries}>
        {scans.map((scan) => (
          <ScanRow key={scan.date} scan={scan} onEdit={() => setForm(scan)} />
        ))}
        {voidedDates.map((date) => (
          <li key={`v-${date}`} className={styles.entry}>
            <span className={styles.muted}>{formatDateWithYear(date)} · deleted</span>
            <Button
              variant="ghost"
              aria-label={`Restore scan ${date}`}
              onClick={() => void restore.run(date)}
            >
              Restore
            </Button>
          </li>
        ))}
      </ul>
      {form === null ? (
        <div className={kit.actions}>
          <Button
            variant={scans.length === 0 ? 'primary' : 'default'}
            onClick={() => setForm('new')}
          >
            Add scan
          </Button>
        </div>
      ) : (
        <ScanForm
          key={form === 'new' ? 'new' : form.date}
          scan={form === 'new' ? null : form}
          today={today}
          takenDates={scans.map((s) => s.date)}
          onDone={() => setForm(null)}
        />
      )}
    </Card>
  )
}

function ScanRow({ scan, onEdit }: { scan: DexaScanView; onEdit: () => void }) {
  const units = useUnits()
  const del = useCommand(voidDexaScan)
  return (
    <li className={styles.scan}>
      <div>
        <strong>{scan.pct.toFixed(1)}%</strong> on {formatDateWithYear(scan.date)}
        <p className={styles.muted}>
          {formatMassWithUnit(scan.fatMassLb, units)} fat ·{' '}
          {formatMassWithUnit(scan.leanMassLb, units)} lean and bone
        </p>
        <p className={styles.muted}>{pairingText(scan)}</p>
      </div>
      <div className={styles.scanActions}>
        <Button variant="ghost" aria-label={`Edit scan ${scan.date}`} onClick={onEdit}>
          Edit
        </Button>
        <Button
          variant="ghost"
          aria-label={`Delete scan ${scan.date}`}
          onClick={() => void del.run(scan.date)}
        >
          Delete
        </Button>
      </div>
    </li>
  )
}

function pairingText(scan: DexaScanView): string {
  if (scan.scalePct === null || scan.offsetPct === null) {
    return 'No scale reading near this scan, so the scale can’t be corrected yet. Edit the scan and enter what the scale showed.'
  }
  const source =
    scan.pairedWith === 'entered'
      ? ''
      : scan.pairedReadings === 1
        ? ' (1 reading near the scan)'
        : ` (average of ${scan.pairedReadings} readings near the scan)`
  return `Scale: ${scan.scalePct.toFixed(1)}%${source}. Correction: ${formatPoints(scan.offsetPct)}.`
}

function ScanForm({
  scan,
  today,
  takenDates,
  onDone,
}: {
  scan: DexaScanView | null
  today: LocalDate
  takenDates: readonly LocalDate[]
  onDone: () => void
}) {
  const dateId = useId()
  const units = useUnits()
  const [date, setDate] = useState<string>(scan?.date ?? today)
  // Reports are usually metric, whatever the app shows.
  const [unit, setUnit] = useState<UnitSystem>('kg')
  const [total, setTotal] = useState<number | null>(scan?.totalMassLb ?? null)
  const [fat, setFat] = useState<number | null>(scan?.fatMassLb ?? null)
  const [scale, setScale] = useState<number | null>(
    scan?.pairedWith === 'entered' ? scan.scalePct : null,
  )
  const save = useCommand(saveDexaScan, { success: 'Scan saved' })
  const ready = total !== null && total > 0 && fat !== null && date !== ''
  const replaces = scan === null && takenDates.some((d) => d === date)

  const submit = async () => {
    if (total === null || fat === null) return
    const saved = await save.tryRun({
      date,
      totalMassLb: total,
      fatMassLb: fat,
      scaleBodyFatPct: scale,
    })
    if (saved) onDone()
  }

  return (
    <div className={kit.stack}>
      <Field
        label="Scan date"
        htmlFor={dateId}
        hint={replaces ? 'You already have a scan on this date; saving replaces it.' : undefined}
      >
        <input
          id={dateId}
          type="date"
          className={kit.input}
          value={date}
          max={today}
          disabled={scan !== null}
          onChange={(e) => setDate(e.target.value)}
        />
      </Field>
      <div className={kit.chips} role="group" aria-label="Report unit">
        {(['kg', 'lb'] as const).map((u) => (
          <button
            key={u}
            type="button"
            className={kit.chip}
            aria-pressed={unit === u}
            onClick={() => setUnit(u)}
          >
            {u}
          </button>
        ))}
      </div>
      <Field label={`Total mass (${unit})`}>
        <MassInput
          label="Total mass"
          valueLb={total}
          onChangeLb={setTotal}
          unit={unit}
          stepLb={0.5}
        />
      </Field>
      <Field label={`Fat mass (${unit})`} hint="If the report is in grams: 15,200 g is 15.2 kg.">
        <MassInput label="Fat mass" valueLb={fat} onChangeLb={setFat} unit={unit} stepLb={0.5} />
      </Field>
      <Field
        label="Scale body fat that day (%), optional"
        hint="Leave blank to use the scale readings already logged near the scan."
      >
        <NumberStepper
          label="Scale body fat that day"
          value={scale}
          onChange={setScale}
          step={0.1}
          min={2}
          max={70}
        />
      </Field>
      {ready ? (
        <p>
          <strong>
            {dexaBodyFatPct({ totalMassLb: total, fatMassLb: fat }).toFixed(1)}% body fat
          </strong>{' '}
          at {formatMassWithUnit(total, units)}
          <span className={styles.muted}>
            {' '}
            Counts bone, so it can be about a point below the report’s “tissue % fat”.
          </span>
        </p>
      ) : null}
      <div className={kit.actions}>
        <Button variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button variant="primary" disabled={!ready || save.pending} onClick={() => void submit()}>
          Save scan
        </Button>
      </div>
    </div>
  )
}
