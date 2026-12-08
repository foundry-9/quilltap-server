/**
 * Route shape for one instance-settings card (`/api/v1/settings/<card>`), built
 * by `lib/api/instance-setting-handlers.ts`. No actions.
 */
export function instanceSettingRoute() {
  return { GET: { default: {} }, PUT: { default: {} } } as const;
}
