import { inject, Injectable } from '@angular/core';

import { errorSentence } from '@/lib/api/contract/errors';
import { initializePlugins } from '@/lib/ui/startup/plugin-initializer';
import {
  MAX_RECHECKS,
  MIGRATION_WARNINGS_DELAY_MS,
  MIGRATION_WARNINGS_URL,
  MIGRATION_WARNING_TOAST_MS,
  PLUGIN_UPGRADES_DELAY_MS,
  PLUGIN_UPGRADES_NOTIFIED_URL,
  PLUGIN_UPGRADES_URL,
  PLUGIN_UPGRADE_TOAST_MS,
  RECHECK_DELAY_MS,
  createStartupNotifier,
  migrationWarningsToShow,
  pluginUpdateNotice,
  type MigrationWarningsResponse,
  type UpdateCheckResponse,
} from '@/lib/ui/startup/startup-notices';

import { ToastService } from '../ui/toast.service';

/**
 * What the page does once, headless, when it loads: the port of
 * `PluginInitializer`, `PluginUpgradeNotifier` and `MigrationWarningNotifier`
 * (`components/startup/`). The requests, their timings, their once-per-page
 * guards and the notices' words are `lib/ui/startup/`, shared with React.
 *
 * - Asks the server to initialise its plugins.
 * - A second after, reads whether plugin updates are waiting (asking again
 *   while the server's own check is still running) and says so in one toast.
 *   Start-up only checks; the user installs from Settings.
 * - Two seconds after, reads the warnings the migrations left and shows each
 *   as a warning toast, in turn.
 *
 * Each notice is marked as shown on the server, so a reload does not repeat
 * it. The start-up gate calls `start()`.
 */
@Injectable({ providedIn: 'root' })
export class StartupNotices {
  private readonly toast = inject(ToastService);
  private recheckCount = 0;

  private readonly notifyPluginUpdates = createStartupNotifier<UpdateCheckResponse>({
    initialDelayMs: PLUGIN_UPGRADES_DELAY_MS,
    url: PLUGIN_UPGRADES_URL,
    markNotifiedUrl: PLUGIN_UPGRADES_NOTIFIED_URL,
    label: 'plugin updates',
    toNotices: (data) => {
      if (!data.success) {
        console.error('Error response from the plugin update check', { error: errorSentence(data) });
        return null;
      }

      // The check has not finished yet: look again shortly.
      if (!data.ready || data.pending) {
        if (this.recheckCount < MAX_RECHECKS) {
          this.recheckCount++;
          setTimeout(() => void this.notifyPluginUpdates(), RECHECK_DELAY_MS);
        }
        return null;
      }

      if (!data.notify || !data.check) return null;

      const count = data.check.available.length;
      return [() => this.toast.info(pluginUpdateNotice(count), PLUGIN_UPGRADE_TOAST_MS)];
    },
  });

  private readonly notifyMigrationWarnings = createStartupNotifier<MigrationWarningsResponse>({
    initialDelayMs: MIGRATION_WARNINGS_DELAY_MS,
    url: MIGRATION_WARNINGS_URL,
    markNotifiedUrl: MIGRATION_WARNINGS_URL,
    label: 'migration warnings',
    toNotices: (data) =>
      migrationWarningsToShow(data)?.map(
        (warning) => () => this.toast.warning(warning, MIGRATION_WARNING_TOAST_MS),
      ) ?? null,
  });

  /** Run the three once. A second call while one is in flight does nothing. */
  start(): void {
    void initializePlugins();
    void this.notifyPluginUpdates();
    void this.notifyMigrationWarnings();
  }
}
