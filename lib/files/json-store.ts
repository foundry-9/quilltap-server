/**
 * A JSON state file with one reader and one writer.
 *
 * The door for a small file that Quilltap keeps its own state in: what it is
 * when it is not there, what it must look like, and what happens when it does
 * not. A read tells absent from unreadable, and a change is one step from
 * reading the file to replacing it.
 *
 * The rules:
 * - Absent is `initial()`. Any other failure to read is a {@link JsonStoreError}
 *   (`UNREADABLE`), never an empty value.
 * - A file that is there and does not fit the schema is what `whenInvalid`
 *   says. There is no default, so each file's owner decides: `throw`
 *   (`INVALID`, the file is left alone), `discard` (as if absent, for a file
 *   that can be made again at no cost), or `setAside` (the bad file is kept as
 *   `<name>.damaged-<time>` and what the function returns takes its place).
 * - `update` runs one at a time per file in this process. `change` is
 *   synchronous and may run more than once, so it must depend only on the
 *   value it is given. `next: null` writes nothing.
 * - The CLI is another process and does not share the lock. The file is read
 *   again just before the rename; if its text has changed, the update starts
 *   over on the new text, five times at most, then throws `CONTENDED`. What is
 *   left is the gap between one read and one rename.
 * - A value the schema would not read back is never written.
 *
 * Only `lib/` helpers and Node built-ins are imported, and the logger, which
 * the CLI's theme engine bundle replaces with its own.
 *
 * Server-only: touches the disk.
 *
 * @module files/json-store
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import type { z } from 'zod';
import { getErrorMessage } from '@/lib/error-utils';
import { writeFileAtomic } from '@/lib/files/atomic-write';
import { logger } from '@/lib/logger';
import { createKeyedLock } from '@/lib/utils/keyed-lock';

const LOG_MODULE = 'files:json-store';
const MAX_ATTEMPTS = 5;

export type JsonStoreErrorCode = 'UNREADABLE' | 'INVALID' | 'CONTENDED';

/** A state file could not be read or replaced. The message names the file, not its folder; `path` has the whole path. */
export class JsonStoreError extends Error {
  constructor(
    readonly code: JsonStoreErrorCode,
    readonly path: string,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'JsonStoreError';
  }
}

export interface JsonStoreOptions<T> {
  path: () => string;
  schema: z.ZodType<T>;
  /** The value of a file that is not there. */
  initial: () => T;
  /**
   * What to do with a file that is there and does not fit. No default.
   * `setAside` must not use the store it belongs to: it runs under its lock.
   */
  whenInvalid: 'throw' | 'discard' | { setAside: (raw: string) => Promise<T> };
  /** The file's own form of a value, where that is not the value itself. */
  serialize?: (value: T) => unknown;
}

export interface JsonStore<T> {
  read(): Promise<T>;
  update<R>(change: (current: T) => { next: T | null; result: R }): Promise<R>;
}

/** The file's text changed between the read and the rename. Never leaves this module. */
class ChangedMeanwhile extends Error {}

type Parsed<T> = { ok: true; value: T } | { ok: false; reason: string };

const lockFile = createKeyedLock('files.json-store');

/**
 * Define one state file. `name` is what a message calls it ("list of theme
 * registries"). Stores made separately for one path share its lock.
 */
