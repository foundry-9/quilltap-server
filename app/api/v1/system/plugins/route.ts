/**
 * System Plugins API v1
 *
 * GET  /api/v1/system/plugins?action=state                  - plugin system state
 * GET  /api/v1/system/plugins?action=upgrades               - the startup plugin update check
 * POST /api/v1/system/plugins?action=initialize             - initialize the plugin system
 * POST /api/v1/system/plugins?action=mark-upgrades-notified - the update notice has been shown
 *
 * All four answer during startup — the root layout's plugin initializer can
 * fire on the unlock screen, before any database is open — so none runs under
 * `createContextHandler`, which waits for startup and builds a user context
 * from the database. Handlers: `./handlers.ts`.
 */

import type { NextRequest } from 'next/server';
import { dispatchAction } from '@/lib/api/middleware/actions';
import {
  handleInitializePlugins,
  handleMarkUpgradesNotified,
  handlePluginSystemState,
  handlePluginUpgrades,
} from './handlers';
import { API } from '@/lib/api/contract';
import { createContextFreeHandler } from '@/lib/api/middleware';

export const dynamic = 'force-dynamic';

export const GET = createContextFreeHandler(async (req: NextRequest) => {
  return dispatchAction(req, API['/api/v1/system/plugins'].GET, {
    state: () => handlePluginSystemState(),
    upgrades: () => handlePluginUpgrades(),
  });
});

export const POST = createContextFreeHandler(async (req: NextRequest) => {
  return dispatchAction(req, API['/api/v1/system/plugins'].POST, {
    initialize: () => handleInitializePlugins(),
    'mark-upgrades-notified': () => handleMarkUpgradesNotified(),
  });
});
