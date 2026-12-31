/**
 * Write a file whole or not at all.
 *
 * The one door for "replace this file's contents so that a crash, a full disk
 * or a refused write never leaves half of it": persistent state files (JSON
 * stores via `json-store.ts`, the theme index and registry cache among them;
 * the optimize gate, a sync manifest), a sync run's documents, a save over a file in a
 * folder-backed store (`lib/mount-index/disk-write.ts`, the door for those).
 *
 * The body, and its rules, are in `./atomic-write-core` (temporary file
 * beside the target, flushed, renamed; removed on failure; optional checksum,
 * mode and folder flush). It is kept free of the logger so the CLI's core
 * bundle can carry it for the key file; this module binds the server's logger
 * to it and adds nothing else, so every server caller logs what it always
 * has.
 *
 * Server-only: touches the disk.
 *
 * @module files/atomic-write
 */

import { logger } from '@/lib/logger';
import {
  AtomicWriteChecksumError,
  AtomicWriteOwnerError,
  type AtomicWriteAwaited,
  type AtomicWriteOptions,
  writeFileAtomicCore,
  writeFileAtomicSyncCore,
} from './atomic-write-core';

export { AtomicWriteChecksumError, AtomicWriteOwnerError };
export type { AtomicWriteOptions };

/** Write `data` to `target` through a temporary file and a rename. */
export async function writeFileAtomic(
  target: string,
  data: string | Uint8Array,
  options: AtomicWriteOptions & AtomicWriteAwaited = {},
): Promise<void> {
  await writeFileAtomicCore(target, data, { ...options, log: logger });
}

/** {@link writeFileAtomic}, blocking. For startup paths that cannot await. */
export function writeFileAtomicSync(
  target: string,
  data: string | Uint8Array,
  options: AtomicWriteOptions = {},
): void {
  writeFileAtomicSyncCore(target, data, { ...options, log: logger });
}
