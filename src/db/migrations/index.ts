// Ordered, pure schema migrations. Each step upgrades every table's rows from schema version N to
// N + 1. Backup import runs the chain on older files before validating them, and a future Dexie
// `db.version(N + 1).upgrade()` callback can run the same step, so both paths share one transform.
//
// To add schema vN + 1:
//   1. write `vNToVN1: Migration = { from: N, upgradeTables: (tables) => ({ ...tables, … }) }`
//   2. append it to MIGRATIONS
//   3. bump BACKUP_SCHEMA_VERSION (and the row schemas in db/backupSchema.ts) to match
//   4. add `db.version(N + 1)` in db/schema.ts with an upgrade callback (see db/upgrades.ts).
// Steps are pure: they return new objects and never mutate their input.
import { BACKUP_FORMAT, BACKUP_SCHEMA_VERSION } from '@/db/backupSchema'
import type { LocalDate } from '@/domain/types'
import { applyUpdate2026_10, type ProgramTables } from '@/seed/update2026-10'
import { applyUpdate2026_10b, type BackFocusTables } from '@/seed/update2026-10b'
import { applyUpdate2026_11 } from '@/seed/update2026-11'
import { applyUpdate2026_11b } from '@/seed/update2026-11b'

/** Raw (unvalidated) rows per table name, as found in a backup file of some older version. */
export type RawTables = Readonly<Record<string, unknown>>

/** What a step may know about when it runs (passed in, so steps stay pure). */
export interface MigrationContext {
  /** The local day of the upgrade or restore. */
  today?: LocalDate
}

export interface Migration {
  /** Schema version this step reads; it produces version `from + 1`. */
  from: number
  /** Pure transform of every table's rows. */
  upgradeTables: (tables: RawTables, ctx?: MigrationContext) => RawTables
}

/** The tables the October 2026 update reads and writes; every other table passes through. */
export const V2_PROGRAM_TABLES = [
  'gyms',
  'exercises',
  'programDays',
  'programSlots',
  'gymSlotOverrides',
  'trackStarts',
] as const satisfies readonly (keyof ProgramTables)[]

/**
 * v1 → v2 (October 2026): `Exercise.formUrl`, plus the program update of seed/update2026-10.ts
 * (catalog, hip abduction slots, incline cable press archived). A damaged backup only gets the new
 * field, so validation can report what's wrong with it instead of this step failing.
 */
export const v1ToV2: Migration = {
  from: 1,
  upgradeTables: (tables) => {
    const lists = V2_PROGRAM_TABLES.map((name) => tables[name])
    if (lists.every((rows) => Array.isArray(rows) && rows.every(isPlainObject))) {
      try {
        const input = Object.fromEntries(V2_PROGRAM_TABLES.map((n) => [n, tables[n]]))
        return { ...tables, ...applyUpdate2026_10(input as unknown as ProgramTables) }
      } catch {
        // Rows that don't look like v1 rows: fall through to the field-only change.
      }
    }
    const exercises = tables.exercises
    if (!Array.isArray(exercises)) return tables
    return {
      ...tables,
      exercises: exercises.map((e: unknown) =>
        isPlainObject(e) && !('formUrl' in e) ? { ...e, formUrl: null } : e,
      ),
    }
  },
}

/** The tables the back-focus update reads and writes. */
export const V3_TABLES = [
  ...V2_PROGRAM_TABLES,
  'muscles',
] as const satisfies readonly (keyof BackFocusTables)[]

/**
 * v2 → v3 (October 18 2026): `Muscle.trackedFrom`, plus the back-focus update of
 * seed/update2026-10b.ts (Back → Lats + Upper back, traps tracked, shrugs/Y-raise/pulldown slots).
 * A damaged backup only gets the new field.
 */
export const v2ToV3: Migration = {
  from: 2,
  upgradeTables: (tables, ctx = {}) => {
    const lists = V3_TABLES.map((name) => tables[name])
    if (lists.every((rows) => Array.isArray(rows) && rows.every(isPlainObject))) {
      try {
        const input = Object.fromEntries(V3_TABLES.map((n) => [n, tables[n]]))
        return {
          ...tables,
          ...applyUpdate2026_10b(input as unknown as BackFocusTables, {
            trackedFrom: ctx.today,
          }),
        }
      } catch {
        // Rows that don't look like v2 rows: fall through to the field-only change.
      }
    }
    const muscles = tables.muscles
    if (!Array.isArray(muscles)) return tables
    return {
      ...tables,
      muscles: muscles.map((m: unknown) =>
        isPlainObject(m) && !('trackedFrom' in m) ? { ...m, trackedFrom: null } : m,
      ),
    }
  },
}

/** The tables the November program update reads and writes. */
export const V4_PROGRAM_TABLES = V2_PROGRAM_TABLES

/**
 * v3 → v4 (November 21 2026): the `cardioLogs` table (empty in older files), plus the November
 * program update of seed/update2026-11.ts (five swaps, back extension and rear delt fly slots,
 * a fourth Push lateral-raise set). A damaged backup only gets the new table.
 */
