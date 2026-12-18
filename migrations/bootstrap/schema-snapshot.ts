/**
 * Reading a database's schema as a list of statements, and creating a
 * database from such a list.
 *
 * The bootstrap (`./index.ts`) creates a new instance's databases from the
 * committed snapshot (`./current-schema.generated.json`); the generator and
 * the drift test (`bootstrap-matches-chain.integration.test.ts`) read the
 * schema a full migration chain leaves with the same functions. Everything
 * here works on the connection it is given and opens nothing.
 *
 * @module migrations/bootstrap/schema-snapshot
 */

import type { Database as DatabaseType } from 'better-sqlite3';

/** One row of `sqlite_master` that has a statement behind it. */
export interface SchemaObject {
  type: 'table' | 'index' | 'trigger' | 'view';
  name: string;
  /** The table the object belongs to (its own name, for a table). */
  table: string;
  /** The statement SQLite stored, which creates the object when run. */
  sql: string;
}

/** What it takes to create one database at a given schema. */
export interface DatabaseSchema {
  /** `PRAGMA user_version`. The mount index uses it to mark its folder backfill done. */
  userVersion: number;
  /** In creation order: a table before its indexes and triggers. */
  objects: SchemaObject[];
}

/** The three databases of an instance. */
export type InstanceDatabase = 'main' | 'mountIndex' | 'llmLogs';

/** The committed snapshot: every database's schema, and the migrations it covers. */
export interface SchemaSnapshot {
  /**
   * The registered migrations when the snapshot was generated. The bootstrap
   * settles only these; a migration added since runs over the created schema
   * as it would on an upgrade.
   */
  migrationIds: string[];
  databases: Record<InstanceDatabase, DatabaseSchema>;
}

/** The suffixes of the tables an FTS5 virtual table keeps for itself. */
const FTS_SHADOW_SUFFIXES = ['_data', '_idx', '_content', '_docsize', '_config'];

interface MasterRow {
  type: string;
  name: string;
  tbl_name: string;
  sql: string | null;
}

function isVirtualTable(row: MasterRow): boolean {
  return row.type === 'table' && /^CREATE\s+VIRTUAL\s+TABLE/i.test(row.sql ?? '');
}

/**
 * The schema of `db` as statements that recreate it. Left out: SQLite's own
 * objects (`sqlite_*`, and the automatic indexes, which have no statement),
 * the shadow tables a virtual table creates for itself, and any table named
 * in `exclude` together with what belongs to it.
 */
export function readSchema(db: DatabaseType, exclude: ReadonlySet<string> = new Set()): DatabaseSchema {
  const rows = db
    .prepare(`SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY rowid`)
    .all() as MasterRow[];

  const shadowTables = new Set<string>();
  for (const row of rows.filter(isVirtualTable)) {
    for (const suffix of FTS_SHADOW_SUFFIXES) shadowTables.add(`${row.name}${suffix}`);
  }

  const objects: SchemaObject[] = [];
  for (const row of rows) {
    if (!row.sql) continue;
    if (row.name.startsWith('sqlite_') || row.tbl_name.startsWith('sqlite_')) continue;
    if (shadowTables.has(row.tbl_name) || exclude.has(row.tbl_name)) continue;
    objects.push({
      type: row.type as SchemaObject['type'],
      name: row.name,
      table: row.tbl_name,
      sql: row.sql,
    });
  }

  return {
    userVersion: Number(db.pragma('user_version', { simple: true })) || 0,
    objects,
  };
}

/**
 * Create every object of `schema` that `db` does not already have, and set
 * its `user_version`. An object that is there under the same type and name is
 * left as it is, so a run that was interrupted can be repeated. Returns how
 * many objects were created. The caller supplies the transaction.
 */
export function applySchema(db: DatabaseType, schema: DatabaseSchema): number {
  const existing = new Set(
    (db.prepare(`SELECT type, name FROM sqlite_master`).all() as Array<{ type: string; name: string }>).map(
      (row) => `${row.type}:${row.name}`,
    ),
  );
  let created = 0;
  for (const object of schema.objects) {
    if (existing.has(`${object.type}:${object.name}`)) continue;
    db.exec(object.sql);
    created++;
  }
  db.pragma(`user_version = ${Math.trunc(schema.userVersion)}`);
  return created;
}

/** Whether `db` has no table of its own beyond those named in `ignore`. */
export function hasNoTables(db: DatabaseType, ignore: ReadonlySet<string> = new Set()): boolean {
  const rows = db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`)
    .all() as Array<{ name: string }>;
  return rows.every((row) => ignore.has(row.name));
}

/**
 * Everything about `db`'s schema that two databases at the same schema must
 * share, as sorted lines: each object's stored statement, each table's
 * columns as SQLite reports them (hidden and generated ones included), and
 * `user_version`. SQLite's statistics tables are left out: `ANALYZE` creates
 * them, not the schema.
 */
export function describeSchema(db: DatabaseType, label: string): string[] {
  const lines: string[] = [`${label} user_version ${db.pragma('user_version', { simple: true })}`];
  const rows = db
    .prepare(`SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_stat%'`)
    .all() as MasterRow[];
  for (const row of rows) {
    lines.push(`${label} ${row.type} ${row.name} on ${row.tbl_name}: ${row.sql ?? '(automatic)'}`);
    if (row.type !== 'table') continue;
    const columns = db.prepare(`PRAGMA table_xinfo("${row.name}")`).all() as Array<Record<string, unknown>>;
    for (const column of columns) {
      lines.push(`${label} column ${row.name}.${column.name}: ${JSON.stringify(column)}`);
    }
  }
  return lines.sort();
}
