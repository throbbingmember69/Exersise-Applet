import { describe, expect, it } from 'vitest'
import { BACKUP_FORMAT, BACKUP_SCHEMA_VERSION, parseBackup, TABLE_NAMES } from '@/db/backupSchema'
import { seedRows } from '@/db/populate'
import { NOVEMBER_SEED, OCTOBER_SEED, SPEC_SEED } from '@/seed'
import {
  MIGRATIONS,
  MigrationError,
  migrateBackup,
  migrateBackupWith,
  migrateTables,
  v1ToV2 as realV1ToV2,
  v3ToV4 as realV3ToV4,
  v4ToV5 as realV4ToV5,
  v5ToV6 as realV5ToV6,
  type Migration,
} from '.'

function file(schemaVersion: unknown, tables: unknown = { profile: [], setLogs: [] }) {
  return { format: BACKUP_FORMAT, schemaVersion, appVersion: '0.1.0', exportedAt: 0, tables }
}

function deepFreeze<T>(x: T): T {
  if (x !== null && typeof x === 'object' && !Object.isFrozen(x)) {
    Object.freeze(x)
    for (const v of Object.values(x)) deepFreeze(v)
  }
  return x
}

// A hypothetical future chain: v2 renames setLogs.rpe → rir, v3 adds a `tags` array to sessions.
const v1ToV2: Migration = {
  from: 1,
  upgradeTables: (t) => ({
    ...t,
    setLogs: (t.setLogs as { rpe: number }[]).map(({ rpe, ...rest }) => ({
      ...rest,
      rir: 10 - rpe,
    })),
  }),
}
const v2ToV3: Migration = {
  from: 2,
  upgradeTables: (t) => ({
    ...t,
    sessions: ((t.sessions as object[] | undefined) ?? []).map((s) => ({ ...s, tags: [] })),
  }),
}

describe('migrateBackup', () => {
  it('the chain covers every version below the current one, in order', () => {
    expect(MIGRATIONS.map((m) => m.from)).toEqual(
      Array.from({ length: BACKUP_SCHEMA_VERSION - 1 }, (_, i) => i + 1),
    )
  })

  it('returns a current-version file unchanged', () => {
    const raw = deepFreeze(file(BACKUP_SCHEMA_VERSION))
    expect(migrateBackup(raw)).toBe(raw)
  })

  it('refuses a file from a newer schema', () => {
    const raw = file(BACKUP_SCHEMA_VERSION + 1)
    expect(() => migrateBackup(raw)).toThrow(MigrationError)
    try {
      migrateBackup(raw)
    } catch (e) {
      expect(e).toMatchObject({
        kind: 'newer_version',
        version: BACKUP_SCHEMA_VERSION + 1,
        currentVersion: BACKUP_SCHEMA_VERSION,
      })
      expect((e as Error).message).toMatch(/newer version of the app/)
    }
  })

  it('passes anything that is not a recognisable backup through for parseBackup to explain', () => {
    for (const raw of [null, 42, 'text', [1, 2], {}, { format: 'other', schemaVersion: 1 }]) {
      expect(migrateBackup(raw)).toBe(raw)
    }
    for (const version of [undefined, '1', 0, -1, 1.5]) {
      const raw = file(version)
      expect(migrateBackup(raw)).toBe(raw)
    }
  })
})

/** A v1 backup's tables: the spec seed as first shipped (no formUrl) plus some history. */
function v1Tables(): Record<string, unknown[]> {
  const rows = seedRows(SPEC_SEED) as unknown as Record<string, readonly Record<string, unknown>[]>
  const tables: Record<string, unknown[]> = {}
  for (const name of TABLE_NAMES) tables[name] = structuredClone([...(rows[name] ?? [])])
  delete tables.cardioLogs // added in schema 4
  delete tables.dexaScans // added in schema 6
  tables.exercises = tables.exercises!.map((e) => {
    const { formUrl: _formUrl, ...v1 } = e as Record<string, unknown>
    return v1
  })
  tables.nutritionEntries = [
    {
      date: '2026-10-03',
      kcal: 2950,
      proteinG: 180,
      carbsG: null,
      fatG: null,
      steps: 9000,
      updatedAt: 1,
    },
  ]
  return tables
}

