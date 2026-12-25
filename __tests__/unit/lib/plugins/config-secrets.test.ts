/**
 * Plugin config secrets: password-typed and `secret: true` fields are
 * redacted; an unresolvable manifest withholds everything; the MCP plugin's
 * `servers` blob is declared secret.
 */

import fs from 'fs'
import path from 'path'

jest.mock('@/lib/logger', () => {
  const l: any = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  l.child = jest.fn(() => l)
  return { logger: l }
})

jest.mock('@/lib/plugins/registry', () => ({
  getPlugin: jest.fn(),
}))

import { getPlugin } from '@/lib/plugins/registry'
import {
  isSecretConfigField,
  maskPluginConfigSecrets,
  secretKeysOfConfigSchema,
  redactPluginConfigSecrets,
} from '@/lib/plugins/config-secrets'
import { STORED_SECRET_PLACEHOLDER, isStoredSecretPlaceholder } from '@/lib/plugins/stored-secret'
import { ConfigSchemaSchema } from '@/lib/schemas/plugin-manifest'

describe('config secrets', () => {
  it('treats password fields and secret-flagged fields as secret', () => {
    expect(isSecretConfigField({ key: 'a', type: 'password' })).toBe(true)
    expect(isSecretConfigField({ key: 'b', type: 'textarea', secret: true })).toBe(true)
    expect(isSecretConfigField({ key: 'c', type: 'textarea', secret: false })).toBe(false)
    expect(isSecretConfigField({ key: 'd', type: 'text' })).toBe(false)
    expect(isSecretConfigField(null)).toBe(false)
  })

  it('keeps the secret flag through the manifest schema', () => {
    const parsed = ConfigSchemaSchema.parse({ key: 'servers', label: 'Servers', type: 'textarea', secret: true })
    expect(parsed.secret).toBe(true)
  })

  it('collects secret keys from a schema', () => {
    expect(
      [...secretKeysOfConfigSchema([
        { key: 'a', type: 'password' },
        { key: 'b', type: 'textarea', secret: true },
        { key: 'c', type: 'number' },
      ])].sort()
    ).toEqual(['a', 'b'])
    expect(secretKeysOfConfigSchema(undefined).size).toBe(0)
  })

  it('redacts secret keys and names them', () => {
    ;(getPlugin as jest.Mock).mockReturnValue({
      manifest: { configSchema: [{ key: 'servers', type: 'textarea', secret: true }] },
    })
    expect(redactPluginConfigSecrets('qtap-plugin-mcp', { servers: '[...]', autoReconnect: true })).toEqual({
      config: { autoReconnect: true },
      redactedKeys: ['servers'],
    })
  })

  it('withholds everything when the manifest is unavailable', () => {
    ;(getPlugin as jest.Mock).mockReturnValue(null)
    expect(redactPluginConfigSecrets('gone', { x: 1 })).toEqual({ config: {}, redactedKeys: ['*'] })
  })

  it('the MCP plugin declares its servers field secret, and carries the host version', () => {
    const dir = path.join(process.cwd(), 'plugins/dist/qtap-plugin-mcp')
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf-8'))
    const host = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf-8'))
    expect(secretKeysOfConfigSchema(manifest.configSchema).has('servers')).toBe(true)
    expect(manifest.version).toBe(host.version.replace(/-.*$/, ''))
  })
})

describe('maskPluginConfigSecrets: a config as the API answers it', () => {
  const schema = [
    { key: 'ledger', type: 'textarea', secret: true, default: '[]' },
    { key: 'passkey', type: 'password' },
    { key: 'depth', type: 'number', secret: true, default: 3 },
    { key: 'note', type: 'text' },
  ]
  const defaults = { ledger: '[]', depth: 3, region: 'north' }

  it('answers a placeholder for each secret that holds a value, and names the keys', () => {
    expect(
      maskPluginConfigSecrets(schema, { ledger: '[{"token":"x"}]', passkey: 'tench', depth: 9, note: 'plain' }, defaults)
    ).toEqual({
      config: { ledger: STORED_SECRET_PLACEHOLDER, passkey: STORED_SECRET_PLACEHOLDER, depth: STORED_SECRET_PLACEHOLDER, note: 'plain' },
      maskedKeys: ['ledger', 'passkey', 'depth'],
    })
  })

  it('answers a blank and the plugin default as they are', () => {
    const config = { ledger: '[]', passkey: '', depth: 3, note: '' }
    expect(maskPluginConfigSecrets(schema, config, defaults)).toEqual({ config, maskedKeys: [] })
    expect(maskPluginConfigSecrets(schema, { passkey: null }, defaults).maskedKeys).toEqual([])
  })

  it('treats a key the schema does not declare as a secret, unless it is the plugin default', () => {
    expect(maskPluginConfigSecrets(schema, { region: 'north', oldToken: 'semaphore' }, defaults)).toEqual({
      config: { region: 'north', oldToken: STORED_SECRET_PLACEHOLDER },
      maskedKeys: ['oldToken'],
    })
    expect(maskPluginConfigSecrets(schema, { region: 'south' }, defaults).maskedKeys).toEqual(['region'])
  })

  it('with no schema at all, shows nothing that is stored', () => {
    expect(maskPluginConfigSecrets(undefined, { anything: 'x' }).config).toEqual({ anything: STORED_SECRET_PLACEHOLDER })
  })

  it('the placeholder is recognised only as itself', () => {
    expect(isStoredSecretPlaceholder(STORED_SECRET_PLACEHOLDER)).toBe(true)
    for (const other of ['', 'masked', undefined, null, 0, { value: STORED_SECRET_PLACEHOLDER }]) {
      expect(isStoredSecretPlaceholder(other)).toBe(false)
    }
  })
})
