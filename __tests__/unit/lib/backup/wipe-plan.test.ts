/**
 * Every table has a wipe rule (refactor 5.1, S11.P12).
 *
 * The plan is compared with the schema snapshot the migrations build, so a new
 * table fails here until it says what Delete All Data and a replace restore do
 * with its rows. What the rules do is tested on a real instance in
 * `wipe-everything.integration.test.ts`.
 */

import schema from '@/migrations/bootstrap/current-schema.generated.json';
import { RETIRED_MAIN_TABLES, WIPE_PLAN, type WipeDatabase, type WipeRule } from '@/lib/backup/restore/wipe-plan';

/** The tables of one database in the snapshot, each with the tables it points at. */
function snapshotTables(database: WipeDatabase): Map<string, string[]> {
  const tables = new Map<string, string[]>();
  for (const { sql } of schema.databases[database].objects as Array<{ sql: string }>) {
    const name = /^\s*CREATE\s+(?:VIRTUAL\s+)?TABLE\s+(?:IF NOT EXISTS\s+)?"?(\w+)"?/i.exec(sql)?.[1];
    if (name) tables.set(name, [...sql.matchAll(/REFERENCES\s+"?(\w+)"?/gi)].map((match) => match[1]));
  }
  return tables;
}

const DATABASES = Object.keys(WIPE_PLAN) as WipeDatabase[];
const rulesOf = (database: WipeDatabase): Array<[string, WipeRule]> => Object.entries(WIPE_PLAN[database]);

it('knows every database of the snapshot', () => {
  expect([...DATABASES].sort()).toEqual(Object.keys(schema.databases).sort());
});

describe.each(DATABASES)('the wipe plan (%s)', (database) => {
  it('has a rule for every table, and none for a table that is not there', () => {
    const tables = snapshotTables(database);
    expect(tables.size).toBeGreaterThan(1);
    expect(rulesOf(database).map(([table]) => table).sort()).toEqual([...tables.keys()].sort());
  });

  it('gives a reason for every row it leaves', () => {
    const silent = rulesOf(database).filter(([, rule]) => {
      if (rule.action === 'clear' && !rule.only) return false;
      return rule.action !== 'clear-index' && !(rule as { reason?: string }).reason?.trim();
    });
    expect(silent).toEqual([]);
  });

  it('clears a table before the ones it points at', () => {
    const order = rulesOf(database).map(([table]) => table);
    const late: string[] = [];
    for (const [table, targets] of snapshotTables(database)) {
      if (WIPE_PLAN[database][table]?.action === 'keep') continue;
      for (const target of targets) {
        if (order.indexOf(table) > order.indexOf(target)) late.push(`${table} -> ${target}`);
      }
    }
    expect(late).toEqual([]);
  });

  it('keeps no table that points at one it clears', () => {
    const stranded = rulesOf(database).flatMap(([table, rule]) =>
      rule.action !== 'keep' ? [] : (snapshotTables(database).get(table) ?? [])
        .filter((target) => WIPE_PLAN[database][target]?.action !== 'keep')
        .map((target) => `${table} -> ${target}`));
    expect(stranded).toEqual([]);
  });
});

it('names as retired only tables the schema no longer has', () => {
  const current = snapshotTables('main');
  expect(Object.keys(RETIRED_MAIN_TABLES).filter((table) => current.has(table))).toEqual([]);
});

it('leaves the API keys alone in a replace restore, and only there', () => {
  expect(WIPE_PLAN.main.api_keys).toMatchObject({ action: 'clear', only: 'delete-data' });
  const partial = DATABASES.flatMap((database) => rulesOf(database).filter(([, rule]) => rule.action === 'clear' && rule.only));
  expect(partial.map(([table]) => table)).toEqual(['api_keys']);
});