describe('v1 → v2 (October 2026 update)', () => {
  it('turns a v1 backup into a valid current one, leaving history tables untouched', () => {
    const tables = v1Tables()
    const raw = deepFreeze(file(1, tables))
    const out = migrateBackup(raw) as { schemaVersion: number; tables: Record<string, unknown[]> }
    expect(out.schemaVersion).toBe(BACKUP_SCHEMA_VERSION)
    expect(out.tables.cardioLogs).toEqual([])
    expect(out.tables.dexaScans).toEqual([])
    for (const name of ['profile', 'sessions', 'setLogs', 'bodyEntries', 'nutritionEntries']) {
      expect(out.tables[name], name).toBe(tables[name])
    }
    const result = parseBackup(out)
    expect(result.ok ? [] : result.errors).toEqual([])
    const slots = out.tables.programSlots as { id: string; defaultExerciseId: string }[]
    expect(slots.find((s) => s.id === 'slot-upper-1')?.defaultExerciseId).toBe(
      'ex-incline-smith-press',
    )
    expect(slots.some((s) => s.id === 'slot-lower-a-abduction')).toBe(true)
  })

  it('counts the newly tracked muscle groups from the restore day', () => {
    const out = migrateBackup(file(1, v1Tables()), { today: '2026-11-03' as never }) as {
      tables: { muscles: { id: string; trackedFrom: string | null }[] }
    }
    const from = (id: string) => out.tables.muscles.find((m) => m.id === id)?.trackedFrom
    expect([from('back'), from('upper_back'), from('traps'), from('quads')]).toEqual([
      '2026-11-03',
      '2026-11-03',
      '2026-11-03',
      null,
    ])
  })

  it('only adds the new field to a damaged file, for validation to report the rest', () => {
    const tables = { exercises: [{ id: 'ex-1' }, 'junk'], programSlots: 'oops' }
    expect(realV1ToV2.upgradeTables(tables)).toEqual({
      exercises: [{ id: 'ex-1', formUrl: null }, 'junk'],
      programSlots: 'oops',
    })
  })
})

describe('v3 → v4 (November 2026 update and cardio log)', () => {
  /** A v3 backup's tables: the October seed plus a finished session, without cardioLogs. */
  function v3Tables(): Record<string, unknown[]> {
    const tables = v1Tables()
    const rows = seedRows(OCTOBER_SEED) as unknown as Record<string, readonly unknown[]>
    for (const name of ['muscles', 'exercises', 'programDays', 'programSlots', 'trackStarts'])
      tables[name] = structuredClone([...(rows[name] ?? [])])
    return tables
  }

  it('adds an empty cardio log and the November program, leaving history untouched', () => {
    const tables = v3Tables()
    const raw = deepFreeze(file(3, tables))
    const out = migrateBackup(raw) as { schemaVersion: number; tables: Record<string, unknown[]> }
    expect(out.schemaVersion).toBe(BACKUP_SCHEMA_VERSION)
    expect(out.tables.cardioLogs).toEqual([])
    for (const name of ['profile', 'sessions', 'setLogs', 'bodyEntries', 'nutritionEntries'])
      expect(out.tables[name], name).toBe(tables[name])
    const result = parseBackup(out)
    expect(result.ok ? [] : result.errors).toEqual([])
    const slots = out.tables.programSlots as { id: string; defaultExerciseId: string }[]
    expect(slots.find((s) => s.id === 'slot-lower-b-1')?.defaultExerciseId).toBe('ex-rdl')
    expect(slots.some((s) => s.id === 'slot-lower-a-back-extension')).toBe(true)
  })

  it('keeps a cardio log a file already has, and only adds the table to a damaged file', () => {
    const cardio = [{ id: 'c1' }]
    expect(realV3ToV4.upgradeTables({ cardioLogs: cardio, programSlots: 'oops' })).toEqual({
      cardioLogs: cardio,
      programSlots: 'oops',
    })
    expect(realV3ToV4.upgradeTables({ exercises: ['junk'] })).toEqual({
      exercises: ['junk'],
      cardioLogs: [],
    })
  })
})

