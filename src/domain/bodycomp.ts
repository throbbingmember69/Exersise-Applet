// Body composition. Smoothed body fat (finding #35, G8): the mean of the last `bfSmoothN`
// readings within `bfSmoothWindowDays` when at least `bfSmoothMin` exist, else the latest single
// reading within `bfSingleFallbackDays`, else nothing. "Within N days" means the N calendar days
// ending on the as-of date, like the 7-day weight average. Seed readings count; a user entry
// wins over a seed entry on the same date. With a DEXA scan (domain/dexa.ts) scale readings are
// corrected to it first, and the scan itself is the starting point: readings dated up to it no
// longer count, and later corrected ones are averaged with it. Also lean mass, BMI, FFMI and the two RMR formulas
// behind the maintenance estimate (Mifflin-St Jeor with both sex constants, Katch-McArdle).
import { compareLocalDate, daysBetween } from '@/domain/dates'
import { correctScaleBodyFat, dexaCalibrations, type ScaleBodyFat } from '@/domain/dexa'
import { mean } from '@/domain/rounding'
import type { BodyEntry, DexaScan, LocalDate, Settings, Sex } from '@/domain/types'
import { inToCm, lbToKg } from '@/domain/units'

const BMI_FACTOR = 703
const CM_PER_M = 100

export interface SmoothedBodyFat {
  pct: number
  /** Readings averaged, a DEXA scan included (1 for a single fallback reading). */
  n: number
  /** 'dexa' when a scan is among the averaged readings. */
  quality: 'smoothed' | 'single' | 'dexa'
}

export interface BodyComposition {
  leanLb: number | null
  fatLb: number | null
  bmi: number
  ffmi: number | null
}

export interface MifflinInput {
  weightKg: number
  heightCm: number
  age: number
  sex: Sex
}

interface BfReading extends ScaleBodyFat {
  entry: BodyEntry
}

/** The scale's body-fat readings up to `asOf` as logged, one per date, newest first. */
export function bodyFatReadings(
  entries: readonly BodyEntry[],
  asOf: LocalDate,
): readonly ScaleBodyFat[] {
  const byDate = new Map<LocalDate, BfReading>()
  for (const e of entries) {
    const pct = e.bodyFatPct
    if (e.voidedAt !== null || pct === null || !Number.isFinite(pct)) continue
    if (compareLocalDate(e.date, asOf) > 0) continue
    const prev = byDate.get(e.date)
    if (!prev || outranks(e, prev.entry)) byDate.set(e.date, { date: e.date, pct, entry: e })
  }
  return [...byDate.values()]
    .sort((a, b) => compareLocalDate(b.date, a.date))
    .map(({ date, pct }) => ({ date, pct }))
}

function outranks(a: BodyEntry, b: BodyEntry): boolean {
  if (a.source !== b.source) return a.source === 'user'
  return a.updatedAt >= b.updatedAt
}

interface UsableReading extends ScaleBodyFat {
  isScan: boolean
}

/**
 * What smoothing may use, newest first: the latest scan and the corrected scale readings after
 * it. A scan that can't be compared with the scale stands alone while it is recent enough to be
 * used at all: averaging it with uncorrected readings would mix two different measures.
 */
function usableReadings(
  entries: readonly BodyEntry[],
  scans: readonly DexaScan[],
  asOf: LocalDate,
  s: Settings,
): UsableReading[] {
  const raw = bodyFatReadings(entries, asOf)
  const calibrations = dexaCalibrations(scans, raw, asOf, s)
  const scan = calibrations.at(-1)
  if (!scan) return raw.map((r) => ({ ...r, isScan: false }))
  const scanReading: UsableReading = { date: scan.date, pct: scan.pct, isScan: true }
  if (calibrations.every((c) => c.offsetPct === null)) {
    return daysBetween(scan.date, asOf) < s.bfSingleFallbackDays
      ? [scanReading]
      : raw.map((r) => ({ ...r, isScan: false }))
  }
  const after = raw
    .filter((r) => compareLocalDate(r.date, scan.date) > 0)
    .map((r) => ({
      date: r.date,
      pct: correctScaleBodyFat(r, calibrations) ?? r.pct,
      isScan: false,
    }))
  return [...after, scanReading]
}

