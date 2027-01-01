/**
 * Run SQL Tool Handler (Brahma Console — read-only SQL access)
 *
 * Executes a single read-only SQL query against one of the three Quilltap
 * databases (main / llm-logs / mount-index) and shapes the rows into a small
 * JSON envelope the model can read.
 *
 * This is the load-bearing safety surface. The server holds all three
 *   databases open with **read-write** handles, so queries run on a separate
 *   `readonly: true` connection to the same file, and read-only is further
 *   guaranteed here by defense in depth (any one layer failing closed is
 *   enough):
 *
 *   1. A single-statement + write-keyword pre-scan (literals/comments stripped
 *      first so semicolons and keywords inside strings don't trip it). PRAGMA
 *      is limited to an allowlist of introspection pragmas taking a single
 *      identifier argument.
 *   2. The authoritative `better-sqlite3` `stmt.readonly` check — fail closed
 *      if it is anything but exactly `true`.
 *   3. A `max_rows` cap on materialized results.
 *
 * Separately, a statement whose program opens a table in
 * `RUN_SQL_WITHHELD_TABLES` is refused for every caller.
 *
 * Errors are returned as data (`{ success: false, error }`), never thrown, so
 * the model can read the message and self-correct via trial and error.
 */

import { truncateText } from '@/lib/utils/truncate-text';
import type { Database as DatabaseType } from 'better-sqlite3';
import { logger } from '@/lib/logger';
import { getReadonlyQueryClient } from '@/lib/database/backends/sqlite/readonly-query-client';
import { createResearchDocumentsView } from '@/lib/research/sql-view';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRawLLMLogsDatabase } from '@/lib/database/backends/sqlite/llm-logs-client';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { noteTextOfUnknownFiles } from '@/lib/mount-index/closed-file-text';
import { runSqlToolInputSchema, type RunSqlOutput } from '../run-sql-tool';
import { getErrorMessage } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';

// Deliberately no "Oracle" in the logger context — see the spec naming note.
const sqlLogger = logger.child({ context: 'BrahmaSql' });

/**
 * Context required for run_sql execution. The databases are per-instance
 * (single-user), so `userId` is carried for logging/attribution only — it does
 * not affect which database is reached.
 */
export interface RunSqlToolContext {
  userId: string;
}

/** Discriminated result: success carries the envelope, failure carries a message. */
export type RunSqlResult =
  | ({ success: true } & RunSqlOutput)
  | { success: false; error: string };

/** Hard upper bound on returned rows, regardless of the requested max_rows. */
const MAX_ROWS_HARD_CAP = 1000;
/** Default rows when the model omits max_rows. */
const DEFAULT_MAX_ROWS = 200;
/**
 * Size budget for one result, in characters of JSON. Row caps alone let a
 * handful of wide rows (whole memories, message bodies, vault files) put 30 KB
 * into the context per call; past this budget long text cells are shortened,
 * and if that is not enough, trailing rows are dropped.
 */
const RESULT_CHAR_BUDGET = 24_000;
/** What a long text cell is shortened to when the budget is exceeded. */
const LONG_CELL_CHARS = 600;

/**
 * Write-statement keywords that may never lead or stand alone in a read-only
 * query. Matched as whole words, and only when NOT immediately followed by `(`
 * so legitimate scalar functions (e.g. `REPLACE(col,'a','b')`) are not
 * mistaken for the `INSERT OR REPLACE` statement.
 */
const FORBIDDEN_KEYWORDS = [
  'INSERT', 'UPDATE', 'DELETE', 'REPLACE', 'CREATE', 'DROP', 'ALTER',
  'TRUNCATE', 'REINDEX', 'VACUUM', 'ATTACH', 'DETACH', 'BEGIN', 'COMMIT',
  'ROLLBACK', 'SAVEPOINT',
];
const FORBIDDEN_KEYWORD_RE = new RegExp(
  `\\b(?:${FORBIDDEN_KEYWORDS.join('|')})\\b(?!\\s*\\()`,
  'i'
);

