// DEXA scan commands. One scan per date; saving a date again replaces that scan's numbers. Scans
// only change what is derived from the scale's readings (domain/dexa.ts): no body entry, check-in
// or phase row is touched here. Deleting is a soft void, restorable.
import { dexaBodyFatPct } from '@/domain/dexa'
import type { DexaScan, LocalDate } from '@/domain/types'
import { today, type ServiceCtx } from '../context'
import { ServiceError } from '../errors'
import { BODY_RANGES } from './body'
import { checkNotFuture, toLocalDate } from './queries'

export interface DexaScanInput {
  date: string
  /** Total mass on the report (fat + lean + bone). */
  totalMassLb: number
  /** Fat mass on the report. */
  fatMassLb: number
  /** What the scale read that day; null or omitted = use the logged readings nearby. */
  scaleBodyFatPct?: number | null
}

/** Save a scan (upsert by date). Restores the date's scan if it was deleted. */
export async function saveDexaScan(ctx: ServiceCtx, input: DexaScanInput): Promise<void> {
  const date = checkNotFuture(toLocalDate(input.date), today(ctx))
  const { totalMassLb, fatMassLb } = input
  const scaleBodyFatPct = input.scaleBodyFatPct ?? null
  const { min, max } = BODY_RANGES.weightLb
  if (!inRange(totalMassLb, min, max)) {
    throw new ServiceError('invalid_totalMassLb', `Total mass must be ${min} to ${max} lb`, {
      value: totalMassLb,
    })
  }
  const bf = BODY_RANGES.bodyFatPct
  if (
    !Number.isFinite(fatMassLb) ||
    !inRange(dexaBodyFatPct({ totalMassLb, fatMassLb }), bf.min, bf.max)
  ) {
    throw new ServiceError(
      'invalid_fatMassLb',
      `Fat mass must be ${bf.min}% to ${bf.max}% of total mass; check both numbers and the unit`,
      { value: fatMassLb },
    )
  }
  if (scaleBodyFatPct !== null && !inRange(scaleBodyFatPct, bf.min, bf.max)) {
    throw new ServiceError(
      'invalid_scaleBodyFatPct',
      `Scale body fat must be between ${bf.min}% and ${bf.max}%`,
      { value: scaleBodyFatPct },
    )
  }
  const { db } = ctx
  const now = ctx.now()
  await db.transaction('rw', db.dexaScans, async () => {
    const existing = await db.dexaScans.get(date)
    const scan: DexaScan = {
      date,
      totalMassLb,
      fatMassLb,
      scaleBodyFatPct,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      voidedAt: null,
    }
    await db.dexaScans.put(scan)
  })
}

/** Soft-delete a scan: scale readings go back to being uncorrected (or to the other scans). */
export async function voidDexaScan(ctx: ServiceCtx, date: string): Promise<void> {
  await setVoided(ctx, toLocalDate(date), ctx.now())
}

/** Undo a delete. */
export async function restoreDexaScan(ctx: ServiceCtx, date: string): Promise<void> {
  await setVoided(ctx, toLocalDate(date), null)
}

async function setVoided(ctx: ServiceCtx, date: LocalDate, voidedAt: number | null): Promise<void> {
  const { db } = ctx
  await db.transaction('rw', db.dexaScans, async () => {
    const scan = await db.dexaScans.get(date)
    if (!scan) throw new ServiceError('not_found', `No DEXA scan on ${date}`, { date })
    if ((scan.voidedAt === null) !== (voidedAt === null)) {
      await db.dexaScans.update(date, { voidedAt })
    }
  })
}

function inRange(value: number, min: number, max: number): boolean {
  return Number.isFinite(value) && value >= min && value <= max
}
