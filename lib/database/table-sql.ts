/**
 * The SQL of the table layer (`./table`): what a `Where` and the select options
 * mean, and the one place they become a statement.
 *
 * A filter that could be read two ways, or that SQLite would answer wrongly
 * without failing, is refused with a `QueryTranslationError` before anything
 * runs. No repository fallback hides that error. The names in it are the
 * table's and the column's; a value never is.
 *
 * @module lib/database/table-sql
 */

import { sqlInList } from './backends/sqlite/in-list';
import { QueryTranslationError } from './query-translation-error';
import { escapeLikeLiteral } from './repositories/like-escape';
import { requireColumn, toSqlScalar, wrongKind, type SqlValue, type TablePlan } from './table-codec';

// ============================================================================
// The filter
// ============================================================================

/** Says "every row" where an empty filter is refused: a write by filter. */
export const ALL_ROWS: unique symbol = Symbol.for('quilltap.database.allRows');
export type AllRows = typeof ALL_ROWS;

type Scalar = string | number | bigint | boolean;
type ColumnName<Row> = Extract<keyof Row, string>;

/** Tests of a column that holds one value. Several in one object must all hold. */
interface ScalarTests<V> {
  /** One of these; an empty list is no row. A null in the list matches NULL. */
  $in?: readonly (V | null)[];
  /** None of these; NULL is none of them unless the list names null. */
  $nin?: readonly (V | null)[];
  /** Another value; NULL is another value. */
  $ne?: V | null;
  $lt?: V;
  $lte?: V;
  $gt?: V;
  $gte?: V;
  $exists?: boolean;
  /** Literal text anywhere in the column; ASCII letters match in either case. */
  $contains?: [V] extends [string] ? string : never;
}

/** Tests of whether a column that holds no single value is there at all. */
interface PresenceTests {
  $ne?: null;
  $exists?: boolean;
}

/** Tests of a JSON column that holds a list of single values. */
interface ListTests<Item> extends PresenceTests {
  /** The list has at least one of these; an empty list is no row. */
  $hasAny?: readonly Item[];
  /** Some item holds this literal text. */
  $contains?: string;
}

/** Tests of a JSON column that holds a list of objects. */
interface ObjectListTests<Item> extends PresenceTests {
  /**
   * One object of the list has every one of these: a value, or a list of which
   * it must be one.
   */
  $hasMatch?: {
    [F in keyof Item]?: NonNullable<Item[F]> extends Scalar
      ? NonNullable<Item[F]> | readonly NonNullable<Item[F]>[]
      : never;
  };
}

type ColumnTest<V> =
  | null
  | ([V] extends [Scalar] ? V | ScalarTests<V>
    : V extends readonly (infer Item)[]
      ? ([Item] extends [Scalar] ? ListTests<Item> : ObjectListTests<Item>)
      : PresenceTests);

/**
 * Which rows. Every key must hold; `{}` is every row for a read, and refused
 * for a write. `null` is a null test, and `undefined` is refused.
 */
export type Where<Row> = {
  [K in ColumnName<Row>]?: ColumnTest<NonNullable<Row[K]>>;
} & {
  /** Any of these; an empty list is no row. */
  $or?: readonly Where<Row>[];
  /** SQL for what the tests above cannot say, from {@link whereSql}. All must hold. */
  $sql?: SqlFragment | readonly SqlFragment[];
};

const FRAGMENT = Symbol.for('quilltap.database.sqlFragment');

/** A condition or an order in SQL, made by {@link whereSql}. */
export interface SqlFragment {
  readonly [FRAGMENT]: true;
  readonly text: string;
  readonly params: readonly Scalar[];
}

/**
 * A condition in SQL, for the `$sql` of a `Where`: a comparison of two columns,
 * a path into a JSON column, a `LIKE` pattern. Also an order by more than bare
 * columns, for the `orderBy` of a select, without the words `ORDER BY`. Values go
 * in `params`, one for each `?`, and never into the text.
 */
