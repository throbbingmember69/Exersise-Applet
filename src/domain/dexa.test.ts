import { describe, expect, it } from 'vitest'
import { parseLocalDate } from '@/domain/dates'
import { DEFAULT_SETTINGS } from '@/domain/settings/registry'
import type { BodyEntry, DexaScan, Settings } from '@/domain/types'
import { correctedBodyFatByDate, smoothedBodyFat } from './bodycomp'
import {
  correctScaleBodyFat,
  dexaBodyFatPct,
  dexaCalibrations,
  scaleOffsetOn,
  type DexaCalibration,
} from './dexa'

const d = parseLocalDate
const s = DEFAULT_SETTINGS

/** A made-up scan: 180 lb total, so `pct` = fat mass ÷ 1.8. */
function scan(date: string, pct: number, extra: Partial<DexaScan> = {}): DexaScan {
  return {
    date: d(date),
    totalMassLb: 180,
    fatMassLb: 1.8 * pct,
    scaleBodyFatPct: null,
    createdAt: 0,
    updatedAt: 0,
    voidedAt: null,
    ...extra,
  }
}

const reading = (date: string, pct: number) => ({ date: d(date), pct })

function entry(date: string, bodyFatPct: number | null): BodyEntry {
  return {
    date: d(date),
    weightLb: 180,
    bodyFatPct,
    muscleMassLb: null,
    skeletalMusclePct: null,
    subcutFatPct: null,
    visceralRating: null,
    source: 'user',
    note: '',
    createdAt: 0,
    updatedAt: 0,
    voidedAt: null,
  }
}

describe('dexaBodyFatPct', () => {
  it('is fat over total mass, bone included', () => {
    // 36 fat + 137 lean + 7 bone: 20% of the body, 20.8% of soft tissue.
    expect(dexaBodyFatPct({ totalMassLb: 180, fatMassLb: 36 })).toBeCloseTo(20, 10)
  })
})

describe('dexaCalibrations', () => {
  const asOf = d('2026-12-31')

  it('pairs a scan with the mean of the three nearest scale readings, either side', () => {
    const readings = [
      reading('2026-12-01', 10), // in the window, but fourth nearest
      reading('2026-12-08', 15.8),
      reading('2026-12-10', 16),
      reading('2026-12-13', 16.2),
    ]
    const [c] = dexaCalibrations([scan('2026-12-10', 20)], readings, asOf, s)
    expect(c).toMatchObject({ pairedWith: 'readings', pairedReadings: 3 })
    expect(c?.scalePct).toBeCloseTo(16, 10)
    expect(c?.offsetPct).toBeCloseTo(4, 10)
  })

  it('looks 14 days either way and no further', () => {
    const at = (date: string) =>
      dexaCalibrations([scan('2026-12-15', 20)], [reading(date, 16)], asOf, s)[0]?.scalePct
    expect(at('2026-12-01')).toBe(16)
    expect(at('2026-12-29')).toBe(16)
    expect(at('2026-11-30')).toBeNull()
    expect(at('2026-12-30')).toBeNull()
    const wide: Settings = { ...s, dexaPairWindowDays: 15 }
    expect(
      dexaCalibrations([scan('2026-12-15', 20)], [reading('2026-11-30', 16)], asOf, wide)[0]
        ?.scalePct,
    ).toBe(16)
  })

  it('prefers a scale value typed with the scan', () => {
    const typed = scan('2026-12-10', 20, { scaleBodyFatPct: 15 })
    const [c] = dexaCalibrations([typed], [reading('2026-12-10', 17)], asOf, s)
    expect(c).toMatchObject({ scalePct: 15, pairedWith: 'entered', pairedReadings: 0 })
    expect(c?.offsetPct).toBeCloseTo(5, 10)
  })

  it('keeps a scan it can’t compare, without an offset', () => {
    expect(dexaCalibrations([scan('2026-12-10', 20)], [], asOf, s)[0]).toMatchObject({
      scalePct: null,
      offsetPct: null,
      pairedWith: null,
      pairedReadings: 0,
    })
  })

  it('ignores deleted scans and anything dated after the as-of day', () => {
    const scans = [scan('2026-12-20', 19), scan('2026-12-10', 20), scan('2026-12-05', 21)]
    const voided = scans.map((x) => (x.date === d('2026-12-05') ? { ...x, voidedAt: 1 } : x))
    const readings = [reading('2026-12-10', 16), reading('2026-12-12', 10)]
    const early = dexaCalibrations(voided, readings, d('2026-12-11'), s)
    expect(early.map((c) => [c.date, c.scalePct])).toEqual([['2026-12-10', 16]])
    expect(dexaCalibrations(voided, readings, asOf, s).map((c) => c.date)).toEqual([
      '2026-12-10',
      '2026-12-20',
    ])
  })
})