/** Statement kinds whose leading keyword is allowed (everything else rejected). */
const ALLOWED_LEADING_RE = /^(SELECT|WITH|EXPLAIN|PRAGMA|VALUES)\b/i;

/**
 * Replace every SQL string literal, quoted/bracketed identifier, and comment
 * with a single space, so the structural pre-scan (semicolons, keywords) can
 * never be fooled by a semicolon or a keyword that lives inside a string or an
 * identifier. Length is not preserved (each span collapses to one space), which
 * is fine — we only inspect this stripped form for structure.
 */
function stripSqlLiteralsAndComments(sql: string): string {
  let out = '';
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const ch = sql[i];

    // Line comment: -- … to end of line
    if (ch === '-' && sql[i + 1] === '-') {
      i += 2;
      while (i < n && sql[i] !== '\n') i++;
      out += ' ';
      continue;
    }
    // Block comment: /* … */
    if (ch === '/' && sql[i + 1] === '*') {
      i += 2;
      while (i < n && !(sql[i] === '*' && sql[i + 1] === '/')) i++;
      i += 2;
      out += ' ';
      continue;
    }
    // Single-quote string literal (with '' escape)
    if (ch === "'") {
      i++;
      while (i < n) {
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") { i += 2; continue; }
          i++; break;
        }
        i++;
      }
      out += ' ';
      continue;
    }
    // Double-quote identifier (with "" escape)
    if (ch === '"') {
      i++;
      while (i < n) {
        if (sql[i] === '"') {
          if (sql[i + 1] === '"') { i += 2; continue; }
          i++; break;
        }
        i++;
      }
      out += ' ';
      continue;
    }
    // Backtick identifier
    if (ch === '`') {
      i++;
      while (i < n && sql[i] !== '`') i++;
      i++;
      out += ' ';
      continue;
    }
    // Bracket identifier: [ … ]
    if (ch === '[') {
      i++;
      while (i < n && sql[i] !== ']') i++;
      i++;
      out += ' ';
      continue;
    }

    out += ch;
    i++;
  }
  return out;
}

/** Introspection pragmas that may be used, with a single identifier argument. */
const ALLOWED_PRAGMAS = new Set([
  'table_info', 'table_xinfo', 'table_list', 'index_list', 'index_info',
  'index_xinfo', 'foreign_key_list',
]);

const PRAGMA_REFUSAL =
  "Only introspection PRAGMAs are permitted (table_info, table_xinfo, table_list, index_list, index_info, index_xinfo, foreign_key_list), with a single table or index name and no assignment. Prefer the table-valued forms, e.g. SELECT * FROM pragma_table_info('memories').";

/**
 * Validate a statement that begins with PRAGMA against the allowlist. The
 * argument must be one bare identifier or one quoted name, in either the
 * `name(arg)` or `name arg` form; `name = value` is never accepted. Works on
 * the original text because the argument may be a quoted literal.
 */
function pragmaRejection(sql: string): string | null {
  const text = sql.trim().replace(/;\s*$/, '');
  // One bare word, or one quoted name (", ', `, or [ ]).
  const ident = '(?:[A-Za-z_]\\w*|"(?:[^"]|"")+"|\'(?:[^\']|\'\')+\'|`[^`]+`|\\[[^\\]]+\\])';
  const re = new RegExp(
    '^PRAGMA\\s+(?:' + ident + '\\s*\\.\\s*)?([A-Za-z_]\\w*)\\s*(?:\\(\\s*' + ident + '\\s*\\)|\\s+' + ident + ')?$',
    'i'
  );
  const match = re.exec(text);
  if (!match || !ALLOWED_PRAGMAS.has(match[1].toLowerCase())) {
    return PRAGMA_REFUSAL;
  }
  return null;
}

/**
 * Layer 1: single-statement + write-keyword pre-scan. Returns an error message
 * to reject with, or null if the query passes the structural checks. This is
 * defense in depth — `stmt.readonly` (layer 2) is the authoritative guard.
 */