export function whereSql(text: string, params: readonly Scalar[] = []): SqlFragment {
  if (typeof text !== 'string' || text.trim() === '') {
    throw new QueryTranslationError('whereSql needs a condition');
  }
  params.forEach((param, index) => {
    if (toSqlScalar(param) === undefined) {
      throw new QueryTranslationError(`Parameter ${index + 1} of whereSql is not one value; test for null in the SQL`);
    }
  });
  return { [FRAGMENT]: true, text, params };
}

const isFragment = (value: unknown): value is SqlFragment =>
  typeof value === 'object' && value !== null && (value as Partial<SqlFragment>)[FRAGMENT] === true;

const boundOf = ({ params }: SqlFragment): SqlValue[] => params.map((param) => toSqlScalar(param) as SqlValue);

/** A condition with what the caller must know of it. */
interface Condition {
  readonly sql: string;
  readonly params: readonly SqlValue[];
  /** It holds for every row, whatever the row has. */
  readonly everyRow?: boolean;
}

interface Scope {
  readonly plan: TablePlan;
  /** The JSON columns a test looks inside of. */
  readonly inside: Set<string>;
  /**
   * What a row whose JSON column does not parse does to a test inside that
   * column. `'match'`: the row counts as a match, so that a select finds it and
   * says that it is damaged. `'fail'`: SQLite's "malformed JSON" fails the
   * statement, so that a count or a write never guesses.
   */
  readonly damaged: 'match' | 'fail';
}

const NO_ROW: Condition = { sql: '0', params: [] };
const EVERY_ROW: Condition = { sql: '1', params: [], everyRow: true };

const isObject = (value: unknown): value is Record<string, unknown> =>
  Object.prototype.toString.call(value) === '[object Object]' && !isFragment(value);

const refuse = (plan: TablePlan, column: string, why: string): QueryTranslationError =>
  new QueryTranslationError(`The filter on "${plan.table}"."${column}" ${why}`);

/** A column by its full name: inside `json_each`, a bare one could be one of its own. */
const nameOf = (plan: TablePlan, column: string): string => plan.sqlNameOf?.(column) ?? `"${plan.table}"."${column}"`;

/** A JSON column's text; an empty string is read as nothing there, as the codec reads it. */
const jsonText = (plan: TablePlan, column: string): string => `NULLIF(${nameOf(plan, column)}, '')`;

function scalar(plan: TablePlan, column: string, value: unknown): string | number | bigint {
  if (value === undefined) throw refuse(plan, column, 'holds undefined; pass null to test for null');
  const bound = toSqlScalar(value);
  if (bound === undefined) throw wrongKind(plan, column, value, 'one value in a filter; a date is its ISO text');
  return bound;
}

function listOf(plan: TablePlan, column: string, operator: string, value: unknown): readonly unknown[] {
  if (!Array.isArray(value)) throw refuse(plan, column, `needs a list for ${operator}`);
  return value;
}

/** A list of values and no null: `$hasAny`, `$hasMatch`. */
const scalarsOf = (plan: TablePlan, column: string, operator: string, value: unknown): (string | number | bigint)[] =>
  listOf(plan, column, operator, value).map((item) => {
    if (item === null) throw refuse(plan, column, `has null in the list of ${operator}, which would never match`);
    return scalar(plan, column, item);
  });

function literalPattern(plan: TablePlan, column: string, value: unknown): string {
  if (typeof value !== 'string') throw refuse(plan, column, 'needs text for $contains');
  return `%${escapeLikeLiteral(value)}%`;
}

/** "Some item of the list …": a test of `item` over a JSON list column. */
function someItem(scope: Scope, column: string, test: string, params: readonly SqlValue[]): Condition {
  const { plan, inside, damaged } = scope;
  inside.add(column);
  const text = jsonText(plan, column);
  const exists = `EXISTS (SELECT 1 FROM json_each(${text}) AS "item" WHERE ${test})`;
  return { sql: damaged === 'match' ? `CASE WHEN json_valid(${text}) = 0 THEN 1 ELSE ${exists} END` : exists, params };
}