describe('scaleOffsetOn', () => {
  const at = (date: string, offsetPct: number | null): DexaCalibration => ({
    date: d(date),
    pct: 20,
    scalePct: offsetPct === null ? null : 20 - offsetPct,
    offsetPct,
    pairedWith: offsetPct === null ? null : 'readings',
    pairedReadings: 1,
  })

  it('is constant outside the scans and linear between them', () => {
    const two = [at('2026-12-01', 4), at('2026-12-15', null), at('2026-12-21', 2)]
    expect(scaleOffsetOn(two, d('2026-09-01'))).toBe(4)
    expect(scaleOffsetOn(two, d('2026-12-01'))).toBe(4)
    expect(scaleOffsetOn(two, d('2026-12-11'))).toBeCloseTo(3, 10)
    expect(scaleOffsetOn(two, d('2026-12-21'))).toBe(2)
    expect(scaleOffsetOn(two, d('2027-03-01'))).toBe(2)
  })

  it('is null without a scan that could be compared', () => {
    expect(scaleOffsetOn([], d('2026-12-01'))).toBeNull()
    expect(scaleOffsetOn([at('2026-12-01', null)], d('2026-12-01'))).toBeNull()
    expect(correctScaleBodyFat(reading('2026-12-01', 16), [])).toBeNull()
  })

  it('keeps a corrected value a percentage', () => {
    expect(correctScaleBodyFat(reading('2026-12-01', 3), [at('2026-12-01', -5)])).toBe(0)
  })
})

describe('smoothedBodyFat with DEXA scans', () => {
  const scans = [scan('2026-12-10', 20)]
  const entries = [entry('2026-12-08', 15.8), entry('2026-12-09', 16), entry('2026-12-10', 16.2)]

  it('is exactly the scan on the day of the scan', () => {
    const v = smoothedBodyFat(entries, d('2026-12-10'), s, scans)
    expect(v).toMatchObject({ n: 1, quality: 'dexa' })
    expect(v?.pct).toBeCloseTo(20, 10)
  })

  it('averages the scan with corrected readings after it, then only corrected readings', () => {
    // Every reading below sits 1 point over the scale's 16, so 21 once corrected by +4.
    const later = [...entries, entry('2026-12-20', 17), entry('2026-12-21', 17)]
    // The pairing keeps the three readings nearest the scan: 15.8, 16 and 16.2.
    const withScan = smoothedBodyFat(later, d('2026-12-21'), s, scans)
    expect(withScan).toMatchObject({ n: 3, quality: 'dexa' })
    expect(withScan?.pct).toBeCloseTo((20 + 21 + 21) / 3, 10)
    const after = smoothedBodyFat([...later, entry('2026-12-22', 17)], d('2026-12-22'), s, scans)
    expect(after).toMatchObject({ n: 3, quality: 'smoothed' })
    expect(after?.pct).toBeCloseTo(21, 10)
  })

  it('leaves evaluations before the scan as they were', () => {
    const before = d('2026-12-09')
    expect(smoothedBodyFat(entries, before, s, scans)).toEqual(smoothedBodyFat(entries, before, s))
  })

  it('uses the scan alone when nothing links it to the scale, and drops it after 90 days', () => {
    const far = [entry('2026-11-01', 15), entry('2027-01-10', 15), entry('2027-01-11', 15)]
    const soon = smoothedBodyFat(far, d('2026-12-20'), s, scans)
    expect(soon).toMatchObject({ n: 1, quality: 'dexa' })
    expect(soon?.pct).toBeCloseTo(20, 10)
    const stale = smoothedBodyFat(far, d('2027-01-12'), s, scans)
    expect(stale).toMatchObject({ n: 1, quality: 'single' })
    expect(stale?.pct).toBeCloseTo(20, 10)
    const recent = [entry('2027-03-09', 15), entry('2027-03-10', 15)]
    expect(smoothedBodyFat(recent, d('2027-03-10'), s, scans)).toEqual({
      pct: 15,
      n: 2,
      quality: 'smoothed',
    })
  })

  it('is unchanged without scans or with only deleted ones', () => {
    const asOf = d('2026-12-10')
    const plain = smoothedBodyFat(entries, asOf, s)
    expect(plain?.pct).toBeCloseTo(16, 10)
    expect(smoothedBodyFat(entries, asOf, s, [{ ...scans[0]!, voidedAt: 1 }])).toEqual(plain)
  })
})

describe('correctedBodyFatByDate', () => {
  it('corrects every logged reading, older ones included, and skips blank days', () => {
    const entries = [entry('2026-10-01', 14), entry('2026-12-10', 16), entry('2026-12-11', null)]
    const out = correctedBodyFatByDate(entries, [scan('2026-12-10', 20)], d('2026-12-31'), s)
    expect([...out.keys()].sort()).toEqual(['2026-10-01', '2026-12-10'])
    expect(out.get(d('2026-10-01'))).toBeCloseTo(18, 10)
    expect(out.get(d('2026-12-10'))).toBeCloseTo(20, 10)
  })

  it('is empty without a scan', () => {
    expect(correctedBodyFatByDate([entry('2026-10-01', 14)], [], d('2026-12-31'), s).size).toBe(0)
  })
})