export const v3ToV4: Migration = {
  from: 3,
  upgradeTables: (tables) => {
    const withCardio = Array.isArray(tables.cardioLogs) ? tables : { ...tables, cardioLogs: [] }
    const lists = V4_PROGRAM_TABLES.map((name) => tables[name])
    if (lists.every((rows) => Array.isArray(rows) && rows.every(isPlainObject))) {
      try {
        const input = Object.fromEntries(V4_PROGRAM_TABLES.map((n) => [n, tables[n]]))
        return { ...withCardio, ...applyUpdate2026_11(input as unknown as ProgramTables) }
      } catch {
        // Rows that don't look like v3 rows: fall through to the table-only change.
      }
    }
    return withCardio
  },
}

/** The tables the smaller-muscles update reads and writes. */
export const V5_TABLES = V3_TABLES

/**
 * v4 → v5 (November 21 2026, smaller muscles): `ProgramSlot.optional`, plus the update of
 * seed/update2026-11b.ts (Obliques and Neck muscles, abs counted toward "low", the rollout,
 * woodchop and neck exercises in optional slots). A damaged backup only gets the new field.
 */
export const v4ToV5: Migration = {
  from: 4,
  upgradeTables: (tables, ctx = {}) => {
    const lists = V5_TABLES.map((name) => tables[name])
    if (lists.every((rows) => Array.isArray(rows) && rows.every(isPlainObject))) {
      try {
        const input = Object.fromEntries(V5_TABLES.map((n) => [n, tables[n]]))
        return {
          ...tables,
          ...applyUpdate2026_11b(input as unknown as BackFocusTables, {
            trackedFrom: ctx.today,
          }),
        }
      } catch {
        // Rows that don't look like v4 rows: fall through to the field-only change.
      }
    }
    const slots = tables.programSlots
    if (!Array.isArray(slots)) return tables
    return {
      ...tables,
      programSlots: slots.map((s: unknown) =>
        isPlainObject(s) && !('optional' in s) ? { ...s, optional: false } : s,
      ),
    }
  },
}

/**
 * v5 → v6 (December 25 2026): the `dexaScans` table, empty in older files. Dexie creates the store
 * itself, so only backups run this step.
 */
export const v5ToV6: Migration = {
  from: 5,
  upgradeTables: (tables) =>
    Array.isArray(tables.dexaScans) ? tables : { ...tables, dexaScans: [] },
}

/** The chain, oldest first. */
export const MIGRATIONS: readonly Migration[] = [v1ToV2, v2ToV3, v3ToV4, v4ToV5, v5ToV6]

export type MigrationErrorKind = 'newer_version' | 'missing_step'

/** The file's schema can't be brought to the current version. */
export class MigrationError extends Error {
  constructor(
    readonly kind: MigrationErrorKind,
    readonly version: number,
    readonly currentVersion: number,
    message: string,
  ) {
    super(message)
    this.name = 'MigrationError'
  }
}

/**
 * Upgrade a parsed backup file to BACKUP_SCHEMA_VERSION. A file that doesn't look like a backup
 * (not an object, wrong format marker, missing or non-integer version) is returned unchanged so
 * `parseBackup` can explain what's wrong with it. Throws MigrationError for a version newer than
 * this app understands.
 */
export function migrateBackup(raw: unknown, ctx: MigrationContext = {}): unknown {
  return migrateBackupWith(raw, MIGRATIONS, BACKUP_SCHEMA_VERSION, ctx)
}

/** `migrateBackup` with an explicit chain and target (lets tests exercise a multi-step chain). */
export function migrateBackupWith(
  raw: unknown,
  chain: readonly Migration[],
  targetVersion: number,
  ctx: MigrationContext = {},
): unknown {
  if (!isPlainObject(raw) || raw.format !== BACKUP_FORMAT) return raw
  const version = raw.schemaVersion
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) return raw
  if (version > targetVersion) {
    throw new MigrationError(
      'newer_version',
      version,
      targetVersion,
      `This backup was made by a newer version of the app (schema ${version}; this app reads ` +
        `schema ${targetVersion}). Update the app, then restore.`,
    )
  }
  if (version === targetVersion || !isPlainObject(raw.tables)) return raw
  return {
    ...raw,
    schemaVersion: targetVersion,
    tables: migrateTables(raw.tables, version, targetVersion, chain, ctx),
  }
}

/** Run the steps that take `tables` from version `from` to version `to`, in order. */
export function migrateTables(
  tables: RawTables,
  from: number,
  to: number,
  chain: readonly Migration[] = MIGRATIONS,
  ctx: MigrationContext = {},
): RawTables {
  let out = tables
  for (let v = from; v < to; v++) {
    const step = chain.find((m) => m.from === v)
    if (!step) {
      throw new MigrationError(
        'missing_step',
        from,
        to,
        `No migration from schema ${v} to ${v + 1}; this backup can't be restored.`,
      )
    }
    out = step.upgradeTables(out, ctx)
  }
  return out
}

function isPlainObject(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x)
}
