/**
 * The one server-side reader of the dynamic-backgrounds settings.
 *
 * Read from the instance settings (`getInstanceSettings`). A missing or
 * malformed field reads as the schema defaults, so a stale value can never
 * switch the feature on or let uncensored pictures in.
 *
 * @module dynamic-backgrounds/settings
 */

import { logger } from '@/lib/logger';
import {
  DEFAULT_DYNAMIC_BACKGROUNDS_SETTINGS,
  DynamicBackgroundsSettingsSchema,
  type DynamicBackgroundsSettings,
} from '@/lib/schemas/settings.types';
import { getInstanceSettings } from '@/lib/instance-settings';

const log = logger.child({ module: 'dynamic-backgrounds.settings' });

export async function resolveDynamicBackgroundSettings(): Promise<DynamicBackgroundsSettings> {
  const settings = await getInstanceSettings();
  const parsed = DynamicBackgroundsSettingsSchema.safeParse(settings.dynamicBackgrounds ?? {});
  if (!parsed.success) {
    log.warn('Stored dynamic-backgrounds settings did not parse; using the defaults', {
      issues: parsed.error.issues.length,
    });
    return { ...DEFAULT_DYNAMIC_BACKGROUNDS_SETTINGS };
  }
  log.debug('Resolved dynamic-backgrounds settings', { ...parsed.data });
  return parsed.data;
}