/** `$in` and `$nin`. A null is tested apart: bound into the list, it matches nothing or spoils it. */
function inList(plan: TablePlan, column: string, operator: '$in' | '$nin', value: unknown): Condition {
  const wanted = listOf(plan, column, operator, value);
  const values = wanted.filter((item) => item !== null).map((item) => scalar(plan, column, item));
  const namesNull = values.length < wanted.length;
  const name = nameOf(plan, column);
  const list = sqlInList(values);
  const params = list.params as SqlValue[];

  if (operator === '$in') {
    if (values.length === 0) return namesNull ? { sql: `${name} IS NULL`, params: [] } : NO_ROW;
    return { sql: namesNull ? `(${name} IS NULL OR ${name} IN ${list.sql})` : `${name} IN ${list.sql}`, params };
  }
  if (values.length === 0) return namesNull ? { sql: `${name} IS NOT NULL`, params: [] } : EVERY_ROW;
  // NULL NOT IN (…) is unknown, which leaves the row out.
  return { sql: namesNull ? `${name} NOT IN ${list.sql}` : `(${name} IS NULL OR ${name} NOT IN ${list.sql})`, params };
}

const RANGE: Readonly<Record<string, string>> = { $lt: '<', $lte: '<=', $gt: '>', $gte: '>=' };

/** What a test other than for null has to know about the column it is on. */
type ColumnKind = 'plain' | 'list' | 'json' | 'bytes';

const kindOfColumn = (plan: TablePlan, column: string): ColumnKind =>
  plan.compressed.has(column) || plan.blobs.has(column) ? 'bytes'
    : plan.arrays.has(column) ? 'list'
      : plan.json.has(column) ? 'json'
        : 'plain';

const REFUSED_ON: Readonly<Record<Exclude<ColumnKind, 'plain'>, string>> = {
  list: 'compares a JSON list with a value; $hasAny and $hasMatch look inside it',
  json: 'compares a JSON column with a value; use $sql to look inside it',
  bytes: 'compares a column that is stored encoded; it can only be tested for null',
};

function oneTest(scope: Scope, column: string, operator: string, operand: unknown): Condition {
  const { plan } = scope;
  const name = nameOf(plan, column);
  const kind = kindOfColumn(plan, column);
  if (operand === undefined) throw refuse(plan, column, 'holds undefined; pass null to test for null');

  if (operator === '$exists') {
    if (typeof operand !== 'boolean') throw refuse(plan, column, 'needs true or false for $exists');
    return { sql: `${name} IS ${operand ? 'NOT NULL' : 'NULL'}`, params: [] };
  }
  if (operator === '$ne' && operand === null) return { sql: `${name} IS NOT NULL`, params: [] };

  if (operator === '$hasAny' || operator === '$hasMatch') {
    if (kind !== 'list') throw refuse(plan, column, `uses ${operator}, and the column is not a JSON list`);
    return operator === '$hasAny' ? hasAny(scope, column, operand) : hasMatch(scope, column, operand);
  }
  if (operator === '$contains' && kind === 'list') {
    return someItem(scope, column, `"item".value LIKE ? ESCAPE '\\'`, [literalPattern(plan, column, operand)]);
  }

  const known = operator === '$contains' || operator === '$in' || operator === '$nin' || operator === '$ne' || Object.hasOwn(RANGE, operator);
  if (!known) throw refuse(plan, column, `uses ${operator}, which is not an operator`);
  if (kind !== 'plain') throw refuse(plan, column, REFUSED_ON[kind]);

  if (operator === '$contains') return { sql: `${name} LIKE ? ESCAPE '\\'`, params: [literalPattern(plan, column, operand)] };
  if (operator === '$in' || operator === '$nin') return inList(plan, column, operator, operand);
  // `IS NOT`: a NULL is another value, where `!=` would leave the row out.
  if (operator === '$ne') return { sql: `${name} IS NOT ?`, params: [scalar(plan, column, operand)] };
  if (operand === null) throw refuse(plan, column, `has null for ${operator}, which no row can meet`);
  return { sql: `${name} ${RANGE[operator]} ?`, params: [scalar(plan, column, operand)] };
}

function hasAny(scope: Scope, column: string, operand: unknown): Condition {
  const values = scalarsOf(scope.plan, column, '$hasAny', operand);
  if (values.length === 0) return NO_ROW;
  const list = sqlInList(values);
  return someItem(scope, column, `"item".value IN ${list.sql}`, list.params as SqlValue[]);
}

