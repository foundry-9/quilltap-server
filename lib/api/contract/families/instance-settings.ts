/**
 * Route shape for one instance-settings card (`/api/v1/settings/<card>`), built
 * by `lib/api/instance-setting-handlers.ts`. No actions. `what` names the
 * setting in the summaries ("the data-retention window").
 */
import { read, write } from '../define';

export function instanceSettingRoute(what: string) {
  return {
    GET: { default: read(`Read ${what}`) },
    PUT: { default: write(`Update ${what}; the body is merged over the stored value and validated`) },
  } as const;
}