function preScanRejection(sql: string): string | null {
  const code = stripSqlLiteralsAndComments(sql).trim();

  if (code.length === 0) {
    return 'Empty query.';
  }

  // Reject multiple statements: a semicolon followed by more non-whitespace.
  // A single trailing semicolon is allowed.
  const withoutTrailing = code.replace(/;\s*$/, '');
  if (withoutTrailing.includes(';')) {
    return 'Only a single statement is permitted; multiple statements are not allowed.';
  }

  // Leading keyword must be a read-only statement kind.
  if (!ALLOWED_LEADING_RE.test(withoutTrailing)) {
    return 'Only read-only queries are permitted (SELECT, WITH … SELECT, EXPLAIN, or a read-only PRAGMA).';
  }

  // PRAGMA: only allowlisted introspection pragmas with one identifier argument.
  if (/^PRAGMA\b/i.test(withoutTrailing)) {
    const pragmaError = pragmaRejection(sql);
    if (pragmaError) return pragmaError;
  }

  // Table-valued pragma_*() functions: allowlisted names only.
  const tvfRe = /\bpragma_([A-Za-z_]\w*)/gi;
  let tvf: RegExpExecArray | null;
  while ((tvf = tvfRe.exec(withoutTrailing)) !== null) {
    if (!ALLOWED_PRAGMAS.has(tvf[1].toLowerCase())) {
      return PRAGMA_REFUSAL;
    }
  }

  // Reject any write-statement keyword appearing as a standalone word — catches
  // a CTE that wraps a write, e.g. `WITH t AS (…) DELETE FROM …`.
  if (FORBIDDEN_KEYWORD_RE.test(withoutTrailing)) {
    return 'Only read-only queries are permitted; write statements are rejected.';
  }

  return null;
}

/**
 * Tables in the main database that `run_sql` never reads, for any caller:
 * provider keys, the legacy account row and plugin configuration (which holds
 * connection credentials for some plugins).
 */
export const RUN_SQL_WITHHELD_TABLES: ReadonlySet<string> = new Set(['api_keys', 'users', 'plugin_configs']);

const WITHHELD_TABLE_REFUSAL =
  'That query reads a table run_sql does not expose (api_keys, users, plugin_configs). Query other tables instead.';

/** Opcodes whose P2 is a b-tree root page the statement opens. */
const TABLE_OPEN_OPCODES = new Set(['OpenRead', 'OpenWrite', 'ReopenIdx']);
/**
 * P5 flag meaning an open's P2 is a register, not a root page: SQLite's
 * `OPFLAG_P2ISREG`, `0x10` in `sqliteInt.h`. Not `0x02`, which on an open is
 * `OPFLAG_SEEKEQ` (the cursor only does equality seeks) and is set on every
 * `=` lookup through an index (#658).
 */
const OPFLAG_P2ISREG = 0x10;

/**
 * Layer 4: which tables a prepared statement actually opens, read from its
 * bytecode (`EXPLAIN`), so no spelling, alias, quoting, view or subquery can
 * hide a withheld table. Each table or index root page the program opens in
 * the main schema is mapped back to its table. Returns the refusal message,
 * or null when the statement opens none of them. Fails closed: a program that
 * cannot be inspected is refused.
 */
