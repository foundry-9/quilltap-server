/**
 * The theme routes answer some requests before the instance is unlocked and
 * started — the plain list and a theme's tokens, which the theme provider
 * reads on every screen, the unlock and start-up screens included — but their
 * writes (installs, source changes, refreshes, uninstalls) and the registry
 * and export actions wait for the instance like any other `/api/v1/` route,
 * through the middleware's readiness gate.
 */

jest.mock('@/lib/logger', () => {
  const mock: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  mock.child = jest.fn(() => mock)
  return { logger: mock }
})

jest.mock('@/lib/startup/startup-state', () => ({
  startupState: {
    isReady: jest.fn(() => false),
    waitForReady: jest.fn(async () => false),
    areStartupMigrationsPending: jest.fn(() => false),
    getPhase: jest.fn(() => 'locked'),
    isPepperResolved: jest.fn(() => false),
    getPepperState: jest.fn(() => 'needs-passphrase'),
    isLockedMode: jest.fn(() => true),
    getStartupStop: jest.fn(() => null),
  },
}))

jest.mock('@/lib/startup/plugin-initialization', () => ({
  isPluginSystemInitialized: jest.fn(() => true),
  initializePlugins: jest.fn(),
}))

jest.mock('@/lib/themes/theme-registry', () => ({
  themeRegistry: {
    getThemeList: jest.fn(() => [{ id: 'tidy', name: 'Tidy' }]),
    getRefused: jest.fn(() => []),
    getStats: jest.fn(() => ({ total: 1, withDarkMode: 0, refused: 0 })),
    has: jest.fn(() => true),
    get: jest.fn(() => ({ id: 'tidy', source: 'bundle' })),
    getRefusedTheme: jest.fn(() => null),
  },
}))

jest.mock('@/lib/themes/hot-load', () => ({ hotLoadInstalledTheme: jest.fn() }))

jest.mock('@/lib/themes/bundle-loader', () => ({
  installThemeBundle: jest.fn(),
  installThemeBundleFromUrl: jest.fn(),
  uninstallThemeBundle: jest.fn(),
  exportThemeAsBundle: jest.fn(),
}))

jest.mock('@/lib/themes/registry-client', () => ({
  addSource: jest.fn(),
  removeSource: jest.fn(),
  installFromRegistry: jest.fn(),
  searchThemes: jest.fn(),
  refreshAllIndexes: jest.fn(),
  getSources: jest.fn(),
  checkForUpdates: jest.fn(),
}))

import { NextRequest } from 'next/server'
import { GET as listGET, POST } from '@/app/api/v1/themes/route'
import { DELETE, GET as themeGET } from '@/app/api/v1/themes/[themeId]/route'
import { startupState } from '@/lib/startup/startup-state'
import { addSource, searchThemes } from '@/lib/themes/registry-client'
import { uninstallThemeBundle, exportThemeAsBundle } from '@/lib/themes/bundle-loader'

const state = startupState as unknown as Record<string, jest.Mock>
const params = { params: Promise.resolve({ themeId: 'tidy' }) }

function req(url: string, init?: { method?: string; body?: string }): NextRequest {
  return new NextRequest(`http://localhost${url}`, {
    method: init?.method ?? 'GET',
    headers: { 'content-type': 'application/json' },
    body: init?.body,
  })
}

beforeEach(() => {
  jest.clearAllMocks()
  state.isPepperResolved.mockReturnValue(false)
  state.getPepperState.mockReturnValue('needs-passphrase')
  state.getStartupStop.mockReturnValue(null)
})

describe('theme routes while the instance is locked', () => {
  it('answers 423 to an install action and writes nothing', async () => {
    const res = await POST(req('/api/v1/themes?action=add-source', {
      method: 'POST',
      body: JSON.stringify({ name: 'Elsewhere', url: 'https://example.com/index.json' }),
    }))

    expect(res.status).toBe(423)
    expect(((await res.json()) as { error: string }).error).toBe('Locked')
    expect(addSource).not.toHaveBeenCalled()
  })

  it('answers 423 to an uninstall and removes nothing', async () => {
    const res = await DELETE(req('/api/v1/themes/tidy', { method: 'DELETE' }), params)

    expect(res.status).toBe(423)
    expect(uninstallThemeBundle).not.toHaveBeenCalled()
  })

  it('answers 423 to the registry and export actions', async () => {
    expect((await listGET(req('/api/v1/themes?action=registry'))).status).toBe(423)
    expect((await listGET(req('/api/v1/themes?action=updates'))).status).toBe(423)
    expect((await themeGET(req('/api/v1/themes/tidy?action=export'), params)).status).toBe(423)
    expect(searchThemes).not.toHaveBeenCalled()
    expect(exportThemeAsBundle).not.toHaveBeenCalled()
  })

  it('still lists the installed themes, which the unlock screen needs', async () => {
    const res = await listGET(req('/api/v1/themes'))

    expect(res.status).toBe(200)
    expect(((await res.json()) as { themes: unknown[] }).themes).toHaveLength(1)
  })
})

describe('theme routes after start-up has stopped', () => {
  it('answers 503 to an uninstall', async () => {
    state.isPepperResolved.mockReturnValue(true)
    state.getStartupStop.mockReturnValue({ reason: 'lock-conflict', errorMessage: 'Another process holds the instance' })

    const res = await DELETE(req('/api/v1/themes/tidy', { method: 'DELETE' }), params)

    expect(res.status).toBe(503)
    expect(((await res.json()) as { error: string }).error).toBe('Start-up stopped')
    expect(uninstallThemeBundle).not.toHaveBeenCalled()
  })
})