function hasMatch(scope: Scope, column: string, operand: unknown): Condition {
  const { plan } = scope;
  if (!isObject(operand) || Object.keys(operand).length === 0) {
    throw refuse(plan, column, 'needs at least one field for $hasMatch');
  }
  const tests: string[] = [];
  const params: SqlValue[] = [];
  let nothing = false;
  for (const [field, wanted] of Object.entries(operand)) {
    if (field.includes('"')) throw refuse(plan, column, 'names a field that $hasMatch cannot look up');
    if (wanted === null) throw refuse(plan, column, 'tests a field for null in $hasMatch; no item and an item without it are different');
    const values = Array.isArray(wanted) ? scalarsOf(plan, column, '$hasMatch', wanted) : [scalar(plan, column, wanted)];
    if (values.length === 0) nothing = true;
    const list = sqlInList(values);
    // json_extract fails on an item that is plain text.
    tests.push(`CASE WHEN "item".type = 'object' THEN json_extract("item".value, ?) END IN ${list.sql}`);
    params.push(`$."${field}"`, ...(list.params as SqlValue[]));
  }
  return nothing ? NO_ROW : someItem(scope, column, tests.join(' AND '), params);
}

function columnConditions(scope: Scope, column: string, test: unknown): Condition[] {
  const { plan } = scope;
  requireColumn(plan, column);
  if (test === undefined) throw refuse(plan, column, 'holds undefined; pass null to test for null');
  if (test === null) return [{ sql: `${nameOf(plan, column)} IS NULL`, params: [] }];
  if (isObject(test)) {
    const tests = Object.entries(test);
    if (tests.length === 0) throw refuse(plan, column, 'is empty, which every row meets');
    return tests.map(([operator, operand]) => oneTest(scope, column, operator, operand));
  }
  const kind = kindOfColumn(plan, column);
  if (kind !== 'plain') throw refuse(plan, column, REFUSED_ON[kind]);
  return [{ sql: `${nameOf(plan, column)} = ?`, params: [scalar(plan, column, test)] }];
}

/** `alone`: nothing else is in the filter, so the SQL needs no brackets of its own. */
function fragments(plan: TablePlan, value: unknown, alone: boolean): Condition[] {
  const list = Array.isArray(value) ? value : [value];
  if (list.length === 0 || !list.every(isFragment)) throw refuse(plan, '$sql', 'needs what whereSql answers');
  return list.map((fragment) => ({ sql: alone && list.length === 1 ? fragment.text : `(${fragment.text})`, params: boundOf(fragment) }));
}

function conditionOf(scope: Scope, where: unknown): Condition {
  const { plan } = scope;
  if (!isObject(where)) {
    throw new QueryTranslationError(`A filter on "${plan.table}" is missing or is not an object; every row is {}`);
  }
  const terms = Object.entries(where);
  const conditions = terms.flatMap(([key, value]): Condition[] => {
    if (key === '$or') {
      const any = listOf(plan, key, key, value).map((branch) => conditionOf(scope, branch));
      if (any.length === 0) return [NO_ROW];
      return [{
        sql: `(${any.map(({ sql }) => `(${sql})`).join(' OR ')})`,
        params: any.flatMap(({ params }) => params),
        everyRow: any.some(({ everyRow }) => everyRow),
      }];
    }
    if (key === '$sql') return fragments(plan, value, terms.length === 1);
    if (key.startsWith('$')) throw new QueryTranslationError(`${key} is not an operator a filter on "${plan.table}" can use this way`);
    return columnConditions(scope, key, value);
  });
  if (conditions.length === 0) return EVERY_ROW;
  return {
    sql: conditions.map(({ sql }) => sql).join(' AND '),
    params: conditions.flatMap(({ params }) => params),
    everyRow: conditions.every(({ everyRow }) => everyRow),
  };
}

const conditionFor = (scope: Scope, where: unknown): Condition => (where === ALL_ROWS ? EVERY_ROW : conditionOf(scope, where));

