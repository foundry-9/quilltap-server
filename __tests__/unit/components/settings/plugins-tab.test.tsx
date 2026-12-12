/**
 * Tests for the Plugins card (Settings → Plugins).
 *
 * #283: toggling a plugin re-read the whole `queryKeys.plugins` namespace,
 * which included the npm upgrade check — so every enable / disable went to npm
 * again and blanked the Upgrades list behind a spinner. A toggle changes no
 * version, so it must re-read the registry only.
 */

import React from 'react'
import { screen, fireEvent, waitFor } from '@testing-library/react'
import { renderWithQuery } from '../../../helpers/renderWithQuery'
import PluginsTab from '@/components/settings/plugins-tab'
import { showErrorToast, showInfoToast, showSuccessToast } from '@/lib/toast'
import { showConfirmation } from '@/lib/alert'

jest.mock('@/lib/alert', () => ({
  ...jest.requireActual('@/lib/alert'),
  showConfirmation: jest.fn(),
}))

jest.mock('@/lib/toast', () => ({
  showSuccessToast: jest.fn(),
  showErrorToast: jest.fn(),
  showInfoToast: jest.fn(),
}))

const PLUGIN = {
  name: 'qtap-plugin-demo',
  title: 'Demo Plugin',
  version: '1.0.0',
  enabled: true,
  capabilities: [],
  path: '/plugins/demo',
  source: 'npm',
  packageName: 'qtap-plugin-demo',
}

function json(payload: unknown): Promise<Response> {
  return Promise.resolve({ ok: true, status: 200, json: async () => payload } as Response)
}

function urlOf(input: RequestInfo | URL): string {
  return typeof input === 'string' ? input : input instanceof URL ? input.toString() : (input as Request).url
}

const UPGRADE = {
  packageName: 'qtap-plugin-demo',
  currentVersion: '1.0.0',
  latestVersion: '1.1.0',
  isNonBreaking: true,
  pluginTitle: 'Demo Plugin',
  npmUrl: 'https://www.npmjs.com/package/qtap-plugin-demo',
}

interface StubOptions {
  /** Fields laid over the one registered plugin (its `loadErrors`, say). */
  plugin?: Record<string, unknown>
  /** Plugins the update check could not ask npm about. */
  failed?: unknown[]
  /** Answer the update check itself with this HTTP status and no body. */
  checkStatus?: number
  /** What the deployment route says (it is read only if the card still asks). */
  isHosted?: boolean
  /** npm search results for the Browse tab. */
  searchResults?: unknown[]
  /** Answer an install with this HTTP status and body. */
  install?: { status: number; body: unknown }
  /** Answer the on/off switch with this HTTP status and body. */
  toggle?: { status: number; body: unknown }
}

function stubPluginRoutes(upgrades: unknown[] = [], loadErrors: unknown[] = [], options: StubOptions = {}) {
  let enabled = true
  return jest
    .spyOn(global as unknown as { fetch: typeof fetch }, 'fetch')
    .mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = urlOf(input)
      if (url === '/api/v1/system/deployment') return json({ isHosted: options.isHosted ?? false })
      if (url === '/api/v1/plugins?action=check-upgrades') {
        if (options.checkStatus) {
          return Promise.resolve({ ok: false, status: options.checkStatus, json: async () => ({ error: 'Failed to check for plugin upgrades' }) } as Response)
        }
        return json({ upgrades, failed: options.failed ?? [], lastChecked: '2026-11-27T00:00:00Z' })
      }
      if (url === '/api/v1/plugins?action=install' && init?.method === 'POST') {
        if (options.install) {
          const { status, body } = options.install
          return Promise.resolve({ ok: status < 300, status, statusText: '', json: async () => body } as Response)
        }
        return json({ message: 'Plugin installed successfully' })
      }
      if (url === '/api/v1/plugins?action=uninstall' && init?.method === 'POST') {
        return json({ message: 'Plugin uninstalled successfully' })
      }
      if (url === '/api/v1/plugins?action=search' && init?.method === 'POST') {
        return json({ results: options.searchResults ?? [], count: (options.searchResults ?? []).length })
      }
      if (url === '/api/v1/plugins') {
        return json({
          plugins: [{ ...PLUGIN, enabled, ...options.plugin }],
          stats: { total: 1, enabled: enabled ? 1 : 0, disabled: enabled ? 0 : 1, errors: loadErrors.length, initialized: true },
          errors: loadErrors,
        })
      }
      if (url.startsWith('/api/v1/plugins/') && init?.method === 'PUT') {
        enabled = JSON.parse(String(init.body)).enabled
        if (options.toggle) {
          const { status, body } = options.toggle
          return Promise.resolve({ ok: status < 300, status, statusText: '', json: async () => body } as Response)
        }
        return json({ ok: true })
      }
      return Promise.reject(new Error(`unexpected fetch: ${url}`))
    })
}

