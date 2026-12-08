/**
 * The plugin contract's manifest, stamps and export shapes
 * (refactor-4-17-plugin-contract.md §5.3–§5.5, §7 Phase 5).
 *
 * - **#480**: the manifest type is inferred from the schema, so a manifest
 *   that type-checks is one the schema accepts, and the four values the old
 *   hand-written type allowed and the schema refused now fail both (each
 *   `@ts-expect-error` below is checked by `npm run typecheck:tests`).
 * - **#479**: a module exporting only `scoringPlugin` (the shape the old SDK
 *   documented and the host never loaded) satisfies no capability.
 * - The contract stamp: `stampManifest`, `stampPackageJson` and the three
 *   refusals of `assessContract`.
 */

import {
  assessContract,
  checkExportShape,
  CONTRACT_VERSION,
  PluginManifestSchema,
  safeValidateManifest,
  SDK_VERSION,
  stampManifest,
  stampPackageJson,
  type PluginManifestInput,
} from '@quilltap/plugin-sdk'

/** Every top-level field the contract-1 manifest has, filled. */
const full = {
  $schema: '../../../public/schemas/plugin-manifest.schema.json',
  contract: 1,
  sdkVersion: '1.0.0',
  name: '@example/qtap-plugin-everything',
  title: 'Everything',
  description: 'A manifest with every field',
  version: '2.3.4',
  author: { name: 'Example Author', email: 'author@example.com', url: 'https://example.com' },
  license: 'MIT',
  main: 'index.js',
  homepage: 'https://example.com/plugin',
  repository: { type: 'git', url: 'https://example.com/plugin.git', directory: 'plugin' },
  bugs: { url: 'https://example.com/plugin/issues', email: 'bugs@example.com' },
  capabilities: [
    'LLM_PROVIDER',
    'EMBEDDING_PROVIDER',
    'IMAGE_PROVIDER',
    'TOOL_PROVIDER',
    'SEARCH_PROVIDER',
    'MODERATION_PROVIDER',
    'SYSTEM_PROMPT',
    'API_ROUTES',
  ],
  apiRoutes: [{ path: '/api/plugin/everything', methods: ['GET', 'POST'], handler: 'routes/everything.js', requiresAuth: false, description: 'x' }],
  configSchema: [
    { key: 'apiBase', label: 'API base', type: 'url', required: false, description: 'Where to call' },
    { key: 'token', label: 'Token', type: 'text', secret: true, pattern: '^[a-z]+$' },
    { key: 'limit', label: 'Limit', type: 'number', min: 1, max: 10, default: 5 },
    { key: 'mode', label: 'Mode', type: 'select', options: [{ label: 'Fast', value: 'fast' }] },
  ],
  defaultConfig: { limit: 5 },
  providerConfig: {
    providerName: 'EVERYTHING',
    displayName: 'Everything',
    description: 'Every provider field',
    abbreviation: 'EVR',
    requiresApiKey: false,
    acceptsApiKey: true,
    requiresBaseUrl: true,
    runsLocally: true,
    maxOutputTokens: 8192,
    apiKeyLabel: 'Key',
    baseUrlLabel: 'Server',
    baseUrlDefault: 'http://localhost:8080',
    capabilities: { chat: true, imageGeneration: true, embeddings: true, webSearch: false },
    attachmentSupport: { supported: true, mimeTypes: ['image/png'], description: 'Images' },
  },
  toolConfig: { toolName: 'everything_tool', displayName: 'Everything', description: 'A tool', requiresConfiguration: false, enabledByDefault: true },
  searchProviderConfig: {
    providerName: 'EVERYTHING_SEARCH',
    displayName: 'Everything Search',
    description: 'Search',
    abbreviation: 'EVS',
    requiresApiKey: true,
    apiKeyLabel: 'Key',
    requiresBaseUrl: false,
    baseUrlDefault: 'https://search.example.com',
  },
  moderationProviderConfig: {
    providerName: 'EVERYTHING_MOD',
    displayName: 'Everything Moderation',
    description: 'Moderation',
    abbreviation: 'EVM',
    requiresApiKey: true,
    requiresBaseUrl: false,
  },
  systemPromptConfig: { promptCount: 2, description: 'Prompts', tags: ['x'] },
  permissions: { fileSystem: ['cache'], network: ['example.com'], environment: ['HOME'], database: false, userData: false },
  keywords: ['everything'],
  icon: 'icon.svg',
  screenshots: ['shot.png'],
  category: 'PROVIDER',
  enabledByDefault: true,
  status: 'BETA',
} satisfies PluginManifestInput

