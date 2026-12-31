/**
 * Whether a story background has somewhere to be hung.
 *
 * The backdrop of a chat in a project goes where the project's uploads go
 * (`resolveProjectUploadTarget`), and any other into the Lantern's store. A
 * painter is not paid for one that its store could not keep, so the job and the
 * route that queues it ask here first.
 *
 * @module file-storage/backdrop-store
 */

import { resolveProjectStore } from '@/lib/mount-index/reach';
import { guardStoreWriteById } from '@/lib/mount-index/store-write-guard';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { FileOpError } from '@/lib/mount-index/file-op-error';
import { guardLanternStore } from './lantern-store-bridge';
import { resolveProjectUploadTarget } from './project-store-bridge';

/**
 * Refuse a backdrop whose store takes no write now, being switched off or
 * converted (`isStoreShut`), and one that has no store to go to, in the words the
 * upload would be refused with. The store asked is the one the picture will be
 * written to, for a project that names no store of its own too.
 */
export async function guardBackdropStore(projectId: string | null, door: string): Promise<void> {
  if (!projectId) return guardLanternStore(door);
  const official = await withStrictRepositoryFailures(() =>
    resolveProjectStore(projectId, { requireEnabled: false, context: 'backdrop-store' }));
  if (official.mountPointId && official.status !== 'missing') await guardStoreWriteById(official.mountPointId, 'write', { door });
  const upload = await withStrictRepositoryFailures(() => resolveProjectUploadTarget(projectId));
  if (!upload.ok) throw new FileOpError(`The background has nowhere to be kept, so none was painted. ${upload.reason}.`, 'CONFLICT');
  if (upload.target.mountPointId !== official.mountPointId) await guardStoreWriteById(upload.target.mountPointId, 'write', { door });
}