function callsTo(spy: jest.SpyInstance, url: string): number {
  return spy.mock.calls.filter((call) => urlOf(call[0]) === url).length
}

describe('PluginsTab', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('does not re-run the npm upgrade check when a plugin is toggled (#283)', async () => {
    const spy = stubPluginRoutes()
    renderWithQuery(<PluginsTab />)

    const toggle = await screen.findByRole('switch', { name: `Enable ${PLUGIN.name}` })
    await waitFor(() => expect(callsTo(spy, '/api/v1/plugins?action=check-upgrades')).toBe(1))
    const listReads = callsTo(spy, '/api/v1/plugins')

    fireEvent.click(toggle)

    await waitFor(() => expect(screen.getByRole('switch', { name: `Enable ${PLUGIN.name}` })).toHaveAttribute('aria-checked', 'false'))
    expect(callsTo(spy, '/api/v1/plugins')).toBeGreaterThan(listReads)
    expect(callsTo(spy, '/api/v1/plugins?action=check-upgrades')).toBe(1)
  })

  it('says a switch is saved but not yet in effect when the server could not reload the plugins', async () => {
    const message = 'Your choice is saved, but the plugins could not be reloaded just now. The plugin will be switched off at the next load.'
    jest.mocked(showSuccessToast).mockClear()
    jest.mocked(showInfoToast).mockClear()
    stubPluginRoutes([], [], { toggle: { status: 202, body: { success: true, pending: true, message, name: PLUGIN.name, enabled: false } } })
    renderWithQuery(<PluginsTab />)

    fireEvent.click(await screen.findByRole('switch', { name: `Enable ${PLUGIN.name}` }))

    await waitFor(() => expect(showInfoToast).toHaveBeenCalledWith(message))
    expect(showSuccessToast).not.toHaveBeenCalled()
  })

  it('upgrades to the version the check offered', async () => {
    const spy = stubPluginRoutes([UPGRADE])
    renderWithQuery(<PluginsTab />)

    fireEvent.click(await screen.findByRole('button', { name: /Upgrades \(1\)/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Upgrade' }))

    await waitFor(() => expect(callsTo(spy, '/api/v1/plugins?action=install')).toBe(1))
    const installCall = spy.mock.calls.find((call) => urlOf(call[0]) === '/api/v1/plugins?action=install')
    expect(JSON.parse(String((installCall?.[1] as RequestInit).body))).toEqual({
      packageName: 'qtap-plugin-demo',
      version: '1.1.0',
    })
  })

  it('shows a version that needs a newer Quilltap without offering it', async () => {
    stubPluginRoutes([{ ...UPGRADE, needsQuilltapVersion: '>=99.0.0' }])
    renderWithQuery(<PluginsTab />)

    fireEvent.click(await screen.findByRole('button', { name: /^Upgrades/ }))

    expect(await screen.findByText(/Needs a newer Quilltap \(>=99\.0\.0\)/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Upgrade' })).toBeDisabled()
  })

  it('shows a version built for an older plugin contract without offering it', async () => {
    const message = 'qtap-plugin-demo was built for an older Quilltap plugin contract. Rebuild it against @quilltap/plugin-sdk (contract 1).'
    stubPluginRoutes([{ ...UPGRADE, builtForOlderContract: message }])
    renderWithQuery(<PluginsTab />)

    fireEvent.click(await screen.findByRole('button', { name: /^Upgrades/ }))

    expect(await screen.findByText(/was built for an older Quilltap plugin contract/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Upgrade' })).toBeDisabled()
  })

  it('notes a newer version that needs a newer Quilltap beside the one it offers', async () => {
    stubPluginRoutes([{ ...UPGRADE, newerNeedsQuilltap: { version: '1.2.0', needsQuilltapVersion: 'plugin contract 2' } }])
    renderWithQuery(<PluginsTab />)

    fireEvent.click(await screen.findByRole('button', { name: /Upgrades \(1\)/ }))

    expect(await screen.findByText(/Version 1\.2\.0 needs a newer Quilltap \(plugin contract 2\)/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Upgrade' })).toBeEnabled()
  })

  it('gives a plugin refused at load its own card with the reason and an Uninstall button', async () => {
    const message = '@acme/qtap-plugin-old was built for an older Quilltap plugin contract. Rebuild it against @quilltap/plugin-sdk (contract 1).'
    stubPluginRoutes([], [{ name: '@acme--qtap-plugin-old', error: message, source: 'npm', packageName: '@acme/qtap-plugin-old' }])
    renderWithQuery(<PluginsTab />)

    expect(await screen.findByText(message)).toBeInTheDocument()
    expect(screen.getByText('@acme/qtap-plugin-old')).toBeInTheDocument()
    expect(screen.getByText('Not loaded')).toBeInTheDocument()
    // One for the loaded npm plugin, one for the refused one.
    expect(screen.getAllByRole('button', { name: 'Uninstall' })).toHaveLength(2)
  })

  describe('Uninstall asks first (#613)', () => {
    it('sends nothing when the confirmation is cancelled', async () => {
      jest.mocked(showConfirmation).mockResolvedValue(false)
      const spy = stubPluginRoutes()
      renderWithQuery(<PluginsTab />)

      fireEvent.click(await screen.findByRole('button', { name: 'Uninstall' }))

      await waitFor(() => expect(showConfirmation).toHaveBeenCalledWith(
        expect.objectContaining({ confirmLabel: 'Uninstall plugin', tone: 'danger' }),
      ))
      expect(callsTo(spy, '/api/v1/plugins?action=uninstall')).toBe(0)
    })

    it('uninstalls once the red button is pressed', async () => {
      jest.mocked(showConfirmation).mockResolvedValue(true)
      const spy = stubPluginRoutes()
      renderWithQuery(<PluginsTab />)

      fireEvent.click(await screen.findByRole('button', { name: 'Uninstall' }))

      await waitFor(() => expect(callsTo(spy, '/api/v1/plugins?action=uninstall')).toBe(1), { timeout: 4000 })
      const call = spy.mock.calls.find((c) => urlOf(c[0]) === '/api/v1/plugins?action=uninstall')
      expect(JSON.parse(String((call?.[1] as RequestInit).body))).toEqual({ packageName: 'qtap-plugin-demo' })
    })
  })

  describe('the breaking-changes banner (#605)', () => {
    const MAJOR = { ...UPGRADE, latestVersion: '2.0.0', isNonBreaking: false }

    it('is absent when the only major upgrade cannot be installed', async () => {
      stubPluginRoutes([{ ...MAJOR, needsQuilltapVersion: '>=99.0.0' }])
      renderWithQuery(<PluginsTab />)

      fireEvent.click(await screen.findByRole('button', { name: /^Upgrades/ }))
      expect(await screen.findByText(/Needs a newer Quilltap/)).toBeInTheDocument()
      expect(screen.queryByText('Breaking Changes Available')).toBeNull()
    })

    it('is shown for an installable major upgrade', async () => {
      stubPluginRoutes([MAJOR])
      renderWithQuery(<PluginsTab />)

      fireEvent.click(await screen.findByRole('button', { name: /Upgrades \(1\)/ }))
      expect(await screen.findByText('Breaking Changes Available')).toBeInTheDocument()
    })
  })

  describe('the note about plugin changes (#573)', () => {
    it('says a plugin loads when installed and asks for no restart', async () => {
      stubPluginRoutes()
      renderWithQuery(<PluginsTab />)

      const note = (await screen.findByText('Note about plugin changes')).closest('div') as HTMLElement
      expect(note).toHaveTextContent(/the moment it is installed/)
      expect(note).toHaveTextContent(/refresh/)
      expect(note).not.toHaveTextContent(/restart/i)
    })

    it('names no authentication or database plugins on a hosted Quilltap', async () => {
      stubPluginRoutes([], [], { isHosted: true })
      renderWithQuery(<PluginsTab />)

      await screen.findByText('Note about plugin changes')
      expect(screen.queryByText(/Hosted deployment/)).not.toBeInTheDocument()
      expect(screen.queryByText(/authentication or database/)).not.toBeInTheDocument()
    })
  })

  describe('a plugin that failed to load (#586)', () => {
    const loadError = 'Failed to load plugin module: the cogs are jammed'

    it('is shown as failed, with the reason, not as enabled', async () => {
      stubPluginRoutes([], [], { plugin: { loadErrors: [loadError] } })
      renderWithQuery(<PluginsTab />)

      expect(await screen.findByText(loadError)).toBeInTheDocument()
      expect(screen.getByText('Failed to load')).toBeInTheDocument()
      expect(screen.queryByText('Enabled', { selector: '.qt-badge-success, [class*="badge"]' })).not.toBeInTheDocument()
    })

    it('counts among the errors', async () => {
      stubPluginRoutes([], [], { plugin: { loadErrors: [loadError] } })
      renderWithQuery(<PluginsTab />)

      await screen.findByText(loadError)
      const errors = screen.getByText('Errors').nextElementSibling as HTMLElement
      expect(errors).toHaveTextContent('1')
    })

    it('leaves a plugin that loaded shown as enabled, counted as no error', async () => {
      stubPluginRoutes([], [], { plugin: { loadErrors: [] } })
      renderWithQuery(<PluginsTab />)

      await screen.findByRole('switch', { name: `Enable ${PLUGIN.name}` })
      expect(screen.queryByText('Failed to load')).not.toBeInTheDocument()
      expect(screen.getByText('Errors').nextElementSibling).toHaveTextContent('0')
    })
  })

  describe('an update check that could not reach npm (#587)', () => {
    it('says which plugin could not be checked, and not that all are up to date', async () => {
      stubPluginRoutes([], [], {
        failed: [{ packageName: 'qtap-plugin-demo', pluginTitle: 'Demo Plugin', currentVersion: '1.0.0', error: 'Could not read qtap-plugin-demo from the npm registry' }],
      })
      renderWithQuery(<PluginsTab />)

      fireEvent.click(await screen.findByRole('button', { name: /^Upgrades/ }))

      expect(await screen.findByText(/Could not read qtap-plugin-demo from the npm registry/)).toBeInTheDocument()
      expect(screen.queryByText('All Plugins Up to Date')).not.toBeInTheDocument()
    })

    it('says the check failed when the check itself fails, not that all are up to date', async () => {
      stubPluginRoutes([], [], { checkStatus: 500 })
      renderWithQuery(<PluginsTab />)

      fireEvent.click(await screen.findByRole('button', { name: /^Upgrades/ }))

      expect(await screen.findByText('The Update Check Went Astray')).toBeInTheDocument()
      expect(screen.queryByText('All Plugins Up to Date')).not.toBeInTheDocument()
    })

    it('still says all are up to date when every plugin was checked and none is newer', async () => {
      stubPluginRoutes()
      renderWithQuery(<PluginsTab />)

      fireEvent.click(await screen.findByRole('button', { name: /^Upgrades/ }))

      expect(await screen.findByText('All Plugins Up to Date')).toBeInTheDocument()
    })
  })

  describe('the Upgrades count (#577)', () => {
    const older = 'qtap-plugin-old has no Quilltap contract stamp in its package.json.'

    it('counts only the versions that can be installed', async () => {
      stubPluginRoutes([
        UPGRADE,
        { ...UPGRADE, packageName: 'qtap-plugin-old', pluginTitle: 'Old', builtForOlderContract: older },
        { ...UPGRADE, packageName: 'qtap-plugin-new', pluginTitle: 'New', needsQuilltapVersion: 'plugin contract 2' },
      ])
      renderWithQuery(<PluginsTab />)

      expect(await screen.findByRole('button', { name: 'Upgrades (1)' })).toBeInTheDocument()
      expect(screen.getByText('Upgrades', { selector: 'p' }).nextElementSibling).toHaveTextContent('1')
    })

    it('shows no count when no version can be installed, but still lists them', async () => {
      stubPluginRoutes([{ ...UPGRADE, builtForOlderContract: older }])
      renderWithQuery(<PluginsTab />)

      fireEvent.click(await screen.findByRole('button', { name: /^Upgrades/ }))
      // The check has answered once its row is on screen; only then is the label settled.
      expect(await screen.findByText(new RegExp(older))).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Upgrades' })).toBeInTheDocument()
      expect(screen.getByText('Upgrades', { selector: 'p' }).nextElementSibling).toHaveTextContent('0')
    })
  })

  describe('Browse: an install with no version (#576)', () => {
    const GEARBOX = { name: 'qtap-plugin-gearbox', version: '1.2.0', description: 'Gears', keywords: [], updated: '', score: 1 }

    async function installFromBrowse() {
      renderWithQuery(<PluginsTab />)
      fireEvent.click(await screen.findByRole('button', { name: /Browse npm/ }))
      fireEvent.click(screen.getByRole('button', { name: 'Search' }))
      fireEvent.click(await screen.findByRole('button', { name: 'Install' }))
    }

    beforeEach(() => {
      jest.mocked(showErrorToast).mockClear()
      jest.mocked(showInfoToast).mockClear()
      jest.mocked(showSuccessToast).mockClear()
    })

    it('says, in its own words, that a would-be downgrade was declined', async () => {
      stubPluginRoutes([], [], {
        searchResults: [GEARBOX],
        install: {
          status: 409,
          body: {
            error: 'qtap-plugin-gearbox 1.3.0 is installed, which is newer than 1.2.0, the newest version this Quilltap can install.',
            details: { code: 'WOULD_DOWNGRADE', installedVersion: '1.3.0', newestVersion: '1.2.0' },
          },
        },
      })
      await installFromBrowse()

      await waitFor(() => expect(showErrorToast).toHaveBeenCalledTimes(1))
      expect(jest.mocked(showErrorToast).mock.calls[0][0]).toBe(
        'qtap-plugin-gearbox 1.3.0 already graces the shelf, a newer edition than 1.2.0, the finest this establishment can run. ' +
          'The House declines to step backwards unbidden, and not a cog was disturbed.',
      )
      expect(showSuccessToast).not.toHaveBeenCalled()
    })

    it('says nothing changed when the installed version already is the newest', async () => {
      stubPluginRoutes([], [], {
        searchResults: [GEARBOX],
        install: { status: 200, body: { success: true, unchanged: true, message: 'already installed', plugin: { name: 'qtap-plugin-gearbox', version: '1.2.0' } } },
      })
      await installFromBrowse()

      await waitFor(() => expect(showInfoToast).toHaveBeenCalledTimes(1))
      expect(jest.mocked(showInfoToast).mock.calls[0][0]).toBe(
        'qtap-plugin-gearbox 1.2.0 is already on the shelf, and no fresher edition fit for this establishment exists. Not a cog was turned.',
      )
      expect(showSuccessToast).not.toHaveBeenCalled()
    })

    it('keeps the server\'s message for any other refusal', async () => {
      stubPluginRoutes([], [], { searchResults: [GEARBOX], install: { status: 400, body: { error: 'Kept version 1.0.0: boom' } } })
      await installFromBrowse()

      await waitFor(() => expect(showErrorToast).toHaveBeenCalledWith('Kept version 1.0.0: boom'))
    })
  })
})