/** The condition of a write by filter: one that every row meets has to say so. */
function writeCondition(plan: TablePlan, where: unknown): Condition {
  const condition = conditionFor({ plan, inside: new Set(), damaged: 'fail' }, where);
  if (condition.everyRow && where !== ALL_ROWS) {
    throw new QueryTranslationError(`The filter of a write to "${plan.table}" is met by every row; if that is meant, pass ALL_ROWS`);
  }
  return condition;
}

// ============================================================================
// The statements
// ============================================================================

export interface Statement {
  readonly sql: string;
  readonly params: readonly SqlValue[];
}

/**
 * The condition of `where` alone, for the collection's filters, which are put
 * together from such conditions (`./backends/sqlite/query-translator`).
 */
export const conditionStatement = (plan: TablePlan, where: unknown): Statement => {
  const { sql, params } = conditionFor({ plan, inside: new Set(), damaged: 'fail' }, where);
  return { sql, params };
};

export interface SelectShape {
  readonly orderBy?: Readonly<Record<string, 'asc' | 'desc' | undefined>> | SqlFragment;
  readonly limit?: number;
  readonly offset?: number;
  readonly flags?: Readonly<Record<string, SqlFragment>>;
}

function orderOf(plan: TablePlan, orderBy: SelectShape['orderBy']): Statement {
  if (isFragment(orderBy)) return { sql: ` ORDER BY ${orderBy.text}`, params: boundOf(orderBy) };
  const terms = Object.entries(orderBy ?? {}).map(([column, direction]) => {
    requireColumn(plan, column);
    if (direction !== 'asc' && direction !== 'desc') {
      throw new QueryTranslationError(`The order by "${plan.table}"."${column}" is neither asc nor desc`);
    }
    if (kindOfColumn(plan, column) !== 'plain') {
      throw new QueryTranslationError(`"${plan.table}"."${column}" is stored encoded, so its order means nothing`);
    }
    return `${nameOf(plan, column)} ${direction === 'asc' ? 'ASC' : 'DESC'}`;
  });
  return { sql: terms.length > 0 ? ` ORDER BY ${terms.join(', ')}` : '', params: [] };
}

function pageOf(plan: TablePlan, { limit, offset }: SelectShape): Statement {
  for (const [name, value] of [['limit', limit], ['offset', offset]] as const) {
    if (value !== undefined && !(Number.isSafeInteger(value) && value >= 0)) {
      throw new QueryTranslationError(`The ${name} of a select on "${plan.table}" is not a whole number of zero or more`);
    }
  }
  if (limit === undefined && offset === undefined) return { sql: '', params: [] };
  // SQLite takes an offset only after a limit, and -1 is none.
  return { sql: ' LIMIT ? OFFSET ?', params: [limit ?? -1, offset ?? 0] };
}

/** The row's id beside the columns that were asked for, whether or not it is one of them. */
export const ROW_ID = ' id';

/** Beside the columns: 0 when a JSON column the filter looked inside of does not parse. */
export const jsonCheckOf = (column: string): string => ` valid ${column}`;

/** Beside the columns: 1 when the condition of that name in `flags` holds for the row. */
export const flagOf = (flag: string): string => ` flag ${flag}`;

function flagList(plan: TablePlan, flags: SelectShape['flags']): Statement {
  const named = Object.entries(flags ?? {});
  for (const [flag, condition] of named) {
    if (plan.columns.has(flag) || !/^\w+$/.test(flag)) {
      throw new QueryTranslationError(`"${flag}" cannot name a flag of a select on "${plan.table}": it is a column, or no plain word`);
    }
    if (!isFragment(condition)) throw refuse(plan, 'flags', 'needs what whereSql answers');
  }
  return {
    sql: named.map(([flag, { text }]) => `, (${text}) AS "${flagOf(flag)}"`).join(''),
    params: named.flatMap(([, condition]) => boundOf(condition)),
  };
}

