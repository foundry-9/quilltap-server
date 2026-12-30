/**
 * The `/api/v1/themes` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource, destructive, read, write } from '../define';
import {
  addSourceSchema,
  installFromUrlSchema,
  installRegistrySchema,
  registryQuery,
  removeSourceSchema,
} from '../schemas/themes';

export const themes = defineResource({
  name: 'themes',
  houseName: 'Calliope',
  summary: 'Installed themes, .qtap-theme bundles, and the theme registries they can be installed from',
  routes: {
    '/api/v1/themes': {
      GET: {
        default: read('List the installed themes, those refused, and counts'),
        actions: {
          registry: read('Search the enabled registries\' themes (cached indexes, each marked with `installed` and `installedVersion`) and per-registry reach; an empty `q` lists them all', { query: registryQuery }),
          'registry-sources': read('List the configured registry sources and any unusable entries'),
          updates: read('Check the registries for newer versions of installed themes'),
        },
      },
      POST: {
        actions: {
          install: write('Install a .qtap-theme bundle from a multipart upload and load it (409 when another process is installing or removing it)'),
          'install-from-url': write('Download and install a .qtap-theme bundle from a URL and load it (409 when busy)', { agentOnly: true, input: installFromUrlSchema }),
          'add-source': write('Add a registry source (409 when the name is already taken)', { input: addSourceSchema }),
          'remove-source': write('Remove a registry source by name (404 when unknown; returns the removed source)', { input: removeSourceSchema }),
          refresh: write('Fetch every enabled registry\'s index fresh, cache it, sweep old cache files, and return per-registry reach'),
          'install-registry': write('Install a theme from a registry and load it (409 when busy)', { input: installRegistrySchema }),
        },
      },
    },
    '/api/v1/themes/[themeId]': {
      GET: {
        default: read('Get one installed theme\'s metadata'),
        actions: {
          tokens: read('Get what the client needs to apply a theme: compiled CSS, choices, features, fonts, icons and images'),
          export: read('Download a bundle theme as a .qtap-theme archive', { returns: 'bytes' }),
        },
      },
      DELETE: { default: destructive('Uninstall a bundle theme, forget a refused one, or remove an installed theme folder on disk (409 when busy)') },
    },
  },
});
