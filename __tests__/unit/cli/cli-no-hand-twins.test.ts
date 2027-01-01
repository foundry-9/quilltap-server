/**
 * No hand twins in the CLI (refactor-4-17-instance-core.md §5.2).
 *
 * The npm CLI used to carry its own copy of rules the server owns. Each copy
 * that has gone now comes from the server's own source, through the generated
 * core bundle (`cli-core.generated.js`) or the running server, and this test
 * keeps it from coming back: it scans the CLI's hand-written JavaScript
 * (`packages/quilltap/bin` and `lib`, generated bundles and tests excepted),
 * with comments stripped, for a sign of each copy. A row is added in the phase
 * that removes the pattern's last match.
 */

import { readSourceFiles, stripComments } from '../../helpers/source-tree'

interface Twin {
  /** A phase of the instance-core spec, or a row of the 5.1 refactor. */
  phase: number | string
  what: string
  pattern: RegExp
  /** A line the pattern must match: a guard on the guard. */
  sample: string
  /**
   * Test the whole file rather than each line, for a sign that spans lines
   * (a SQL statement). An offender is then reported by file.
   */
  wholeFile?: boolean
}

const TWINS: Twin[] = [
  // Phase 1: store writes need the server.
  { phase: 1, what: 'the offline store-write helper', pattern: /\bfunction\s+directFsFileOp\b/, sample: 'function directFsFileOp(op) {' },
  { phase: 1, what: 'the offline database-store refusal', pattern: /\bfunction\s+requireServerForDb\b/, sample: 'function requireServerForDb(mount) {' },
  { phase: 1, what: 'the offline store path join', pattern: /\bfunction\s+fsAbsolute\b/, sample: 'function fsAbsolute(base, rel) {' },
  // Phase 4: connections are prepared by the server's prepareConnection, and
  // compressed text is read by its blobToText.
  {
    phase: 4,
    what: 'a hand-applied key pragma (prepareConnection keys the connection)',
    pattern: /\.pragma\(\s*[`'"]\s*key\s*=/,
    sample: 'db.pragma(`key = "x\'${keyHex}\'"`);',
  },
  { phase: 4, what: 'a hand-rolled text codec (blobToText decodes)', pattern: /\bbrotliDecompress/, sample: 'zlib.brotliDecompressSync(payload)' },
  {
    phase: 4,
    what: 'a hand-registered SQL function (prepareConnection registers them)',
    pattern: /\.function\(\s*[`'"](qt_text|regexp)[`'"]/i,
    sample: "db.function('qt_text', { deterministic: true }, decode);",
  },
  // Phase 5: addresses, store names and retention windows come from the core.
  { phase: 5, what: "a hand copy of the qtap:// codec (the core's parseQtapUri / formatDocStoreUri)", pattern: /['"`]qtap:\/\/['"`]/, sample: "const QTAP_URI_SCHEME = 'qtap://';" },
  {
    phase: 5,
    what: 'a store name matched by SQL LOWER (findStore folds with foldStoreName)',
    // Scoped to doc_mount_points: the character and project resolvers fold in
    // SQL too, and are not store lookups.
    pattern: /\bdoc_mount_points\b[^;]*?LOWER\(\s*name\s*\)\s*=\s*LOWER/,
    sample: "db.prepare(`SELECT * FROM doc_mount_points\n     WHERE LOWER(name) = LOWER(?)`).all(spec);",
    wholeFile: true,
  },
  { phase: 5, what: "a hand-set retention window (the core's retention-windows)", pattern: /_RETENTION_DAYS\s*=/, sample: 'const STALE_CHAT_RETENTION_DAYS = 30;' },
  // Phase 6: which instance is decided by the core's resolveInstanceRoot,
  // behind resolveDataDirAndPassphrase; the OS folders are its platformAppDir.
  {
    phase: 6,
    what: "a hand copy of the OS default folder (the core's platformAppDir)",
    pattern: /['"`]Application Support['"`]/,
    sample: "return path.join(home, 'Library', 'Application Support', 'Quilltap');",
  },
  {
    phase: 6,
    what: "a read of QUILLTAP_DATA_DIR (the core's resolveInstanceRoot reads it)",
    pattern: /process\.env(?:\.QUILLTAP_DATA_DIR\b|\[\s*['"`]QUILLTAP_DATA_DIR['"`]\s*\])(?!\s*=(?!=))/,
    sample: 'if (process.env.QUILLTAP_DATA_DIR) {',
  },
  // Phase 7: which database holds a table is read from each file's
  // sqlite_master, not from a hand-kept table list (#571).
  { phase: 7, what: "a hand-kept table-to-database map (each file's sqlite_master says)", pattern: /\bTABLE_DB\b/, sample: 'const TABLE_DB = {};' },
  { phase: 7, what: "a hand-kept list of the database domains (each file's sqlite_master says)", pattern: /\bDB_DOMAINS\b/, sample: "const DB_DOMAINS = { main: ['chats'] };" },
  { phase: 7, what: 'the table-to-database opener over the hand-kept map', pattern: /\bopenDbForTable\b/, sample: 'async function openDbForTable(table, flags) {' },
  // Phase 8: the instance lock's records, verdict, file primitives and claim
  // mutex come from the core's instance-lock-core.ts.
  { phase: 8, what: "a hand-set heartbeat freshness window (the core's HEARTBEAT_FRESH_MS)", pattern: /HEARTBEAT_FRESH_MS\s*=/, sample: 'const HEARTBEAT_FRESH_MS = 5 * 60 * 1000;' },
  { phase: 8, what: "a hand-set claim-mutex wait (the core's waitForClaimMutex)", pattern: /CLAIM_MUTEX_(WAIT|POLL)_MS\s*=/, sample: 'const CLAIM_MUTEX_WAIT_MS = 500;' },
  { phase: 8, what: "a hand copy of the process-name probe (the core's pidLooksLikeNode)", pattern: /QUILLTAP_PROCESS_PATTERN\s*=/, sample: 'const QUILLTAP_PROCESS_PATTERN = /node|electron|quilltap|next-server/i;' },
  { phase: 8, what: "a hand copy of the whole-file publish (the core's linkFileIntoPlace)", pattern: /\bfunction\s+linkFileIntoPlace\b/, sample: 'function linkFileIntoPlace(targetPath, data) {' },
  // Phase 9: the key file's wrap and unwrap and the archive bundle's
  // decryption come from the core's dbkey-file.ts and archive-format.ts.
  { phase: 9, what: "a hand key derivation (the core's wrapPepper / unwrapPepper / decryptArchive)", pattern: /\bpbkdf2Sync\s*\(/, sample: 'const key = crypto.pbkdf2Sync(passphrase, salt, 600000, 32, digest);' },
  { phase: 9, what: "a hand cipher (the core's wrapPepper)", pattern: /\bcreateCipheriv\s*\(/, sample: 'const cipher = crypto.createCipheriv(ALGORITHM, key, iv);' },
  { phase: 9, what: "a hand decipher (the core's unwrapPepper / decryptArchive)", pattern: /\bcreateDecipheriv\s*\(/, sample: 'const decipher = crypto.createDecipheriv(header.algorithm, key, iv);' },
  { phase: 9, what: "a hand copy of the no-passphrase sentinel (the core's INTERNAL_PASSPHRASE)", pattern: /__quilltap_no_passphrase__/, sample: "const INTERNAL_PASSPHRASE = '__quilltap_no_passphrase__';" },
  // S15.P2: the list of theme registries is read and written by the server's
  // lib/themes/theme-files.ts, through the theme engine bundle.
  { phase: 'S15.P2', what: "the theme registry list named by hand (the theme engine's themeSourcesStore)", pattern: /\bsources\.json\b/, sample: "return path.join(getThemesDir(dataDir), 'sources.json');" },
  // S15.P8: the theme registry cache folder is owned by the server's
  // lib/themes/theme-files.ts (registryCache), through the theme engine bundle.
  { phase: 'S15.P8', what: "the theme registry cache folder named by hand (the theme engine's registryCache)", pattern: /Themes?Dir\([^)]*\),\s*['"]\.cache['"]/, sample: "return path.join(getThemesDir(dataDir), '.cache');" },
  // S15.P10: the installed theme index and theme folder removal are owned by
  // lib/themes/theme-files.ts, through the theme engine bundle.
  { phase: 'S15.P10', what: "the theme index named by hand (the theme engine's themeIndexStore)", pattern: /themes-index\.json/, sample: "return path.join(getThemesDir(instanceRoot), 'themes-index.json');" },
  { phase: 'S15.P10', what: "a theme folder removed by hand (the theme engine's staged install/uninstall)", pattern: /\brm\(\s*installPath\b/, sample: 'await fsp.rm(installPath, { recursive: true, force: true });' },
  // #1455: theme update eligibility comes from isThemeUpdate in theme-files.ts.
  {
    phase: 'S15.P10',
    what: "a hand theme version inequality (the theme engine's isThemeUpdate)",
    pattern: /\b(?:available\.version\s*!==\s*installed\.version|installed\.version\s*!==\s*available\.version)\b/,
    sample: 'if (available && available.version && available.version !== installed.version) {',
  },
  // S16.P1: store path equality and folder membership in SQL come from
  // store-path-sql.ts, through the core bundle.
  {
    phase: 'S16.P1',
    what: 'a store path compared with a bare = ? (store-path-sql.ts, through the core bundle)',
    pattern: /\b(?:relativePath|path)["'`]?\s*=\s*\?(?!\s*COLLATE)/,
    sample: 'WHERE l.mountPointId = ? AND l.relativePath = ?',
  },
  {
    phase: 'S16.P1',
    what: 'a LIKE ? on a store path without ESCAPE (store-path-sql.ts, through the core bundle)',
    pattern: /\b(?:relativePath|path)["'`]?\s+(?:NOT\s+)?LIKE\s+\?(?!\s*ESCAPE)/,
    sample: 'AND path NOT LIKE ?',
  },
  // S16.P7: text file types, finished job statuses, log levels and the
  // cloud-placeholder check come from the server's own modules, through the
  // core bundle.
  {
    phase: 'S16.P7',
    what: "a hand list of text file types (the core's EDITABLE_TEXT_FILE_TYPES / isTextDocumentFileType)",
    pattern: /['"]markdown['"]\s*,\s*['"]txt['"]\s*,\s*['"]json['"]/,
    sample: "const TEXT_FILE_TYPES = new Set(['markdown', 'txt', 'json', 'jsonl']);",
  },
  {
    phase: 'S16.P7',
    what: "a hand list of finished job statuses (the core's FINISHED_JOB_STATUSES)",
    pattern: /\[\s*['"]COMPLETED['"]\s*,\s*['"]DEAD['"]\s*\]/,
    sample: "const JOB_END_STATUSES = new Set(['COMPLETED', 'DEAD']);",
  },
  {
    phase: 'S16.P7',
    what: "a hand list of log levels (the core's LOG_LEVELS)",
    pattern: /\bLEVELS\s*=\s*\[/,
    sample: "const LEVELS = ['error', 'warn', 'info', 'debug', 'trace'];",
  },
  {
    phase: 'S16.P7',
    what: "a hand copy of the stat block size (the core's isNotFullyMaterialized)",
    pattern: /\bSTAT_BLOCK_BYTES\s*=/,
    sample: 'const STAT_BLOCK_BYTES = 512;',
  },
  {
    phase: 'S16.P6',
    what: "a read of the version stamp by hand (the core's readHighestAppVersion)",
    pattern: /\bhighest_app_version\b/,
    sample: "db.prepare(\"SELECT value FROM instance_settings WHERE key = 'highest_app_version'\").get();",
  },
]

const files = readSourceFiles({
  roots: ['packages/quilltap/bin', 'packages/quilltap/lib'],
  extensions: ['.js'],
  exclude: [/\.generated\.js$/],
}).map(({ rel, text }) => ({ rel, code: stripComments(text) }))

describe('the CLI keeps no hand twin of a server rule', () => {
  it('scans the CLI sources and leaves out the generated bundles', () => {
    const rels = files.map((f) => f.rel)
    expect(rels).toEqual(expect.arrayContaining([
      'packages/quilltap/bin/quilltap.js',
      'packages/quilltap/lib/db-helpers.js',
      'packages/quilltap/lib/docs-commands.js',
    ]))
    expect(rels.filter((r) => r.endsWith('.generated.js') || r.includes('/__tests__/'))).toEqual([])
  })

  it.each(TWINS.map((t) => [`phase ${t.phase}: ${t.what}`, t] as const))('%s', (_label, twin) => {
    expect(twin.pattern.test(twin.sample)).toBe(true)
    const offenders = files
      .flatMap(({ rel, code }) =>
        twin.wholeFile
          ? (twin.pattern.test(code) ? [rel] : [])
          : code.split('\n').flatMap((line, i) => (twin.pattern.test(line) ? [`${rel}:${i + 1}`] : [])),
      )
    expect(offenders).toEqual([])
  })
})
