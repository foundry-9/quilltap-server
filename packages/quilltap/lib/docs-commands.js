'use strict';

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const {
  printDefaultInstanceHint,
  loadDbKey,
  openMainDb,
  openMountIndexDb,
  findStore,
  cliCore,
} = require('./db-helpers');
const { httpError, LONG_TIMEOUT_MS } = require('./cli/server-client');
const { palette } = require('./cli/colour');
const { out, result, listBounds, pageOf, widest } = require('./cli/output');
const { CliError, CliUsageError, codeForHttpStatus } = require('./cli/errors');

// Escapes for each stream; each is empty when that stream may not carry colour.
const C = palette(process.stdout);
const E = palette(process.stderr);


const isTextFileType = (fileType) => cliCore().isTextDocumentFileType(fileType);
const BINARY_FILE_TYPES = new Set(['pdf', 'docx', 'blob']);

// Where a link's bytes live, as the server's link projection reports it: a link
// in a database-backed store reads from the database whatever its content row
// says. A content row is shared by every link to the same bytes, and one
// written before 4.16 can say `filesystem` under a database store's link
// (#398), so `f.source` alone is not to be trusted.
const LINK_SOURCE_SQL = `(CASE WHEN (SELECT mp.mountType FROM doc_mount_points mp WHERE mp.id = l.mountPointId) = 'database'
           THEN 'database' ELSE f.source END) AS source`;

// Single-character markers for the `ls` "text" column:
//   =   raw bytes are already textual (markdown/txt/json/jsonl)
//   T   separately-extracted plaintext is stored on the link row
//   ~   extraction queued or in progress
//   !   extraction attempted and failed
//   -   no extracted text and the file is not text-native
function textColumnMarker(fileType, extractionStatus) {
  if (isTextFileType(fileType)) return '=';
  switch (extractionStatus) {
    case 'converted': return 'T';
    case 'pending':   return '~';
    case 'failed':    return '!';
    case 'skipped':
    case 'none':
    default:          return '-';
  }
}

// Single-character markers for the `ls` "emb" column:
//   Y   every chunk on this file has an embedding
//   ~   chunks exist but none / only some have an embedding (queued or partial)
//   -   no chunks at all
function embedColumnMarker(chunkCount, embeddedChunkCount) {
  if (!chunkCount) return '-';
  if (embeddedChunkCount === chunkCount) return 'Y';
  return '~';
}

// ---------- options ----------

/**
 * The options a docs verb reads, from what the parser read (`input.flags`,
 * keyed by long flag name). Values arrive as typed; the coercions and
 * defaults are the verbs' own.
 */
function options(input) {
  const f = input.flags;
  const int = (v, dflt) => (v === undefined ? dflt : (parseInt(v, 10) || dflt));
  const opts = {
    rendered: Boolean(f.rendered),
    folder: f.folder !== undefined ? f.folder : '',
    force: Boolean(f.force),
    links: Boolean(f.links),
    // find / grep / reindex / embed / status
    mount: f.mount !== undefined ? f.mount : '',
    type: f.type !== undefined ? f.type : '',
    ext: f.ext !== undefined ? f.ext : '',
    max: int(f.max, 0),
    context: int(f.context, 0),
    top: f.top === undefined ? -1 : (Number.isNaN(parseInt(f.top, 10)) ? -1 : parseInt(f.top, 10)),
    ignoreCase: Boolean(f['ignore-case']),
    pathsOnly: Boolean(f['paths-only']),
    wait: Boolean(f.wait),
    // ls
    recursive: Boolean(f.recursive),
    sort: f.sort || 'name',
    reverse: Boolean(f.reverse),
    // tree
    depth: int(f.depth, 20),
    maxNodes: int(f['max-nodes'], 1000),
    long: Boolean(f.long),
    // semantic search
    semantic: Boolean(f.semantic),
    threshold: f.threshold === undefined ? -1 : parseFloat(f.threshold),
    // base64 read/write
    base64: Boolean(f.base64),
    // write: inline content (only when given, so other verbs' options are unchanged)
    ...(f.content !== undefined ? { content: f.content } : {}),
    // docker-mounts output shape: table (human), args (docker run flags), json
    format: f.format !== undefined ? f.format : '',
  };
  if (f.uri) opts.uri = true;
  if (f.dissociate) opts.dissociate = true;
  if (f['names-only']) opts.namesOnly = true;
  return opts;
}

async function openDb(flags) {
  const resolved = flags.ctx.instance();
  printDefaultInstanceHint(resolved);
  const { dataDir, passphrase } = resolved;
  const pepper = await loadDbKey(dataDir, passphrase);
  const db = openMountIndexDb(dataDir, pepper, { readonly: true });
  assertDocsSchema(db, dataDir);
  return { db, dataDir, pepper };
}

