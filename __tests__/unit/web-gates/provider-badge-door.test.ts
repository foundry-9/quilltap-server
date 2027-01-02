/**
 * One provider badge (refactor-4-17-profile-kernel.md §5.6, §7).
 *
 * A provider's mark and pill are drawn only by `web/src/app/ui/provider-icon.ts`,
 * from the plugin catalogue (`provider-icon.spec.ts` tests that). The host keeps
 * no table of provider colours, labels or abbreviations, has no per-provider
 * badge class, and reads a plugin's `colors` nowhere.
 */

import { defineFence } from '../../helpers/fence'

const BADGE = 'web/src/app/ui/provider-icon.ts'

const TREE = {
  door: `ProviderIcon or ProviderBadge (${BADGE}), which read the plugin catalogue`,
  roots: ['lib', 'server', 'web/src'],
  extensions: ['.ts', '.css'],
  sees: [BADGE, 'lib/schemas/plugin-manifest.ts', 'web/src/styles.css'],
} as const

defineFence({
  ...TREE,
  name: 'a badge class for one provider',
  find: /qt-badge-provider-/,
  catches: ['const badge = `qt-badge-provider-${provider}`', '.qt-badge-provider-openai { color: red }'],
  passes: ['const badge = "qt-badge-provider"'],
})

defineFence({
  ...TREE,
  name: "a table of the providers' colours, labels or abbreviations",
  find: /\b(?:PROVIDER_DEFAULTS|PROVIDER_BADGES|PROVIDER_BADGE_CLASSES)\b/,
  catches: ["const PROVIDER_BADGES = { OPENAI: 'OAI' }"],
  passes: ['const providers = injectProviders()'],
})

defineFence({
  ...TREE,
  name: "a plugin's colors read",
  // `.colors` as a property read, not a `...colors` spread (the tag editor's own colours).
  find: /(?<!\.\.)\.colors\b|\bcolors\.(?:bg|text|icon)\b/,
  catches: ['const { bg } = plugin.colors', 'const style = colors.bg'],
  passes: ['const next = { ...colors, [tag]: colour }'],
})
