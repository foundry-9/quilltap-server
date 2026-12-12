/**
 * Route shape for an owner's linked document stores
 * (`/api/v1/projects/[id]/mount-points`, `/api/v1/groups/[id]/mount-points`),
 * built by `lib/mount-index/owner-mount-links-routes.ts`. No actions.
 */
import { read, write } from '../define';
import { linkMountPointSchema, unlinkMountPointQuery } from '../schemas/item-families';

export function ownerMountLinkRoutes() {
  return {
    GET: { default: read('List the document stores linked to the owner, and its official store') },
    POST: { default: write('Link a document store to the owner', { input: linkMountPointSchema }) },
    DELETE: {
      default: write('Unlink a document store from the owner (`?mountPointId=`); the store itself is kept', {
        query: unlinkMountPointQuery,
      }),
    },
  } as const;
}
