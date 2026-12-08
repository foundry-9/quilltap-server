'use strict';

/**
 * `quilltap stores sync <store> <path>` (old spelling `sync`) — keep a database-backed document store and a
 * directory on disk in step with each other.
 *
 * This file is a thin client. Every decision the sync makes — which side wins,
 * what counts as a deletion, when to refuse — is made by the engine in the
 * server (`lib/mount-index/sync/`), and every flag is validated by the route's
 * own schema, which is the single source of truth. The CLI resolves the store
 * name to a UUID (the one thing it opens the database for, read-only), posts
 * the request, and prints what came back.
 *
 * The engine lives in the server rather than here because the sync writes
 * through the store's own chokepoints — `linkDocumentContent`, the folder-row
 * helper, the hard-link fan-out, the post-write re-chunk — and those are
 * TypeScript in `lib/`, unreachable from this plain-JS package. A direct
 * SQLite writer would be a second copy of all of them, and a lock-gated one
 * could not re-chunk at all. `docs write` on a database store already requires
 * the server for exactly this reason; `deconvert` already takes a server-local
 * target path. This is that shape, not a new one.
 *
 * `<path>` is therefore resolved on the SERVER. Running under Docker, it must
 * sit inside a bind mount — `quilltap stores docker-mounts` plans those.
 *
 * @module sync-command
 */

const path = require('path');
const os = require('os');
const {
  printDefaultInstanceHint,
  loadDbKey,
  openMountIndexDb,
  UUID_RE,
  findStore,
  cliCore,
} = require('./db-helpers');
const { formatActionLines, formatSummary, errorCodeFor } = require('./sync-report');
const { resolveServerPort } = require('./lock-helpers');
const { out } = require('./cli/output');
const { CliError, CliUsageError, codeForHttpStatus } = require('./cli/errors');

const { palette, colourEnabled } = require('./cli/colour');

// Escapes for stderr, where the advisory text goes; empty when it may not carry colour.
const E = palette(process.stderr);

/** The options sync reads, from what the parser read (`input.flags`). */
function options(input) {
  const f = input.flags;
  return {
    dryRun: Boolean(f['dry-run']),
    direction: f.direction !== undefined ? f.direction : 'both',
    prefer: f.prefer !== undefined ? f.prefer : 'newer',
    noDelete: Boolean(f['no-delete']),
    noManifest: Boolean(f['no-manifest']),
  };
}

/** `~/x` → an absolute path. The server sees only what we send it. */
function expandPath(input) {
  let expanded = input;
  if (expanded === '~') expanded = os.homedir();
  else if (expanded.startsWith('~/')) expanded = path.join(os.homedir(), expanded.slice(2));
  return path.resolve(expanded);
}

/**
 * A store name or UUID, or a `qtap://store/` URI with an empty path. This is
 * the only thing the verb opens the database for, and it opens it read-only.
 */
function resolveStoreSpec(spec) {
  const { isQtapUri, parseQtapUri } = cliCore();
  if (!isQtapUri(spec)) return spec;
  const parsed = parseQtapUri(spec);
  if (parsed.scope !== 'document_store') {
    throw new CliUsageError(
      'BAD_VALUE',
      'sync addresses document stores only; qtap://project/… and qtap://general/… are not CLI-addressable.'
    );
  }
  if (parsed.path) {
    throw new CliUsageError('BAD_VALUE', `sync takes a whole store, not a path inside one: ${spec}`);
  }
  if (!parsed.mountPoint || parsed.mountPoint.toLowerCase() === 'self') {
    throw new CliUsageError('BAD_VALUE', '"self" requires a character context and is not resolvable from the CLI.');
  }
  return parsed.mountPoint;
}

/**
 * The store `spec` names: its name, then its id, then a former name, by the
 * server's `matchStoreRef` (`findStore`) — the same resolution the `docs`
 * verbs use.
 */
function requireMount(db, spec) {
  const found = findStore(db, spec);
  if (found && found.ambiguous) {
    const list = found.ambiguous.map((r) => `  ${r.id}  ${r.name}  (${r.mountType})`).join('\n');
    throw new CliError('AMBIGUOUS', `Ambiguous store name "${spec}" matches multiple stores:\n${list}`, {
      hint: 'Pass the UUID instead.',
      candidates: found.ambiguous.map((r) => ({ id: r.id, name: r.name, mountType: r.mountType })),
    });
  }
  if (!found) {
    throw new CliError(
      'NOT_FOUND',
      UUID_RE.test(spec) ? `No document store found with id ${spec}` : `No document store found with name "${spec}"`
    );
  }
  if (found.via === 'former-name') {
    out().note(`Note: "${spec}" is a former name of "${found.store.name}".`);
  }
  return found.store;
}