/** Smoothed body fat on `asOf`, falling back to one recent reading; null when none is usable. */
export function smoothedBodyFat(
  readings: readonly BodyEntry[],
  asOf: LocalDate,
  s: Settings,
  scans: readonly DexaScan[] = [],
): SmoothedBodyFat | null {
  const all = usableReadings(readings, scans, asOf, s)
  const recent = all
    .filter((r) => daysBetween(r.date, asOf) < s.bfSmoothWindowDays)
    .slice(0, Math.max(1, s.bfSmoothN))
  const avg = mean(recent.map((r) => r.pct))
  // A scan is accurate enough on its own; the minimum count is there for noisy scale readings.
  if (avg !== null && recent.some((r) => r.isScan)) {
    return { pct: avg, n: recent.length, quality: 'dexa' }
  }
  if (avg !== null && recent.length >= s.bfSmoothMin) {
    return { pct: avg, n: recent.length, quality: 'smoothed' }
  }
  const latest = all[0]
  if (latest && daysBetween(latest.date, asOf) < s.bfSingleFallbackDays) {
    return { pct: latest.pct, n: 1, quality: 'single' }
  }
  return null
}

/**
 * Every live entry's body fat up to `asOf`, corrected to the DEXA scans known by then, by date.
 * Empty when no scan could be compared with the scale.
 */
export function correctedBodyFatByDate(
  entries: readonly BodyEntry[],
  scans: readonly DexaScan[],
  asOf: LocalDate,
  s: Settings,
): ReadonlyMap<LocalDate, number> {
  const readings = bodyFatReadings(entries, asOf)
  const calibrations = dexaCalibrations(scans, readings, asOf, s)
  const out = new Map<LocalDate, number>()
  for (const r of readings) {
    const pct = correctScaleBodyFat(r, calibrations)
    if (pct !== null) out.set(r.date, pct)
  }
  return out
}

/** Lean mass = weight × (1 − body fat / 100). */
export function leanMassLb(weightLb: number, bodyFatPct: number): number {
  return weightLb * (1 - bodyFatPct / 100)
}

/** BMI = 703 × lb / in². */
export function bmi(weightLb: number, heightIn: number): number {
  return (BMI_FACTOR * weightLb) / (heightIn * heightIn)
}

/** FFMI = lean mass (kg) / height (m)². */
export function ffmi(leanLb: number, heightIn: number): number {
  const m = inToCm(heightIn) / CM_PER_M
  return lbToKg(leanLb) / (m * m)
}

/** Mifflin-St Jeor RMR = 10W + 6.25H − 5A + 5 (male) or − 161 (female). */
export function mifflinStJeor({ weightKg, heightCm, age, sex }: MifflinInput): number {
  return 10 * weightKg + 6.25 * heightCm - 5 * age + (sex === 'male' ? 5 : -161)
}

/** Katch-McArdle RMR = 370 + 21.6 × lean mass (kg). */
export function katchMcArdle(leanKg: number): number {
  return 370 + 21.6 * leanKg
}

/** The derived body-composition card: lean and fat mass (when body fat is known), BMI, FFMI. */
export function bodyComposition(
  weightLb: number,
  bodyFatPct: number | null,
  heightIn: number,
): BodyComposition {
  const leanLb = bodyFatPct === null ? null : leanMassLb(weightLb, bodyFatPct)
  return {
    leanLb,
    fatLb: leanLb === null ? null : weightLb - leanLb,
    bmi: bmi(weightLb, heightIn),
    ffmi: leanLb === null ? null : ffmi(leanLb, heightIn),
  }
}
