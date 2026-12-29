/**
 * The collection's filters, sorts and updates (`QueryFilter`, `UpdateSpec`) in
 * terms of the table layer.
 *
 * The SQL is the table layer's (`lib/database/table-sql.ts`), and so are the
 * stored forms (`lib/database/table-codec.ts`). What is here is what the older
 * filter says otherwise: which meaning a comparison has on a JSON column, a
 * dotted path, `$expr`, a `LIKE` pattern, and the logical operators. It goes
 * with the collection, once every repository uses `Table`.
 */

import { QueryFilter, QueryOptions, SortSpec, UpdateSpec, UpdateOperators } from '../../interfaces';
import { jsonExtract, jsonArrayContainsLike, toJson } from './json-columns';
import { escapeLikeLiteral } from '@/lib/database/repositories/like-escape';
import { QueryTranslationError } from '@/lib/database/query-translation-error';
import { encodeColumns, requireColumn, type SqlValue, type TablePlan } from '@/lib/database/table-codec';
import {
  conditionStatement,
  countersOf,
  countStatement,
  deleteStatement,
  selectAllStatement,
  selectStatement,
  updateStatement,
  whereSql,
  type Statement,
} from '@/lib/database/table-sql';

/** What SQLite is given: the text, and a value for each `?` in it. */
export type TranslatedQuery = Statement;

/** The columns a table really has. All the translator asks is whether one is there. */
export type TableColumns = TablePlan['columns'];

/**
 * The table a filter is for: its name goes into the refusals, and a field that
 * is not one of its columns is refused. Without `columns` fields are not checked.
 */
export interface QueryTarget {
  table?: string;
  columns?: TableColumns;
}

const NONE: ReadonlySet<string> = new Set();

/**
 * The plan of a table from what is known of it. A column in no list is stored
 * as it is. A filter names a column without its table, as it always has here.
 */
export function collectionPlan(known: Partial<TablePlan>): TablePlan {
  return {
    table: '', columns: { has: () => true }, rowColumns: [],
    json: NONE, arrays: NONE, booleans: NONE, blobs: NONE, compressed: NONE, keepsNull: NONE,
    sqlNameOf: (column) => `"${column}"`,
    ...known,
  };
}

/** A field as an error names it. */
const named = (plan: TablePlan, field: string): string => (plan.table ? `"${plan.table}"."${field}"` : `"${field}"`);

const refuse = (plan: TablePlan, field: string, why: string): QueryTranslationError =>
  new QueryTranslationError(`The filter on ${named(plan, field)} ${why}`);

// ============================================================================
// Filters
// ============================================================================

const joined = (parts: readonly Statement[], separator: ' AND ' | ' OR '): Statement => ({
  sql: parts.map(({ sql }) => sql).join(separator),
  params: parts.flatMap(({ params }) => params),
});

/** The condition as one term, whatever stands beside it. */
const enclosed = ({ sql, params }: Statement): Statement => ({ sql: `(${sql})`, params });

/** An operand that must be text: coerced, a list or an object would search for something else. */
function textOperand(plan: TablePlan, field: string, op: string, value: unknown): string {
  if (typeof value !== 'string') throw refuse(plan, field, `needs a string for ${op}, got ${value === null ? 'null' : typeof value}`);
  return value;
}

/**
 * Translate a hand-written `$regex` to a `%…%` LIKE pattern: `.*` → `%`,
 * `.` → `_`. That is all it can express, so a pattern carrying a backslash —
 * which is always an escaped user string (`Mr\. Darcy`) — is refused: LIKE
 * would match the backslashes literally and find nothing (#192). User text
 * goes through `$contains`.
 */
function regexToLikePattern(plan: TablePlan, field: string, value: unknown): string {
  const source = value instanceof RegExp ? value.source : textOperand(plan, field, '$regex', value);
  if (source.includes('\\')) {
    throw refuse(plan, field, 'carries an escaped pattern in $regex, which cannot be translated to LIKE; use $contains for literal text');
  }
  return `%${source.replace(/\.\*/g, '%').replace(/\./g, '_')}%`;
}

