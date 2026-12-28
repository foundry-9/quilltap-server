/**
 * The table registry says what the databases hold (refactor 5.1, S3.P6).
 *
 * `ALL_TABLES` (`lib/database/tables/`) is compared, both ways, with the three
 * databases that the bootstrap snapshot creates. The snapshot is what the
 * migrations leave (`bootstrap-matches-chain.integration.test.ts`), so a
 * column needs all three: the migration, the rebuilt snapshot and the schema.
 * A new table needs its definition as well.
 *
 * The databases are made and read by SQLite, not by reading the statements, so
 * a column that a migration added later counts like any other.
 */

import path from 'path';
import type { Database as DatabaseType } from 'better-sqlite3';
import { z } from 'zod';

import { ALL_TABLES, defineRawTable, defineTable, type AnyTableDefinition } from '@/lib/database/tables';
import snapshotJson from '@/migrations/bootstrap/current-schema.generated.json';
import { applySchema, readSchema, type InstanceDatabase, type SchemaSnapshot } from '@/migrations/bootstrap/schema-snapshot';

// The bare name is mocked in the unit suite; this is the real driver.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3')) as new (file: string) => DatabaseType;

const snapshot = snapshotJson as SchemaSnapshot;

/** The columns of each table, by `<database>.<table>`. */
type TableColumns = Map<string, string[]>;

/**
 * The tables of `db`, without SQLite's own and those a virtual table keeps for
 * itself, and their columns, without the hidden ones of a virtual table. A
 * generated column counts.
 */
function readTables(database: InstanceDatabase, db: DatabaseType): TableColumns {
  const tables: TableColumns = new Map();
  for (const { type, name } of readSchema(db).objects) {
    if (type !== 'table') continue;
    const columns = db.prepare(`PRAGMA table_xinfo("${name}")`).all() as Array<{ name: string; hidden: number }>;
    tables.set(`${database}.${name}`, columns.filter(({ hidden }) => hidden !== 1).map((column) => column.name));
  }
  return tables;
}

function withDatabase<T>(use: (db: DatabaseType) => T): T {
  const db = new Database(':memory:');
  try {
    return use(db);
  } finally {
    db.close();
  }
}

/** Every way in which the registry and the databases disagree. */
function disagreements(registry: readonly AnyTableDefinition[], stored: TableColumns): string[] {
  const faults: string[] = [];
  const registered = new Set<string>();

  for (const table of registry) {
    const key = `${table.database}.${table.name}`;
    registered.add(key);
    const columns = stored.get(key);
    if (!columns) {
      faults.push(`${key}: registered, but the snapshot has no such table`);
      continue;
    }

    const extra = table.kind === 'schema' ? table.extraColumns : [];
    const declared = table.kind === 'schema' ? Object.keys(table.schema.shape) : table.columns;
    const declaredIn = table.kind === 'schema' ? 'its schema' : 'its definition';

    for (const field of declared) {
      if (!columns.includes(field)) faults.push(`${key}.${field}: in ${declaredIn}, but the table has no such column`);
    }
    for (const column of extra) {
      if (!columns.includes(column)) faults.push(`${key}.${column}: in extraColumns, but the table has no such column`);
      if (declared.includes(column)) faults.push(`${key}.${column}: in extraColumns, but its schema has it`);
    }
    for (const column of columns) {
      if (declared.includes(column) || extra.includes(column)) continue;
      faults.push(`${key}.${column}: a column that ${declaredIn}${table.kind === 'schema' ? ' and extraColumns do' : ' does'} not name`);
    }
  }

  for (const key of stored.keys()) {
    if (!registered.has(key)) faults.push(`${key}: in the snapshot, but not registered in lib/database/tables/`);
  }
  return faults;
}

const storedTables: TableColumns = new Map(
  (Object.keys(snapshot.databases) as InstanceDatabase[]).flatMap((database) =>
    withDatabase((db) => {
      applySchema(db, snapshot.databases[database]);
      return [...readTables(database, db)];
    })),
);

