/**
 * The realtime hint of a settings write: every open window reads its settings
 * again.
 *
 * A settings card sends the fields it changed, and the door lays them over what
 * is stored. A list or a map that is saved whole (the Taboo phrases) is still
 * made from the copy the window has cached, so a window showing an old one would
 * write it back over a newer one (#1064). Every writer of a `preference` or `setting` key calls
 * this once its write has gone through; `state` keys (stamps, markers, ledgers)
 * show on no settings card and never publish.
 *
 * @module instance-settings/realtime
 */

import { logger } from '@/lib/logger';
import { publishRealtime } from '@/lib/realtime/bus';

/** Announce that the settings under `keys` changed. A no-op in the job child. */
export function publishSettingsChanged(keys: readonly string[]): void {
  logger.debug('[InstanceSettings] Announcing changed settings', { keys });
  publishRealtime('settings');
}