const isComparison = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && Object.keys(value).some((key) => key.startsWith('$'));

/**
 * The plan for a test of a JSON column's stored text or of a value in it, and
 * not of the list or the object it is.
 */
const asStored = (plan: TablePlan): TablePlan => ({ ...plan, json: NONE, arrays: NONE });

/** The operators that the table layer has under the same name and with the same meaning. */
const SAME_TESTS: ReadonlySet<string> = new Set(['$ne', '$gt', '$gte', '$lt', '$lte', '$in', '$nin', '$contains']);

const refuseEncoded = (plan: TablePlan, field: string): QueryTranslationError =>
  refuse(plan, field, 'searches a column that is stored encoded; it can only be tested for null');

/** One test of a column of single values: a plain one, a JSON column's stored text, a path into one. */
function storedTest(plan: TablePlan, field: string, op: string, operand: unknown): Statement {
  if (op === '$eq') {
    if (typeof operand === 'object' && operand !== null) throw refuse(plan, field, 'compares with a list, an object or a Date, not one value');
    return conditionStatement(plan, { [field]: operand });
  }
  if (op === '$exists') return conditionStatement(plan, { [field]: { $exists: operand === undefined ? undefined : Boolean(operand) } });
  if (SAME_TESTS.has(op)) return conditionStatement(plan, { [field]: { [op]: operand } });

  if (op === '$ieq') {
    // ASCII-only case folding: right for paths and identifiers, not for arbitrary text.
    const equal = storedTest(plan, field, '$eq', operand);
    return operand === null ? equal : { ...equal, sql: `${equal.sql} COLLATE NOCASE` };
  }

  if (plan.compressed.has(field) || plan.blobs.has(field)) throw refuseEncoded(plan, field);
  const name = plan.sqlNameOf?.(field) ?? named(plan, field);
  switch (op) {
    // The caller's own `%` and `_`.
    case '$like': return { sql: `${name} LIKE ?`, params: [textOperand(plan, field, op, operand)] };
    case '$regex': return { sql: `${name} LIKE ?`, params: [regexToLikePattern(plan, field, operand)] };
    case '$startsWith':
      return { sql: `${name} LIKE ? ESCAPE '\\'`, params: [`${escapeLikeLiteral(textOperand(plan, field, op, operand))}%`] };
    default: throw new QueryTranslationError(`Unknown query operator ${op} on "${field}"`);
  }
}

/**
 * One test of a JSON column. `$in` and a text search look at its items; any
 * other operator compares the stored text.
 */
function jsonTest(plan: TablePlan, field: string, op: string, operand: unknown): Statement {
  // The older filter looks for items in any JSON column.
  const asList: TablePlan = { ...plan, arrays: plan.json };
  switch (op) {
    case '$in': return conditionStatement(asList, { [field]: { $hasAny: operand } });
    case '$contains': return conditionStatement(asList, { [field]: { $contains: operand } });
    case '$nin': throw refuse(plan, field, 'uses $nin, which cannot look inside a JSON column');
    case '$regex':
    case '$startsWith': {
      // `json_each` would be given the compressed bytes.
      if (plan.compressed.has(field)) throw refuseEncoded(plan, field);
      const pattern = op === '$regex'
        ? regexToLikePattern(plan, field, operand)
        : `${escapeLikeLiteral(textOperand(plan, field, op, operand))}%`;
      const { sql, params } = jsonArrayContainsLike(field, pattern, { escaped: op === '$startsWith' });
      return { sql, params: params as SqlValue[] };
    }
    default: return storedTest(asStored(plan), field, op, operand);
  }
}

