/**
 * Which stores are the three built-in ones. What makes them and puts them back
 * is `built-in-stores.ts`. This is apart because the repositories ask, through
 * `ensure-owner-store.ts`, and that module imports the repository factory.
 *
 * @module mount-index/built-in-store-ids
 */

import { getBuiltInStoreIdOrThrow } from '@/lib/instance-settings';

/** The stores, with the folders a new one is given: what the provisioning migrations made. */
export const BUILT_IN_STORES = [
  { pointer: 'generalMountPointId', name: 'Quilltap General', folders: ['Scenarios'] },
  {
    pointer: 'userUploadsMountPointId',
    name: 'Quilltap Uploads',
    folders: ['chat', 'images', 'shell', 'diagnostics', 'restored', 'uploads'],
  },
  { pointer: 'lanternBackgroundsMountPointId', name: 'Lantern Backgrounds', folders: ['generated', 'tool'] },
] as const;

type BuiltInStore = (typeof BUILT_IN_STORES)[number];

/**
 * The name each of the three was made with, by the id its pointer holds: for a
 * caller with several stores to ask about. `builtInStoreName` asks about one.
 *
 * @throws RepositoryReadError when a pointer could not be read
 */
export async function builtInStoreNames(): Promise<Map<string, BuiltInStore['name']>> {
  const names = new Map<string, BuiltInStore['name']>();
  for (const { pointer, name } of BUILT_IN_STORES) {
    const id = await getBuiltInStoreIdOrThrow(pointer);
    if (id) names.set(id, name);
  }
  return names;
}