export function defineJsonStore<T>(name: string, options: JsonStoreOptions<T>): JsonStore<T> {
  const { schema, initial, whenInvalid, serialize = (value: T): unknown => value } = options;

  const described = (file: string): string => `The ${name} (${path.basename(file)})`;

  /** The file's text, or null when there is no file. */
  async function readText(file: string): Promise<string | null> {
    try {
      return await fs.readFile(file, 'utf-8');
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') return null;
      logger.warn('A state file could not be read', { module: LOG_MODULE, name, file, error: getErrorMessage(err) });
      throw new JsonStoreError('UNREADABLE', file, `${described(file)} could not be read${code ? ` (${code})` : ''}.`, { cause: err });
    }
  }

  function parse(text: string): Parsed<T> {
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return { ok: false, reason: 'is not valid JSON' };
    }
    const result = schema.safeParse(json);
    if (result.success) return { ok: true, value: result.data };
    const issue = result.error.issues[0];
    const where = issue?.path.length ? `${issue.path.join('.')}: ` : '';
    return { ok: false, reason: `is not in a form this version of Quilltap can read (${where}${issue?.message ?? 'unknown problem'})` };
  }

  /** Replace the file, unless its text is no longer `expected`. */
  async function write(file: string, value: T, expected: string | null): Promise<void> {
    const text = JSON.stringify(serialize(value), null, 2);
    const readBack = parse(text);
    if (!readBack.ok) throw new Error(`Refused to write the ${name}: it ${readBack.reason}`);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await writeFileAtomic(file, text, {
      beforeRename: async () => {
        if ((await readText(file)) !== expected) throw new ChangedMeanwhile();
      },
    });
    logger.debug('Wrote a state file', { module: LOG_MODULE, name, file, bytes: text.length });
  }

  /** Keep a copy of the bad file, then put what `rebuild` returns in its place. */
  async function setAside(file: string, text: string, rebuild: (raw: string) => Promise<T>): Promise<T> {
    const rebuilt = await rebuild(text);
    const kept = `${file}.damaged-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    await fs.copyFile(file, kept);
    try {
      await write(file, rebuilt, text);
    } catch (err) {
      // The bad file is still in its place, so the copy is not needed.
      await fs.rm(kept, { force: true }).catch(() => undefined);
      throw err;
    }
    logger.warn('Set a damaged state file aside and made it again', { module: LOG_MODULE, name, file, kept });
    return rebuilt;
  }

  /**
   * The value of `text`, by the store's rule for a file that does not fit, or
   * null for one whose rule is to be set aside: that writes, so it needs the lock.
   */
  function valueOf(file: string, text: string | null): { value: T } | null {
    if (text === null) return { value: initial() };
    const parsed = parse(text);
    if (parsed.ok) return { value: parsed.value };
    logger.warn('A state file does not fit', { module: LOG_MODULE, name, file, reason: parsed.reason });
    if (whenInvalid === 'discard') return { value: initial() };
    if (whenInvalid === 'throw') {
      throw new JsonStoreError(
        'INVALID',
        file,
        `${described(file)} ${parsed.reason}. The file was left as it is; repair it, or move it somewhere else to start a new one.`,
      );
    }
    return null;
  }

  /** Run `step` under the file's lock, again from the start when another process changed the file. */
  async function locked<R>(step: (file: string) => Promise<R>): Promise<R> {
    const file = path.resolve(options.path());
    return lockFile(file, async () => {
      for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        try {
          return await step(file);
        } catch (err) {
          if (!(err instanceof ChangedMeanwhile)) throw err;
          logger.debug('A state file changed while it was being replaced', { module: LOG_MODULE, name, file, attempt });
        }
      }
      logger.warn('Gave up replacing a state file that kept changing', { module: LOG_MODULE, name, file, attempts: MAX_ATTEMPTS });
      throw new JsonStoreError('CONTENDED', file, `${described(file)} kept changing while it was being saved. Nothing was saved; try again.`);
    });
  }

  /** Read inside the lock. `text` is what the file holds afterwards. */
  async function current(file: string): Promise<{ value: T; text: string | null }> {
    const text = await readText(file);
    const known = valueOf(file, text);
    if (known) return { value: known.value, text };
    const { setAside: rebuild } = whenInvalid as { setAside: (raw: string) => Promise<T> };
    const value = await setAside(file, text as string, rebuild);
    return { value, text: await readText(file) };
  }

  return {
    async read() {
      const file = path.resolve(options.path());
      const known = valueOf(file, await readText(file));
      return known ? known.value : locked(async (f) => (await current(f)).value);
    },

    update(change) {
      return locked(async (file) => {
        const { value, text } = await current(file);
        const { next, result } = change(value);
        if (next !== null) await write(file, next, text);
        return result;
      });
    },
  };
}