function withheldTableRejection(db: DatabaseType, sql: string, database: SqlDatabase): string | null {
  if (database !== 'main') return null;
  // An EXPLAIN query returns the program, never a row of any table.
  if (/^EXPLAIN\b/i.test(stripSqlLiteralsAndComments(sql).trim())) return null;
  try {
    const roots = db
      .prepare(`SELECT tbl_name, rootpage FROM sqlite_master WHERE type IN ('table','index') AND rootpage > 0`)
      .all() as Array<{ tbl_name: string; rootpage: number }>;
    const withheldRoots = new Set(
      roots.filter((r) => RUN_SQL_WITHHELD_TABLES.has(r.tbl_name.toLowerCase())).map((r) => Number(r.rootpage))
    );
    if (withheldRoots.size === 0) return null;
    const program = db.prepare(`EXPLAIN ${sql}`).all() as Array<{ opcode: string; p2: number; p3: number; p5: number }>;
    for (const op of program) {
      if (!TABLE_OPEN_OPCODES.has(op.opcode)) continue;
      if ((Number(op.p5) & OPFLAG_P2ISREG) !== 0) {
        sqlLogger.debug('run_sql refused: an open takes its root page from a register', {
          opcode: op.opcode,
          p5: Number(op.p5),
        });
        return WITHHELD_TABLE_REFUSAL;
      }
      if (Number(op.p3) === 0 && withheldRoots.has(Number(op.p2))) {
        sqlLogger.debug('run_sql refused: the statement opens a withheld table', {
          opcode: op.opcode,
          rootPage: Number(op.p2),
        });
        return WITHHELD_TABLE_REFUSAL;
      }
    }
    return null;
  } catch (error) {
    sqlLogger.debug('run_sql withheld-table inspection failed; refusing', {
      database,
      error: getErrorMessage(error),
    });
    return WITHHELD_TABLE_REFUSAL;
  }
}

/** Resolve the raw (already-decrypted) database handle for the target. */
function resolveDatabase(
  database: 'main' | 'llm-logs' | 'mount-index'
): DatabaseType | null {
  switch (database) {
    case 'llm-logs':
      return getRawLLMLogsDatabase();
    case 'mount-index':
      return getRawMountIndexDatabase();
    case 'main':
    default:
      return getRawDatabase();
  }
}

const DATABASES = ['main', 'llm-logs', 'mount-index'] as const;
type SqlDatabase = (typeof DATABASES)[number];

/** Table and view names in a database (temp views included), sorted. */
function tableNames(db: DatabaseType): string[] {
  try {
    const rows = db
      .prepare(
        `SELECT name FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%'
         UNION SELECT name FROM sqlite_temp_master WHERE type = 'view'`
      )
      .all() as Array<{ name: string }>;
    return rows
      .map((r) => r.name)
      .filter((n) => !/_fts(_|$)|_fts_map$/.test(n) && !RUN_SQL_WITHHELD_TABLES.has(n.toLowerCase()))
      .sort();
  } catch {
    return [];
  }
}

/** A table's real column names, or null when it does not exist. */
function columnNames(db: DatabaseType, table: string): string[] | null {
  if (!/^\w+$/.test(table)) return null;
  try {
    const rows = db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>;
    return rows.length > 0 ? rows.map((r) => r.name) : null;
  } catch {
    return null;
  }
}

/** The tables a statement names after FROM or JOIN. */
function referencedTables(sql: string): string[] {
  const out = new Set<string>();
  const re = /\b(?:from|join)\s+(?:main\.|temp\.)?["`\[]?([A-Za-z_]\w*)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(sql)) !== null) out.add(m[1]);
  return [...out];
}

/**
 * Make a schema error self-correcting (research kit §5.8): a wrong column is
 * answered with the referenced tables' real columns, a wrong table with this
 * database's tables — and, where the table lives in another database, which
 * one. This retires the inspect-then-retry round trip.
 */
function explainSqlError(message: string, sql: string, db: DatabaseType, database: SqlDatabase): string {
  if (/no such column/i.test(message)) {
    const parts: string[] = [];
    for (const table of referencedTables(sql)) {
      const columns = columnNames(db, table);
      if (columns) parts.push(`${table}: ${columns.join(', ')}`);
    }
    return parts.length > 0 ? ` Real columns — ${parts.join('; ')}.` : '';
  }
  const missingTable = /no such table:\s*(?:main\.)?["`\[]?(\w+)/i.exec(message)?.[1];
  if (missingTable) {
    const elsewhere: string[] = [];
    for (const other of DATABASES) {
      if (other === database) continue;
      const handle = resolveDatabase(other);
      if (handle && tableNames(handle).includes(missingTable)) elsewhere.push(other);
    }
    const here = tableNames(db);
    const hint = elsewhere.length > 0
      ? ` \`${missingTable}\` is in the ${elsewhere.join(' / ')} database; pass database: "${elsewhere[0]}".`
      : '';
    return `${hint} Tables in ${database}: ${here.join(', ')}.`;
  }
  return '';
}

/**
 * Replace BLOB values (Node Buffer / Uint8Array) with a compact placeholder so
 * embeddings and binary blobs are never inlined into the model's context. Also
 * down-converts BigInt to a JSON-safe value so JSON.stringify can't throw.
 */
function sanitizeRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (Buffer.isBuffer(value)) {
      out[key] = `<blob: ${value.length} bytes>`;
    } else if (value instanceof Uint8Array) {
      out[key] = `<blob: ${value.byteLength} bytes>`;
    } else if (typeof value === 'bigint') {
      out[key] = Number.isSafeInteger(Number(value)) ? Number(value) : value.toString();
    } else {
      out[key] = value;
    }
  }
  return out;
}

