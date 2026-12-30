/**
 * Every file under `lib/` and `server/` that creates a provider instance from
 * the registries must call `ensurePluginsLoaded()` so a failed start-up load
 * is retried on demand (#1464).
 */

import { defineFence, type Hit } from '../../../helpers/fence'

const PROVIDER_CREATION_CALL =
  /(?<![.\w$])createImageProvider\(|providerRegistry\.(?:createLLMProvider|createImageProvider|createEmbeddingProvider)\(/g
const ENSURE_LOADED_CALL = /\bensurePluginsLoaded\(/

function lineAt(code: string, index: number): number {
  let line = 1
  for (let i = 0; i < index; i++) {
    if (code.charCodeAt(i) === 10) line++
  }
  return line
}

defineFence({
  name: 'ensurePluginsLoaded callers gate (#1464)',
  door: 'await ensurePluginsLoaded() (lib/plugins/ensure-loaded.ts) before creating a provider',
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
    'lib/profiles/routes/descriptors.ts': 'synchronous providerRefusal check on image profiles; left by #1464',
  },
  catches: [
    'const p = createImageProvider(profile.provider)',
    'const p = providerRegistry.createEmbeddingProvider(name, url)',
  ],
  passes: [
    'await ensurePluginsLoaded(); const p = createImageProvider(profile.provider)',
  ],
})