function isConnectionRefused(err) {
  if (!err) return false;
  const code = err.cause && err.cause.code ? err.cause.code : err.code;
  return code === 'ECONNREFUSED' || code === 'ENOTFOUND' ||
         code === 'EHOSTUNREACH' || code === 'ECONNRESET';
}

/**
 * `data`: the server's sync report, `{ summary, actions, warnings, elapsedMs,
 * dryRun, … }`, as `--json` printed it. A report with failed actions is
 * ERROR (exit 1), one with an unresolved conflict SYNC_CONFLICT (exit 7); the
 * report is then the error's `details`. `--dry-run` uses the same codes.
 */
async function sync(input, ctx) {
  const flags = options(input);
  const o = out();
  const [storeSpec, targetSpec] = input.args;
  if (!targetSpec) {
    throw new CliUsageError('MISSING_ARGUMENT', 'Usage: quilltap stores sync <store> <path> [options]', {
      hint: "Run 'quilltap stores sync --help' for the full list of options.",
    });
  }

  const storeName = resolveStoreSpec(storeSpec);

  const targetPath = expandPath(targetSpec);

  // Resolve the store from the local database — read-only, and the only thing
  // the CLI opens it for.
  const resolved = ctx.instance();
  printDefaultInstanceHint(resolved);
  const pepper = await loadDbKey(resolved.dataDir, resolved.passphrase);
  const db = openMountIndexDb(resolved.dataDir, pepper, { readonly: true });
  let mount;
  try {
    mount = requireMount(db, storeName);
  } finally {
    db.close();
  }

  if (mount.mountType !== 'database') {
    throw new CliUsageError(
      'BAD_VALUE',
      `"${mount.name}" is a ${mount.mountType} store — it already IS a directory` +
      (mount.basePath ? ` (${mount.basePath})` : '') + '.',
      { hint: 'sync mirrors database-backed stores only.' }
    );
  }

  // `--port`, else the port in the named instance's lock, else 3000 (#490).
  const target = resolveServerPort({ port: ctx.globals.port, resolved: ctx.namedInstance() });
  if (target.note) o.note(`${E.dim}${target.note}${E.reset}`);
  const url =
    `http://localhost:${target.port}/api/v1/mount-points/${encodeURIComponent(mount.id)}?action=sync`;

  // The route's schema is the single source of truth for these; the CLI does
  // not re-validate, so a bad --direction is refused by the server with the
  // server's own wording.
  const body = {
    targetPath,
    dryRun: flags.dryRun,
    direction: flags.direction,
    prefer: flags.prefer,
    propagateDeletes: !flags.noDelete,
    useManifest: !flags.noManifest,
  };

  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch (err) {
    if (isConnectionRefused(err)) {
      throw new CliError(
        'SERVER_UNREACHABLE',
        `Cannot sync database-backed store "${mount.name}" without the Quilltap server.`,
        { hint: 'Start the server (`quilltap`) or pass --port to match a non-default port.' }
      );
    }
    throw err;
  }

  const payload = await res.json().catch(() => null);
  if (!res.ok) {
    const message = payload && payload.error ? payload.error : `HTTP ${res.status}`;
    throw new CliError(codeForHttpStatus(res.status), message, { details: payload === null ? undefined : payload });
  }

  const report = payload && payload.data !== undefined ? payload.data : payload;
  const failure = errorCodeFor(report.summary);

  if (!o.json) {
    for (const line of formatActionLines(report.actions, colourEnabled(process.stdout))) {
      o.line(line);
    }

    // Advisory text goes to stderr so stdout stays greppable.
    for (const warning of report.warnings || []) {
      o.errorLine(`${E.yellow}warning:${E.reset} ${warning}`);
    }
    const summary = formatSummary(report.summary, report.elapsedMs, report.dryRun);
    o.errorLine(`${E.dim}${summary}${E.reset}`);
    if (report.summary.conflicts > 0) {
      o.errorLine(`${E.dim}Re-run with --prefer store or --prefer disk to resolve the conflicts.${E.reset}`);
    }
  }

  if (failure === 'ERROR') {
    const n = report.summary.failed;
    throw new CliError('ERROR', `${n} sync action${n === 1 ? '' : 's'} failed.`, { details: report });
  }
  if (failure === 'SYNC_CONFLICT') {
    const n = report.summary.conflicts;
    throw new CliError('SYNC_CONFLICT', `${n} conflict${n === 1 ? ' was' : 's were'} left unresolved.`, {
      // Text mode has just said this under the summary.
      hint: o.json ? 'Re-run with --prefer store or --prefer disk to resolve the conflicts.' : null,
      details: report,
    });
  }
  return report;
}

module.exports = { handlers: { sync }, options, expandPath, resolveStoreSpec };
