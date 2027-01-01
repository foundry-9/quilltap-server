/**
 * The files of its own that Quilltap puts beside a document while it saves it,
 * known by their names alone. A crash leaves them.
 *
 *  - The temporary file with the new text (`lib/files/atomic-write.ts`). A document
 *    that was there ({@link documentOfLeftover}) still has its old text. One left by
 *    the first save of a new document has no document beside it, and holds all that
 *    was written of it. A scan names those that no running save owns
 *    ({@link isLeftBehind}), and says which kind each is.
 *  - The **safety copy** with the old text (`disk-write.ts`), of a file that can
 *    only be written in place. After a crash it can be the only whole copy.
 *
 * Quilltap deletes neither by itself. A scan names them in the log, the store's page
 * lists them, and a person decides there (`store-leftovers.ts`).
 *
 * Neither is a document. No scan indexes them (their type is none the indexer
 * reads), the folder watcher does not hear of them, and they are closed to
 * characters: their names do not say what closes the file they are copies of.
 *
 * @module mount-index/write-leftovers
 */

import path from 'path';
import { randomUUID } from 'crypto';
import { isAtomicWriteTemp } from '@/lib/files/atomic-write-core';
import { createCache } from '@/lib/utils/cache';
import type { DocMountPoint } from '@/lib/schemas/mount-index.types';
import { processSingleton } from '@/lib/utils/process-singleton';

const SAFETY_COPY_SUFFIX = '.qtkeep';

/** The longest file name every common disk takes, in bytes. */
const LONGEST_NAME = 255;

/** A new name beside `absolutePath` for the safety copy of the file there. A long file name is cut to fit. */
export function safetyCopyPathFor(absolutePath: string): string {
  const tail = `.${randomUUID()}${SAFETY_COPY_SUFFIX}`;
  let name = '';
  for (const character of path.basename(absolutePath)) {
    if (Buffer.byteLength(`.${name}${character}${tail}`) > LONGEST_NAME) break;
    name += character;
  }
  return path.join(path.dirname(absolutePath), `.${name}${tail}`);
}

/** Whether a path is that of a safety copy. */
export const isSafetyCopy = (relativePath: string): boolean =>
  /^\..+\.[0-9a-f-]{36}\.qtkeep$/.test(path.basename(relativePath));

/**
 * The path of the document that such a file belongs to: `Letters/.notes.md.<uuid>.qtwrite`
 * is of `Letters/notes.md`. Null when its name does not say: {@link safetyCopyPathFor}
 * cuts a long one, and a name that may have been cut is not guessed at.
 */
export function documentOfLeftover(relativePath: string): string | null {
  const name = /^\.(.+)\.[0-9a-f-]{36}\.(?:qtwrite|qtkeep)$/.exec(path.basename(relativePath))?.[1];
  if (name === undefined) return null;
  // A cut stops at most three bytes short of the longest name: a character has up to four.
  const longestUncut = LONGEST_NAME - Buffer.byteLength(`..${randomUUID()}${SAFETY_COPY_SUFFIX}`) - 4;
  if (isSafetyCopy(relativePath) && Buffer.byteLength(name) > longestUncut) return null;
  return path.join(path.dirname(relativePath), name);
}

/** The names of the temporary files and safety copies that saves of this process are using now (`disk-write.ts`). */
export const saveFilesInUse = (): Set<string> =>
  processSingleton('mount-index.disk-write.files-in-use', () => new Set<string>());

/** The names of those that a failed save of this process has left: no time has to pass for them. */
const leftBySaves = (): Set<string> =>
  processSingleton('mount-index.disk-write.files-left', () => new Set<string>());

/**
 * How long such a file must have been left alone to belong to no save. Only the job
 * child's saves need it, which are not in {@link saveFilesInUse}. A temporary file is
 * renamed as soon as it is whole. A safety copy lies still while the document is
 * written and read again, and losing it then could lose the text, so it waits longer.
 */
const LEFT_ALONE_MS = { temporary: 60_000, safetyCopy: 10 * 60_000 } as const;

/**
 * Whether such a file, last changed at `mtimeMs`, was left by a save that is over: a
 * crash, or a stop of the server. One older than this process is: the job child, whose
 * saves are the only others, is started by it. Asked in the server.
 */
export function isLeftBehind(name: string, mtimeMs: number, now = Date.now()): boolean {
  if (saveFilesInUse().has(path.basename(name))) return false;
  if (leftBySaves().has(path.basename(name))) return true;
  const leftAloneMs = isSafetyCopy(name) ? LEFT_ALONE_MS.safetyCopy : LEFT_ALONE_MS.temporary;
  return mtimeMs < now - process.uptime() * 1000 || mtimeMs < now - leftAloneMs;
}

/** What one walk of a store's folder found. Paths are the walk's own, from the store's folder. */
export interface FoundLeftovers {
  paths: readonly string[];
  /** Folders that could not be read, and may hold more. */
  unreadFolders: number;
  /** When the walk was made, in milliseconds. */
  at: number;
}

/** How long a walk answers for. A save of the job child that fails is not heard of here. */
const FOUND_TTL_MS = 60 * 60_000;
const found = createCache<FoundLeftovers & { of: string }>('mount-index.leftovers-found', { maxEntries: 500, ttlMs: FOUND_TTL_MS });
const turn = processSingleton('mount-index.leftovers-found.turn', () => ({ now: 0 }));

type WalkedStore = Pick<DocMountPoint, 'id' | 'basePath' | 'excludePatterns'>;
/** What a walk depends on: another folder, or other patterns, and it says nothing. */
const walkedAs = (store: WalkedStore): string => JSON.stringify([store.basePath, store.excludePatterns]);

/** Asked before a walk, and handed to {@link rememberLeftovers} after it. */
export const leftoversTurn = (): number => turn.now;

/**
 * Remember what a walk of a store's folder found, so that the store's page does not
 * walk it at every look. Not when a save has left a file since the walk began
 * ({@link noteLeftBehind}): the walk may have missed it.
 */
export function rememberLeftovers(store: WalkedStore, walk: FoundLeftovers, turnBefore: number): void {
  if (turnBefore === turn.now) found.set(store.id, { ...walk, of: walkedAs(store) });
}

/** What the last walk of a store's folder found; null when none was made lately. */
export function rememberedLeftovers(store: WalkedStore): FoundLeftovers | null {
  const last = found.get(store.id);
  return last && last.of === walkedAs(store) ? last : null;
}

/** A save that is over has left this file beside its document. */
export function noteLeftBehind(absolutePath: string): void {
  leftBySaves().add(path.basename(absolutePath));
  forgetLeftovers();
}

/** Every store's folder is walked again when it is asked about. */
export function forgetLeftovers(): void {
  turn.now++;
  found.clear();
}

/** Whether a path is that of a file Quilltap makes beside a document while it saves it, and a crash leaves. */
export const isWriteLeftover = (relativePath: string): boolean =>
  isSafetyCopy(relativePath) || isAtomicWriteTemp(path.basename(relativePath));