describe('the registry and the snapshot', () => {
  it('reads the tables of all three databases', () => {
    const databases = [...storedTables.keys()].map((key) => key.split('.')[0]);
    expect(new Set(databases)).toEqual(new Set(['main', 'mountIndex', 'llmLogs']));
    expect(storedTables.size).toBeGreaterThanOrEqual(57);
    expect([...storedTables].filter(([, columns]) => columns.length === 0)).toEqual([]);
  });

  it('name the same tables and the same columns', () => {
    expect(disagreements(ALL_TABLES, storedTables)).toEqual([]);
  });

  it('notice when any one table is left out of either', () => {
    for (const table of ALL_TABLES) {
      const key = `${table.database}.${table.name}`;
      expect(disagreements(ALL_TABLES.filter((other) => other !== table), storedTables))
        .toEqual([`${key}: in the snapshot, but not registered in lib/database/tables/`]);
      expect(disagreements(ALL_TABLES, new Map([...storedTables].filter(([name]) => name !== key))))
        .toEqual([`${key}: registered, but the snapshot has no such table`]);
    }
  });
});

describe('a planted disagreement', () => {
  const HarborSchema = z.object({ id: z.string(), berths: z.number() });
  const harbors = defineTable({ name: 'harbors', database: 'main', schema: HarborSchema, extraColumns: ['userId'] });
  const HARBORS = `CREATE TABLE harbors (id TEXT PRIMARY KEY, berths INTEGER, "userId" TEXT)`;

  /** Compare `registry` with a main database made by `sql`. */
  const compare = (registry: readonly AnyTableDefinition[], sql: string): string[] =>
    withDatabase((db) => {
      db.exec(sql);
      return disagreements(registry, readTables('main', db));
    });

  it('is not seen where there is none', () => {
    expect(compare([harbors], HARBORS)).toEqual([]);
  });

  it('is a column that a migration added and the schema does not have', () => {
    expect(compare([harbors], `${HARBORS}; ALTER TABLE harbors ADD COLUMN tides TEXT`))
      .toEqual(['main.harbors.tides: a column that its schema and extraColumns do not name']);
  });

  it('is a generated column that nothing names', () => {
    expect(compare([harbors], `${HARBORS}; ALTER TABLE harbors ADD COLUMN twice INTEGER AS (berths * 2) VIRTUAL`))
      .toEqual(['main.harbors.twice: a column that its schema and extraColumns do not name']);
  });

  it('is a schema field with no column, also one that differs only in case', () => {
    expect(compare([harbors], `CREATE TABLE harbors (id TEXT, "Berths" INTEGER, "userId" TEXT)`)).toEqual([
      'main.harbors.berths: in its schema, but the table has no such column',
      'main.harbors.Berths: a column that its schema and extraColumns do not name',
    ]);
  });

  it('is an extra column that has gone', () => {
    expect(compare([harbors], `CREATE TABLE harbors (id TEXT, berths INTEGER)`))
      .toEqual(['main.harbors.userId: in extraColumns, but the table has no such column']);
  });

  it('is an extra column that the schema has since taken', () => {
    const taken = defineTable({
      name: 'harbors',
      database: 'main',
      schema: HarborSchema.extend({ userId: z.string() }),
      extraColumns: ['userId'],
    });
    expect(compare([taken], HARBORS)).toEqual(['main.harbors.userId: in extraColumns, but its schema has it']);
  });

  it('is a table registered in another database', () => {
    const elsewhere = defineTable({ name: 'harbors', database: 'mountIndex', schema: HarborSchema, extraColumns: ['userId'] });
    expect(compare([elsewhere], HARBORS)).toEqual([
      'mountIndex.harbors: registered, but the snapshot has no such table',
      'main.harbors: in the snapshot, but not registered in lib/database/tables/',
    ]);
  });

  it('is a column of a table with no schema, either way', () => {
    const raw = defineRawTable({ name: 'harbors', database: 'main', columns: ['id', 'berths', 'chart'] });
    expect(compare([raw], HARBORS)).toEqual([
      'main.harbors.chart: in its definition, but the table has no such column',
      'main.harbors.userId: a column that its definition does not name',
    ]);
  });

  it('is not what a search index keeps for itself, nor a table named only in a comment', () => {
    const index = defineRawTable({ name: 'harbor_names', database: 'main', columns: ['name'] });
    expect(compare([index], `
      -- CREATE TABLE lighthouses (id TEXT)
      CREATE VIRTUAL TABLE harbor_names USING fts5(name /* , keeper */)
    `)).toEqual([]);
  });
});
