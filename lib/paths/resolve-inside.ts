/**
 * Path containment — the one place a caller-supplied relative path is turned
 * into an absolute path under a base directory.
 *
 * Rules, applied in order:
 *   1. `rel` must be a string with no NUL byte.
 *   2. `rel` must be relative (an absolute `rel` is refused, never re-rooted).
 *   3. `path.resolve(base, rel)` must equal `base` or sit under it, compared
 *      with a trailing separator so `/a/theme-other` is not inside `/a/theme`.
 *   4. With `realpath: true`, the same comparison is made again after symlinks
 *      are resolved on both sides. A leaf that does not exist yet is resolved
 *      through its deepest existing ancestor, and a dangling symlink is
 *      followed to its target the way the disk follows it (a `..` in its text
 *      goes up from where a linked folder really is), so a link inside `base`
 *      that points elsewhere is refused whether or not the final file exists.
 *   5. With `mustExist: true`, a path that does not exist throws an `ENOENT`
 *      error (not a containment error), after the containment checks pass.
 *
 * The returned path is the lexical one (`path.resolve(base, rel)`); the
 * `...Detailed` variants also return the symlink-resolved forms for callers
 * that operate on the real path.
 *
 * Those rules ask where a path *leads*, which is what a read or an in-place
 * write needs. An operation on the directory entry itself (unlink, rename, a
 * temp-and-rename replace) also has to know where the entry *is*:
 * {@link locateEntry}, the one answer to that.
 *
 * Synchronous variants exist for call sites that cannot become async.
 *
 * @module paths/resolve-inside
 */

import path from 'path';
import fs from 'fs';
import fsp from 'fs/promises';
import { logger as rootLogger } from '../logger';

/**
 * Debug logging only. Looked up per call and guarded, because this module is
 * imported by many others whose tests replace the logger with partial mocks.
 */
function logDebug(message: string, context: Record<string, unknown>): void {
  rootLogger?.debug?.(message, { module: 'paths:resolve-inside', ...context });
}

/** Upper bound on symlink hops followed while resolving one path. */
const MAX_SYMLINK_HOPS = 40;

export type PathOutsideBaseReason = 'invalid' | 'nul-byte' | 'absolute' | 'outside-base';

/** Thrown when a relative path cannot be placed inside its base directory. */
export class PathOutsideBaseError extends Error {
  readonly code = 'PATH_OUTSIDE_BASE' as const;

  constructor(
    readonly reason: PathOutsideBaseReason,
    readonly base: string,
    readonly rel: string
  ) {
    super(describe(reason, rel));
    this.name = 'PathOutsideBaseError';
  }
}

function describe(reason: PathOutsideBaseReason, rel: string): string {
  switch (reason) {
    case 'invalid':
      return 'Path must be a string';
    case 'nul-byte':
      return 'Path contains a NUL byte';
    case 'absolute':
      return `Path must be relative, not absolute: ${rel}`;
    case 'outside-base':
      return `Path resolves outside its base directory: ${rel}`;
  }
}

export function isPathOutsideBaseError(err: unknown): err is PathOutsideBaseError {
  return err instanceof PathOutsideBaseError;
}

export interface ResolveInsideOptions {
  /** Resolve symlinks on both sides before comparing (default false). */
  realpath?: boolean;
  /** Throw an `ENOENT` error when the resolved path does not exist (default false). */
  mustExist?: boolean;
  /** Whether `rel` may resolve to `base` itself (default true). */
  allowBase?: boolean;
}

/** The options of the asynchronous forms. */
export interface ResolveInsideAsyncOptions extends ResolveInsideOptions {
  /**
   * With `realpath`: throw the disk's error when a name along the path could
   * not be looked at (default false: it counts as missing). For a caller that
   * decides something on where the path leads.
   */
  strict?: boolean;
}

export interface ResolvedInside {
  /** `path.resolve(base, rel)` — the lexical absolute path. */
  absolutePath: string;
  /** The symlink-resolved path (equals `absolutePath` without `realpath`). */
  realPath: string;
  /** The symlink-resolved base (equals `path.resolve(base)` without `realpath`). */
  realBase: string;
}

/**
 * Separator-aware containment test on two paths, both made absolute with
 * `path.resolve`. No filesystem access; symlinks are not considered.
 */
export function isInside(base: string, candidate: string, allowBase = true): boolean {
  const b = path.resolve(base);
  const c = path.resolve(candidate);
  if (c === b) return allowBase;
  const rel = path.relative(b, c);
  return rel !== '' && !rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel);
}