/** Select the named columns. `inside` names the JSON columns that {@link jsonCheckOf} answers for. */
export function selectStatement(
  plan: TablePlan,
  where: unknown,
  columns: readonly string[],
  shape: SelectShape,
): Statement & { readonly inside: readonly string[] } {
  if (columns.length === 0) throw new QueryTranslationError(`A select on "${plan.table}" names no column`);
  const scope: Scope = { plan, inside: new Set(), damaged: 'match' };
  const condition = conditionFor(scope, where);
  const inside = [...scope.inside];
  const order = orderOf(plan, shape.orderBy);
  const page = pageOf(plan, shape);
  const flags = flagList(plan, shape.flags);
  const list = [
    ...columns.map((column) => {
      requireColumn(plan, column);
      return `${nameOf(plan, column)} AS "${column}"`;
    }),
    ...(plan.columns.has('id') ? [`${nameOf(plan, 'id')} AS "${ROW_ID}"`] : []),
    ...inside.map((column) => `json_valid(${jsonText(plan, column)}) AS "${jsonCheckOf(column)}"`),
  ];
  return {
    sql: `SELECT ${list.join(', ')}${flags.sql} FROM "${plan.table}" WHERE ${condition.sql}${order.sql}${page.sql}`,
    params: [...flags.params, ...condition.params, ...order.params, ...page.params],
    inside,
  };
}

/**
 * Select whole rows, for the collection: every column the table has on disk,
 * whether or not a definition names it.
 */
export function selectAllStatement(plan: TablePlan, where: unknown, shape: SelectShape): Statement {
  const { sql, params } = conditionStatement(plan, where);
  const order = orderOf(plan, shape.orderBy);
  const page = pageOf(plan, shape);
  return {
    sql: `SELECT * FROM "${plan.table}" WHERE ${sql}${order.sql}${page.sql}`,
    params: [...params, ...order.params, ...page.params],
  };
}

export function countStatement(plan: TablePlan, where: unknown): Statement {
  const { sql, params } = conditionStatement(plan, where);
  return { sql: `SELECT COUNT(*) AS "count" FROM "${plan.table}" WHERE ${sql}`, params };
}

/** The insert of one row that has these columns. */
export function insertSql(plan: TablePlan, columns: readonly string[]): string {
  if (columns.length === 0) throw new QueryTranslationError(`A row for "${plan.table}" has no columns`);
  return `INSERT INTO "${plan.table}" (${columns.map((column) => `"${column}"`).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`;
}

/**
 * Update the matching rows: `set` holds encoded values, and `by` what is added
 * to a counter.
 */
export function updateStatement(
  plan: TablePlan,
  where: unknown,
  set: ReadonlyMap<string, SqlValue>,
  by: ReadonlyMap<string, number> = new Map(),
): Statement {
  const condition = writeCondition(plan, where);
  for (const column of by.keys()) {
    if (set.has(column)) throw new QueryTranslationError(`"${plan.table}"."${column}" is both set and added to`);
  }
  const terms = [
    ...[...set.keys()].map((column) => `"${column}" = ?`),
    // A counter that is NULL starts from 0.
    ...[...by.keys()].map((column) => `"${column}" = COALESCE("${column}", 0) + ?`),
  ];
  return {
    sql: `UPDATE "${plan.table}" SET ${terms.join(', ')} WHERE ${condition.sql}`,
    params: [...set.values(), ...by.values(), ...condition.params],
  };
}

export function deleteStatement(plan: TablePlan, where: unknown): Statement {
  const { sql, params } = writeCondition(plan, where);
  return { sql: `DELETE FROM "${plan.table}" WHERE ${sql}`, params };
}

/** What is added to each counter. A value that was forgotten is refused, not taken for 0. */
export function countersOf(plan: TablePlan, by: Readonly<Record<string, unknown>>): Map<string, number> {
  const counters = new Map<string, number>();
  for (const [column, amount] of Object.entries(by)) {
    requireColumn(plan, column);
    if (typeof amount !== 'number' || !Number.isFinite(amount)) throw wrongKind(plan, column, amount, 'a finite number to add');
    if (kindOfColumn(plan, column) !== 'plain' || plan.booleans.has(column)) {
      throw new QueryTranslationError(`"${plan.table}"."${column}" is not a counter`);
    }
    counters.set(column, amount);
  }
  return counters;
}