describe('the manifest type and schema agree (#480)', () => {
  it('a manifest with every field the type allows passes the schema', () => {
    const result = safeValidateManifest(full)
    expect(result.success).toBe(true)
  })

  it('a minimal manifest the type allows passes, with its defaults applied', () => {
    const minimal = {
      name: 'qtap-plugin-minimal',
      title: 'Minimal',
      description: 'The least a manifest needs',
      version: '1.0.0',
      author: 'Someone',
    } satisfies PluginManifestInput
    const parsed = PluginManifestSchema.parse(minimal)
    expect(parsed).toMatchObject({ license: 'MIT', main: 'index.js', capabilities: [], keywords: [] })
  })

  it('the four values the old type allowed are refused by both', () => {
    const base = { name: 'qtap-plugin-x', title: 'X', description: 'x', version: '1.0.0', author: 'A' } satisfies PluginManifestInput

    // @ts-expect-error UTILITY was never a capability the host loads
    const utility: PluginManifestInput = { ...base, capabilities: ['UTILITY'] }
    // @ts-expect-error AUTH_PROVIDER was never a capability the host loads
    const auth: PluginManifestInput = { ...base, capabilities: ['AUTH_PROVIDER'] }
    // @ts-expect-error 'UI' is not a category
    const ui: PluginManifestInput = { ...base, category: 'UI' }
    // @ts-expect-error 'EXPERIMENTAL' is not a status
    const experimental: PluginManifestInput = { ...base, status: 'EXPERIMENTAL' }
    const fileSystem = {
      ...base,
      // @ts-expect-error fileSystem is a list of paths, not a switch
      permissions: { fileSystem: true, network: [], environment: [], database: false, userData: false },
    } satisfies PluginManifestInput

    for (const manifest of [utility, auth, ui, experimental, fileSystem]) {
      expect(safeValidateManifest(manifest).success).toBe(false)
    }
  })

  it('contract 0 fields are refused', () => {
    const base = { name: 'qtap-plugin-x', title: 'X', description: 'x', version: '1.0.0', author: 'A' }
    for (const extra of [
      { compatibility: { quilltapVersion: '>=4.0.0' } },
      { typescript: true },
      { sandboxed: true },
      { requiresRestart: false },
      { capabilities: ['THEME'] },
    ]) {
      expect({ extra, ok: safeValidateManifest({ ...base, ...extra }).success }).toEqual({ extra, ok: false })
    }
  })
})

