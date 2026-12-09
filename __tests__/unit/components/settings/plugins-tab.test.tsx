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

jest.mock('@/lib/toast', () => ({
  showSuccessToast: jest.fn(),
  showErrorToast: jest.fn(),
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

function stubPluginRoutes(upgrades: unknown[] = [], loadErrors: unknown[] = []) {
  let enabled = true
  return jest
    .spyOn(global as unknown as { fetch: typeof fetch }, 'fetch')
    .mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = urlOf(input)
      if (url === '/api/v1/system/deployment') return json({ isHosted: false })
      if (url === '/api/v1/plugins?action=check-upgrades') return json({ upgrades, lastChecked: '2026-11-27T00:00:00Z' })
      if (url === '/api/v1/plugins?action=install' && init?.method === 'POST') return json({ message: 'Plugin installed successfully' })
      if (url === '/api/v1/plugins') {
        return json({
          plugins: [{ ...PLUGIN, enabled }],
          stats: { total: 1, enabled: enabled ? 1 : 0, disabled: enabled ? 0 : 1, errors: loadErrors.length, initialized: true },
          errors: loadErrors,
        })
      }
      if (url.startsWith('/api/v1/plugins/') && init?.method === 'PUT') {
        enabled = JSON.parse(String(init.body)).enabled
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

    fireEvent.click(await screen.findByRole('button', { name: /Upgrades \(1\)/ }))

    expect(await screen.findByText(/Needs a newer Quilltap \(>=99\.0\.0\)/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Upgrade' })).toBeDisabled()
  })

  it('shows a version built for an older plugin contract without offering it', async () => {
    const message = 'qtap-plugin-demo was built for an older Quilltap plugin contract. Rebuild it against @quilltap/plugin-sdk (contract 1).'
    stubPluginRoutes([{ ...UPGRADE, builtForOlderContract: message }])
    renderWithQuery(<PluginsTab />)

    fireEvent.click(await screen.findByRole('button', { name: /Upgrades \(1\)/ }))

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
})
