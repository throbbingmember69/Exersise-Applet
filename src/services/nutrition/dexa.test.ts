import { afterEach, describe, expect, it } from 'vitest'
import { addDays, parseLocalDate } from '@/domain/dates'
import type { LocalDate } from '@/domain/types'
import { createTestCtx } from '../context'
import { exportCsv } from '../data/csvExport'
import { isServiceError } from '../errors'
import { saveScaleReading } from './body'
import { getCheckInView, getBodyView } from './queries'
import { syncCheckIns } from './checkin'
import { restoreDexaScan, saveDexaScan, voidDexaScan } from './dexa'
import { proposePhase, startPhase } from './phase'

const ctxs: ReturnType<typeof createTestCtx>[] = []
function ctx() {
  const c = createTestCtx({ startMs: Date.UTC(2027, 0, 1, 12) })
  ctxs.push(c)
  return c
}
type Ctx = ReturnType<typeof ctx>
afterEach(async () => {
  for (const c of ctxs.splice(0)) {
    c.db.close()
    await c.db.delete()
  }
})

const D = (s: string) => parseLocalDate(s)
const SCAN_DAY = D('2026-12-10')
/** A made-up 180 lb scan at 20%. */
const SCAN = { date: SCAN_DAY, totalMassLb: 180, fatMassLb: 36 }

const TARGET = { kcal: 2800, proteinG: 160, fatPct: 25 }

async function logScale(c: Ctx, from: LocalDate, days: number, bodyFatPct: number) {
  for (let i = 0; i < days; i++) {
    await saveScaleReading(c, {
      date: addDays(from, i),
      weightLb: 180,
      bodyFatPct,
      confirmed: true,
    })
  }
}

async function codeOf(p: Promise<unknown>): Promise<string | null> {
  return p.then(
    () => null,
    (e: unknown) => (isServiceError(e) ? e.code : String(e)),
  )
}

describe('saveDexaScan', () => {
  it('corrects the scale everywhere it is read and leaves the logged rows alone', async () => {
    const c = ctx()
    await logScale(c, addDays(SCAN_DAY, -2), 5, 16)
    const logged = await c.db.bodyEntries.toArray()
    const asOf = addDays(SCAN_DAY, 20)

    const before = await getBodyView(c, { asOf })
    expect(before.scaleCorrectionPct).toBeNull()
    expect(before.entries[0]).toMatchObject({ bodyFatPct: 16, correctedBodyFatPct: null })
    expect(before.bodyComposition?.smoothedBodyFat?.pct).toBeCloseTo(16, 9)

    await saveDexaScan(c, SCAN)
    const after = await getBodyView(c, { asOf })
    expect(after.scaleCorrectionPct).toBeCloseTo(4, 9)
    expect(after.entries[0]?.bodyFatPct).toBe(16)
    expect(after.entries[0]?.correctedBodyFatPct).toBeCloseTo(20, 9)
    const comp = after.bodyComposition
    expect(comp?.smoothedBodyFat?.pct).toBeCloseTo(20, 9)
    expect(comp?.leanMassLb).toBeCloseTo(comp!.weightLb * 0.8, 9)
    expect(after.dexaScans).toHaveLength(1)
    expect(after.dexaScans[0]).toMatchObject({
      date: SCAN_DAY,
      totalMassLb: 180,
      fatMassLb: 36,
      leanMassLb: 144,
      scalePct: 16,
      pairedWith: 'readings',
      pairedReadings: 3,
    })
    expect(await c.db.bodyEntries.toArray()).toEqual(logged)
  })

  it('replaces the numbers when the same date is saved again', async () => {
    const c = ctx()
    await saveDexaScan(c, SCAN)
    const first = await c.db.dexaScans.get(SCAN_DAY)
    c.advance(1000)
    await saveDexaScan(c, { ...SCAN, fatMassLb: 27, scaleBodyFatPct: 13 })
    expect(await c.db.dexaScans.toArray()).toEqual([
      { ...first, fatMassLb: 27, scaleBodyFatPct: 13, updatedAt: c.now() },
    ])
  })

  it('refuses impossible numbers and future dates', async () => {
    const c = ctx()
    expect(await codeOf(saveDexaScan(c, { ...SCAN, date: '2027-01-02' }))).toBe('future_date')
    expect(await codeOf(saveDexaScan(c, { ...SCAN, date: '' }))).toBe('invalid_date')
    expect(await codeOf(saveDexaScan(c, { ...SCAN, totalMassLb: 20 }))).toBe('invalid_totalMassLb')
    // Grams typed as kilograms, a swapped pair, and a blank.
    for (const fatMassLb of [36000, 180, 0, Number.NaN]) {
      expect(await codeOf(saveDexaScan(c, { ...SCAN, fatMassLb })), String(fatMassLb)).toBe(
        'invalid_fatMassLb',
      )
    }
    expect(await codeOf(saveDexaScan(c, { ...SCAN, scaleBodyFatPct: 90 }))).toBe(
      'invalid_scaleBodyFatPct',
    )
    expect(await c.db.dexaScans.count()).toBe(0)
  })
})