describe('export shapes (#479)', () => {
  const scoringOnly = {
    scoringPlugin: {
      metadata: { providerName: 'SCORER', displayName: 'Scorer', description: 'x', abbreviation: 'SCR' },
      config: { requiresApiKey: true, requiresBaseUrl: false },
      createScoringProvider: () => ({ score: async () => ({ results: [] }) }),
    },
  }

  it('a module exporting only scoringPlugin satisfies no capability', () => {
    expect(checkExportShape('MODERATION_PROVIDER', scoringOnly)).toEqual({
      ok: false,
      error: 'MODERATION_PROVIDER needs an exported `moderationPlugin` object; the module has none.',
    })
    expect(checkExportShape('LLM_PROVIDER', scoringOnly).ok).toBe(false)
  })

  it('a moderation plugin is read from moderationPlugin', () => {
    const moderationModule = {
      moderationPlugin: {
        metadata: { providerName: 'MOD', displayName: 'Mod', description: 'x', abbreviation: 'MOD' },
        config: { requiresApiKey: true, requiresBaseUrl: false },
        moderate: async () => ({ flagged: false, categories: [] }),
      },
    }
    expect(checkExportShape('MODERATION_PROVIDER', moderationModule)).toEqual({ ok: true })
  })

  it('a provider capability needs its part', () => {
    const provider = {
      metadata: { providerName: 'P', displayName: 'P', description: 'x', abbreviation: 'PP' },
      config: { requiresApiKey: false, requiresBaseUrl: false },
      validateApiKey: async () => true,
      text: { createProvider: () => ({}), getAvailableModels: async () => [] },
    }
    expect(checkExportShape('LLM_PROVIDER', { plugin: provider })).toEqual({ ok: true })
    expect(checkExportShape('IMAGE_PROVIDER', { plugin: provider })).toEqual({
      ok: false,
      error: 'IMAGE_PROVIDER: `plugin.image` is missing.',
    })
    expect(checkExportShape('LLM_PROVIDER', { default: { plugin: provider } })).toEqual({ ok: true })
  })

  it('a tool plugin needs the four methods the host calls', () => {
    const tool = {
      metadata: { toolName: 't', displayName: 'T', description: 'x' },
      getToolDefinitions: async () => [],
      executeByName: async () => ({ success: true }),
      validateInput: () => true,
    }
    expect(checkExportShape('TOOL_PROVIDER', { plugin: tool })).toEqual({
      ok: false,
      error: 'TOOL_PROVIDER: `plugin.formatResults` must be a function.',
    })
    expect(checkExportShape('TOOL_PROVIDER', { plugin: { ...tool, formatResults: () => '' } })).toEqual({ ok: true })
  })

  it('API_ROUTES has no export to check', () => {
    expect(checkExportShape('API_ROUTES', {})).toEqual({ ok: true })
  })
})

describe('the contract stamp', () => {
  it('stampManifest and stampPackageJson write the contract and the SDK version', () => {
    expect(stampManifest({ name: 'qtap-plugin-x' })).toEqual({ name: 'qtap-plugin-x', contract: CONTRACT_VERSION, sdkVersion: SDK_VERSION })
    expect(stampPackageJson({ name: 'qtap-plugin-x', quilltap: { other: true } })).toEqual({
      name: 'qtap-plugin-x',
      quilltap: { other: true, contract: CONTRACT_VERSION, sdkVersion: SDK_VERSION },
    })
  })

  it('a stamped manifest passes', () => {
    expect(assessContract(stampManifest({ name: 'qtap-plugin-x' }))).toEqual({ ok: true })
  })

  it('an unstamped manifest is refused with the package and contract named', () => {
    const answer = assessContract({ name: 'qtap-plugin-old' })
    expect(answer).toMatchObject({ ok: false, code: 'CONTRACT_MISSING' })
    expect(!answer.ok && answer.message).toMatch(/qtap-plugin-old.*@quilltap\/plugin-sdk \(contract 1\)/)
  })

  it('another contract is refused, newer and older', () => {
    const newer = assessContract({ name: 'qtap-plugin-x', contract: CONTRACT_VERSION + 1, sdkVersion: '2.0.0' })
    expect(newer).toMatchObject({ ok: false, code: 'CONTRACT_MISMATCH' })
    expect(!newer.ok && newer.message).toMatch(/Update Quilltap\.$/)
    const older = assessContract({ name: 'qtap-plugin-x', contract: 0 })
    expect(!older.ok && older.message).toMatch(/Rebuild it against @quilltap\/plugin-sdk 1\.x\.$/)
  })

  it('an SDK newer than the host lends is refused; an older one passes', () => {
    expect(assessContract({ name: 'qtap-plugin-x', contract: 1, sdkVersion: '1.4.0' }, '1.3.9')).toMatchObject({
      ok: false,
      code: 'SDK_TOO_NEW',
    })
    expect(assessContract({ name: 'qtap-plugin-x', contract: 1, sdkVersion: '1.3.0' }, '1.3.9')).toEqual({ ok: true })
  })
})
