/**
 * @jest-environment node
 *
 * `POST /api/v1/plugins/[name]?action=set-config` refuses a configuration
 * that does not fit the plugin's schema with a category answer (S9.P7):
 * `error` is the label "Validation failed", `message` the field sentences,
 * `details` the same sentences as a list. A client reading it through
 * `apiErrorMessage` shows what was wrong rather than the label.
 *
 * The plugin and its fields are invented.
 */

import { POST } from '@/app/api/v1/plugins/[name]/route'
import { pluginRegistry } from '@/lib/plugins/registry'
import { getServerSession } from '@/lib/auth/session'
import { getRepositories, getRepositoriesSafe } from '@/lib/repositories/factory'
import { ApiFetchError, apiErrorMessage } from '@/lib/query/fetcher'
import { createMockRepositoryContainer, setupAuthMocks } from '../lib/fixtures/mock-repositories'

jest.mock('@/lib/plugins/registry', () => ({ pluginRegistry: { has: jest.fn(), get: jest.fn() } }))

const mockRepos = createMockRepositoryContainer() as any
mockRepos.pluginConfigs.upsertForPlugin = jest.fn()
const PLUGIN = 'qtap-plugin-weather-vane'

function setConfig(config: Record<string, unknown>) {
  const url = `http://localhost/api/v1/plugins/${PLUGIN}?action=set-config`
  const request = { url, nextUrl: new URL(url), method: 'POST', headers: new Headers(), json: async () => ({ config }) } as any
  return (POST as any)(request, { params: Promise.resolve({ name: PLUGIN }) }) as Promise<Response>
}

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(getRepositories).mockReturnValue(mockRepos)
  jest.mocked(getRepositoriesSafe).mockResolvedValue(mockRepos)
  setupAuthMocks(getServerSession as unknown as Parameters<typeof setupAuthMocks>[0], mockRepos)
  jest.mocked(pluginRegistry.has).mockReturnValue(true)
  jest.mocked(pluginRegistry.get).mockReturnValue({
    manifest: {
      name: PLUGIN,
      configSchema: [
        { key: 'gustLimit', type: 'number', min: 1, max: 10 },
        { key: 'units', type: 'select', options: ['knots', 'beaufort'] },
      ],
    },
  } as never)
})

it('a configuration that does not fit answers the label, the sentences and the list', async () => {
  const response = await setConfig({ gustLimit: 40, units: 'furlongs' })

  expect(response.status).toBe(400)
  const body = await response.json()
  expect(body).toEqual({
    error: 'Validation failed',
    message: 'gustLimit: value must be at most 10; units: invalid option',
    details: ['gustLimit: value must be at most 10', 'units: invalid option'],
  })
  expect(mockRepos.pluginConfigs.upsertForPlugin).not.toHaveBeenCalled()

  // What the configuration dialog shows (it reads the failure with apiErrorMessage).
  const failure = new ApiFetchError('Request failed: 400', 400, body)
  expect(apiErrorMessage(failure, 'Failed to save configuration')).toBe(
    'gustLimit: value must be at most 10; units: invalid option',
  )
})