function lexicalCheck(base: string, rel: unknown, allowBase: boolean): { absBase: string; absolutePath: string } {
  if (typeof rel !== 'string') {
    throw new PathOutsideBaseError('invalid', base, String(rel));
  }
  if (rel.includes('\0') || base.includes('\0')) {
    throw new PathOutsideBaseError('nul-byte', base, rel);
  }
  if (path.isAbsolute(rel)) {
    throw new PathOutsideBaseError('absolute', base, rel);
  }
  const absBase = path.resolve(base);
  const absolutePath = path.resolve(absBase, rel);
  if (!isInside(absBase, absolutePath, allowBase)) {
    throw new PathOutsideBaseError('outside-base', base, rel);
  }
  return { absBase, absolutePath };
}

function enoent(p: string): NodeJS.ErrnoException {
  const err: NodeJS.ErrnoException = new Error(`ENOENT: no such file or directory, '${p}'`);
  err.code = 'ENOENT';
  err.path = p;
  return err;
}

/** One path's walk through its links: shared by every link met while resolving it. */
interface HopBudget {
  /** Symlink hops left. */
  left: number;
  /** Throw when the disk does not answer, and do not take the name for one that is not there. */
  strict?: boolean;
}

/** Whether a look at a path failed because of what is (not) there, and not because the disk did not answer. */
function saysWhatIsThere(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR' || code === 'ELOOP';
}

function spendHop(budget: HopBudget, link: string): void {
  if (budget.left <= 0) {
    throw Object.assign(new Error(`ELOOP: too many symbolic links, '${link}'`), { code: 'ELOOP' });
  }
  budget.left -= 1;
}

/** Where a link's text starts from, and the names to go through from there. `..` is kept as a step. */
function stepsOf(realFolder: string, linkText: string): { start: string; steps: string[] } {
  const root = path.isAbsolute(linkText) ? path.parse(linkText).root : '';
  return {
    start: root ? path.resolve(realFolder, root) : realFolder,
    steps: linkText.slice(root.length).split(path.sep === '\\' ? /[\\/]/ : '/').filter(step => step !== '' && step !== '.'),
  };
}

/**
 * Where a link's text leads from `realFolder`, the real path of the folder it
 * is read in. Taken one name at a time, as the disk does: a `..` after a linked
 * folder goes up from where that folder really is, and `path.resolve` would
 * instead drop both names as text and answer with another place.
 */
export async function followLinkText(
  realFolder: string,
  linkText: string,
  budget: HopBudget = { left: MAX_SYMLINK_HOPS }
): Promise<string> {
  const { start, steps } = stepsOf(realFolder, linkText);
  let current = start;
  for (const step of steps) {
    current = step === '..' ? path.dirname(current) : await realpathDeepest(path.join(current, step), budget);
  }
  return current;
}

/** Synchronous {@link followLinkText}. */
function followLinkTextSync(realFolder: string, linkText: string, budget: HopBudget): string {
  const { start, steps } = stepsOf(realFolder, linkText);
  let current = start;
  for (const step of steps) {
    current = step === '..' ? path.dirname(current) : realpathDeepestSync(path.join(current, step), budget);
  }
  return current;
}

/**
 * Resolve every symlink in `p` that exists on disk. Missing components are
 * re-attached to the real path of their deepest existing ancestor; a dangling
 * symlink is followed to its (possibly missing) target, as the disk would
 * follow it ({@link followLinkText}).
 *
 * A name the disk could not be asked about (an I/O error, no permission) counts
 * as missing, so the answer can be the path as typed, unless the budget is
 * `strict`; then the disk's error is thrown.
 */
export async function realpathDeepest(p: string, budget: HopBudget = { left: MAX_SYMLINK_HOPS }): Promise<string> {
  const abs = path.resolve(p);
  try {
    return await fsp.realpath(abs);
  } catch (err) {
    if (budget.strict && !saysWhatIsThere(err)) throw err;
    // Fall through: the path (or a link along it) does not resolve.
  }
  const parent = path.dirname(abs);
  const st = await fsp.lstat(abs).catch((err: unknown) => {
    if (budget.strict && !saysWhatIsThere(err)) throw err;
    return null;
  });
  if (st?.isSymbolicLink()) {
    spendHop(budget, abs);
    const target = await fsp.readlink(abs);
    return followLinkText(await realpathDeepest(parent, budget), target, budget);
  }
  if (parent === abs) return abs;
  return path.join(await realpathDeepest(parent, budget), path.basename(abs));
}

/** Synchronous {@link realpathDeepest}. */
export function realpathDeepestSync(p: string, budget: HopBudget = { left: MAX_SYMLINK_HOPS }): string {
  const abs = path.resolve(p);
  try {
    // The native call, as `fsp.realpath` makes. Node's own `realpathSync`
    // resolves a link's text with `path.resolve`, which drops `linked/..` as
    // text and keeps the spelling it was given, so it can name a place inside
    // the base for a link the disk follows out of it.
    return fs.realpathSync.native(abs);
  } catch {
    // Fall through: the path (or a link along it) does not resolve.
  }
  const parent = path.dirname(abs);
  let st: fs.Stats | null = null;
  try {
    st = fs.lstatSync(abs);
  } catch {
    st = null;
  }
  if (st?.isSymbolicLink()) {
    spendHop(budget, abs);
    const target = fs.readlinkSync(abs);
    return followLinkTextSync(realpathDeepestSync(parent, budget), target, budget);
  }
  if (parent === abs) return abs;
  return path.join(realpathDeepestSync(parent, budget), path.basename(abs));
}