describe('v4 → v5 (smaller muscles and optional slots)', () => {
  /** A v4 backup's tables: the November seed (slots without `optional`) plus some history. */
  function v4Tables(): Record<string, unknown[]> {
    const tables = v1Tables()
    const rows = seedRows(NOVEMBER_SEED) as unknown as Record<string, readonly unknown[]>
    for (const name of ['muscles', 'exercises', 'programDays', 'programSlots', 'trackStarts'])
      tables[name] = structuredClone([...(rows[name] ?? [])])
    tables.programSlots = tables.programSlots!.map((row) => {
      const { optional: _o, ...v4 } = row as Record<string, unknown>
      return v4
    })
    tables.cardioLogs = []
    return tables
  }

  it('adds the optional field, the new muscles, exercises and optional slots; history untouched', () => {
    const tables = v4Tables()
    const out = migrateBackup(deepFreeze(file(4, tables)), { today: '2026-11-24' as never }) as {
      schemaVersion: number
      tables: Record<string, Record<string, unknown>[]>
    }
    expect(out.schemaVersion).toBe(BACKUP_SCHEMA_VERSION)
    for (const name of ['profile', 'sessions', 'setLogs', 'bodyEntries', 'cardioLogs'])
      expect(out.tables[name], name).toBe(tables[name])
    expect(parseBackup(out).ok).toBe(true)
    const slots = out.tables.programSlots!
    expect(slots.every((s) => typeof s.optional === 'boolean')).toBe(true)
    expect(slots.filter((s) => s.optional).map((s) => s.id)).toHaveLength(8)
    const muscle = (id: string) => out.tables.muscles!.find((m) => m.id === id)
    expect(muscle('obliques')).toMatchObject({ trackedFrom: '2026-11-24', exemptLow: true })
    expect(muscle('neck')).toMatchObject({ trackedFrom: '2026-11-24' })
    expect(muscle('abs')).toMatchObject({ exemptLow: false })
  })

  it('only adds the optional field to a damaged file', () => {
    expect(
      realV4ToV5.upgradeTables({ programSlots: [{ id: 's1' }, 'junk'], muscles: 'oops' }),
    ).toEqual({ programSlots: [{ id: 's1', optional: false }, 'junk'], muscles: 'oops' })
  })
})

describe('v5 → v6 (DEXA scans)', () => {
  it('adds an empty scans table, keeps one a file already has, and touches nothing else', () => {
    const bodyEntries = [{ date: '2026-10-01' }]
    const out = realV5ToV6.upgradeTables(deepFreeze({ bodyEntries }))
    expect(out).toEqual({ bodyEntries, dexaScans: [] })
    expect(out.bodyEntries).toBe(bodyEntries)
    const dexaScans = [{ date: '2026-10-01' }]
    expect(realV5ToV6.upgradeTables({ dexaScans })).toEqual({ dexaScans })
  })
})

describe('a multi-step chain', () => {
  const chain = [v2ToV3, v1ToV2] // declaration order doesn't matter; steps run by version

  it('applies each step in version order and stamps the target version', () => {
    const raw = deepFreeze(
      file(1, { setLogs: [{ id: 's1', rpe: 8 }], sessions: [{ id: 'a' }], profile: [] }),
    )
    expect(migrateBackupWith(raw, chain, 3)).toEqual(
      file(3, { setLogs: [{ id: 's1', rir: 2 }], sessions: [{ id: 'a', tags: [] }], profile: [] }),
    )
  })

  it('starts from the file’s own version', () => {
    const raw = deepFreeze(file(2, { setLogs: [{ id: 's1', rir: 1 }] }))
    expect(migrateBackupWith(raw, chain, 3)).toEqual(
      file(3, { setLogs: [{ id: 's1', rir: 1 }], sessions: [] }),
    )
  })

  it('fails loudly when a step is missing', () => {
    expect(() => migrateTables({}, 1, 3, [v2ToV3])).toThrow(/No migration from schema 1 to 2/)
  })

  it('leaves a file without a tables object for parseBackup to reject', () => {
    const raw = file(1, 'not tables')
    expect(migrateBackupWith(raw, chain, 3)).toBe(raw)
  })
})
