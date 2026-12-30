/**
 * The `/api/v1/plugins` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource, destructive, read, write } from '../define';
import {
  SetEnabledSchema,
  installPluginSchema,
  listPluginsQuery,
  searchPluginsSchema,
  setConfigSchema,
  uninstallPluginSchema,
} from '../schemas/plugins';

export const plugins = defineResource({
  name: 'plugins',
  houseName: 'The Foundry',
  summary: 'Plugins: the registered ones, npm search, install, upgrade, enablement and per-plugin configuration',
  routes: {
    '/api/v1/plugins': {
      GET: {
        default: read('List registered plugins with stats and load errors, optionally only the enabled ones', { query: listPluginsQuery }),
        actions: { 'check-upgrades': read('Check installed plugins for newer versions; calls the npm registry') },
      },
      POST: {
        actions: {
          search: read('Search the npm registry for Quilltap plugins; a 502 when npm cannot be searched', { input: searchPluginsSchema }),
          install: write('Install or upgrade a plugin from npm (a version exactly, else the newest whose contract stamp this Quilltap accepts, refused when older than the installed one) and reload the plugins', { input: installPluginSchema }),
          uninstall: destructive('Uninstall a plugin and reload the plugins; answers 202 pending when files were removed but the reload did not complete', { input: uninstallPluginSchema }),
          reload: write('Rescan the plugin folders and reload every plugin, as a switch or an install does (quilltap plugins link)'),
        },
      },
    },
    '/api/v1/plugins/[name]': {
      GET: {
        default: read('Get one plugin\'s manifest facts, enabled flag and capabilities'),
        actions: { 'get-config': read('Get a plugin\'s config schema and effective configuration; a stored secret is answered as a placeholder') },
      },
      POST: { actions: { 'set-config': write('Validate and save a plugin\'s configuration against its config schema; a secret sent as its placeholder is kept as stored', { input: setConfigSchema }) } },
      PUT: { default: write('Enable or disable a plugin, save the choice and reload the plugins', { input: SetEnabledSchema }) },
    },
  },
});
