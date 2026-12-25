import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import { disposeCtx, renderScreen, type TestCtx } from '@/app/testing'
import { kgToLb } from '@/domain/units'
import { createTestCtx } from '@/services/context'
import { saveScaleReading } from '@/services/nutrition/body'
import Body from '.'

const ctxs: TestCtx[] = []
function ctx(): TestCtx {
  const c = createTestCtx({ startMs: Date.UTC(2026, 11, 12, 18) })
  ctxs.push(c)
  return c
}
afterEach(async () => {
  for (const c of ctxs.splice(0)) await disposeCtx(c)
})

async function type(label: string, text: string) {
  const input = screen.getByLabelText(label)
  await userEvent.clear(input)
  await userEvent.type(input, text)
  await userEvent.tab()
}

describe('DEXA scans on the Body screen', () => {
  it('adds a scan from the report’s kilograms and corrects the scale’s numbers', async () => {
    const c = ctx()
    const day = { weightLb: 176.4, bodyFatPct: 16, confirmed: true }
    await saveScaleReading(c, { ...day, date: '2026-12-10' })
    await saveScaleReading(c, { ...day, date: '2026-12-11' })
    renderScreen(<Body />, { ctx: c })

    await userEvent.click(await screen.findByRole('button', { name: 'Add scan' }))
    const save = screen.getByRole('button', { name: 'Save scan' })
    expect(save).toBeDisabled()
    const date = screen.getByLabelText('Scan date')
    await userEvent.clear(date)
    await userEvent.type(date, '2026-12-10')
    await type('Total mass (kg)', '80')
    await type('Fat mass (kg)', '16')
    expect(screen.getByText('20.0% body fat')).toBeInTheDocument()
    await userEvent.click(save)

    const card = (await screen.findByText('20.0%', { selector: 'strong' })).closest('section')!
    expect(
      within(card).getByText(
        'Scale: 16.0% (average of 2 readings near the scan). Correction: +4.0 points.',
      ),
    ).toBeInTheDocument()
    expect(screen.getByText('Body fat (DEXA + scale)')).toBeInTheDocument()
    expect(screen.getByText(/corrected by \+4\.0 points to match your DEXA scan/)).toBeVisible()
    expect(screen.getAllByText(/20\.0% BF \(scale 16\.0%\)/)).toHaveLength(2)
    const [row] = await c.db.dexaScans.toArray()
    expect(row).toMatchObject({ date: '2026-12-10', scaleBodyFatPct: null })
    expect(row?.totalMassLb).toBeCloseTo(kgToLb(80), 6)
  })

  it('asks for the scale’s number when none was logged, and takes it through Edit', async () => {
    const c = ctx()
    await c.db.dexaScans.add({
      date: '2026-12-10' as never,
      totalMassLb: 180,
      fatMassLb: 36,
      scaleBodyFatPct: null,
      createdAt: 0,
      updatedAt: 0,
      voidedAt: null,
    })
    renderScreen(<Body />, { ctx: c })
    expect(await screen.findByText(/No scale reading near this scan/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Edit scan 2026-12-10' }))
    expect(screen.getByLabelText('Scan date')).toBeDisabled()
    await type('Scale body fat that day', '15.5')
    await userEvent.click(screen.getByRole('button', { name: 'Save scan' }))
    expect(await screen.findByText('Scale: 15.5%. Correction: +4.5 points.')).toBeInTheDocument()
    expect((await c.db.dexaScans.toArray())[0]?.scaleBodyFatPct).toBe(15.5)
  })

  it('deletes and restores a scan', async () => {
    const c = ctx()
    await c.db.dexaScans.add({
      date: '2026-12-10' as never,
      totalMassLb: 180,
      fatMassLb: 36,
      scaleBodyFatPct: 15,
      createdAt: 0,
      updatedAt: 0,
      voidedAt: null,
    })
    renderScreen(<Body />, { ctx: c })
    await userEvent.click(await screen.findByRole('button', { name: 'Delete scan 2026-12-10' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Restore scan 2026-12-10' }))
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Delete scan 2026-12-10' })).toBeInTheDocument(),
    )
  })
})
