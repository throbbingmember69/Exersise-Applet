// The CSV exports (the spec's sets, body entries and nutrition entries, plus cardio), read from the database and
// formatted by domain/csv.ts: lb units, ISO dates, voided rows left out. Files start with a UTF-8
// byte-order mark so spreadsheet apps pick the right encoding.
import { bodyCsv, cardioCsv, csvFileName, nutritionCsv, setsCsv, type CsvKind } from '@/domain/csv'
import { correctedBodyFatByDate } from '@/domain/bodycomp'
import type { LocalDate } from '@/domain/types'
import { today, type ServiceCtx } from '../context'
import { loadSettings } from '../settings'

export type { CsvKind }

export const CSV_KINDS: readonly CsvKind[] = ['sets', 'cardio', 'body', 'nutrition']

export interface CsvExport {
  fileName: string
  mimeType: 'text/csv'
  text: string
}

export async function exportCsv(
  ctx: Pick<ServiceCtx, 'db' | 'now'>,
  kind: CsvKind,
  opts: { today?: LocalDate } = {},
): Promise<CsvExport> {
  const date = opts.today ?? today(ctx)
  return {
    fileName: csvFileName(kind, date),
    mimeType: 'text/csv',
    text: await csvText(ctx, kind, date),
  }
}

async function csvText(
  ctx: Pick<ServiceCtx, 'db'>,
  kind: CsvKind,
  asOf: LocalDate,
): Promise<string> {
  const { db } = ctx
  const options = { bom: true }
  switch (kind) {
    case 'sets': {
      const input = await db.transaction(
        'r',
        [db.sessions, db.sessionExercises, db.setLogs, db.programDays, db.gyms, db.bodyEntries],
        async () => ({
          sessions: await db.sessions.toArray(),
          sessionExercises: await db.sessionExercises.toArray(),
          setLogs: await db.setLogs.toArray(),
          programDays: await db.programDays.toArray(),
          gyms: await db.gyms.toArray(),
          bodyEntries: await db.bodyEntries.toArray(),
        }),
      )
      return setsCsv(input, options)
    }
    case 'cardio': {
      const input = await db.transaction(
        'r',
        [db.sessions, db.cardioLogs, db.programDays],
        async () => ({
          sessions: await db.sessions.toArray(),
          cardioLogs: await db.cardioLogs.toArray(),
          programDays: await db.programDays.toArray(),
        }),
      )
      return cardioCsv(input, options)
    }
    case 'body': {
      const [entries, scans, settings] = await Promise.all([
        db.bodyEntries.toArray(),
        db.dexaScans.toArray(),
        loadSettings(ctx),
      ])
      return bodyCsv(entries, options, correctedBodyFatByDate(entries, scans, asOf, settings))
    }
    case 'nutrition':
      return nutritionCsv(await db.nutritionEntries.toArray(), options)
  }
}
