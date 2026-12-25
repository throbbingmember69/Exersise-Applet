// DEXA scans as the reference for the smart scale (DECISIONS "DEXA scans").
// A scan's body fat is fat mass ÷ total mass, bone included, because the app's lean mass is
// weight × (1 − body fat); reports often headline "tissue %fat", which leaves bone out and reads
// about a point higher.
//
// Each scan is paired with what the scale said around it: the value the user typed for that day,
// else the mean of the `bfSmoothN` scale readings nearest to it within `dexaPairWindowDays`. The
// difference (scan − scale) is that scan's offset, in percentage points. A scale reading is
// corrected by the offset on its date: linear between two scans, constant before the first and
// after the last. Everything is derived when read; the logged readings are never changed.
//
// As-of evaluations (check-ins, phase starts) only know scans and readings dated on or before
// that day, so a later scan never rewrites what an earlier week was judged on.
import { compareLocalDate, daysBetween } from '@/domain/dates'
import { clamp, mean } from '@/domain/rounding'
import type { DexaScan, LocalDate, Settings } from '@/domain/types'

/** One scale body-fat reading (one per date). */
export interface ScaleBodyFat {
  date: LocalDate
  pct: number
}

/** A scan with the scale reading it was paired with. */
export interface DexaCalibration {
  date: LocalDate
  /** The scan's body fat, % of total mass. */
  pct: number
  /** What the scale said around the scan; null when there is nothing to compare with. */
  scalePct: number | null
  /** Scan − scale, percentage points; null without a scale reading. */
  offsetPct: number | null
  /** Where scalePct comes from. */
  pairedWith: 'entered' | 'readings' | null
  /** Logged readings averaged into scalePct (0 when typed or missing). */
  pairedReadings: number
}

/** Body fat of a scan: fat ÷ total mass (bone included) × 100. */
export function dexaBodyFatPct(scan: Pick<DexaScan, 'totalMassLb' | 'fatMassLb'>): number {
  return (scan.fatMassLb / scan.totalMassLb) * 100
}

/** Every live scan dated on or before `asOf` with its offset, oldest first. */
export function dexaCalibrations(
  scans: readonly DexaScan[],
  readings: readonly ScaleBodyFat[],
  asOf: LocalDate,
  s: Settings,
): DexaCalibration[] {
  const known = readings.filter((r) => compareLocalDate(r.date, asOf) <= 0)
  return scans
    .filter((scan) => scan.voidedAt === null && compareLocalDate(scan.date, asOf) <= 0)
    .sort((a, b) => compareLocalDate(a.date, b.date))
    .map((scan) => calibrate(scan, known, s))
}

function calibrate(
  scan: DexaScan,
  readings: readonly ScaleBodyFat[],
  s: Settings,
): DexaCalibration {
  const pct = dexaBodyFatPct(scan)
  const base = { date: scan.date, pct }
  if (scan.scaleBodyFatPct !== null) {
    return {
      ...base,
      scalePct: scan.scaleBodyFatPct,
      offsetPct: pct - scan.scaleBodyFatPct,
      pairedWith: 'entered',
      pairedReadings: 0,
    }
  }
  const nearest = readings
    .map((r) => ({ ...r, distance: Math.abs(daysBetween(scan.date, r.date)) }))
    .filter((r) => r.distance <= s.dexaPairWindowDays)
    .sort((a, b) => a.distance - b.distance || compareLocalDate(a.date, b.date))
    .slice(0, Math.max(1, s.bfSmoothN))
  const scalePct = mean(nearest.map((r) => r.pct))
  return {
    ...base,
    scalePct,
    offsetPct: scalePct === null ? null : pct - scalePct,
    pairedWith: scalePct === null ? null : 'readings',
    pairedReadings: nearest.length,
  }
}

/**
 * The scale's correction on a date in percentage points: linear between the scans around it,
 * constant outside them. Null when no scan could be paired with the scale.
 */
export function scaleOffsetOn(
  calibrations: readonly DexaCalibration[],
  date: LocalDate,
): number | null {
  let before: { date: LocalDate; offset: number } | null = null
  for (const c of calibrations) {
    if (c.offsetPct === null) continue
    const point = { date: c.date, offset: c.offsetPct }
    if (compareLocalDate(point.date, date) >= 0) {
      if (!before) return point.offset
      const share = daysBetween(before.date, date) / daysBetween(before.date, point.date)
      return before.offset + share * (point.offset - before.offset)
    }
    before = point
  }
  return before?.offset ?? null
}

/** A scale reading corrected by the offset on its date; null when there is no correction. */
export function correctScaleBodyFat(
  reading: ScaleBodyFat,
  calibrations: readonly DexaCalibration[],
): number | null {
  const offset = scaleOffsetOn(calibrations, reading.date)
  return offset === null ? null : clamp(reading.pct + offset, 0, 100)
}
