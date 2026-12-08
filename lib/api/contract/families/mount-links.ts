/**
 * Route shape for an owner's linked document stores
 * (`/api/v1/projects/[id]/mount-points`, `/api/v1/groups/[id]/mount-points`),
 * built by `lib/mount-index/owner-mount-links-routes.ts`. No actions.
 */
export function ownerMountLinkRoutes() {
  return { GET: { default: {} }, POST: { default: {} }, DELETE: { default: {} } } as const;
}