/** Where a directory entry really is, and whether that is inside a base ({@link locateEntry}). */
export interface LocatedEntry {
  /** The real path of the entry's folder, with the entry's own name. The entry is not followed. */
  entryPath: string;
  /** False when the entry is in a folder outside the base, or is the base itself. */
  inside: boolean;
}

/**
 * Where the directory entry at `absolutePath` really is: every link in its
 * folder is followed, and the entry itself is not, even when it is a symbolic
 * link. Both sides are compared by real path, so a base that is itself reached
 * through a link works.
 *
 * A path that leads into `base` can still name an entry outside it: a linked
 * folder that leaves the base, holding a link that comes back. Removing,
 * renaming or replacing that entry changes a folder outside the base, so an
 * operation of that kind asks this as well as {@link resolveInside}.
 */
export async function locateEntry(base: string, absolutePath: string): Promise<LocatedEntry> {
  const abs = path.resolve(absolutePath);
  const [realBase, realFolder] = await Promise.all([realpathDeepest(base), realpathDeepest(path.dirname(abs))]);
  const entryPath = path.join(realFolder, path.basename(abs));
  const inside = isInside(realBase, entryPath, false);
  if (!inside) logDebug('A directory entry is outside the base its path leads into', { base, absolutePath, entryPath });
  return { entryPath, inside };
}

function refuseReal(base: string, rel: string, realBase: string, realPath: string): never {
  logDebug('Refusing path whose real location leaves its base', { base, rel, realBase, realPath });
  throw new PathOutsideBaseError('outside-base', base, rel);
}

/** Resolve `rel` under `base`, returning lexical and real forms. */
export async function resolveInsideDetailed(
  base: string,
  rel: string,
  options: ResolveInsideAsyncOptions = {}
): Promise<ResolvedInside> {
  const allowBase = options.allowBase ?? true;
  let lexical: ReturnType<typeof lexicalCheck>;
  try {
    lexical = lexicalCheck(base, rel, allowBase);
  } catch (err) {
    logDebug('Refusing path outside base', { base, rel, reason: (err as PathOutsideBaseError).reason });
    throw err;
  }
  const { absBase, absolutePath } = lexical;

  let realBase = absBase;
  let realPath = absolutePath;
  if (options.realpath) {
    [realBase, realPath] = await Promise.all([absBase, absolutePath].map((p) =>
      realpathDeepest(p, { left: MAX_SYMLINK_HOPS, strict: options.strict })));
    if (!isInside(realBase, realPath, allowBase)) refuseReal(base, rel, realBase, realPath);
  }

  if (options.mustExist) {
    const exists = await fsp.stat(absolutePath).then(() => true, () => false);
    if (!exists) throw enoent(absolutePath);
  }

  return { absolutePath, realPath, realBase };
}

/** Synchronous {@link resolveInsideDetailed}. */
export function resolveInsideDetailedSync(
  base: string,
  rel: string,
  options: ResolveInsideOptions = {}
): ResolvedInside {
  const allowBase = options.allowBase ?? true;
  let lexical: ReturnType<typeof lexicalCheck>;
  try {
    lexical = lexicalCheck(base, rel, allowBase);
  } catch (err) {
    logDebug('Refusing path outside base', { base, rel, reason: (err as PathOutsideBaseError).reason });
    throw err;
  }
  const { absBase, absolutePath } = lexical;

  let realBase = absBase;
  let realPath = absolutePath;
  if (options.realpath) {
    realBase = realpathDeepestSync(absBase);
    realPath = realpathDeepestSync(absolutePath);
    if (!isInside(realBase, realPath, allowBase)) refuseReal(base, rel, realBase, realPath);
  }

  if (options.mustExist && !fs.existsSync(absolutePath)) {
    throw enoent(absolutePath);
  }

  return { absolutePath, realPath, realBase };
}

/**
 * Resolve `rel` under `base` and return the absolute (lexical) path, or throw
 * {@link PathOutsideBaseError}. See the module comment for the rules.
 */
export async function resolveInside(
  base: string,
  rel: string,
  options: ResolveInsideAsyncOptions = {}
): Promise<string> {
  return (await resolveInsideDetailed(base, rel, options)).absolutePath;
}

/** Synchronous {@link resolveInside}. */
export function resolveInsideSync(base: string, rel: string, options: ResolveInsideOptions = {}): string {
  return resolveInsideDetailedSync(base, rel, options).absolutePath;
}