// Every docs subcommand assumes the post-link-table mount-index schema
// (doc_mount_file_links plus the columns it expects on neighbouring tables).
// Older instances opened by an out-of-date CLI — or, more often, by a fresh
// CLI pointed at an instance that hasn't been booted since the migration
// landed — fail deep inside a prepared statement with `no such table:
// doc_mount_file_links`. Catch the missing table up front and tell the
// operator exactly what to do.
function assertDocsSchema(db, dataDir) {
  const row = db.prepare(
    "SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='doc_mount_file_links'"
  ).get();
  if (row && row.ok === 1) return;

  db.close();

  let registered = [];
  try {
    const { listInstances } = require('./instances');
    registered = listInstances();
  } catch {
    // Registry unreadable or absent — keep going with an empty list.
  }

  const lines = [
    'this instance has not been migrated to the post-link-table mount-index schema.',
    `  Database: ${path.join(dataDir, 'quilltap-mount-index.db')}`,
    '  Missing table: doc_mount_file_links',
    '',
    'Start Quilltap against this data directory once (`quilltap`, or the desktop app)',
    'to run the pending migrations, or target a different instance:',
  ];
  if (registered.length > 0) {
    for (const inst of registered) {
      lines.push(`  --instance ${inst.name}    (${inst.path})`);
    }
  } else {
    lines.push('  (no instances registered — see `quilltap instances --help`)');
  }
  // The dispatcher prints `Error: ` before the first line, as this block
  // always began.
  throw new CliError('ERROR', lines.join('\n'), {
    details: { database: path.join(dataDir, 'quilltap-mount-index.db'), missingTable: 'doc_mount_file_links' },
  });
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The switch as a person sees it. The column, and the JSON, keep `enabled`. */
const isFrozen = (row) => cliCore().storeIsFrozen({ enabled: row.enabled !== 0 });

/** Why a store may not be read (`storeOutOfSight`), or null when it may. */
const outOfSight = (row) => cliCore().storeOutOfSight({ ...row, enabled: row.enabled !== 0 });

/** Where a file of a folder store is on disk; refused while the store may not be read. */
function pathOnDisk(mount, relativePath) {
  const why = outOfSight(mount);
  if (why) throw new CliError('CONFLICT', `"${mount.name}" cannot be read: ${cliCore().STORE_OUT_OF_SIGHT[why]}`);
  return path.join(mount.basePath, relativePath);
}

// The server's `qtap://` codec, from the core bundle (loaded on first use).
const isQtapUri = (value) => cliCore().isQtapUri(value);
const parseQtapUri = (uri) => cliCore().parseQtapUri(uri);

/**
 * Expand a single `qtap://…` argument into the CLI's `[mountSpec, relPath]`
 * pair. The CLI addresses document stores only, so non-`document_store` scopes
 * and the character-context-only `self` authority are rejected with guidance
 * (a usage error, BAD_VALUE: exit 2).
 */
function expandQtapArg(arg) {
  let p;
  try {
    p = parseQtapUri(arg);
  } catch (err) {
    throw new CliUsageError('BAD_VALUE', err && err.message ? err.message : String(err));
  }
  if (p.scope !== 'document_store') {
    throw new CliUsageError('BAD_VALUE', 
      'The CLI addresses document stores only; project/general scopes ' +
        '(qtap://project/…, qtap://general/…) are not CLI-addressable. Pass a store name or UUID.'
    );
  }
  if (p.mountPoint && p.mountPoint.toLowerCase() === 'self') {
    throw new CliUsageError('BAD_VALUE', 
      '"self" requires a character context and is not resolvable from the CLI; pass a store name or UUID.'
    );
  }
  return [p.mountPoint, p.path];
}

/**
 * The address shape of each verb that takes `<mount> <path>` positionals:
 * how many store addresses it takes, then what may follow them (`trailing`:
 * how many more words; `hostFile`: whether that word names a local file).
 */
const ADDRESS_SHAPES = {
  read: { addresses: 1, trailing: 0 },
  write: { addresses: 1, trailing: 1, hostFile: true },
  delete: { addresses: 1, trailing: 0 },
  mkdir: { addresses: 1, trailing: 0 },
  ls: { addresses: 1, trailing: 0 },
  tree: { addresses: 1, trailing: 0 },
  files: { addresses: 1, trailing: 0 },
  rmdir: { addresses: 1, trailing: 0 },
  show: { addresses: 1, trailing: 0 },
  scan: { addresses: 1, trailing: 0 },
  mvdir: { addresses: 1, trailing: 1 },
  move: { addresses: 2, trailing: 0 },
  copy: { addresses: 2, trailing: 0 },
  link: { addresses: 2, trailing: 0 },
};

/**
 * Walk a verb's positional args address by address. Each address is either a
 * `<mount> <path>` pair or one `qtap://…` argument in the mount's place, which
 * becomes the pair the handlers consume; a `qtap://` argument anywhere else
 * (in a path's place, or after the addresses) is BAD_VALUE. After the
 * addresses come at most `shape.trailing` words. So both forms work
 * (`write qtap://Notes/a.md draft.md` and `write Notes a.md draft.md`), and
 * move/copy/link take two addresses in either form.
 */
function expandAddresses(positional, shape) {
  const expanded = [];
  let i = 0;
  for (let a = 0; a < shape.addresses && i < positional.length; a++) {
    if (isQtapUri(positional[i])) {
      expanded.push(...expandQtapArg(positional[i]));
      i += 1;
      continue;
    }
    expanded.push(positional[i]);
    i += 1;
    if (i < positional.length) {
      if (isQtapUri(positional[i])) {
        throw new CliUsageError('BAD_VALUE', `A qtap:// address goes in place of the store, not after it (got ${positional[i]}).`);
      }
      expanded.push(positional[i]);
      i += 1;
    }
  }
  const rest = positional.slice(i);
  const stray = rest.find((arg) => isQtapUri(arg));
  if (stray) {
    throw new CliUsageError('BAD_VALUE', `A qtap:// address goes in place of the store, not after the path (got ${stray}).`);
  }
  if (rest.length > shape.trailing) {
    throw new CliUsageError('UNEXPECTED_ARGUMENT', `Unexpected argument${rest.length - shape.trailing === 1 ? '' : 's'}: ${rest.slice(shape.trailing).join(' ')}.`);
  }
  if (shape.hostFile && rest.length) {
    require('./cli/input').requireHostFileAccess('The local file to write');
  }
  return expanded.concat(rest);
}

/**
 * The store `spec` names (a name, a former name or a UUID). An ambiguous name
 * is AMBIGUOUS (exit 4) with the matches as candidates; no match is NOT_FOUND
 * (exit 3).
 */
function requireMount(db, spec) {
  if (!spec) {
    throw new CliUsageError('MISSING_ARGUMENT', 'mount name or id is required');
  }
  const found = findStore(db, spec);
  if (found && found.ambiguous) {
    const list = found.ambiguous.map((r) => `  ${r.id}  ${r.name}  (${r.mountType})`).join('\n');
    throw new CliError('AMBIGUOUS', `Ambiguous mount name "${spec}" matches multiple mounts:\n${list}`, {
      hint: 'Pass the UUID instead.',
      candidates: found.ambiguous.map((r) => ({ id: r.id, name: r.name, mountType: r.mountType })),
    });
  }
  if (!found) {
    throw new CliError('NOT_FOUND', UUID_RE.test(spec) ? `No mount point found with id ${spec}` : `No mount point found with name "${spec}"`);
  }
  if (found.via === 'former-name') {
    out().note(`Note: "${spec}" is a former name of "${found.store.name}".`);
  }
  return found.store;
}

/**
 * Folded names (`foldStoreName`) that more than one store carries —
 * names that are ambiguous, so a `qtap://` address uses the UUID instead.
 * Mirrors the server's `countByName` ambiguity check.
 */
function loadAmbiguousMountNames(db) {
  const { foldStoreName } = cliCore();
  const rows = db.prepare('SELECT name FROM doc_mount_points').all();
  const counts = new Map();
  for (const r of rows) {
    const key = foldStoreName(String(r.name || ''));
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const ambiguous = new Set();
  for (const [key, count] of counts) if (count > 1) ambiguous.add(key);
  return ambiguous;
}

/**
 * Canonical document-store `qtap://` URI for a CLI result row, by the
 * server's producer rule (`formatDocStoreUri`): the readable store name,
 * unless it is ambiguous or a reserved authority (`self`, `project`,
 * `general`), and then the UUID.
 */
function rowQtapUri(mountName, mountId, relativePath, ambiguousNames) {
  const { foldStoreName, formatDocStoreUri } = cliCore();
  const name = String(mountName || '');
  return formatDocStoreUri({
    mountPointName: name,
    mountPointId: mountId,
    path: relativePath || '',
    nameIsAmbiguous: !name || ambiguousNames.has(foldStoreName(name)),
  });
}

function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

// ----------------------------------------------------------------------------
// list
// ----------------------------------------------------------------------------

async function handleList(flags) {
  const { db } = await openDb(flags);
  try {
    const rows = db.prepare(`
      SELECT id, name, mountType, storeType, basePath, enabled,
             fileCount, chunkCount, totalSizeBytes, scanStatus
      FROM doc_mount_points
      ORDER BY name COLLATE NOCASE
    `).all();
    if (flags.namesOnly) {
      // Hidden flag for completion: print one name per line
      if (!out().json) for (const row of rows) out().line(row.name);
      return rows.map((row) => row.name);
    }
    if (out().json) return rows;
    if (rows.length === 0) {
      out().line('(no mount points)');
      return rows;
    }
    const display = rows.map(r => ({
      id: r.id,
      name: r.name,
      type: r.mountType,
      store: r.storeType,
      frozen: isFrozen(r) ? 'yes' : 'no',
      files: r.fileCount,
      chunks: r.chunkCount,
      size: formatBytes(r.totalSizeBytes || 0),
      status: r.scanStatus,
    }));
    out().table(display);
    return rows;
  } finally {
    db.close();
  }
}

// ----------------------------------------------------------------------------
// docker-mounts
// ----------------------------------------------------------------------------

/**
 * Report the bind mounts this instance's filesystem-backed stores need in
 * order to be reachable from inside a container.
 *
 * `--format args` prints only the flags, one per line, so a start script can
 * splice them into a `docker run` argv without parsing prose. Everything
 * advisory goes to stderr for exactly that reason: stdout stays machine-clean
 * even when there are warnings worth a human's attention.
 *
 * Under `--json` the envelope's `data` is the plan `{ binds, skipped,
 * warnings, unsupported }` (lib/docker-mounts.js).
 */
async function handleDockerMounts(flags) {
  const { planStoreMounts, toDockerArgs } = require('./docker-mounts');
  const { db } = await openDb(flags);

  let rows;
  try {
    rows = db.prepare(`
      SELECT id, name, mountType, storeType, basePath, enabled, conversionStatus, lastScannedAt
      FROM doc_mount_points
      WHERE mountType != 'database'
      ORDER BY name COLLATE NOCASE
    `).all();
  } finally {
    db.close();
  }

  const plan = planStoreMounts(rows);
  if (out().json) return plan;
  const format = flags.format || 'table';

  if (format === 'args') {
    for (const arg of toDockerArgs(plan)) {
      out().line(arg);
    }
    for (const warning of plan.warnings) {
      out().warn('DOCKER_MOUNT', warning, { text: `warning: ${warning}` });
    }
    return plan;
  }

  // The table form's warnings go to stderr with the rest (§5.4).
  if (plan.unsupported) {
    for (const warning of plan.warnings) {
      out().warn('DOCKER_MOUNT', warning, { text: `${E.yellow}${warning}${E.reset}` });
    }
    return plan;
  }

  if (plan.binds.length === 0 && plan.skipped.length === 0) {
    out().line('(no filesystem-backed document stores — nothing to bind)');
    return plan;
  }

  if (plan.binds.length > 0) {
    out().line(`${C.bold}Bind mounts required:${C.reset}`);
    out().table(
      plan.binds.map((b) => ({
        'host path': b.hostPath,
        stores: b.stores.join(', '),
      }))
    );
  }

  if (plan.skipped.length > 0) {
    out().line(`${C.bold}Skipped:${C.reset}`);
    out().table(
      plan.skipped.map((s) => ({
        'host path': s.hostPath,
        stores: s.stores.join(', '),
        reason: s.reason,
      }))
    );
  }

  for (const warning of plan.warnings) {
    out().warn('DOCKER_MOUNT', warning, { text: `${E.yellow}warning:${E.reset} ${warning}` });
  }

  out().line('');
  out().line(`${C.dim}Binds are applied when a container is created. Re-run the start script`);
  out().line(`with --recreate to rebuild the container with these stores included.${C.reset}`);
  return plan;
}

// ----------------------------------------------------------------------------
// show
// ----------------------------------------------------------------------------

async function handleShow(flags, id) {
  if (!id) {
    throw new CliUsageError('MISSING_ARGUMENT', 'Usage: quilltap stores show <mount-id>');
  }
  const { db } = await openDb(flags);
  try {
    const mount = requireMount(db, id);
    const fileCount = db.prepare(
      'SELECT COUNT(*) AS n FROM doc_mount_file_links WHERE mountPointId = ?'
    ).get(mount.id).n;
    const chunkCount = db.prepare(
      'SELECT COUNT(*) AS n FROM doc_mount_chunks WHERE mountPointId = ?'
    ).get(mount.id).n;
    const blobCount = db.prepare(`
      SELECT COUNT(*) AS n FROM doc_mount_file_links l
      JOIN doc_mount_blobs b ON b.fileId = l.fileId
      WHERE l.mountPointId = ?
    `).get(mount.id).n;
    const docCount = db.prepare(`
      SELECT COUNT(*) AS n FROM doc_mount_file_links l
      JOIN doc_mount_documents d ON d.fileId = l.fileId
      WHERE l.mountPointId = ?
    `).get(mount.id).n;

    const liveCounts = {
      filesActual: fileCount,
      chunksActual: chunkCount,
      blobsActual: blobCount,
      documentsActual: docCount,
    };

    const data = { ...mount, ...liveCounts };
    if (out().json) return data;

    out().line(`${C.bold}${mount.name}${C.reset}  ${C.dim}${mount.id}${C.reset}`);
    out().line(`  Type:           ${mount.mountType} / ${mount.storeType}`);
    out().line(`  Base path:      ${mount.basePath || C.dim + '(database-backed)' + C.reset}`);
    out().line(`  Frozen:         ${isFrozen(mount) ? C.yellow + 'yes' + C.reset + C.dim + (outOfSight(mount) ? ' (not read until it is unfrozen and scanned)' : ' (read, never written)') + C.reset : 'no'}`);
    out().line(`  Scan status:    ${mount.scanStatus}${mount.lastScanError ? '  ' + C.red + mount.lastScanError + C.reset : ''}`);
    out().line(`  Conversion:     ${mount.conversionStatus}${mount.conversionError ? '  ' + C.red + mount.conversionError + C.reset : ''}`);
    out().line(`  Last scanned:   ${mount.lastScannedAt || C.dim + 'never' + C.reset}`);
    out().line(`  Cached counts:  ${mount.fileCount} files, ${mount.chunkCount} chunks, ${formatBytes(mount.totalSizeBytes || 0)}`);
    out().line(`  Live counts:    ${fileCount} files, ${chunkCount} chunks, ${blobCount} blobs, ${docCount} db-docs`);
    if (fileCount !== mount.fileCount || chunkCount !== mount.chunkCount) {
      out().line(`  ${C.yellow}Note: cached counts disagree with live counts; consider 'stores scan'${C.reset}`);
    }
    out().line(`  Created:        ${mount.createdAt}`);
    out().line(`  Updated:        ${mount.updatedAt}`);
    return data;
  } finally {
    db.close();
  }
}

// ----------------------------------------------------------------------------
// files
// ----------------------------------------------------------------------------

async function handleFiles(flags, id) {
  if (!id) {
    throw new CliUsageError('MISSING_ARGUMENT', 'Usage: quilltap stores files <mount-id> [--folder <path>]');
  }
  const { db } = await openDb(flags);
  try {
    const mount = requireMount(db, id);
    let rows;
    if (flags.folder) {
      const { pathInside, pathInsideArg } = cliCore();
      const folder = flags.folder.replace(/\/+$/, '');
      rows = db.prepare(`
        SELECT l.relativePath, f.fileType, ${LINK_SOURCE_SQL}, f.fileSizeBytes,
               l.chunkCount, l.conversionStatus
        FROM doc_mount_file_links l
        JOIN doc_mount_files f ON f.id = l.fileId
        WHERE l.mountPointId = ? AND ${pathInside('l.relativePath')}
        ORDER BY l.relativePath
      `).all(mount.id, pathInsideArg(folder));
    } else {
      rows = db.prepare(`
        SELECT l.relativePath, f.fileType, ${LINK_SOURCE_SQL}, f.fileSizeBytes,
               l.chunkCount, l.conversionStatus
        FROM doc_mount_file_links l
        JOIN doc_mount_files f ON f.id = l.fileId
        WHERE l.mountPointId = ?
        ORDER BY l.relativePath
      `).all(mount.id);
    }
    const ambiguousNames = loadAmbiguousMountNames(db);
    const rowsWithUri = rows.map(r => ({
      ...r,
      uri: rowQtapUri(mount.name, mount.id, r.relativePath, ambiguousNames),
    }));
    if (out().json) return rowsWithUri;
    if (rows.length === 0) {
      out().line('(no files)');
      return rowsWithUri;
    }
    const display = rowsWithUri.map(r => ({
      ...(flags.uri ? { uri: r.uri } : { relativePath: r.relativePath }),
      type: r.fileType,
      source: r.source,
      size: formatBytes(r.fileSizeBytes || 0),
      chunks: r.chunkCount,
      status: r.conversionStatus,
    }));
    out().table(display);
    return rowsWithUri;
  } finally {
    db.close();
  }
}

// ----------------------------------------------------------------------------
// ls / dir
// ----------------------------------------------------------------------------

/**
 * A typed store path as the server reads it: its own rule, from the core
 * bundle (`./`, `//` and backslashes tidied, inner `..` resolved). A path the
 * server refuses, because it leaves the store or, without `allowRoot`, names
 * the store itself, is a usage error here, in the server's words.
 */
function cleanStorePath(p, { allowRoot = false } = {}) {
  try {
    return cliCore().normaliseRelativePath(p || '', { allowRoot });
  } catch (err) {
    if (err && err.code === 'INVALID_PATH') throw new CliUsageError('BAD_VALUE', err.message);
    throw err;
  }
}

function formatLsDate(iso) {
  if (!iso) return '-';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso.slice(0, 16);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// Cached per connection: one PRAGMA per opened database, not one per prepared
// statement, and a long-lived process (`quilltap mcp`) asks again for each
// connection it opens.
const linkGroupColumnByDb = new WeakMap();

function hasLinkGroupColumn(db) {
  if (linkGroupColumnByDb.has(db)) return linkGroupColumnByDb.get(db);
  let present;
  try {
    const cols = db.prepare(`PRAGMA table_info("doc_mount_file_links")`).all();
    present = cols.some((c) => c.name === 'linkGroupId');
  } catch {
    present = false;
  }
  if (db && typeof db === 'object') linkGroupColumnByDb.set(db, present);
  return present;
}

// The "links" column counts deliberate hard links — members of this file's
// linkGroupId — NOT rows sharing a fileId. Content rows are addressed by
// sha256, so a boilerplate or empty file collects dozens of unrelated links
// that share its bytes purely by coincidence; reporting those as links told
// the operator a file was linked into 36 stores when nothing had been linked
// at all. An instance that hasn't run the linkGroupId migration yet degrades
// to 1 rather than failing the whole listing.
function lsFileColumns(db) {
  const present = hasLinkGroupColumn(db);
  const linkCount = present
    ? `(CASE WHEN l.linkGroupId IS NULL THEN 1 ELSE
         (SELECT COUNT(*) FROM doc_mount_file_links g WHERE g.linkGroupId = l.linkGroupId) END)`
    : `1`;
  const linkGroupId = present ? `l.linkGroupId` : `NULL`;
  return `
  ${linkGroupId} AS linkGroupId,
  l.id AS linkId, l.fileId, l.relativePath, l.fileName, l.lastModified,
  l.extractionStatus, l.extractedTextSha256, l.chunkCount,
  f.fileType, f.fileSizeBytes, ${LINK_SOURCE_SQL}, f.sha256,
  ${linkCount} AS linkCount,
  (SELECT COUNT(*) FROM doc_mount_chunks
    WHERE linkId = l.id AND embedding IS NOT NULL) AS embeddedChunkCount
`;
}

/**
 * What a store's index holds at a path. A file and a folder may have names
 * that differ only in letter case; `prefer` says which one the caller means.
 * - `file`: `write`, `delete` and `copy`. The server looks for a file, in any
 *   letter case, and no folder stands in its way.
 * - `spelling`: `ls`, `tree`, and `rmdir` on disk. The one spelled exactly as
 *   typed; the file when both or neither are.
 * - `folder`: `rmdir` in a database-backed store. The server looks for a folder
 *   row, in any letter case, and never at files. Without one, as `spelling`.
 */
function resolveLsTarget(db, mountId, normalizedPath, prefer) {
  if (!normalizedPath) return { kind: 'root', path: '' };
  const { pathEquals, pathInside, pathInsideArg } = cliCore();

  const file = db.prepare(`
    SELECT ${lsFileColumns(db)}
    FROM doc_mount_file_links l
    JOIN doc_mount_files f ON f.id = l.fileId
    WHERE l.mountPointId = ? AND ${pathEquals('l.relativePath')}
  `).get(mountId, normalizedPath);
  if (file && prefer === 'file') return { kind: 'file', file };

  // Explicit folder row. Of two that differ only in letter case, the one
  // spelled as typed, which is the one the server takes.
  const row = db.prepare(
    `SELECT id, name, path, parentId, createdAt, updatedAt
     FROM doc_mount_folders WHERE mountPointId = ? AND ${pathEquals('path')}
     ORDER BY (path COLLATE BINARY = ?) DESC LIMIT 1`
  ).get(mountId, normalizedPath, normalizedPath);
  const folder = row && { kind: 'folder', folder: row, path: row.path };
  if (folder && prefer === 'folder') return folder;

  if (file && file.relativePath === normalizedPath) return { kind: 'file', file };
  if (folder && (!file || folder.path === normalizedPath)) return folder;

  // Implicit folder — files or subfolders live under this path even though
  // no doc_mount_folders row exists for it (or the folderId on links is
  // null due to upstream drift). `asTyped`: one of them spells the folder
  // exactly as typed.
  const typedPrefix = `${normalizedPath}/`;
  const fileInside = db.prepare(`
    SELECT instr(relativePath, ?) = 1 AS asTyped FROM doc_mount_file_links
    WHERE mountPointId = ? AND ${pathInside('relativePath')}
    ORDER BY asTyped DESC LIMIT 1
  `).get(typedPrefix, mountId, pathInsideArg(normalizedPath));
  const folderInside = db.prepare(`
    SELECT instr(path, ?) = 1 AS asTyped FROM doc_mount_folders
    WHERE mountPointId = ? AND ${pathInside('path')}
    ORDER BY asTyped DESC LIMIT 1
  `).get(typedPrefix, mountId, pathInsideArg(normalizedPath));

  // Here a file matches only without regard to letter case.
  if (file && !fileInside?.asTyped && !folderInside?.asTyped) return { kind: 'file', file };
  if (folder) return folder;
  if (fileInside || folderInside) return { kind: 'folder', folder: null, path: normalizedPath };

  return { kind: 'none' };
}

function fetchLsRows(db, mountId, parentPath) {
  const { pathDirectlyIn, pathDirectlyInArgs } = cliCore();
  // parentPath: '' = mount root, else "Knowledge" or "foo/bar" etc.
  // We filter by path-prefix rather than folderId / parentId so we stay
  // honest about what the filesystem (or docs read/files) actually sees,
  // even when folderId on a link row drifts to NULL behind our back.
  const folders = parentPath === ''
    ? db.prepare(`
        SELECT id, name, path, createdAt, updatedAt
        FROM doc_mount_folders
        WHERE mountPointId = ?
          AND path NOT LIKE '%/%'
        ORDER BY name COLLATE NOCASE
      `).all(mountId)
    : db.prepare(`
        SELECT id, name, path, createdAt, updatedAt
        FROM doc_mount_folders
        WHERE mountPointId = ?
          AND ${pathDirectlyIn('path')}
        ORDER BY name COLLATE NOCASE
      `).all(mountId, ...pathDirectlyInArgs(parentPath));

  const files = parentPath === ''
    ? db.prepare(`
        SELECT ${lsFileColumns(db)}
        FROM doc_mount_file_links l
        JOIN doc_mount_files f ON f.id = l.fileId
        WHERE l.mountPointId = ?
          AND l.relativePath NOT LIKE '%/%'
        ORDER BY l.fileName COLLATE NOCASE
      `).all(mountId)
    : db.prepare(`
        SELECT ${lsFileColumns(db)}
        FROM doc_mount_file_links l
        JOIN doc_mount_files f ON f.id = l.fileId
        WHERE l.mountPointId = ?
          AND ${pathDirectlyIn('l.relativePath')}
        ORDER BY l.fileName COLLATE NOCASE
      `).all(mountId, ...pathDirectlyInArgs(parentPath));

  return { folders, files };
}

// Members of each named hard-link group, keyed by linkGroupId. Grouping is by
// linkGroupId rather than fileId on purpose — see lsFileColumns: a shared
// fileId only means "identical bytes", which is not a link.
function fetchLinkGroupMembers(db, groupIds) {
  if (groupIds.length === 0) return new Map();
  const placeholders = groupIds.map(() => '?').join(',');
  const rows = db.prepare(`
    SELECT l.linkGroupId, l.relativePath, l.mountPointId, m.name AS mountName
    FROM doc_mount_file_links l
    JOIN doc_mount_points m ON m.id = l.mountPointId
    WHERE l.linkGroupId IN (${placeholders})
    ORDER BY m.name COLLATE NOCASE, l.relativePath COLLATE NOCASE
  `).all(...groupIds);
  const byGroup = new Map();
  for (const r of rows) {
    if (!byGroup.has(r.linkGroupId)) byGroup.set(r.linkGroupId, []);
    byGroup.get(r.linkGroupId).push({
      mountPointId: r.mountPointId,
      mountName: r.mountName,
      relativePath: r.relativePath,
    });
  }
  return byGroup;
}

function sortLsFiles(files, sortType, reverse) {
  const sorted = [...files];
  switch (sortType) {
    case 'name':
      sorted.sort((a, b) => a.fileName.localeCompare(b.fileName, undefined, { sensitivity: 'base' }));
      break;
    case 'time':
      sorted.sort((a, b) => {
        const aTime = new Date(a.lastModified || 0).getTime();
        const bTime = new Date(b.lastModified || 0).getTime();
        return bTime - aTime;  // newest first by default
      });
      break;
    case 'size':
      sorted.sort((a, b) => (b.fileSizeBytes || 0) - (a.fileSizeBytes || 0));  // largest first
      break;
    case 'links':
      sorted.sort((a, b) => (b.linkCount || 0) - (a.linkCount || 0));  // most linked first
      break;
    default:
      sorted.sort((a, b) => a.fileName.localeCompare(b.fileName, undefined, { sensitivity: 'base' }));
  }
  if (reverse) sorted.reverse();
  return sorted;
}

async function handleLs(flags, mountSpec, rawPath) {
  if (!mountSpec) {
    throw new CliUsageError('MISSING_ARGUMENT', 'Usage: quilltap stores ls <mount> [path] [--recursive|-R] [--sort name|time|size|links] [-r] [--links]');
  }
  const { db } = await openDb(flags);
  try {
    const mount = requireMount(db, mountSpec);
    const normalizedPath = cleanStorePath(rawPath, { allowRoot: true });

    let folders = [];
    let files = [];
    let singleFile = false;
    let allFilesByFolder = {};

    if (flags.recursive) {
      const { pathInside, pathInsideArg } = cliCore();
      // Recursive mode: fetch all files under the path prefix
      const allFiles = normalizedPath
        ? db.prepare(`
            SELECT ${lsFileColumns(db)}
            FROM doc_mount_file_links l
            JOIN doc_mount_files f ON f.id = l.fileId
            WHERE l.mountPointId = ? AND ${pathInside('l.relativePath')}
            ORDER BY l.relativePath
          `).all(mount.id, pathInsideArg(normalizedPath))
        : db.prepare(`
            SELECT ${lsFileColumns(db)}
            FROM doc_mount_file_links l
            JOIN doc_mount_files f ON f.id = l.fileId
            WHERE l.mountPointId = ?
            ORDER BY l.relativePath
          `).all(mount.id);

      // Group by folder
      for (const file of allFiles) {
        const lastSlash = file.relativePath.lastIndexOf('/');
        const folderPath = lastSlash === -1 ? '' : file.relativePath.substring(0, lastSlash);
        if (!allFilesByFolder[folderPath]) allFilesByFolder[folderPath] = [];
        allFilesByFolder[folderPath].push(file);
      }
      files = allFiles;
    } else {
      // Non-recursive: single folder listing
      const target = resolveLsTarget(db, mount.id, normalizedPath, 'spelling');

      if (target.kind === 'none') {
        throw new CliError('NOT_FOUND', `No file or folder at "${normalizedPath || '/'}" in mount ${mount.name}`);
      } else if (target.kind === 'root') {
        ({ folders, files } = fetchLsRows(db, mount.id, ''));
      } else if (target.kind === 'folder') {
        ({ folders, files } = fetchLsRows(db, mount.id, target.path));
      } else {
        files = [target.file];
        singleFile = true;
      }
    }

    // Apply sort
    files = sortLsFiles(files, flags.sort, flags.reverse);

    // The other paths of each hard-linked file: the entries' `links` and the
    // --links lines.
    const linkedGroupIds = files.filter((f) => f.linkCount > 1 && f.linkGroupId).map((f) => f.linkGroupId);
    const linksByGroup = fetchLinkGroupMembers(db, linkedGroupIds);

    // The entries: the --json data, and what text mode returns.
    const entries = [];
    {
      const ambiguousNames = loadAmbiguousMountNames(db);
      if (!flags.recursive) {
        for (const folder of folders) {
          entries.push({
            type: 'folder',
            name: folder.name,
            path: folder.path,
            uri: rowQtapUri(mount.name, mount.id, folder.path, ambiguousNames),
            createdAt: folder.createdAt,
            updatedAt: folder.updatedAt,
          });
        }
      }
      for (const file of files) {
        const others = file.linkGroupId ? linksByGroup.get(file.linkGroupId) : undefined;
        const links = others && others.length > 0
          ? others
          : [{
              mountPointId: mount.id,
              mountName: mount.name,
              relativePath: file.relativePath,
            }];
        entries.push({
          type: 'file',
          name: file.fileName,
          relativePath: file.relativePath,
          uri: rowQtapUri(mount.name, mount.id, file.relativePath, ambiguousNames),
          fileType: file.fileType,
          source: file.source,
          fileSizeBytes: file.fileSizeBytes,
          sha256: file.sha256,
          lastModified: file.lastModified,
          linkCount: file.linkCount,
          textRepresentation: {
            kind: isTextFileType(file.fileType) ? 'inline' : 'extracted',
            extractionStatus: file.extractionStatus,
            hasExtractedText: !!file.extractedTextSha256,
          },
          embedding: {
            chunkCount: file.chunkCount || 0,
            embeddedChunkCount: file.embeddedChunkCount || 0,
            fullyEmbedded: (file.chunkCount || 0) > 0
              && file.chunkCount === file.embeddedChunkCount,
          },
          links,
        });
      }
    }
    if (out().json) return entries;

    // Recursive text output: grouped by folder
    if (flags.recursive) {
      const folderPaths = Object.keys(allFilesByFolder).sort();
      let anyOutput = false;
      for (const folderPath of folderPaths) {
        const folderFiles = allFilesByFolder[folderPath].sort((a, b) =>
          a.fileName.localeCompare(b.fileName, undefined, { sensitivity: 'base' })
        );
        if (folderFiles.length > 0) {
          anyOutput = true;
          const displayPath = folderPath || '/';
          out().line(`${C.bold}${displayPath}${C.reset}`);
          for (const file of folderFiles) {
            const cells = [
              '-',
              String(file.linkCount).padStart(5),
              formatBytes(file.fileSizeBytes || 0).padStart(8),
              formatLsDate(file.lastModified),
              textColumnMarker(file.fileType, file.extractionStatus),
              embedColumnMarker(file.chunkCount, file.embeddedChunkCount),
              file.fileName,
            ];
            out().line('  ' + cells.join('  '));
          }
        }
      }
      if (!anyOutput) out().line('(no files)');
      return entries;
    }

    // Non-recursive text output
    if (!singleFile && folders.length === 0 && files.length === 0) {
      out().line('(empty)');
      return entries;
    }

    const headerRow = {
      type: 'T',
      links: 'links',
      size: 'size',
      modified: 'modified',
      text: 'text',
      emb: 'emb',
      name: 'name',
      isHeader: true,
    };
    const dataRows = [];
    for (const folder of folders) {
      dataRows.push({
        type: 'd',
        links: '-',
        size: '-',
        modified: formatLsDate(folder.updatedAt || folder.createdAt),
        text: '-',
        emb: '-',
        name: folder.name + '/',
      });
    }
    for (const file of files) {
      dataRows.push({
        type: '-',
        links: String(file.linkCount),
        size: formatBytes(file.fileSizeBytes || 0),
        modified: formatLsDate(file.lastModified),
        text: textColumnMarker(file.fileType, file.extractionStatus),
        emb: embedColumnMarker(file.chunkCount, file.embeddedChunkCount),
        name: singleFile ? file.relativePath : file.fileName,
        fileId: file.fileId,
        linkGroupId: file.linkGroupId,
        relativePath: file.relativePath,
      });
    }

    const widths = {
      type: 1,
      links: widest(headerRow.links.length, dataRows, (r) => r.links.length),
      size: widest(headerRow.size.length, dataRows, (r) => r.size.length),
      modified: widest(headerRow.modified.length, dataRows, (r) => r.modified.length),
      text: widest(headerRow.text.length, dataRows, (r) => r.text.length),
      emb: widest(headerRow.emb.length, dataRows, (r) => r.emb.length),
    };

    const renderLine = (r, dim) => {
      const cells = [
        r.type,
        r.links.padStart(widths.links),
        r.size.padStart(widths.size),
        r.modified.padEnd(widths.modified),
        r.text.padStart(widths.text),
        r.emb.padStart(widths.emb),
        r.name,
      ];
      const line = cells.join('  ');
      return dim ? `${C.dim}${line}${C.reset}` : line;
    };

    out().line(renderLine(headerRow, true));
    for (const r of dataRows) {
      out().line(renderLine(r, false));
      if (flags.links && r.type === '-') {
        const others = ((r.linkGroupId && linksByGroup.get(r.linkGroupId)) || []).filter(
          (l) => !(l.mountPointId === mount.id && l.relativePath === r.relativePath)
        );
        if (others.length > 0) {
          const indentWidth = widths.type + widths.links + widths.size
            + widths.modified + widths.text + widths.emb + 6 * 2;
          const indent = ' '.repeat(indentWidth);
          for (const link of others) {
            const sameMount = link.mountPointId === mount.id;
            const display = sameMount ? link.relativePath : `${link.mountName}:${link.relativePath}`;
            out().line(`${indent}${C.dim}→ ${display}${C.reset}`);
          }
        }
      }
    }
    return entries;
  } finally {
    db.close();
  }
}

// ----------------------------------------------------------------------------
// tree
// ----------------------------------------------------------------------------

function buildFolderTree(db, mountId, startPath, maxDepth) {
  const { pathDirectlyIn, pathDirectlyInArgs } = cliCore();
  // Build a folder/file tree starting from startPath
  const tree = { name: startPath || '', type: 'folder', children: [] };

  function addChildren(node, parentPath, currentDepth) {
    if (currentDepth >= maxDepth) return;

    // Get immediate child folders
    const folderQuery = parentPath === ''
      ? `SELECT id, name, path FROM doc_mount_folders
         WHERE mountPointId = ? AND path NOT LIKE '%/%'
         ORDER BY name COLLATE NOCASE`
      : `SELECT id, name, path FROM doc_mount_folders
         WHERE mountPointId = ? AND ${pathDirectlyIn('path')}
         ORDER BY name COLLATE NOCASE`;

    const folders = parentPath === ''
      ? db.prepare(folderQuery).all(mountId)
      : db.prepare(folderQuery).all(mountId, ...pathDirectlyInArgs(parentPath));

    // Get immediate child files
    const fileQuery = parentPath === ''
      ? `SELECT fileName, relativePath, fileSizeBytes, chunkCount, extractedText
         FROM doc_mount_file_links l
         JOIN doc_mount_files f ON f.id = l.fileId
         WHERE l.mountPointId = ? AND l.relativePath NOT LIKE '%/%'
         ORDER BY fileName COLLATE NOCASE`
      : `SELECT fileName, relativePath, fileSizeBytes, chunkCount, extractedText
         FROM doc_mount_file_links l
         JOIN doc_mount_files f ON f.id = l.fileId
         WHERE l.mountPointId = ? AND ${pathDirectlyIn('l.relativePath')}
         ORDER BY fileName COLLATE NOCASE`;

    const files = parentPath === ''
      ? db.prepare(fileQuery).all(mountId)
      : db.prepare(fileQuery).all(mountId, ...pathDirectlyInArgs(parentPath));

    // Add folders first (alphabetically)
    for (const folder of folders) {
      const childNode = { name: folder.name, type: 'folder', path: folder.path, children: [] };
      addChildren(childNode, folder.path, currentDepth + 1);
      node.children.push(childNode);
    }

    // Then add files (alphabetically)
    for (const file of files) {
      node.children.push({
        name: file.fileName,
        type: 'file',
        relativePath: file.relativePath,
        size: file.fileSizeBytes || 0,
        chunkCount: file.chunkCount || 0,
      });
    }
  }

  addChildren(tree, startPath, 0);
  return tree;
}

function renderTreeAscii(node, prefix, isLast, isRoot, maxNodes, nodeCount) {
  if (nodeCount.count >= maxNodes.max) {
    nodeCount.truncated = true;
    return;
  }

  if (!isRoot) {
    nodeCount.count++;
    if (nodeCount.count > maxNodes.max) {
      nodeCount.truncated = true;
      return;
    }
    const connector = isLast ? '└─' : '├─';
    const typeMarker = node.type === 'folder' ? 'd' : '-';
    const displayName = node.type === 'folder' ? node.name + '/' : node.name;
    out().line(`${prefix}${connector} ${typeMarker} ${displayName}`);
    prefix = prefix + (isLast ? '   ' : '│  ');
  }

  const children = node.children || [];
  for (let i = 0; i < children.length; i++) {
    if (nodeCount.count >= maxNodes.max) {
      nodeCount.truncated = true;
      break;
    }
    const child = children[i];
    const last = i === children.length - 1;
    renderTreeAscii(child, prefix, last, false, maxNodes, nodeCount);
  }
}

function treeToJson(node, ctx) {
  return {
    name: node.name,
    type: node.type,
    path: node.path || undefined,
    relativePath: node.relativePath || undefined,
    uri: ctx
      ? rowQtapUri(ctx.mountName, ctx.mountId, node.relativePath || node.path || '', ctx.ambiguousNames)
      : undefined,
    size: node.size !== undefined ? node.size : undefined,
    chunkCount: node.chunkCount !== undefined ? node.chunkCount : undefined,
    children: node.children && node.children.length > 0
      ? node.children.map((child) => treeToJson(child, ctx))
      : undefined,
  };
}

async function handleTree(flags, mountSpec, rawPath) {
  if (!mountSpec) {
    throw new CliUsageError('MISSING_ARGUMENT', 'Usage: quilltap stores tree <mount> [path] [--depth N] [--max-nodes N] [--long]');
  }
  const { db } = await openDb(flags);
  try {
    const mount = requireMount(db, mountSpec);
    const normalizedPath = cleanStorePath(rawPath, { allowRoot: true });

    // Validate the path exists
    const target = resolveLsTarget(db, mount.id, normalizedPath, 'spelling');
    if (target.kind === 'none') {
      throw new CliError('NOT_FOUND', `No file or folder at "${normalizedPath || '/'}" in mount ${mount.name}`);
    }
    if (target.kind === 'file') {
      throw new CliError('BAD_VALUE', `"${normalizedPath}" is a file, not a folder`);
    }

    const startPath = target.kind === 'folder' ? target.path : '';
    const maxDepth = Math.min(flags.depth || 20, 50);  // Cap at 50
    const maxNodes = Math.max(flags.maxNodes || 1000, 1);

    const tree = buildFolderTree(db, mount.id, startPath, maxDepth);

    const ambiguousNames = loadAmbiguousMountNames(db);
    const data = treeToJson(tree, { mountName: mount.name, mountId: mount.id, ambiguousNames });
    if (out().json) return data;

    // ASCII render
    const nodeCount = { count: 0, truncated: false };
    const displayRoot = startPath || '/';
    out().line(`${C.bold}${displayRoot}${C.reset}`);
    if (tree.children && tree.children.length > 0) {
      for (let i = 0; i < tree.children.length; i++) {
        if (nodeCount.count >= maxNodes) {
          nodeCount.truncated = true;
          break;
        }
        const child = tree.children[i];
        const last = i === tree.children.length - 1;
        renderTreeAscii(child, '', last, false, { max: maxNodes }, nodeCount);
      }
    }

    if (nodeCount.truncated) {
      out().line(`${C.dim}… (truncated at ${maxNodes} nodes; use --max-nodes <N> for more)${C.reset}`);
    }
    return data;
  } finally {
    db.close();
  }
}

// ----------------------------------------------------------------------------
// read
// ----------------------------------------------------------------------------

function isBinaryFileType(fileType) {
  return BINARY_FILE_TYPES.has(fileType);
}

function ttyGuard(fileType, flags, label) {
  // Under --json the bytes go in the envelope (as a blob), never to the terminal.
  if (out().json) return;
  if (!process.stdout.isTTY) return;
  if (!isBinaryFileType(fileType)) return;
  if (flags.force) return;
  throw new CliError('ERROR', `${label} is binary (${fileType}); redirect to a file (e.g. > out.${fileType}) or pass --force.`);
}

/**
 * The `data` of `docs read`: the store, the path and the content. `content`
 * is a string for text (`encoding: 'utf8'`) and for `--base64`
 * (`encoding: 'base64'`); for binary bytes it is a Buffer (`encoding:
 * 'binary'`), which the envelope prints as `{ blob: { bytes } }`, with the
 * bytes under `--blobs base64|hex`. A text file on disk that is not valid
 * UTF-8 is binary too; its `--rendered` text carries `notUtf8: true`.
 */
function readRecord(mount, relativePath, fields) {
  return { store: { id: mount.id, name: mount.name }, path: relativePath, ...fields };
}

async function handleRead(flags, id, relativePath) {
  if (!id || !relativePath) {
    throw new CliUsageError('MISSING_ARGUMENT', 'Usage: quilltap stores read [--rendered] [--base64] <mount-id> <relativePath>');
  }
  const cleanedPath = cleanStorePath(relativePath);

  // --base64: fetch raw bytes via the item route (server-required).
  if (flags.base64) {
    const { db } = await openDb(flags);
    let mount;
    try {
      mount = requireMount(db, id);
    } finally {
      db.close();
    }
    const client = await flags.server('always');
    const body = await client.request('GET', fileItemPath(mount.id, cleanedPath) + '?encoding=base64', {
      why: whyServer('read --base64'),
      prefix: 'Read failed',
    });
    // A zero-byte file legitimately returns content: "" (falsy), so check the
    // type, not truthiness — otherwise empty files fail to round-trip.
    if (!body || typeof body.content !== 'string') {
      throw new CliError('SERVER_ERROR', 'Read failed: server returned no content');
    }
    if (out().json) return readRecord(mount, cleanedPath, { encoding: 'base64', content: body.content });
    out().bytes(Buffer.from(body.content, 'base64'));
    return null;
  }

  const { db } = await openDb(flags);
  try {
    const mount = requireMount(db, id);

    if (flags.rendered) {
      return readRendered(db, mount, cleanedPath);
    }
    return readRaw(db, mount, cleanedPath, flags);
  } finally {
    db.close();
  }
}

function readRaw(db, mount, relativePath, flags) {
  const { pathEquals } = cliCore();
  const file = db.prepare(`
    SELECT l.fileId, l.relativePath, ${LINK_SOURCE_SQL}, f.fileType
    FROM doc_mount_file_links l
    JOIN doc_mount_files f ON f.id = l.fileId
    WHERE l.mountPointId = ? AND ${pathEquals('l.relativePath')}
  `).get(mount.id, relativePath);

  if (!file) {
    throw new CliError('NOT_FOUND', `No file at ${relativePath} in mount ${mount.name}`);
  }

  const storedPath = file.relativePath;
  ttyGuard(file.fileType, flags, storedPath);
  const isText = isTextFileType(file.fileType);
  const record = (content) => readRecord(mount, storedPath, {
    fileType: file.fileType,
    source: file.source,
    rendered: false,
    encoding: typeof content === 'string' ? 'utf8' : 'binary',
    content,
  });

  if (file.source === 'filesystem') {
    const fullPath = pathOnDisk(mount, storedPath);
    if (!fs.existsSync(fullPath)) {
      throw new CliError('NOT_FOUND', `File missing on disk: ${fullPath}`);
    }
    if (out().json) {
      const bytes = fs.readFileSync(fullPath);
      return record(isText && cliCore().isValidUtf8(bytes) ? bytes.toString('utf8') : bytes);
    }
    // Stream with backpressure so a huge file is never held in memory.
    return out().streamFrom(fs.createReadStream(fullPath)).then(() => null);
  }

  if (file.source === 'database') {
    if (isText) {
      const doc = db.prepare(
        `SELECT content FROM doc_mount_documents WHERE fileId = ?`
      ).get(file.fileId);
      if (!doc) {
        throw new CliError('ERROR', `File row exists but no document content for ${storedPath}`);
      }
      if (out().json) return record(doc.content);
      out().write(doc.content);
      return null;
    }
    // Binary stored in doc_mount_blobs
    const blob = db.prepare(
      `SELECT data FROM doc_mount_blobs WHERE fileId = ?`
    ).get(file.fileId);
    if (!blob) {
      throw new CliError('ERROR', `File row exists but no blob bytes for ${storedPath}`);
    }
    if (out().json) return record(blob.data);
    out().bytes(blob.data);
    return null;
  }

  throw new CliError('ERROR', `Unknown file source: ${file.source}`);
}

function readRendered(db, mount, relativePath) {
  const { pathEquals } = cliCore();
  // 1. Look up the link row (it carries extractedText now).
  const file = db.prepare(`
    SELECT l.id AS linkId, l.fileId, l.relativePath, l.extractedText,
           ${LINK_SOURCE_SQL}, f.fileType
    FROM doc_mount_file_links l
    JOIN doc_mount_files f ON f.id = l.fileId
    WHERE l.mountPointId = ? AND ${pathEquals('l.relativePath')}
  `).get(mount.id, relativePath);

  if (!file) {
    throw new CliError('NOT_FOUND', `No file at ${relativePath} in mount ${mount.name}`);
  }

  const storedPath = file.relativePath;
  const emit = (text, { notUtf8 = false } = {}) => {
    if (notUtf8) {
      out().warn('NOT_UTF8', `${storedPath} is not saved as UTF-8 text: each character that could not be read is shown as \uFFFD. Leave out --rendered for the file's own bytes.`);
    }
    if (out().json) {
      return readRecord(mount, storedPath, {
        fileType: file.fileType,
        source: file.source,
        rendered: true,
        encoding: 'utf8',
        ...(notUtf8 ? { notUtf8: true } : {}),
        content: text,
      });
    }
    out().write(text);
    return null;
  };

  // 2. Database-backed text doc — content IS the rendered form.
  if (file.source === 'database' && isTextFileType(file.fileType)) {
    const doc = db.prepare(
      `SELECT content FROM doc_mount_documents WHERE fileId = ?`
    ).get(file.fileId);
    if (doc) {
      return emit(doc.content);
    }
  }

  // 3. Plain-text filesystem files render to themselves.
  if (file.source === 'filesystem' && isTextFileType(file.fileType)) {
    const fullPath = pathOnDisk(mount, storedPath);
    if (fs.existsSync(fullPath)) {
      const bytes = fs.readFileSync(fullPath);
      return emit(bytes.toString('utf8'), { notUtf8: !cliCore().isValidUtf8(bytes) });
    }
  }

  // 4. No text of its own: what was extracted from its bytes.
  if (file.extractedText) {
    return emit(file.extractedText);
  }

  // 5. Fall back to concatenated chunks (now keyed by linkId).
  const chunks = db.prepare(`
    SELECT content FROM doc_mount_chunks
    WHERE linkId = ?
    ORDER BY chunkIndex
  `).all(file.linkId);
  if (chunks.length === 0) {
    throw new CliError('NOT_FOUND', `No rendered text available for ${storedPath}. Run 'quilltap stores scan ${mount.id}' to extract and embed.`);
  }
  return emit(chunks.map(c => c.content).join('\n\n'));
}

// ----------------------------------------------------------------------------
// export
// ----------------------------------------------------------------------------

async function handleExport(flags, id, outputDir) {
  if (!id || !outputDir) {
    throw new CliUsageError('MISSING_ARGUMENT', 'Usage: quilltap stores export <mount-id> <outputDir>');
  }

  const resolvedOut = outputDir.startsWith('~')
    ? path.join(require('os').homedir(), outputDir.slice(1))
    : path.resolve(outputDir);

  if (!fs.existsSync(resolvedOut)) {
    fs.mkdirSync(resolvedOut, { recursive: true });
  } else {
    const stat = fs.statSync(resolvedOut);
    if (!stat.isDirectory()) {
      throw new CliError('BAD_VALUE', `Output path exists and is not a directory: ${resolvedOut}`);
    }
  }

  const { db } = await openDb(flags);
  let writtenFiles = 0;
  let writtenBytes = 0;
  // Files left out, each also reported on stderr as it is skipped.
  const skipped = [];
  const skip = (relativePath, reason) => {
    skipped.push({ path: relativePath, reason });
    out().errorLine(`${E.yellow}skip${E.reset} ${relativePath} (${reason})`);
  };
  try {
    const mount = requireMount(db, id);

    const files = db.prepare(`
      SELECT l.fileId, l.relativePath, ${LINK_SOURCE_SQL}, f.fileType
      FROM doc_mount_file_links l
      JOIN doc_mount_files f ON f.id = l.fileId
      WHERE l.mountPointId = ?
      ORDER BY l.relativePath
    `).all(mount.id);

    for (const file of files) {
      const dest = path.join(resolvedOut, file.relativePath);
      fs.mkdirSync(path.dirname(dest), { recursive: true });

      if (file.source === 'filesystem') {
        const src = pathOnDisk(mount, file.relativePath);
        if (!fs.existsSync(src)) {
          skip(file.relativePath, `missing on disk: ${src}`);
          continue;
        }
        fs.copyFileSync(src, dest);
        writtenBytes += fs.statSync(dest).size;
      } else if (file.source === 'database') {
        if (isTextFileType(file.fileType)) {
          const doc = db.prepare(
            `SELECT content FROM doc_mount_documents WHERE fileId = ?`
          ).get(file.fileId);
          if (!doc) {
            skip(file.relativePath, 'no document content');
            continue;
          }
          fs.writeFileSync(dest, doc.content, 'utf8');
          writtenBytes += Buffer.byteLength(doc.content, 'utf8');
        } else {
          const blob = db.prepare(
            `SELECT data FROM doc_mount_blobs WHERE fileId = ?`
          ).get(file.fileId);
          if (!blob) {
            skip(file.relativePath, 'no blob bytes');
            continue;
          }
          fs.writeFileSync(dest, blob.data);
          writtenBytes += blob.data.length;
        }
      } else {
        skip(file.relativePath, `unknown source: ${file.source}`);
        continue;
      }
      writtenFiles += 1;
    }

    out().line(`${C.green}Exported${C.reset} ${writtenFiles} file(s), ${formatBytes(writtenBytes)} → ${resolvedOut}`);
    return {
      store: { id: mount.id, name: mount.name },
      outputDir: resolvedOut,
      files: writtenFiles,
      bytes: writtenBytes,
      skipped,
    };
  } finally {
    db.close();
  }
}

// ----------------------------------------------------------------------------
// scan
// ----------------------------------------------------------------------------

async function handleScan(flags, mountSpec) {
  if (!mountSpec) {
    throw new CliUsageError('MISSING_ARGUMENT', 'Usage: quilltap stores scan <mount>');
  }
  // A store name or a UUID, resolved here as every other verb does: the
  // server's scan action looks stores up by id only (#500).
  const { db } = await openDb(flags);
  let mount;
  try {
    mount = requireMount(db, mountSpec);
  } finally {
    db.close();
  }
  const client = await flags.server();
  const body = await client.request('POST', mountActionPath(mount.id, 'scan'), {
    why: whyServer('scan'),
    action: 'scan',
    prefix: 'Scan failed',
    timeoutMs: LONG_TIMEOUT_MS,
  });
  if (body === null) {
    throw new CliError('SERVER_ERROR', 'Scan failed: the server answered with no JSON body');
  }

  // The server's answer as it came (`{ data: { scanResult, … } }`).
  if (out().json) return body;

  const data = body.data || body;
  const r = data.scanResult || {};
  out().line(`${C.green}Scan complete${C.reset}`);
  out().line(`  Files scanned:    ${r.filesScanned ?? '?'}`);
  out().line(`  New:              ${r.filesNew ?? '?'}`);
  out().line(`  Modified:         ${r.filesModified ?? '?'}`);
  out().line(`  Deleted:          ${r.filesDeleted ?? '?'}`);
  out().line(`  Chunks created:   ${r.chunksCreated ?? '?'}`);
  out().line(`  Errors:           ${(r.errors && r.errors.length) || 0}`);
  out().line(`  Embed jobs:       ${data.embeddingJobsEnqueued ?? '?'}`);
  if (data.warning) out().line(`${C.yellow}${data.warning}${C.reset}`);
  return body;
}

// ----------------------------------------------------------------------------
// Helpers shared by write/delete/mkdir/move/copy
// ----------------------------------------------------------------------------

function sha256OfBuffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/** The path of a mount point's `?action=` route. */
function mountActionPath(mountId, action) {
  return `/api/v1/mount-points/${encodeURIComponent(mountId)}?action=${action}`;
}

function unwrap(body) {
  if (body && typeof body === 'object' && 'data' in body) return body.data;
  return body;
}

// ----------------------------------------------------------------------------
// The server — every docs path that needs it goes through the CLI's server
// client (lib/cli/server-client.js), which finds it, checks it holds this
// instance, and words a missing or unreachable server (exit 6)
// ----------------------------------------------------------------------------

// The verbs that change a store. Only the running server writes to stores: it
// holds the store-state rules, the atomic writes and the index updates.
const STORE_CHANGING_VERBS = new Set([
  'write', 'delete', 'mkdir', 'move', 'copy', 'link', 'rmdir', 'mvdir',
]);

/** Why `stores <verb>` needs the server, for the hint when it does not answer. */
function whyServer(verb) {
  return STORE_CHANGING_VERBS.has(verb)
    ? `"stores ${verb}" changes a document store, and only the running server writes to stores; nothing was changed.`
    : `"stores ${verb}" needs the running server.`;
}

/**
 * A server's refusal of a store change, from `client.send`'s answer: the
 * server's DEST_EXISTS is a conflict (exit 7); otherwise the code for the
 * HTTP status (400 → 2, 404 → 3, 409 → 7, 423 → 5, 5xx → 1).
 */
function refusal(prefix, r) {
  return httpError(r.status, r.body, { prefix });
}

/** The server's own code in a refusal (`DEST_EXISTS`, `NOT_EMPTY`, …), or null. */
function serverCode(r) {
  return r.body && typeof r.body.code === 'string' ? r.body.code : null;
}

// ----------------------------------------------------------------------------
// write
// ----------------------------------------------------------------------------

async function readWriteSource(filename, content) {
  if (content !== undefined) {
    if (filename) {
      throw new CliUsageError('FLAG_CONFLICT', 'Give the content as a file or as --content, not both.');
    }
    return Buffer.from(content, 'utf8');
  }
  if (filename) {
    require('./cli/input').requireHostFileAccess('The local file to write', 'Pass the content as --content.');
    const resolved = filename.startsWith('~')
      ? path.join(require('os').homedir(), filename.slice(1))
      : path.resolve(filename);
    if (!fs.existsSync(resolved)) {
      throw new CliError('NOT_FOUND', `Source file not found: ${resolved}`);
    }
    return fs.readFileSync(resolved);
  }
  require('./cli/input').requireStdin('The content to write', 'Name a local file to read it from (the file argument).');
  if (process.stdin.isTTY) {
    throw new CliError('INPUT_REQUIRED', 'No source file given and stdin is a TTY. Pipe content or pass a filename.');
  }
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  if (chunks.length === 0) {
    throw new CliError('INPUT_REQUIRED', 'Empty stdin payload');
  }
  return Buffer.concat(chunks);
}

/**
 * Judge a write the server reports: where it stored the bytes and whether
 * their sha256 is a real mismatch. A database-backed store transcodes bitmaps
 * to WebP, so it reports the sha256 of the stored bytes. That is the store
 * doing its job, not corruption: only a mismatch without a conversion is one.
 * The server says whether it converted the bytes (`converted`), because the
 * path does not always: a large lossless WebP is re-compressed under its own
 * name (#1097). An older server does not say, and there a different stored path
 * is the sign. The two paths are compared as the server reads them, so another
 * spelling of the same path (`./today.md`) is not a conversion. Shared by the
 * `--base64` and multipart writes, `copy` and `move`.
 */
function judgeStoredWrite(requestedPath, storedPath, storedSha, sourceSha, converted) {
  const stored = storedPath || requestedPath;
  const transcoded = typeof converted === 'boolean'
    ? converted
    : cleanStorePath(stored) !== cleanStorePath(requestedPath);
  return { storedPath: stored, transcoded, mismatch: storedSha !== sourceSha && !transcoded };
}

/** A write's time limit: a large file takes a while to send and to hash. */
const WRITE_TIMEOUT_MS = 5 * 60 * 1000;
/** A semantic search embeds the query through the provider first. */
const SEARCH_TIMEOUT_MS = 2 * 60 * 1000;

async function writeViaHttp(client, mountId, relativePath, data, force) {
  const form = new FormData();
  const blob = new Blob([data]);
  form.append('file', blob, path.posix.basename(relativePath));
  form.append('path', relativePath);
  form.append('force', force ? 'true' : 'false');
  return client.send('POST', mountActionPath(mountId, 'write-file'), {
    body: form,
    why: whyServer('write'),
    timeoutMs: WRITE_TIMEOUT_MS,
  });
}

// fileItemPath — the item route for PUT/GET .../files/{path}. Each path
// segment is independently URL-encoded to preserve the slash structure of the
// route.
function fileItemPath(mountId, relativePath) {
  const encodedSegments = relativePath
    .split('/')
    .map(seg => encodeURIComponent(seg))
    .join('/');
  return `/api/v1/mount-points/${encodeURIComponent(mountId)}/files/${encodedSegments}`;
}

async function writeViaHttpBase64(client, mountId, relativePath, data, force) {
  const content = data.toString('base64');
  return client.send('PUT', fileItemPath(mountId, relativePath), {
    body: { content, encoding: 'base64', force: !!force },
    why: whyServer('write'),
    timeoutMs: WRITE_TIMEOUT_MS,
  });
}

async function handleWrite(flags, positional) {
  const force = flags.force;
  const [mountSpec, typedPath, filename] = positional;
  if (!mountSpec || !typedPath) {
    throw new CliUsageError('MISSING_ARGUMENT', 'Usage: quilltap stores write [--force] <mount> <path> [filename]');
  }
  // Cleaned before it is sent as well: the --base64 route carries the path in
  // the URL, where `fetch` would resolve `./` and `..` by its own rule.
  const relativePath = cleanStorePath(typedPath);

  const data = await readWriteSource(filename, flags.content);
  const sourceSha = sha256OfBuffer(data);

  const { db, dataDir, pepper } = await openDb(flags);
  let mount;
  let planned = null;
  try {
    mount = requireMount(db, mountSpec);
    if (wantsGuard(flags)) planned = previewWrite(db, { dataDir, pepper }, mount, relativePath, flags);
  } finally {
    db.close();
  }

  if (planned) {
    const { target, requestedPath, refused, inTheWay } = planned;
    const preview = {
      action: 'write',
      target,
      ...(requestedPath ? { requestedPath } : {}),
      sourceBytes: data.length,
      sourceSha256: sourceSha,
      force: Boolean(force),
      refused,
    };
    const lines = renameLines(planned);
    if (refused) lines.push(`${describeTarget(inTheWay)} exists; without --force the write would be refused.`);
    else if (target.kind === 'file') lines.push(`Would overwrite ${describeTarget(target)} with ${formatBytes(data.length)}.`);
    else lines.push(`Would write ${target.store}:${target.path} (${formatBytes(data.length)}).`);
    if (!(await confirmPreview(flags, preview, lines))) return flags.ctx.dryRun(preview);
  }

  // --base64 uses the item-route PUT, which reports the stored path as
  // `relativePath`; the multipart route reports it as `destPath`.
  const client = await flags.server();
  const http = flags.base64
    ? await writeViaHttpBase64(client, mount.id, relativePath, data, force)
    : await writeViaHttp(client, mount.id, relativePath, data, force);
  if (!http.ok) throw refusal('Write failed', http);
  const r = unwrap(http.body);
  // Same judgement for both routes.
  const { storedPath, transcoded, mismatch } = judgeStoredWrite(
    relativePath, flags.base64 ? r.relativePath : r.destPath, r.sha256, sourceSha, r.converted
  );
  if (mismatch) {
    throw new CliError('ERROR', `Checksum mismatch: source ${sourceSha} != dest ${r.sha256}`, {
      details: { sourceSha256: sourceSha, destSha256: r.sha256 },
    });
  }
  const result = { ...r, sourceSha256: sourceSha, transcoded };
  if (out().json) return result;
  const note = transcoded ? ` ${C.dim}[stored as ${storedPath}; the store converted it]${C.reset}` : '';
  out().line(`${C.green}Wrote${C.reset} ${mount.name}:${storedPath} (${formatBytes(r.sizeBytes)}, sha=${r.sha256.slice(0, 12)}…)${note}`);
  return result;
}

// ----------------------------------------------------------------------------
// previews of the guarded verbs (spec §5.5)
// ----------------------------------------------------------------------------

/**
 * What the store's index holds at a path: `{ store, path, kind: 'file',
 * sizeBytes, sha256 }`, `{ …, kind: 'folder', files, folders }` (what lies
 * below it) or `{ …, kind: 'none' }`. Read offline from the mount index, for
 * the preview a destructive verb shows before the guard asks (`delete`,
 * `rmdir`, `write --force`, `copy --force`); the server stays the judge of
 * what happens when it runs. The path is cleaned by the server's rule, and one
 * the server would refuse is a usage error. `prefer` is what the verb looks for
 * there (`resolveLsTarget`).
 */
function previewPath(db, mount, relativePath, prefer) {
  const p = cleanStorePath(relativePath);
  const base = { store: mount.name, storeId: mount.id, path: p };
  const target = resolveLsTarget(db, mount.id, p, prefer);
  if (target.kind === 'file') {
    return {
      ...base,
      path: target.file.relativePath ?? p,
      kind: 'file',
      sizeBytes: target.file.fileSizeBytes,
      sha256: target.file.sha256,
    };
  }
  if (target.kind === 'folder') {
    const folderPath = target.path;
    const below = `${escapeLike(folderPath)}/%`;
    const files = db.prepare(
      "SELECT COUNT(*) AS n FROM doc_mount_file_links WHERE mountPointId = ? AND relativePath LIKE ? ESCAPE '\\'"
    ).get(mount.id, below).n;
    const folders = db.prepare(
      "SELECT COUNT(*) AS n FROM doc_mount_folders WHERE mountPointId = ? AND path LIKE ? ESCAPE '\\'"
    ).get(mount.id, below).n;
    return { ...base, path: folderPath, kind: 'folder', files, folders };
  }
  return { ...base, kind: 'none' };
}

/**
 * The paths a store may keep a file under when it is written to
 * `relativePath`, the likely one first: the server's own naming rule, from the
 * core bundle. A folder keeps the name given. A database-backed store keeps a
 * picture as WebP under a `.webp` name, or under its own name when the server
 * cannot convert it, which cannot be told from here. A theme draft (`Themes/`
 * in Quilltap General) keeps its originals.
 */
function possibleStoredPaths(instance, mount, relativePath) {
  if (mount.mountType !== 'database') return [relativePath];
  const { isUnderThemeDraftsFolder, mimeForExtension, possibleStoredBlobPaths } = cliCore();
  const paths = possibleStoredBlobPaths(relativePath, mimeForExtension(relativePath));
  if (paths[0] !== relativePath && isUnderThemeDraftsFolder(relativePath) && isGeneralStore(instance, mount.id)) {
    return [relativePath];
  }
  return paths;
}

/** Whether a store is Quilltap General, by the instance's own settings. */
function isGeneralStore({ dataDir, pepper }, mountId) {
  const mainDb = openMainDb(dataDir, pepper, { readonly: true });
  try {
    const row = mainDb.prepare(`SELECT "value" FROM "instance_settings" WHERE "key" = 'generalMountPointId'`).get();
    return Boolean(row) && row.value === mountId;
  } finally {
    mainDb.close();
  }
}

/**
 * Where a file sent to `relativePath` would land, offline: `target`
 * (previewPath's answer at the path the file would be stored under; its `path`
 * is a file's stored spelling, and otherwise the name the new file would get),
 * `requestedPath` when that is another name than the one asked for, and
 * `refused`, whether the server would turn it down for a file already there
 * (`inTheWay`), which `force` rules out.
 * - `throughWriter`: the bytes pass through the store's own writer, which may
 *   rename a picture (`possibleStoredPaths`); otherwise the name is kept.
 * - `checkTyped`: the server also refuses a file at the path asked for.
 */
function planDestination(db, instance, mount, relativePath, { force, throughWriter, checkTyped }) {
  const asked = cleanStorePath(relativePath);
  const paths = throughWriter ? possibleStoredPaths(instance, mount, asked) : [asked];
  const found = previewPath(db, mount, paths[0], 'file');
  // A folder's stored spelling is not the name of the file about to be made.
  const target = found.kind === 'file' ? found : { ...found, path: paths[0] };
  const renamed = paths[0] !== asked;
  let inTheWay = null;
  if (!force) {
    const looked = renamed && checkTyped ? [target, previewPath(db, mount, asked, 'file')] : [target];
    inTheWay = looked.find((t) => t.kind === 'file') || null;
  }
  return {
    target,
    requestedPath: renamed ? asked : null,
    refused: Boolean(inTheWay),
    inTheWay,
    nameIsCertain: paths.length === 1,
  };
}

/**
 * What a `write` would do (`planDestination`). With --base64 the server looks
 * for an existing file only at the stored path.
 */
function previewWrite(db, instance, mount, relativePath, flags) {
  return planDestination(db, instance, mount, relativePath, {
    force: flags.force,
    throughWriter: true,
    checkTyped: !flags.base64,
  });
}

/**
 * What a `copy` would do at its destination (`planDestination`). The bytes
 * pass through the destination's writer when they come out of a folder, or
 * replace a file at the path asked for. A new copy between two database-backed
 * stores is another link to the same content, which keeps the name given.
 */
function previewCopy(db, instance, sourceMount, destMount, destPath, flags) {
  const overwrites = Boolean(flags.force) && previewPath(db, destMount, destPath, 'file').kind === 'file';
  return planDestination(db, instance, destMount, destPath, {
    force: flags.force,
    throughWriter: sourceMount.mountType !== 'database' || overwrites,
    checkTyped: true,
  });
}

/** The preview line for a file that would be stored under another name, if it would. */
function renameLines({ target, requestedPath, nameIsCertain }) {
  if (!requestedPath) return [];
  return [`${requestedPath} would be stored as ${target.path}${nameIsCertain ? '' : ' (if the server can convert the picture; otherwise it keeps its name)'}.`];
}

/** `Notes:today.md (1.2 KB)`, for a preview line. */
function describeTarget(t) {
  const where = `${t.store}:${t.path || '/'}`;
  if (t.kind === 'file') return `${where} (${formatBytes(t.sizeBytes || 0)})`;
  if (t.kind === 'folder') return `${where} (a folder: ${t.files} file${t.files === 1 ? '' : 's'}, ${t.folders} folder${t.folders === 1 ? '' : 's'} below it)`;
  return `${where} (nothing there in the store's index)`;
}

/**
 * Print a preview's lines (text mode, and not when --write already applies
 * it), then ask the dispatcher's guard. Resolves true to go ahead; false for
 * --dry-run, when the verb returns `ctx.dryRun(preview)`.
 */
async function confirmPreview(flags, preview, lines) {
  const ctx = flags.ctx;
  if (!out().json && !ctx.flags.write) for (const line of lines) out().line(line);
  return ctx.confirmWrite(preview);
}

/** Whether a write or copy must ask the guard: --force overwrites (destructive), --dry-run previews. */
function wantsGuard(flags) {
  return Boolean(flags.force || flags.ctx.flags['dry-run']);
}

// ----------------------------------------------------------------------------
// delete
// ----------------------------------------------------------------------------

/** `Ottoline (portrait), Barnaby (chat avatar)`-style list, cut to a readable length. */
function shortList(items, max = 10) {
  const shown = items.slice(0, max).join(', ');
  return items.length > max ? `${shown} and ${items.length - max} more` : shown;
}

/**
 * The conflict (exit 7) for a delete the server refused because the file is
 * in use, naming the uses; null for any other refusal. The server's code for
 * this one is in `details`, beside the uses.
 */
function fileInUse(http, where) {
  const refused = http.body && http.body.details;
  if (http.status !== 400 || !refused || refused.code !== 'FILE_HAS_ASSOCIATIONS') return null;
  const { characters = [], messages = [], profile } = refused.associations || {};
  const lines = [`${where} is in use, so it was not deleted.`];
  if (characters.length) {
    lines.push(`  Characters: ${shortList(characters.map((c) => `${c.name} (${c.usage === 'default' ? 'portrait' : 'chat avatar'})`))}`);
  }
  if (profile) lines.push('  Your profile picture.');
  if (messages.length) {
    const byChat = new Map();
    for (const m of messages) {
      const chat = byChat.get(m.chatId) || { name: m.chatName || m.chatId, count: 0 };
      chat.count++;
      byChat.set(m.chatId, chat);
    }
    lines.push(`  Attached in chats: ${shortList([...byChat.values()].map((c) => `${c.name} (${c.count} message${c.count === 1 ? '' : 's'})`))}`);
  }
  return new CliError('CONFLICT', lines.join('\n'), {
    hint: 'To clear these uses and delete the file, run it again with --dissociate --write.',
    details: { status: http.status, code: refused.code, associations: { characters, messages, ...(profile && { profile }) } },
  });
}

async function handleDelete(flags, positional) {
  const [mountSpec, relativePath] = positional;
  if (!mountSpec || !relativePath) {
    throw new CliUsageError('MISSING_ARGUMENT', 'Usage: quilltap stores delete <mount> <path> [--dissociate]');
  }

  const { db } = await openDb(flags);
  let mount;
  let target;
  try {
    mount = requireMount(db, mountSpec);
    target = previewPath(db, mount, relativePath, 'file');
  } finally {
    db.close();
  }

  // Destructive (§5.5): say what would go, then ask the guard.
  const preview = { action: 'delete', target, dissociate: Boolean(flags.dissociate) };
  const line = target.kind === 'file'
    ? `Would delete ${describeTarget(target)}. Deleting is permanent. ${flags.dissociate
      ? 'If it is in use, those uses would be cleared first.'
      : 'If it is in use, the server will refuse and name the uses.'}`
    : target.kind === 'folder'
      ? `${describeTarget(target)}: delete removes a file, not a folder (rmdir removes an empty folder).`
      : `No file at ${target.store}:${target.path} in the store's index; the delete would do nothing unless the server finds one.`;
  if (!(await confirmPreview(flags, preview, [line]))) return flags.ctx.dryRun(preview);

  const client = await flags.server();
  const http = await client.send('POST', mountActionPath(mount.id, 'delete-file'), {
    body: { path: relativePath, ...(flags.dissociate ? { dissociate: true } : {}) },
    why: whyServer('delete'),
  });
  if (!http.ok && http.status === 404) {
    // The server answers 404 for a path that holds nothing; for the CLI that
    // is still the no-op it has always been.
    const r = { deleted: false, mountPointId: mount.id, path: relativePath };
    if (out().json) return r;
    out().line(`${C.dim}No-op${C.reset} ${mount.name}:${relativePath} (did not exist)`);
    return r;
  }
  if (!http.ok) throw fileInUse(http, `${mount.name}:${relativePath}`) || refusal('Delete failed', http);
  const r = unwrap(http.body);
  if (out().json) return r;
  if (r.deleted) {
    out().line(`${C.green}Deleted${C.reset} ${mount.name}:${r.path}`);
  } else {
    out().line(`${C.dim}No-op${C.reset} ${mount.name}:${r.path} (did not exist)`);
  }
  return r;
}

// ----------------------------------------------------------------------------
// mkdir
// ----------------------------------------------------------------------------

async function handleMkdir(flags, positional) {
  const [mountSpec, relativePath] = positional;
  if (!mountSpec || !relativePath) {
    throw new CliUsageError('MISSING_ARGUMENT', 'Usage: quilltap stores mkdir <mount> <path>');
  }

  const { db } = await openDb(flags);
  let mount;
  try {
    mount = requireMount(db, mountSpec);
  } finally {
    db.close();
  }

  const client = await flags.server();
  const made = unwrap(await client.request('POST', `/api/v1/mount-points/${encodeURIComponent(mount.id)}/folders`, {
    body: { path: relativePath },
    why: whyServer('mkdir'),
    prefix: 'mkdir failed',
  }));
  if (out().json) return made;
  out().line(`${C.green}Folder ready${C.reset} ${mount.name}:${(made && made.path) ?? relativePath}`);
  return made;
}

// ----------------------------------------------------------------------------
// move / copy
// ----------------------------------------------------------------------------

/** A file operation (`move-file`, `copy-file`, `link-file`) through the server. */
async function fileOpViaHttp(flags, verb, sourceMountId, body) {
  const client = await flags.server();
  return client.send('POST', mountActionPath(sourceMountId, `${verb}-file`), {
    body,
    why: whyServer(verb),
    timeoutMs: WRITE_TIMEOUT_MS,
  });
}

async function handleFileOp(flags, positional, action) {
  const [srcMountSpec, srcPath, dstMountSpec, dstPath] = positional;
  if (!srcMountSpec || !srcPath || !dstMountSpec || !dstPath) {
    const flagHint = action === 'copy' ? '[--force] ' : '';
    throw new CliUsageError('MISSING_ARGUMENT', `Usage: quilltap stores ${action} ${flagHint}<srcMount> <srcPath> <dstMount> <dstPath>`);
  }

  const { db, dataDir, pepper } = await openDb(flags);
  let sourceMount, destMount;
  let source = null;
  let planned = null;
  try {
    sourceMount = requireMount(db, srcMountSpec);
    destMount = requireMount(db, dstMountSpec);
    if (action === 'copy' && wantsGuard(flags)) {
      source = previewPath(db, sourceMount, srcPath, 'file');
      planned = previewCopy(db, { dataDir, pepper }, sourceMount, destMount, dstPath, flags);
    }
  } finally {
    db.close();
  }

  if (planned) {
    // --force overwrites the destination (destructive, §5.5).
    const { target, requestedPath, refused, inTheWay } = planned;
    const preview = {
      action: 'copy',
      source,
      target,
      ...(requestedPath ? { requestedPath } : {}),
      force: Boolean(flags.force),
      refused,
    };
    const lines = renameLines(planned);
    if (refused) lines.push(`${describeTarget(inTheWay)} exists; without --force the copy would be refused.`);
    else if (target.kind === 'file') lines.push(`Would overwrite ${describeTarget(target)} with a copy of ${describeTarget(source)}.`);
    else lines.push(`Would copy ${describeTarget(source)} to ${target.store}:${target.path}.`);
    if (!(await confirmPreview(flags, preview, lines))) return flags.ctx.dryRun(preview);
  }

  const http = await fileOpViaHttp(flags, action, sourceMount.id, {
    sourcePath: srcPath,
    destMountPointId: destMount.id,
    destPath: dstPath,
    ...(action === 'copy' ? { force: !!flags.force } : {}),
  });
  if (!http.ok) throw refusal(`${action} failed`, http);
  const r = unwrap(http.body);
  // A picture that passed through a database-backed store's writer may have been converted.
  const { storedPath, transcoded, mismatch } = judgeStoredWrite(
    dstPath, r.destPath, r.destSha256, r.sourceSha256, r.converted
  );
  if (mismatch) {
    throw new CliError('ERROR', `Checksum mismatch: source ${r.sourceSha256} != dest ${r.destSha256}`, {
      details: { sourceSha256: r.sourceSha256, destSha256: r.destSha256 },
    });
  }
  if (out().json) return r;
  const verb = action === 'move' ? 'Moved' : 'Copied';
  const note = transcoded ? ` [stored as ${storedPath}; the store converted it]` : '';
  out().line(`${C.green}${verb}${C.reset} ${sourceMount.name}:${r.sourcePath} → ${destMount.name}:${storedPath} ${C.dim}(${r.strategy}, ${formatBytes(r.sizeBytes)}, sha=${r.destSha256.slice(0, 12)}…)${note}${C.reset}`);
  return r;
}

// ----------------------------------------------------------------------------
// link — hard-link via server (server-required)
// ----------------------------------------------------------------------------

async function handleLink(flags, positional) {
  const [srcMountSpec, srcPath, dstMountSpec, dstPath] = positional;
  if (!srcMountSpec || !srcPath || !dstMountSpec || !dstPath) {
    throw new CliUsageError('MISSING_ARGUMENT', 'Usage: quilltap stores link <srcMount> <srcPath> <dstMount> <dstPath>');
  }

  const { db } = await openDb(flags);
  let sourceMount, destMount;
  try {
    sourceMount = requireMount(db, srcMountSpec);
    destMount = requireMount(db, dstMountSpec);
  } finally {
    db.close();
  }

  const http = await fileOpViaHttp(flags, 'link', sourceMount.id, {
    sourcePath: srcPath,
    destMountPointId: destMount.id,
    destPath: dstPath,
  });
  if (!http.ok) {
    const code = serverCode(http);
    const details = { status: http.status, code, response: http.body };
    if (code === 'DEST_EXISTS') {
      throw new CliError('DEST_EXISTS', `Link failed: destination already exists at ${dstPath}`, { details });
    }
    if (code === 'UNSUPPORTED') {
      throw new CliError(codeForHttpStatus(http.status), 'Link failed: hard links are not supported across storage types or devices for this mount pair', { details });
    }
    if (code === 'SOURCE_NOT_FOUND') {
      throw new CliError('NOT_FOUND', `Link failed: source not found at ${srcPath} in mount ${sourceMount.name}`, { details });
    }
    throw refusal('Link failed', http);
  }
  const r = unwrap(http.body);
  if (out().json) return r;
  const strategy = r.strategy ? ` (${r.strategy})` : '';
  const size = r.sizeBytes != null ? `, ${formatBytes(r.sizeBytes)}` : '';
  const sha = r.destSha256 ? `, sha=${r.destSha256.slice(0, 12)}…` : '';
  out().line(`${C.green}Linked${C.reset} ${sourceMount.name}:${srcPath} → ${destMount.name}:${dstPath}${C.dim}${strategy}${size}${sha}${C.reset}`);
  return r;
}

// ----------------------------------------------------------------------------
// rmdir — delete an empty folder (server-required)
// ----------------------------------------------------------------------------

async function handleRmdir(flags, positional) {
  const [mountSpec, folderPath] = positional;
  if (!mountSpec || !folderPath) {
    throw new CliUsageError('MISSING_ARGUMENT', 'Usage: quilltap stores rmdir <mount> <path>');
  }

  const { db } = await openDb(flags);
  let mount;
  let target;
  try {
    mount = requireMount(db, mountSpec);
    target = previewPath(db, mount, folderPath, mount.mountType === 'database' ? 'folder' : 'spelling');
  } finally {
    db.close();
  }

  // Destructive (§5.5): say what would go, then ask the guard.
  const preview = { action: 'rmdir', target };
  const line = target.kind === 'folder'
    ? (target.files + target.folders === 0
      ? `Would remove the empty folder ${target.store}:${target.path}.`
      : `${describeTarget(target)} is not empty; rmdir would be refused.`)
    : target.kind === 'file'
      ? `${describeTarget(target)} is a file; rmdir removes folders (delete removes a file).`
      : `No folder at ${target.store}:${target.path} in the store's index.`;
  if (!(await confirmPreview(flags, preview, [line]))) return flags.ctx.dryRun(preview);

  const client = await flags.server();
  const http = await client.send('POST', mountActionPath(mount.id, 'delete-folder'), {
    body: { path: folderPath },
    why: whyServer('rmdir'),
  });
  const body = http.body;
  if (!http.ok) {
    const status = http.status;
    const code = serverCode(http);
    if (code === 'NOT_EMPTY' || code === 'CONFLICT') {
      throw new CliError('CONFLICT', `rmdir failed: folder is not empty — ${folderPath}`, {
        hint: 'Remove all files inside it first, or use delete to remove individual files.',
        details: { status, code },
      });
    }
    if (code === 'NOT_FOUND' || status === 404) {
      throw new CliError('NOT_FOUND', `rmdir failed: folder not found — ${folderPath}`, { details: { status, code } });
    }
    throw refusal('rmdir failed', http);
  }
  const r = unwrap(body);
  if (out().json) return r;
  out().line(`${C.green}Removed${C.reset} ${mount.name}:${folderPath}`);
  return r;
}

// ----------------------------------------------------------------------------
// mvdir — rename/move a folder (server-required)
// ----------------------------------------------------------------------------

async function handleMvdir(flags, positional) {
  const [mountSpec, fromPath, toPath] = positional;
  if (!mountSpec || !fromPath || !toPath) {
    throw new CliUsageError('MISSING_ARGUMENT', 'Usage: quilltap stores mvdir <mount> <fromPath> <toPath>');
  }

  const { db } = await openDb(flags);
  let mount;
  try {
    mount = requireMount(db, mountSpec);
  } finally {
    db.close();
  }

  const client = await flags.server();
  const http = await client.send('POST', mountActionPath(mount.id, 'move-folder'), {
    body: { fromPath, toPath },
    why: whyServer('mvdir'),
    timeoutMs: WRITE_TIMEOUT_MS,
  });
  const body = http.body;
  if (!http.ok) {
    const status = http.status;
    const code = serverCode(http);
    if (code === 'DEST_EXISTS') {
      throw new CliError('DEST_EXISTS', `mvdir failed: destination already exists — ${toPath}`, { details: { status, code } });
    }
    if (code === 'SOURCE_NOT_FOUND' || status === 404) {
      throw new CliError('NOT_FOUND', `mvdir failed: source folder not found — ${fromPath}`, { details: { status, code } });
    }
    throw refusal('mvdir failed', http);
  }
  const r = unwrap(body);
  if (out().json) return r;
  out().line(`${C.green}Moved${C.reset} ${mount.name}:${fromPath} → ${mount.name}:${toPath}`);
  return r;
}

// ----------------------------------------------------------------------------
// dispatch
// ----------------------------------------------------------------------------

// ----------------------------------------------------------------------------
// find — substring search on relativePath
// ----------------------------------------------------------------------------

function escapeLike(s) {
  // SQLite LIKE uses % and _ as wildcards; we treat the pattern as a substring
  // literal so the user's % / _ don't have surprise semantics.
  return s.replace(/[%_\\]/g, ch => '\\' + ch);
}

function resolveSearchMounts(db, mountSpec) {
  if (!mountSpec || mountSpec === 'all') {
    return db.prepare(
      `SELECT * FROM doc_mount_points ORDER BY name COLLATE NOCASE`
    ).all();
  }
  return [requireMount(db, mountSpec)];
}

// ----------------------------------------------------------------------------
// which — where these bytes are already stored (#659)
// ----------------------------------------------------------------------------

const SHA256_RE = /^[0-9a-f]{64}$/i;

/**
 * `stores which <file|sha256>`: every live link, in any store, to content with
 * this SHA-256 (the hash given, or the hash of a local file), oldest first,
 * with whether Quilltap filed it (has meta) — the CLI's form of `GET
 * /api/v1/files?action=find-by-sha256`. Reads the mount index; never the
 * server. `data` is `{ sha256, source, matches }`.
 */
async function handleWhich(flags, positional) {
  const target = positional[0];
  if (!target) {
    throw new CliUsageError('MISSING_ARGUMENT', 'Usage: quilltap stores which <file|sha256>');
  }
  let sha256;
  let source;
  if (SHA256_RE.test(target) && !fs.existsSync(target)) {
    sha256 = target.toLowerCase();
    source = 'hash';
  } else {
    require('./cli/input').requireHostFileAccess('The local file to hash', 'Pass its SHA-256 instead.');
    const file = target.startsWith('~') ? path.join(require('os').homedir(), target.slice(1)) : target;
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
      throw new CliUsageError('BAD_VALUE', `Not a file or a SHA-256 (64 hex digits): ${target}`);
    }
    sha256 = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    source = 'file';
  }

  const { db } = await openDb(flags);
  try {
    const ambiguousNames = loadAmbiguousMountNames(db);
    const hasMeta = Boolean(db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'doc_mount_link_meta'`).get());
    const rows = db.prepare(`
      SELECT l.id AS linkId, l.mountPointId, mp.name AS mountName, l.relativePath, l.createdAt,
             f.fileSizeBytes, f.fileType
             ${hasMeta ? ', (SELECT m.category FROM doc_mount_link_meta m WHERE m.linkId = l.id) AS category, EXISTS (SELECT 1 FROM doc_mount_link_meta m WHERE m.linkId = l.id) AS filed' : ', NULL AS category, 0 AS filed'}
      FROM doc_mount_file_links l
      JOIN doc_mount_files f ON f.id = l.fileId
      LEFT JOIN doc_mount_points mp ON mp.id = l.mountPointId
      WHERE f.sha256 = ?
      ORDER BY l.createdAt, l.id
    `).all(sha256);
    const matches = rows.map((r) => ({
      linkId: r.linkId,
      mount: { id: r.mountPointId, name: r.mountName || r.mountPointId },
      relativePath: r.relativePath,
      uri: rowQtapUri(r.mountName || r.mountPointId, r.mountPointId, r.relativePath, ambiguousNames),
      size: r.fileSizeBytes,
      fileType: r.fileType,
      filed: Boolean(r.filed),
      category: r.category || null,
      createdAt: r.createdAt,
    }));
    const data = { sha256, source, matches };
    if (out().json) return result(data);
    out().line(`sha256 ${sha256}`);
    if (matches.length === 0) {
      out().line('(not stored here)');
      return result(data);
    }
    printColumnar(
      flags.uri ? ['uri', 'size', 'filed'] : ['mount', 'path', 'size', 'filed'],
      matches.map((m) => {
        const filed = m.filed ? (m.category || 'yes') : 'no';
        return flags.uri ? [m.uri, formatBytes(m.size), filed] : [m.mount.name, m.relativePath, formatBytes(m.size), filed];
      }),
    );
    return result(data);
  } finally {
    db.close();
  }
}

/**
 * `docs find`: a list (§5.4). Every match is collected, then one page of them
 * is returned, so `page.total` is exact. `data` is `{ pattern, type, results }`
 * with `results` the page's rows.
 */
async function handleFind(flags, positional) {
  // --mount may be given as a qtap://store/ URI; reduce it to the store spec.
  if (flags.mount && isQtapUri(flags.mount)) flags.mount = expandQtapArg(flags.mount)[0];
  const pattern = positional[0];
  if (!pattern) {
    throw new CliUsageError('MISSING_ARGUMENT', 'Usage: quilltap stores find [--mount <name|id|all>] [--type file|folder] [--ext <ext>] [--limit N] <pattern>');
  }
  const { limit, offset } = listBounds(flags.input.flags);
  const type = flags.type || 'file';
  if (type !== 'file' && type !== 'folder') {
    throw new CliUsageError('BAD_VALUE', `--type must be file or folder, got "${flags.type}"`);
  }

  const { db } = await openDb(flags);
  try {
    const mounts = resolveSearchMounts(db, flags.mount);
    const showMountColumn = !flags.mount || flags.mount === 'all';
    const ambiguousNames = loadAmbiguousMountNames(db);

    const liked = `%${escapeLike(pattern)}%`;

    const matches = [];
    if (type === 'file') {
      // LIKE is case-insensitive on NOCASE collation; use COLLATE NOCASE on
      // the comparison to make match independent of stored case.
      const stmt = db.prepare(`
        SELECT l.relativePath, l.lastModified, l.updatedAt,
               f.fileSizeBytes, f.fileType
        FROM doc_mount_file_links l
        JOIN doc_mount_files f ON f.id = l.fileId
        WHERE l.mountPointId = ?
          AND l.relativePath LIKE ? ESCAPE '\\' COLLATE NOCASE
        ORDER BY l.relativePath COLLATE NOCASE
      `);
      for (const mount of mounts) {
        const rows = stmt.all(mount.id, liked);
        for (const r of rows) {
          if (flags.ext) {
            const ext = flags.ext.startsWith('.') ? flags.ext.slice(1) : flags.ext;
            if (!r.relativePath.toLowerCase().endsWith('.' + ext.toLowerCase())) continue;
          }
          matches.push({
            mount: { id: mount.id, name: mount.name },
            kind: 'file',
            relativePath: r.relativePath,
            uri: rowQtapUri(mount.name, mount.id, r.relativePath, ambiguousNames),
            size: r.fileSizeBytes,
            fileType: r.fileType,
            lastModified: r.lastModified,
            updatedAt: r.updatedAt,
          });
        }
      }
    } else {
      // folder search (database-backed mounts only — doc_mount_folders is
      // populated by the database scan path; filesystem mounts derive
      // hierarchy from the OS at request time).
      const stmt = db.prepare(`
        SELECT path, name, updatedAt
        FROM doc_mount_folders
        WHERE mountPointId = ?
          AND path LIKE ? ESCAPE '\\' COLLATE NOCASE
        ORDER BY path COLLATE NOCASE
      `);
      for (const mount of mounts) {
        const rows = stmt.all(mount.id, liked);
        for (const r of rows) {
          matches.push({
            mount: { id: mount.id, name: mount.name },
            kind: 'folder',
            relativePath: r.path,
            uri: rowQtapUri(mount.name, mount.id, r.path, ambiguousNames),
            name: r.name,
            updatedAt: r.updatedAt,
          });
        }
      }
    }

    const { rows: results, page } = pageOf(matches, { limit, offset });
    const data = { pattern, type, results };
    if (out().json) return result(data, { page });
    if (matches.length === 0) {
      out().line('(no matches)');
      return result(data, { page });
    }
    if (results.length > 0) {
      // Plain text columns. `--uri` swaps the mount/path columns for the
      // single canonical qtap:// URI.
      const headers = flags.uri
        ? ['uri', 'size', 'modified']
        : showMountColumn
        ? ['mount', 'path', 'size', 'modified']
        : ['path', 'size', 'modified'];
      const rows = results.map(r => {
        const size = r.size != null ? formatBytes(r.size) : '-';
        const mod = r.lastModified || r.updatedAt || '';
        if (flags.uri) return [r.uri, size, mod];
        return showMountColumn
          ? [r.mount.name, r.relativePath, size, mod]
          : [r.relativePath, size, mod];
      });
      printColumnar(headers, rows);
    }
    // The dispatcher notes on stderr when there are more rows.
    return result(data, { page });
  } finally {
    db.close();
  }
}

function printColumnar(headers, rows) {
  const widths = headers.map((h, i) => widest(h.length, rows, (r) => String(r[i] || '').length));
  const fmt = (cols) => cols.map((c, i) => String(c || '').padEnd(widths[i])).join('  ');
  out().line(`${C.bold}${fmt(headers)}${C.reset}`);
  for (const r of rows) out().line(fmt(r));
}

// ----------------------------------------------------------------------------
// grep — substring search inside extracted text
// ----------------------------------------------------------------------------

/** Say which stores a search of everything left out because the server could not read them. */
function warnNotSearched({ unreadStores, vaultsUnread }) {
  if (unreadStores) {
    out().warn('STORES_NOT_SEARCHED', unreadStores === 1
      ? '1 document store could not be read and was not searched.'
      : `${unreadStores} document stores could not be read and were not searched.`);
  }
  if (vaultsUnread) {
    out().warn('STORES_NOT_SEARCHED',
      'The archived characters could not be told apart, so no character vault was searched.');
  }
}

async function handleSemanticGrep(flags, query) {
  let mountPointIds;
  if (flags.mount && flags.mount !== 'all') {
    const { db } = await openDb(flags);
    try {
      const mount = requireMount(db, flags.mount);
      mountPointIds = [mount.id];
    } finally {
      db.close();
    }
  }

  const top = flags.top > 0 ? flags.top : 20;
  const threshold = flags.threshold >= 0 ? flags.threshold : 0.5;
  const client = await flags.server('always');
  const res = await client.send('POST', '/api/v1/mount-points?action=semantic-search', {
    body: { query, mountPointIds, top, threshold },
    why: whyServer('grep --semantic'),
    timeoutMs: SEARCH_TIMEOUT_MS,
  });
  const payload = res.body;

  if (!res.ok) {
    // The server answers both embedding failures with 400, but neither is a
    // mistake in the command line: they stay unexpected errors (exit 1).
    if (payload && payload.code === 'EMBEDDING_DIMENSION_MISMATCH') {
      throw new CliError('ERROR',
        `${payload.error}\n  Query embedding: ${payload.queryDimensions}-d\n  Stored chunks:   ${payload.storedDimensions}-d`, {
          hint: 'Re-apply the embedding profile via "quilltap stores reindex" + "quilltap stores embed", ' +
            'or switch the active embedding profile back to one that matches the corpus.',
          details: payload,
        });
    }
    if (payload && payload.code === 'EMBEDDING_FAILED') {
      throw new CliError('ERROR', payload.error, {
        hint: 'Configure an embedding provider in /settings (Embeddings tab) and try again.',
        details: payload,
      });
    }
    throw httpError(res.status, payload, { action: 'semantic-search' });
  }

  warnNotSearched(payload || {});
  // The server's answer as it came.
  if (out().json) return payload;

  const results = (payload && payload.results) || [];
  if (results.length === 0) {
    out().line('(no matches)');
    return payload;
  }

  for (const r of results) {
    const score = r.score.toFixed(3);
    const heading = r.headingContext ? `  [${r.headingContext}]` : '';
    out().line(`${score}  ${r.mountPointName}:${r.relativePath}${heading}`);
    const snippet = (r.content || '').replace(/\s+/g, ' ').trim();
    const trimmed = snippet.length > 240 ? snippet.slice(0, 240) + '…' : snippet;
    out().line(`        ${trimmed}`);
  }
  out().line('');
  out().line(`${results.length} match${results.length === 1 ? '' : 'es'}` +
    (payload.embeddingModel ? `  (model: ${payload.embeddingModel}, ${payload.embeddingDimensions}-d)` : ''));
  return payload;
}

async function handleGrep(flags, positional) {
  // --mount may be given as a qtap://store/ URI; reduce it to the store spec.
  if (flags.mount && isQtapUri(flags.mount)) flags.mount = expandQtapArg(flags.mount)[0];
  const pattern = positional[0];
  if (!pattern) {
    throw new CliUsageError('MISSING_ARGUMENT',
      'Usage: quilltap stores grep [--mount <name|id|all>] [--ignore-case] [-l] [--max N] [--context N] <pattern>\n' +
      '       quilltap stores grep --semantic [--mount <name|id|all>] [--top N] [--threshold 0..1] <query>');
  }
  if (flags.semantic) {
    return handleSemanticGrep(flags, pattern);
  }
  const max = flags.max > 0 ? flags.max : 5;
  const contextLines = flags.context > 0 ? flags.context : 0;

  const { db } = await openDb(flags);
  try {
    const mounts = resolveSearchMounts(db, flags.mount);
    const showMountColumn = !flags.mount || flags.mount === 'all';
    const ambiguousNames = loadAmbiguousMountNames(db);

    const linksByMount = db.prepare(`
      SELECT l.id AS linkId, l.fileId, l.relativePath, l.extractedText,
             ${LINK_SOURCE_SQL}, f.fileType
      FROM doc_mount_file_links l
      JOIN doc_mount_files f ON f.id = l.fileId
      WHERE l.mountPointId = ?
      ORDER BY l.relativePath COLLATE NOCASE
    `);
    const docStmt = db.prepare(`SELECT content FROM doc_mount_documents WHERE fileId = ?`);
    const chunkStmt = db.prepare(`SELECT content FROM doc_mount_chunks WHERE linkId = ? ORDER BY chunkIndex`);

    const needle = flags.ignoreCase ? pattern.toLowerCase() : pattern;

    const results = [];
    for (const mount of mounts) {
      const links = linksByMount.all(mount.id);
      for (const link of links) {
        const text = resolveTextForLink(db, mount, link, docStmt, chunkStmt);
        if (text == null || text.length === 0) continue;
        const haystack = flags.ignoreCase ? text.toLowerCase() : text;
        if (haystack.indexOf(needle) === -1) continue;

        const matches = [];
        if (!flags.pathsOnly) {
          const lines = text.split(/\r?\n/);
          for (let lineNum = 0; lineNum < lines.length && matches.length < max; lineNum++) {
            const hay = flags.ignoreCase ? lines[lineNum].toLowerCase() : lines[lineNum];
            if (hay.indexOf(needle) === -1) continue;
            let snippet = lines[lineNum];
            if (contextLines > 0) {
              const start = Math.max(0, lineNum - contextLines);
              const end = Math.min(lines.length, lineNum + contextLines + 1);
              snippet = lines.slice(start, end).join('\n');
            }
            matches.push({ line: lineNum + 1, snippet });
          }
        }
        results.push({
          mount: { id: mount.id, name: mount.name },
          relativePath: link.relativePath,
          uri: rowQtapUri(mount.name, mount.id, link.relativePath, ambiguousNames),
          matches,
        });
      }
    }

    const data = { pattern, results };
    if (out().json) return data;
    if (results.length === 0) {
      out().line('(no matches)');
      return data;
    }

    for (const r of results) {
      // `--uri` uses the canonical qtap:// URI as the locator; otherwise the
      // familiar [mount:]path form.
      const locator = flags.uri ? r.uri : `${showMountColumn ? `${r.mount.name}:` : ''}${r.relativePath}`;
      if (flags.pathsOnly) {
        out().line(locator);
        continue;
      }
      for (const m of r.matches) {
        const oneLine = m.snippet.replace(/\n/g, ' ⏎ ');
        out().line(`${locator}:${m.line}: ${oneLine}`);
      }
    }
    return data;
  } finally {
    db.close();
  }
}

// Resolve text for a single link row using the same decision tree as
// readRendered — so grep sees everything the user can `docs read --rendered`.
function resolveTextForLink(db, mount, link, docStmt, chunkStmt) {
  if (link.source === 'database' && isTextFileType(link.fileType)) {
    const doc = docStmt.get(link.fileId);
    if (doc) return doc.content;
  }
  // A store that may not be read is passed over, its index too.
  if (outOfSight(mount)) return null;
  if (link.source === 'filesystem' && isTextFileType(link.fileType)) {
    const fullPath = pathOnDisk(mount, link.relativePath);
    try {
      if (fs.existsSync(fullPath)) {
        return fs.readFileSync(fullPath, 'utf8');
      }
    } catch { /* unreadable file — skip */ }
  }
  if (link.extractedText) return link.extractedText;
  const chunks = chunkStmt.all(link.linkId);
  if (chunks.length > 0) return chunks.map(c => c.content).join('\n\n');
  return null;
}

// ----------------------------------------------------------------------------
// reindex / embed — server-required, talks to /api/v1/mount-points/[id]
// ----------------------------------------------------------------------------

/** A mount point's `?action=` route through the server: its result (`data`), or the refusal thrown. */
async function callMountAction(flags, mountId, action, body) {
  const client = await flags.server();
  const parsed = await client.request('POST', mountActionPath(mountId, action), {
    body: body || {},
    why: whyServer(action),
    action,
    prefix: `${action.charAt(0).toUpperCase()}${action.slice(1)} failed`,
    timeoutMs: LONG_TIMEOUT_MS,
  });
  return parsed && parsed.data ? parsed.data : parsed;
}

/**
 * Poll one job until it ends. A failed poll is reported, not thrown: the
 * other jobs are still waited for. No time limit of its own (each poll has
 * the client's); `--wait` waits as long as the jobs take.
 *
 * A job ends COMPLETED or DEAD (out of attempts). FAILED means an attempt
 * failed and a retry is scheduled, so the wait goes on (#642). The route
 * answers `{ job }` (GET /api/v1/system/jobs/[id]).
 */
async function pollJob(client, jobId, opts = {}) {
  const intervalMs = opts.intervalMs || 1500;
  while (true) {
    let res;
    try {
      res = await client.send('GET', `/api/v1/system/jobs/${encodeURIComponent(jobId)}`);
    } catch (err) {
      return { ok: false, error: `Unreachable while polling: ${err.message}` };
    }
    if (!res.ok) return { ok: false, error: `HTTP ${res.status} polling job` };
    const body = res.body;
    const job = body && body.job;
    if (!job) return { ok: false, error: 'Malformed job response' };
    if (cliCore().FINISHED_JOB_STATUSES.includes(job.status)) {
      return { ok: true, terminal: true, job };
    }
    await new Promise(r => setTimeout(r, intervalMs));
  }
}

async function handleReindex(flags, positional) {
  const mountSpec = positional[0];
  const pathArg = positional[1];
  if (!mountSpec) {
    throw new CliUsageError('MISSING_ARGUMENT', 'Usage: quilltap stores reindex <mount> [path] [--force]');
  }

  const { db } = await openDb(flags);
  let mount;
  try {
    mount = requireMount(db, mountSpec);
  } finally {
    db.close();
  }

  const r = await callMountAction(flags, mount.id, 'reindex', {
    path: pathArg,
    force: !!flags.force,
  });
  if (out().json) return r;
  out().line(`${C.bold}Reindex${C.reset} ${mount.name}${pathArg ? `:${pathArg}` : ''}`);
  out().line(`  processed:  ${r.processed}`);
  out().line(`  succeeded:  ${r.succeeded}`);
  out().line(`  failed:     ${r.failed}`);
  out().line(`  skipped:    ${r.skipped}`);
  if (r.errors && r.errors.length > 0) {
    out().line(`  errors:`);
    for (const e of r.errors.slice(0, 10)) {
      out().line(`    ${e.relativePath}: ${e.error}`);
    }
    if (r.errors.length > 10) {
      out().line(`    … ${r.errors.length - 10} more`);
    }
  }
  return r;
}

async function handleEmbed(flags, positional) {
  const mountSpec = positional[0];
  const pathArg = positional[1];
  if (!mountSpec) {
    throw new CliUsageError('MISSING_ARGUMENT', 'Usage: quilltap stores embed <mount> [path] [--force] [--wait]');
  }

  const { db } = await openDb(flags);
  let mount;
  try {
    mount = requireMount(db, mountSpec);
  } finally {
    db.close();
  }

  const r = await callMountAction(flags, mount.id, 'embed', {
    path: pathArg,
    force: !!flags.force,
  });
  if (!flags.wait) {
    if (out().json) return r;
    out().line(`${C.bold}Embed${C.reset} ${mount.name}${pathArg ? `:${pathArg}` : ''}`);
    out().line(`  queued:   ${r.queued}`);
    out().line(`  skipped:  ${r.skipped}`);
    if (r.jobs && r.jobs.length > 0 && r.jobs.length <= 5) {
      out().line(`  jobs:`);
      for (const j of r.jobs) out().line(`    ${j.id}  (${j.status})`);
    } else if (r.jobs && r.jobs.length > 5) {
      out().line(`  jobs:    ${r.jobs.length} queued (use --json for ids)`);
    }
    return r;
  }

  // --wait: poll each job to terminal status.
  const jobs = r.jobs || [];
  if (jobs.length === 0) {
    out().line('No jobs queued.');
    return { ...r, waited: true, completed: 0, failed: 0 };
  }
  out().line(`Waiting on ${jobs.length} job${jobs.length === 1 ? '' : 's'}…`);
  let done = 0;
  let failed = 0;
  for (const j of jobs) {
    const poll = await pollJob(await flags.server(), j.id);
    if (!poll.ok) {
      out().errorLine(`Job ${j.id}: ${poll.error}`);
      failed++;
      continue;
    }
    // Anything else that ends a wait is DEAD: out of attempts.
    if (poll.job.status === 'COMPLETED') done++;
    else failed++;
  }
  const waited = { ...r, waited: true, completed: done, failed };
  out().line(`Embed done: ${done} completed, ${failed} failed.`);
  if (failed > 0) {
    throw new CliError('ERROR', `${failed} of ${jobs.length} embedding job${jobs.length === 1 ? '' : 's'} did not complete.`, {
      details: waited,
    });
  }
  return waited;
}

// ----------------------------------------------------------------------------
// status
// ----------------------------------------------------------------------------

async function handleStatus(flags) {
  const { db } = await openDb(flags);
  try {
    // Resolve target mounts: --mount narrows; default is all.
    let mounts;
    if (flags.mount) {
      mounts = [requireMount(db, flags.mount)];
    } else {
      mounts = db.prepare(
        `SELECT * FROM doc_mount_points ORDER BY name COLLATE NOCASE`
      ).all();
    }

    // Without --mount (and without --top) this is the summary: the counts,
    // one row per store; the per-file detail (the oldest pending and failed
    // extractions) needs --mount or --top, and its queries do not run.
    const detail = Boolean(flags.mount) || flags.top >= 0;
    const topN = !detail ? 0 : flags.top >= 0 ? flags.top : 5;

    // Per-mount aggregates.
    const textTypes = cliCore().EDITABLE_TEXT_FILE_TYPES;
    const textTypePlaceholders = textTypes.map(() => '?').join(', ');
    const extractionGroupByStatus = db.prepare(
      `SELECT extractionStatus, COUNT(*) AS n FROM doc_mount_file_links WHERE mountPointId = ? GROUP BY extractionStatus`
    );
    const textNativeCount = db.prepare(
      `SELECT COUNT(*) AS n
       FROM doc_mount_file_links l
       JOIN doc_mount_files f ON f.id = l.fileId
       WHERE l.mountPointId = ? AND f.fileType IN (${textTypePlaceholders})`
    );
    const nonTextLinkCount = db.prepare(
      `SELECT COUNT(*) AS n
       FROM doc_mount_file_links l
       JOIN doc_mount_files f ON f.id = l.fileId
       WHERE l.mountPointId = ? AND f.fileType NOT IN (${textTypePlaceholders})`
    );
    const chunkAgg = db.prepare(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN embedding IS NOT NULL THEN 1 ELSE 0 END) AS embedded
       FROM doc_mount_chunks WHERE mountPointId = ?`
    );
    const oldestExtraction = db.prepare(
      `SELECT l.relativePath, l.updatedAt, l.extractionStatus, l.extractionError
       FROM doc_mount_file_links l
       WHERE l.mountPointId = ? AND l.extractionStatus = ?
       ORDER BY l.updatedAt ASC
       LIMIT ?`
    );

    const report = [];
    for (const mount of mounts) {
      const statusRows = extractionGroupByStatus.all(mount.id);
      const byStatus = {};
      for (const r of statusRows) byStatus[r.extractionStatus] = r.n;
      const textNative = (textNativeCount.get(mount.id, ...textTypes) || { n: 0 }).n;
      const nonText = (nonTextLinkCount.get(mount.id, ...textTypes) || { n: 0 }).n;
      // converted/pending/failed counts apply to non-text-native files only.
      const extracted = byStatus['converted'] || 0;
      const extractionPending = byStatus['pending'] || 0;
      const extractionFailed = byStatus['failed'] || 0;
      const extractionSkipped = byStatus['skipped'] || 0;
      const extractionNone = byStatus['none'] || 0;

      const chunkRow = chunkAgg.get(mount.id) || { total: 0, embedded: 0 };
      const totalChunks = chunkRow.total || 0;
      const embeddedChunks = chunkRow.embedded || 0;
      const embeddingPending = Math.max(0, totalChunks - embeddedChunks);

      const oldestPending = topN > 0 ? oldestExtraction.all(mount.id, 'pending', topN) : [];
      const oldestFailed = topN > 0 ? oldestExtraction.all(mount.id, 'failed', topN) : [];

      report.push({
        mount: { id: mount.id, name: mount.name, mountType: mount.mountType, basePath: mount.basePath },
        files: {
          'text-native': textNative,
          extracted,
          'extraction-pending': extractionPending,
          'extraction-failed': extractionFailed,
          'extraction-skipped': extractionSkipped,
          'extraction-none': extractionNone,
          'non-text-total': nonText,
        },
        chunks: {
          total: totalChunks,
          embedded: embeddedChunks,
          'embedding-pending': embeddingPending,
        },
        oldestPendingExtractions: oldestPending,
        oldestFailedExtractions: oldestFailed,
      });
    }

    const data = { mounts: report };
    if (out().json) return data;

    if (!detail) {
      out().table(report.map((r) => ({
        store: r.mount.name,
        'text-native': r.files['text-native'],
        extracted: r.files.extracted,
        pending: r.files['extraction-pending'],
        failed: r.files['extraction-failed'],
        chunks: r.chunks.total,
        embedded: r.chunks.embedded,
        'emb-pending': r.chunks['embedding-pending'],
      })));
      out().note('(One row per store; --mount <store> or --top <n> for the oldest pending and failed files.)');
      return data;
    }

    // Human text output.
    for (let i = 0; i < report.length; i++) {
      if (i > 0) out().line('');
      const r = report[i];
      out().line(`${C.bold}Mount: ${r.mount.name}${C.reset}  ${C.dim}(${r.mount.id})${C.reset}`);
      out().line('  Files');
      out().line(`    text-native:         ${String(r.files['text-native']).padStart(7)}`);
      out().line(`    extracted:           ${String(r.files.extracted).padStart(7)}`);
      out().line(`    extraction-pending:  ${String(r.files['extraction-pending']).padStart(7)}`);
      out().line(`    extraction-failed:   ${String(r.files['extraction-failed']).padStart(7)}`);
      if (r.files['extraction-skipped']) {
        out().line(`    extraction-skipped:  ${String(r.files['extraction-skipped']).padStart(7)}`);
      }
      out().line('  Chunks');
      out().line(`    total:               ${String(r.chunks.total).padStart(7)}`);
      out().line(`    embedded:            ${String(r.chunks.embedded).padStart(7)}`);
      out().line(`    embedding-pending:   ${String(r.chunks['embedding-pending']).padStart(7)}`);
      if (r.oldestPendingExtractions.length > 0) {
        out().line('  Oldest pending extractions:');
        for (const row of r.oldestPendingExtractions) {
          out().line(`    ${row.relativePath}  ${C.dim}queued ${row.updatedAt}${C.reset}`);
        }
      }
      if (r.oldestFailedExtractions.length > 0) {
        out().line('  Oldest failed extractions:');
        for (const row of r.oldestFailedExtractions) {
          const reason = row.extractionError ? `  ("${truncateSnippet(row.extractionError, 60)}")` : '';
          out().line(`    ${row.relativePath}  ${C.dim}failed ${row.updatedAt}${C.reset}${reason}`);
        }
      }
    }
    return data;
  } finally {
    db.close();
  }
}

function truncateSnippet(s, n) {
  if (s == null) return '';
  const str = String(s).replace(/\s+/g, ' ');
  if (str.length <= n) return str;
  return str.slice(0, n) + '…';
}

/**
 * Run one docs verb, as the dispatcher calls it. Returns the verb's data (or
 * a list's CommandResult); a failure is a thrown CliError, whose code sets the
 * exit status (lib/cli/errors.js).
 */
async function runVerb(verb, input, ctx) {
  // The server, asked where a verb first needs it (lib/cli/server-client.js
  // through the dispatcher): previews and reads never wait on it. `need`
  // 'always' is for the forms of an optional verb that cannot run without it
  // (read --base64, grep --semantic).
  const opts = options(input);
  const label = verb === 'read' && opts.base64 ? 'read --base64' : verb === 'grep' && opts.semantic ? 'grep --semantic' : verb;
  const flags = { ...opts, ctx, input, server: (need) => ctx.server({ need: need || null, why: whyServer(label) }) };
  let positional = [...input.args];

  // Verbs that take positional `<mount> <relativePath>` accept a single
  // `qtap://…` URI in the mount's place; expand it before dispatch so every
  // handler keeps consuming the familiar mount/path positionals (see
  // ADDRESS_SHAPES). find/grep address a mount via `--mount`, handled inside
  // those handlers; export's second positional is a local output dir, so it
  // is not expanded.
  if (ADDRESS_SHAPES[verb]) {
    positional = expandAddresses(positional, ADDRESS_SHAPES[verb]);
  }
  switch (verb) {
    case 'list': return handleList(flags);
    case 'show': return handleShow(flags, positional[0]);
    case 'files': return handleFiles(flags, positional[0]);
    case 'ls': return handleLs(flags, positional[0], positional[1]);
    case 'tree': return handleTree(flags, positional[0], positional[1]);
    case 'read': return handleRead(flags, positional[0], positional[1]);
    case 'export': return handleExport(flags, positional[0], positional[1]);
    case 'scan': return handleScan(flags, positional[0]);
    case 'write': return handleWrite(flags, positional);
    case 'delete': return handleDelete(flags, positional);
    case 'mkdir': return handleMkdir(flags, positional);
    case 'move': return handleFileOp(flags, positional, 'move');
    case 'copy': return handleFileOp(flags, positional, 'copy');
    case 'link': return handleLink(flags, positional);
    case 'rmdir': return handleRmdir(flags, positional);
    case 'mvdir': return handleMvdir(flags, positional);
    case 'status': return handleStatus(flags);
    case 'docker-mounts': return handleDockerMounts(flags);
    case 'find': return handleFind(flags, positional);
    case 'which': return handleWhich(flags, positional);
    case 'grep': return handleGrep(flags, positional);
    case 'reindex': return handleReindex(flags, positional);
    case 'embed': return handleEmbed(flags, positional);
    default:
      throw new CliError('UNKNOWN_COMMAND', `Unknown docs subcommand: ${verb}`);
  }
}

const VERB_NAMES = [
  'list', 'show', 'files', 'ls', 'tree', 'read', 'export', 'scan', 'write', 'delete', 'mkdir',
  'move', 'copy', 'link', 'rmdir', 'mvdir', 'status', 'docker-mounts', 'find', 'which', 'grep', 'reindex', 'embed',
];

/** One handler per verb; `docker-mounts` is `dockerMounts`. */
const handlers = Object.fromEntries(VERB_NAMES.map((verb) => [
  verb.replace(/-(\w)/g, (_, c) => c.toUpperCase()),
  (input, ctx) => runVerb(verb, input, ctx),
]));

module.exports = { handlers, options, expandAddresses, ADDRESS_SHAPES };
