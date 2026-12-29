/**
 * One route for "the document stores linked to an owner", shared by
 * `/api/v1/projects/[id]/mount-points` and `/api/v1/groups/[id]/mount-points`.
 *
 * The two used to be separate copies that disagreed: the project one caught
 * its own Zod errors into 500s (#166) and alone reported the owner's
 * `officialMountPointId`; their logging differed. Both owners now answer the
 * same shapes:
 *
 * - `GET`    → `{ mountPoints, officialMountPointId }` (links whose store has
 *   since been deleted are skipped), with `unread`, the ids of the linked
 *   stores that could not be read, when there are any
 * - `POST`   `{ mountPointId }` → `201 { link, mountPoint }`
 * - `DELETE` `?mountPointId=` → `{ message }`; 400 when no such link exists.
 *   The JSON body `{ mountPointId }` that DELETE used to take is still read
 *   for one release, with a warning.
 *
 * A malformed body or query is a ZodError, which the middleware answers
 * with a 400.
 *
 * @module mount-index/owner-mount-links-routes
 */

import { requestUrl } from '@/lib/api/request-url';
import { createContextParamsHandler, type RequestContext } from '@/lib/api/middleware';
import { readJsonBody } from '@/lib/api/request-body';
import { readEach } from '@/lib/database/repositories/read-each';
import { badRequest, created, notFound, successResponse } from '@/lib/api/responses';
import { logger } from '@/lib/logger';
import { linkMountPointSchema } from '@/lib/api/contract/schemas/item-families';


type Repos = RequestContext['repos'];

/** The two things a link owner needs to provide. */
export interface MountLinkOwnerConfig {
  /** Display name, for 404s and messages: `'Project'`, `'Group'`. */
  label: string;
  /** Loads the owner, or null. Only `officialMountPointId` is read. */
  findOwner: (repos: Repos, id: string) => Promise<{ officialMountPointId?: string | null } | null>;
  /** The owner's link table. */
  links: (repos: Repos) => {
    findMountPointIds: (ownerId: string) => Promise<string[]>;
    link: (ownerId: string, mountPointId: string) => Promise<{ id: string }>;
    unlink: (ownerId: string, mountPointId: string) => Promise<boolean>;
  };
}

/**
 * The store to unlink: `?mountPointId=`, or — for one release — the JSON body
 * the route used to take.
 */
async function readUnlinkTarget(req: Request, label: string, ownerId: string): Promise<string> {
  const fromQuery = requestUrl(req).searchParams.get('mountPointId');
  if (fromQuery !== null) {
    return linkMountPointSchema.parse({ mountPointId: fromQuery }).mountPointId;
  }
  const body = await readJsonBody(req, {});
  logger.warn(`[${label} mount points] DELETE with a JSON body is deprecated; use ?mountPointId=`, { ownerId });
  return linkMountPointSchema.parse(body).mountPointId;
}

/** The GET / POST / DELETE handlers for one owner kind. */
export function createOwnerMountLinkRoutes(config: MountLinkOwnerConfig) {
  const { label } = config;
  const log = logger.child({ module: `${label.toLowerCase()}-mount-points` });

  const GET = createContextParamsHandler<{ id: string }>(
    async (_req: Request, { repos }: RequestContext, { id }) => {
      const owner = await config.findOwner(repos, id);
      if (!owner) return notFound(label);

      const mountPointIds = await config.links(repos).findMountPointIds(id);
      const read = await readEach(mountPointIds, (mountPointId) => repos.docMountPoints.findById(mountPointId));
      const mountPoints = [...read.rows.values()];
      const unread = read.unread.map(({ key }) => key);

      // The owner's own store, so a browser opens the store the owner reads
      // and writes rather than guessing among its linked ones.
      const officialMountPointId = owner.officialMountPointId ?? null;
      log.debug('Listed linked mount points', { ownerId: id, count: mountPoints.length, unread: unread.length, officialMountPointId });

      return successResponse({ mountPoints, officialMountPointId, ...(unread.length > 0 ? { unread } : {}) });
    }
  );

  const POST = createContextParamsHandler<{ id: string }>(
    async (req: Request, { repos }: RequestContext, { id }) => {
      const owner = await config.findOwner(repos, id);
      if (!owner) return notFound(label);

      const { mountPointId } = linkMountPointSchema.parse(await req.json());

      const mountPoint = await repos.docMountPoints.findById(mountPointId);
      if (!mountPoint) return notFound('Mount point');

      const link = await config.links(repos).link(id, mountPointId);
      log.info('Mount point linked', { ownerId: id, mountPointId, linkId: link.id });

      return created({ link, mountPoint });
    }
  );

  // No actions on DELETE: an `?action=` is the request wrapper's 400, never a deletion.
  const DELETE = createContextParamsHandler<{ id: string }>(
    async (req: Request, { repos }: RequestContext, { id }) => {
      const owner = await config.findOwner(repos, id);
      if (!owner) return notFound(label);

      const mountPointId = await readUnlinkTarget(req, label, id);

      const unlinked = await config.links(repos).unlink(id, mountPointId);
      if (!unlinked) {
        return badRequest(`No link exists between this ${label.toLowerCase()} and mount point`);
      }

      log.info('Mount point unlinked', { ownerId: id, mountPointId });
      return successResponse({ message: `Mount point unlinked from ${label.toLowerCase()}` });
    }
  );

  return { GET, POST, DELETE };
}