/** One test of a field of the objects in a list column (`participants.characterId`). */
function listItemTest(plan: TablePlan, column: string, path: string, op: string, operand: unknown): Statement {
  const field = `${column}.${path}`;
  if (path.includes('.')) throw refuse(plan, field, 'names a path of more than one field in an object list');
  if (operand === null || (Array.isArray(operand) && operand.includes(null))) {
    // "Some element lacks it" and "no element has it" are different questions,
    // and a null cannot say which is meant.
    throw refuse(plan, field, 'tests a field of an object list for null');
  }
  if (op === '$in' ? !Array.isArray(operand) : Array.isArray(operand)) {
    throw refuse(plan, field, op === '$in' ? 'needs a list for $in' : 'compares with a list, not one value');
  }
  const match = (): Statement => conditionStatement(plan, { [column]: { $hasMatch: { [path]: operand } } });
  if (op === '$eq' || op === '$in') return match();
  if (op === '$ne') return { ...match(), sql: `NOT ${match().sql}` };
  throw refuse(plan, field, `uses ${op}, which an object list does not support`);
}

function fieldCondition(plan: TablePlan, field: string, value: unknown): Statement {
  const dot = field.indexOf('.');
  const column = dot < 0 ? field : field.slice(0, dot);
  const path = dot < 0 ? '' : field.slice(dot + 1);
  const inList = path !== '' && plan.arrays.has(column);
  const inJson = path !== '' && !inList && plan.json.has(column);
  if (inList || inJson) requireColumn(plan, column);
  else requireColumn(plan, field);
  // Not even for null: SQLite cannot look inside the compressed bytes.
  if (path !== '' && plan.compressed.has(column)) {
    throw refuse(plan, field, 'looks inside a column that is stored compressed; only the column itself can be tested, for null');
  }

  if (Array.isArray(value) && !inList) {
    if (value.length === 0) {
      // "Contains all of nothing" is true of every row.
      throw refuse(plan, field, 'is an empty list, which every row matches');
    }
    if (!plan.json.has(field)) throw refuse(plan, field, 'compares with a list, and it is not a list column');
    // The list holds each of them. The comparison is by text, so a number or a
    // boolean would never match.
    return joined(value.map((item) => jsonTest(plan, field, '$in', [item === undefined ? item : textOperand(plan, field, 'a list', item)])), ' AND ');
  }

  // A path into a JSON object is tested like a column of single values.
  const target: TablePlan = inJson
    ? { ...asStored(plan), columns: { has: () => true }, sqlNameOf: () => jsonExtract(column, `$.${path}`) }
    : plan;
  const test = (op: string, operand: unknown): Statement =>
    inList ? listItemTest(plan, column, path, op, operand)
      : !inJson && plan.json.has(field) ? jsonTest(plan, field, op, operand)
        : storedTest(target, field, op, operand);

  if (!isComparison(value)) return test('$eq', value);
  return joined(Object.entries(value).map(([op, operand]) => test(op, operand)), ' AND ');
}

/** What `$expr` compares: `{ $lt: ['$attempts', '$maxAttempts'] }`, one column with another. */
const EXPR_OPERATORS: Readonly<Record<string, string>> = { $lt: '<', $lte: '<=', $gt: '>', $gte: '>=', $eq: '=', $ne: '!=' };

function columnComparison(plan: TablePlan, expr: Record<string, unknown>): Statement {
  const comparisons = Object.entries(expr);
  if (comparisons.length !== 1) {
    // None would match every row, and any after the first would be left out.
    throw refuse(plan, '$expr', `needs exactly one comparison, got ${comparisons.length}`);
  }
  const [[op, value]] = comparisons;
  if (!Object.hasOwn(EXPR_OPERATORS, op)) throw new QueryTranslationError(`Unsupported $expr operator ${op}`);
  if (!Array.isArray(value) || value.length !== 2 || !value.every((side) => typeof side === 'string' && /^\$./.test(side))) {
    throw new QueryTranslationError(`$expr ${op} requires two field references (e.g. $fieldName)`);
  }
  const [left, right] = value.map((side: string) => {
    const column = side.slice(1);
    requireColumn(plan, column);
    return `"${column}"`;
  });
  return { sql: `${left} ${EXPR_OPERATORS[op]} ${right}`, params: [] };
}