describe('voidDexaScan and restoreDexaScan', () => {
  it('takes the correction away and brings it back', async () => {
    const c = ctx()
    await logScale(c, SCAN_DAY, 3, 16)
    await saveDexaScan(c, SCAN)
    const asOf = addDays(SCAN_DAY, 5)
    await voidDexaScan(c, SCAN_DAY)
    let view = await getBodyView(c, { asOf })
    expect(view).toMatchObject({
      dexaScans: [],
      voidedDexaDates: [SCAN_DAY],
      scaleCorrectionPct: null,
    })
    expect(view.bodyComposition?.smoothedBodyFat?.pct).toBeCloseTo(16, 9)
    await restoreDexaScan(c, SCAN_DAY)
    view = await getBodyView(c, { asOf })
    expect(view.voidedDexaDates).toEqual([])
    expect(view.scaleCorrectionPct).toBeCloseTo(4, 9)
  })

  it('reports a date without a scan', async () => {
    expect(await codeOf(voidDexaScan(ctx(), SCAN_DAY))).toBe('not_found')
  })
})

describe('what a scan changes downstream', () => {
  it('the bulk’s body-fat ceiling is judged on corrected numbers, from the scan on', async () => {
    const c = ctx()
    const start = D('2026-11-19')
    await logScale(c, start, 30, 16) // the scale says 16%, under the 18% ceiling
    await startPhase(c, { type: 'bulk', startDate: start, ...TARGET })
    await saveDexaScan(c, SCAN) // day 21 of the phase
    c.setNow(Date.UTC(2026, 11, 18, 12))
    await syncCheckIns(c, { asOf: D('2026-12-18') })
    const view = await getCheckInView(c, { asOf: D('2026-12-18') })
    const rows = [...(view.pending ? [view.pending.checkIn] : []), ...view.history]
    const prompts = rows
      .sort((a, b) => a.phaseWeekIndex - b.phaseWeekIndex)
      .map((r) => [r.dueDate, r.switchPrompt?.reasons ?? null])
    expect(prompts).toEqual([
      ['2026-11-26', null],
      ['2026-12-03', null],
      ['2026-12-10', ['bf_ceiling']],
      ['2026-12-17', ['bf_ceiling']],
    ])
  })

  it('a new cut’s protein uses the corrected lean mass', async () => {
    const c = ctx()
    await logScale(c, addDays(SCAN_DAY, -3), 7, 16)
    await saveDexaScan(c, SCAN)
    const startDate = addDays(SCAN_DAY, 1)
    const view = await proposePhase(c, { type: 'cut', startDate })
    expect(view.bodyFat?.quality).toBe('dexa')
    expect(view.leanLb).toBeCloseTo(view.trendLb * 0.8, 6)
    await startPhase(c, { type: 'cut', startDate, ...TARGET })
    expect((await c.db.phases.toArray())[0]?.bfQuality).toBe('dexa')
  })

  it('the body CSV shows both the logged and the corrected body fat', async () => {
    const c = ctx()
    await logScale(c, SCAN_DAY, 1, 16)
    await saveDexaScan(c, SCAN)
    const { text } = await exportCsv(c, 'body')
    expect(text).toContain('2026-12-10,180,16,20,')
  })
})