/**
 * Keep a result inside {@link RESULT_CHAR_BUDGET}: shorten long string cells
 * first (the usual culprit), then drop trailing rows. Returns a note for the
 * model whenever anything was cut, so it knows to narrow the query.
 */
export function fitToBudget(rows: Array<Record<string, unknown>>): {
  rows: Array<Record<string, unknown>>;
  clippedCells: number;
  droppedRows: number;
  note?: string;
} {
  if (JSON.stringify(rows).length <= RESULT_CHAR_BUDGET) {
    return { rows, clippedCells: 0, droppedRows: 0 };
  }

  let clippedCells = 0;
  const clipped = rows.map((row) => {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(row)) {
      if (typeof value === 'string' && value.length > LONG_CELL_CHARS) {
        out[key] = `${truncateText(value, LONG_CELL_CHARS, { ellipsis: '' })}… [${value.length} chars; select substr(${key}, …) to read more]`;
        clippedCells++;
      } else {
        out[key] = value;
      }
    }
    return out;
  });

  let kept = clipped;
  let size = JSON.stringify(kept).length;
  while (kept.length > 1 && size > RESULT_CHAR_BUDGET) {
    kept = kept.slice(0, Math.max(1, Math.floor(kept.length * 0.75)));
    size = JSON.stringify(kept).length;
  }
  const droppedRows = rows.length - kept.length;

  const parts: string[] = [];
  if (clippedCells > 0) parts.push(`${clippedCells} long text value(s) were shortened`);
  if (droppedRows > 0) parts.push(`only the first ${kept.length} of ${rows.length} rows fit`);
  return {
    rows: kept,
    clippedCells,
    droppedRows,
    note: `Result exceeded the size budget: ${parts.join('; ')}. Select fewer or narrower columns, aggregate, or add a LIMIT.`,
  };
}

/** Column names for an (often empty) reader statement, best-effort. */
function safeColumnNames(stmt: import('better-sqlite3').Statement): string[] {
  try {
    return (stmt.columns() as Array<{ name: string }>).map((c) => c.name);
  } catch {
    return [];
  }
}

/**
 * Execute the run_sql tool: validate input, enforce read-only, run the query
 * against the selected database, and shape the rows into the JSON envelope.
 */