/** An operand that must be a list of filters: `$and`, `$or`. */
function branches(plan: TablePlan, op: string, value: unknown): Statement[] {
  if (!Array.isArray(value)) throw refuse(plan, op, value === undefined ? 'holds undefined' : 'needs a list of filters');
  return value.map((branch) => enclosed(filterCondition(plan, branch)));
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function filterCondition(plan: TablePlan, filter: QueryFilter): Statement {
  if (!filter) {
    throw new QueryTranslationError(`A filter${plan.table ? ` on "${plan.table}"` : ''} is missing; every row is {}`);
  }
  const conditions = Object.entries(filter).flatMap(([key, value]): Statement[] => {
    if (key === '$and' || key === '$or') {
      const filters = branches(plan, key, value);
      // All of nothing is every row, and any of nothing is no row.
      if (filters.length === 0) return key === '$and' ? [] : [{ sql: '0', params: [] }];
      return [enclosed(joined(filters, key === '$and' ? ' AND ' : ' OR '))];
    }
    if (key === '$not' && isPlainObject(value)) {
      const { sql, params } = enclosed(filterCondition(plan, value as QueryFilter));
      return [{ sql: `NOT ${sql}`, params }];
    }
    if (key === '$expr' && isPlainObject(value)) return [columnComparison(plan, value)];
    if (key.startsWith('$')) throw refuse(plan, key, 'uses what is not an operator a filter can use this way');
    return [fieldCondition(plan, key, value)];
  });
  return conditions.length === 0 ? { sql: '1', params: [] } : joined(conditions, ' AND ');
}

/**
 * The SQL condition of a filter. `{}` is every row, and it has to be written: a
 * filter that is `undefined`, or holds `undefined` at any depth, is refused.
 */
export function translateFilter(
  filter: QueryFilter,
  jsonColumns: ReadonlySet<string> = NONE,
  arrayColumns: ReadonlySet<string> = NONE,
  target: QueryTarget = {},
): TranslatedQuery {
  return filterCondition(collectionPlan({ ...target, json: jsonColumns, arrays: arrayColumns }), filter);
}

/**
 * A filter as the table layer takes it. As a condition in SQL it is never
 * refused for being met by every row: here `{}` says that.
 */
const whereOf = (plan: TablePlan, filter: QueryFilter): { $sql: ReturnType<typeof whereSql> } => {
  const { sql, params } = filterCondition(plan, filter);
  return { $sql: whereSql(sql, params as (string | number | bigint)[]) };
};

// ============================================================================
// Statements
// ============================================================================

const orderOf = (sort: SortSpec = {}): Record<string, 'asc' | 'desc'> =>
  Object.fromEntries(Object.entries(sort).map(([field, direction]) => [field, direction === 'desc' || direction === -1 ? 'desc' : 'asc']));

/** Zero, or less, is no limit and no offset. */
const orNone = (count: number | undefined): number | undefined => (count !== undefined && count > 0 ? count : undefined);

/** Select whole rows. `known` is what a table's plan says of its columns. */
export function buildSelectQuery(
  table: string,
  filter: QueryFilter,
  options?: QueryOptions,
  known?: Partial<TablePlan>,
): TranslatedQuery {
  const plan = collectionPlan({ ...known, table });
  return selectAllStatement(plan, whereOf(plan, filter), {
    orderBy: orderOf(options?.sort), limit: orNone(options?.limit), offset: orNone(options?.skip),
  });
}

/** Select the ids of at most `limit` matching rows. */
export function buildSelectIdsQuery(
  table: string,
  filter: QueryFilter,
  limit: number,
  known?: Partial<TablePlan>,
): TranslatedQuery {
  const plan = collectionPlan({ ...known, table });
  return selectStatement(plan, whereOf(plan, filter), ['id'], { limit });
}

/** Count the matching rows, as `count`. */
export function buildCountQuery(table: string, filter: QueryFilter, known?: Partial<TablePlan>): TranslatedQuery {
  const plan = collectionPlan({ ...known, table });
  return countStatement(plan, whereOf(plan, filter));
}

/** Delete the matching rows. */
export function buildDeleteQuery(table: string, filter: QueryFilter, known?: Partial<TablePlan>): TranslatedQuery {
  const plan = collectionPlan({ ...known, table });
  return deleteStatement(plan, whereOf(plan, filter));
}

/** Every operator an update can have. */
const UPDATE_OPERATORS: ReadonlySet<string> = new Set(['$set', '$unset', '$inc', '$push', '$pull', '$addToSet']);

/** `$push`, `$pull` and `$addToSet`: an assignment that changes the stored list in SQL. */
function listAssignments(plan: TablePlan, update: UpdateOperators<Record<string, unknown>>): Statement[] {
  const assign = (operator: '$push' | '$pull' | '$addToSet', make: (field: string, value: unknown) => Statement): Statement[] =>
    Object.entries(update[operator] ?? {}).map(([field, value]) => {
      if (plan.compressed.has(field)) {
        throw new Error(
          `Cannot apply ${operator} to compressed column "${field}": the stored value is a ` +
            `compressed BLOB and SQLite's json_* functions cannot read it. Read, modify and ` +
            `write the whole value instead.`
        );
      }
      return make(field, value);
    });

  return [
    ...assign('$push', (field, value) => ({
      sql: `"${field}" = CASE
          WHEN "${field}" IS NULL THEN json_array(?)
          ELSE json_insert("${field}", '$[#]', json(?))
        END`,
      params: [value as SqlValue, toJson(value)],
    })),
    ...assign('$pull', (field, value) => ({
      sql: `"${field}" = (SELECT json_group_array(value) FROM json_each("${field}") WHERE value != ?)`,
      params: [typeof value === 'string' ? value : toJson(value)],
    })),
    ...assign('$addToSet', (field, value) => ({
      sql: `"${field}" = CASE
          WHEN "${field}" IS NULL THEN json_array(?)
          WHEN NOT EXISTS (SELECT 1 FROM json_each("${field}") WHERE value = ?) THEN json_insert("${field}", '$[#]', json(?))
          ELSE "${field}"
        END`,
      params: [value as SqlValue, value as SqlValue, toJson(value)],
    })),
  ];
}

/**
 * The columns of a document as they are stored. A key that holds `undefined` is
 * NULL: it is there, so the column is written, and is not left to its default.
 */
export function encodeDocument(plan: TablePlan, document: Readonly<Record<string, unknown>>): Map<string, SqlValue> {
  return encodeColumns(plan, Object.fromEntries(Object.entries(document).map(([field, value]) => [field, value ?? null])));
}

/** Update every matching row. A plain object sets its fields, but for `id` and `createdAt`. */
export function buildUpdateQuery(
  table: string,
  filter: QueryFilter,
  update: UpdateSpec<unknown>,
  known?: Partial<TablePlan>,
): TranslatedQuery {
  const plan = collectionPlan({ ...known, table });
  const where = whereOf(plan, filter);
  const fields = (update ?? {}) as Record<string, unknown>;

  let set: Record<string, unknown>;
  let counters: ReadonlyMap<string, number> = new Map();
  let written: Statement[] = [];
  if (Object.keys(fields).some((key) => key.startsWith('$'))) {
    const operators = fields as UpdateOperators<Record<string, unknown>>;
    for (const [operator, named_] of Object.entries(operators)) {
      if (!UPDATE_OPERATORS.has(operator)) {
        // It would be left out of the statement, and the update reported as done.
        throw new QueryTranslationError(`${named(plan, operator)} cannot stand in an update beside operators`);
      }
      for (const field of Object.keys(named_ ?? {})) requireColumn(plan, field);
    }
    set = { ...operators.$set, ...Object.fromEntries(Object.keys(operators.$unset ?? {}).map((field) => [field, null])) };
    counters = countersOf(plan, operators.$inc ?? {});
    written = listAssignments(plan, operators);
  } else {
    const { id: _id, createdAt: _createdAt, ...rest } = fields;
    set = rest;
  }

  const values = encodeDocument(plan, set);
  if (values.size + counters.size + written.length === 0) {
    throw new Error('Update must specify at least one field to update');
  }
  return updateStatement(plan, where, values, counters, written);
}
