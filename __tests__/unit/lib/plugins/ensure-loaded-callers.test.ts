/**
 * Every file under `lib/` and `server/` that creates a provider instance from
 * the registries must call `ensurePluginsLoaded()` so a failed start-up load
 * is retried on demand (#1464).
 */

import { defineFence, type Hit } from '../../../helpers/fence'

const PROVIDER_CREATION_CALL =
  /(?<![.\w$])createImageProvider\(|providerRegistry\.(?:createLLMProvider|createImageProvider|createEmbeddingProvider|validateApiKey)\(|searchProviderRegistry\.validateApiKey\(/g
const ENSURE_LOADED_CALL = /\bensurePluginsLoaded\(/

function lineAt(code: string, index: number): number {
  let line = 1
  for (let i = 0; i < index; i++) {
    if (code.charCodeAt(i) === 10) line++
  }
  return line
}

defineFence({
  name: 'ensurePluginsLoaded callers gate (#1464, #1470)',
  door: 'await ensurePluginsLoaded() (lib/plugins/ensure-loaded.ts) before creating or validating a provider',
  roots: ['lib', 'server'],
  extensions: ['.ts'],
  sees: [
    'lib/image-gen/image-attempt.ts',
    'lib/plugins/provider-door.ts',
    'server/routes/v1/images/route.ts',
  ],
  find(file): Hit[] {
    if (ENSURE_LOADED_CALL.test(file.code)) return []
    const hits: Hit[] = []
    PROVIDER_CREATION_CALL.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = PROVIDER_CREATION_CALL.exec(file.code)) !== null) {
      hits.push({ line: lineAt(file.code, match.index), text: match[0] })
    }
    return hits
  },
  allowed: {
    'lib/plugins/provider-registry.ts': 'the provider registry itself defines and delegates the provider creation methods',
    'lib/plugins/provider-validation.ts': 'its one caller, probeChatConnection in provider-door.ts, waits for the plugins first; importing the door here closes an import cycle through connection-profiles.repository.ts',
    'lib/profiles/routes/descriptors.ts': 'synchronous providerRefusal check called from runChecks in lib/profiles/routes/profile-route-factory.ts, which awaits ensurePluginsLoaded() first',
  },
  catches: [
    'const p = createImageProvider(profile.provider)',
    'const p = providerRegistry.createEmbeddingProvider(name, url)',
    'const ok = await providerRegistry.validateApiKey(provider, apiKey, baseUrl)',
    'const ok = await searchProviderRegistry.validateApiKey(provider, apiKey, baseUrl)',
  ],
  passes: [
    'await ensurePluginsLoaded(); const p = createImageProvider(profile.provider)',
  ],
})