export async function executeRunSqlTool(
  input: unknown,
  context: RunSqlToolContext
): Promise<RunSqlResult> {
  // Validate against the Zod source of truth (also normalizes types).
  const parsed = runSqlToolInputSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return {
      success: false,
      error: `Invalid run_sql input: ${issue ? `${issue.path.join('.')} — ${issue.message}` : 'malformed arguments'}.`,
    };
  }

  const sql = parsed.data.sql.trim();
  const database = parsed.data.database ?? 'main';
  const maxRows = Math.min(
    MAX_ROWS_HARD_CAP,
    Math.max(1, parsed.data.max_rows ?? DEFAULT_MAX_ROWS)
  );

  // Layer 1: structural / keyword pre-scan.
  const preScanError = preScanRejection(sql);
  if (preScanError) {
    sqlLogger.debug('run_sql rejected by pre-scan', {
      userId: context.userId,
      database,
      sqlLength: sql.length,
      reason: preScanError,
    });
    return { success: false, error: preScanError };
  }

  // Resolve the raw database handle (already open + decrypted by the server).
  const sharedDb = resolveDatabase(database);
  if (!sharedDb) {
    return {
      success: false,
      error: `The ${database} database is not available (uninitialized or degraded).`,
    };
  }

  // Run on a dedicated read-only connection to the same file, so nothing a
  // statement does at prepare time can write. In-memory handles (no file to
  // reopen) keep the shared handle; the allowlist and readonly checks still apply.
  // The mount-index connection carries the `qt_documents` view (made on open,
  // before the connection turns query-only).
  const db = getReadonlyQueryClient(
    sharedDb,
    database === 'mount-index' ? { prepare: createResearchDocumentsView } : {},
  ) ?? sharedDb;
  if (db === sharedDb) {
    sqlLogger.debug('run_sql using the shared handle (no read-only connection available)', {
      userId: context.userId,
      database,
    });
  }

  // Prepare the statement (also rejects multi-statement SQL authoritatively).
  let stmt: import('better-sqlite3').Statement;
  try {
    stmt = db.prepare(sql);
  } catch (error) {
    const message = publicErrorMessage(error);
    sqlLogger.debug('run_sql prepare failed', {
      userId: context.userId,
      database,
      sqlLength: sql.length,
      error: getErrorMessage(error),
    });
    return { success: false, error: `SQL error: ${message}.${explainSqlError(message, sql, db, database)}` };
  }

  // Layer 2: authoritative read-only guard — fail closed unless exactly true.
  if (stmt.readonly !== true) {
    sqlLogger.debug('run_sql rejected: statement is not read-only', {
      userId: context.userId,
      database,
      sqlLength: sql.length,
      readonly: stmt.readonly,
    });
    return { success: false, error: 'Only read-only queries are permitted.' };
  }

  // Layer 4: some tables are never read, whoever asks.
  const withheld = withheldTableRejection(db, sql, database);
  if (withheld) {
    sqlLogger.debug('run_sql rejected: statement opens a withheld table', {
      userId: context.userId,
      database,
      sqlLength: sql.length,
    });
    return { success: false, error: withheld };
  }

  // Execute and shape. Layer 3: cap materialized rows at maxRows.
  let rawRows: Array<Record<string, unknown>>;
  try {
    rawRows = stmt.reader ? (stmt.all() as Array<Record<string, unknown>>) : [];
  } catch (error) {
    const message = publicErrorMessage(error);
    sqlLogger.debug('run_sql execution failed', {
      userId: context.userId,
      database,
      sqlLength: sql.length,
      error: getErrorMessage(error),
    });
    return { success: false, error: `SQL error: ${message}.${explainSqlError(message, sql, db, database)}` };
  }

  // The documents are in this database, and a row does not say which file it is of.
  if (database === 'mount-index' && rawRows.length > 0) noteTextOfUnknownFiles('run_sql');

  const sliced = rawRows.slice(0, maxRows);
  const columns = sliced.length > 0 ? Object.keys(sliced[0]) : safeColumnNames(stmt);
  const fitted = fitToBudget(sliced.map(sanitizeRow));
  const rows = fitted.rows;
  const truncated = rawRows.length > maxRows || fitted.droppedRows > 0;

  if (fitted.note) {
    sqlLogger.debug('run_sql result shortened to fit the size budget', {
      userId: context.userId,
      database,
      clippedCells: fitted.clippedCells,
      droppedRows: fitted.droppedRows,
    });
  }

  return {
    success: true,
    database,
    columns,
    rows,
    rowCount: rows.length,
    truncated,
    ...(fitted.note ? { note: fitted.note } : {}),
  };
}
