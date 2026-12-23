import type { PluginSource } from '@/lib/ui/plugins';

import type { SettingsCardBadge } from '../../../ui/settings-card';

/** The badge that says where a plugin came from. */
export function sourceBadge(source: PluginSource): SettingsCardBadge {
  switch (source) {
    case 'included':
    case 'bundled':
      return { text: 'Bundled', variant: 'info' };
    case 'npm':
      return { text: 'NPM', variant: 'warning' };
    case 'site':
      return { text: 'Installed', variant: 'success' };
    case 'linked':
      return { text: 'Development', variant: 'muted' };
    default:
      return { text: 'Unknown', variant: 'muted' };
  }
}
