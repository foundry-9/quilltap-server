/**
 * The request middleware's readiness gate, `checkServerReadiness`
 * (`lib/api/middleware/context.ts`): one copy, used by every `/api/v1/` route
 * with a context (through `buildRequestContext`) and by the plugin-routes
 * catch-all, which runs plugin code and so must not run it while the instance
 * is starting, locked or awaiting setup (S1.P14).
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';

jest.mock('@/lib/auth/session');
jest.mock('@/lib/repositories/factory');
jest.mock('@/lib/startup/startup-state', () => ({
  startupState: {
    isReady: jest.fn().mockReturnValue(true),
    waitForReady: jest.fn().mockResolvedValue(true),
    getPhase: jest.fn().mockReturnValue('ready'),
    isPepperResolved: jest.fn().mockReturnValue(true),
    getPepperState: jest.fn().mockReturnValue('resolved'),
    isLockedMode: jest.fn().mockReturnValue(false),
    getStartupStop: jest.fn().mockReturnValue(null),
  },
}));

import { readSourceFiles, stripComments } from '../../../../helpers/source-tree';

const { checkServerReadiness, createContextHandler } = require('@/lib/api/middleware/context');
const { startupState } = require('@/lib/startup/startup-state');

function notResolved(pepperState: string): void {
  startupState.isPepperResolved.mockReturnValue(false);
  startupState.getPepperState.mockReturnValue(pepperState);
}

beforeEach(() => {
  jest.clearAllMocks();
  startupState.isPepperResolved.mockReturnValue(true);
  startupState.getPepperState.mockReturnValue('resolved');
});

describe('checkServerReadiness', () => {
  it('lets a ready, unlocked instance through', async () => {
    expect(await checkServerReadiness()).toBeNull();
  });

  it('answers 423 while a passphrase is pending, the same answer as a context route', async () => {
    notResolved('needs-passphrase');

    const gate = await checkServerReadiness();
    const route = await createContextHandler(jest.fn())(new Request('http://localhost/api/v1/things'));

    expect(gate.status).toBe(423);
    expect(await gate.json()).toEqual({ error: 'Locked', unlockUrl: '/unlock', pepperState: 'needs-passphrase' });
    expect(route.status).toBe(423);
    expect(await route.json()).toEqual({ error: 'Locked', unlockUrl: '/unlock', pepperState: 'needs-passphrase' });
  });

  it('answers 503 while first-run setup is needed, the same answer as a context route', async () => {
    notResolved('needs-setup');

    const gate = await checkServerReadiness();
    const route = await createContextHandler(jest.fn())(new Request('http://localhost/api/v1/things'));

    expect(gate.status).toBe(503);
    expect(await gate.json()).toEqual({ error: 'Setup required', setupUrl: '/setup', pepperState: 'needs-setup' });
    expect(route.status).toBe(503);
    expect(await route.json()).toEqual({ error: 'Setup required', setupUrl: '/setup', pepperState: 'needs-setup' });
  });

  it('is the one gate: the context builder and the plugin-routes route call it, and neither copies it', () => {
    const [context] = readSourceFiles({ roots: ['lib/api/middleware/context.ts'] });
    const [mapping] = readSourceFiles({ roots: ['lib/api/middleware/map-error.ts'] });
    const [pluginRoutes] = readSourceFiles({ roots: ['server/routes/plugin-routes/[...path]/route.ts'] });
    const contextText = stripComments(context.text);
    const builder = contextText.slice(contextText.indexOf('async function serveWithContext'));

    expect(builder).toMatch(/^async function serveWithContext\([\s\S]*?\): Promise<ApiResponse> \{\s*const notReady = await checkServerReadiness\(\);/);
    // The 423 is `lockedResponse`, beside the mapping, which answers it for a request a lock cut short.
    expect(contextText).not.toMatch(/unlockUrl/);
    expect(stripComments(mapping.text).match(/unlockUrl: '\/unlock'/g)).toHaveLength(1);
    expect(stripComments(pluginRoutes.text)).toMatch(/await checkServerReadiness\(\)/);
    expect(stripComments(pluginRoutes.text)).not.toMatch(/ensureServerReady|PepperNotReadyError|unlockUrl/);
  });
});
