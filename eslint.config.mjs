import { readFileSync } from 'node:fs'
import { defineConfig } from 'eslint/config'
import nextVitals from 'eslint-config-next/core-web-vitals'
import pluginQuery from '@tanstack/eslint-plugin-query'
import angular from 'angular-eslint'
import quilltapPlugin from './eslint-quilltap-plugin.js'

// ── The layer map ──────────────────────────────────────────────────────────
// Generated from architecture/layers.json and architecture/baseline.json
// (refactor-4-17-layering.md §5.1–5.2; "Layers" in rules/platform.md). One
// block per layer below ui forbids static imports of every higher layer's
// `@/` paths, and one block forbids `@/app/**` outside app/. Each block
// ignores the files the baseline still lists for it. ESLint sees only static
// `import` / `export … from` at directory granularity, so it is the editor's
// fast signal; __tests__/unit/architecture/layering.test.ts is the gate.
//
// One file gets one `no-restricted-imports` setting (the last block that
// matches it wins), so the `@/app/**` block comes first and every layer block
// repeats `@/app/**` in its own patterns; a file a layer block ignores keeps
// the `@/app/**` block's setting.
const layerMap = JSON.parse(readFileSync(new URL('./architecture/layers.json', import.meta.url), 'utf8'))
const layerBaseline = JSON.parse(readFileSync(new URL('./architecture/baseline.json', import.meta.url), 'utf8'))

const LINTED = '{ts,tsx,js,jsx,mjs,cjs}'
const LAYER_GATE = '__tests__/unit/architecture/layering.test.ts'

/** A literal path as a glob (Next's `[id]` and `(group)` folders are glob syntax). */
const literalGlob = (rel) => rel.replace(/[[\]()*?{}!+@]/g, '\\$&')
const isLooseFile = (entry) => /\.[cm]?[jt]sx?$/.test(entry)
const stripScriptExt = (p) => p.replace(/\.[cm]?[jt]sx?$/, '')
/** A map glob as `files` globs that only ever match script files. */
const fileGlobs = (glob) => (glob.endsWith('/**') ? [`${glob}/*.${LINTED}`] : [glob])
const entryFileGlobs = (entry) => (isLooseFile(entry) ? [`lib/${entry}`] : [`lib/${entry}/**/*.${LINTED}`])
/** The import specifiers that reach a map glob or lib/ entry (a directory's index included). */
const globImports = (glob) => (glob.endsWith('/**') ? [`@/${glob.slice(0, -3)}`, `@/${glob}`] : [`@/${stripScriptExt(glob)}`])
const entryImports = (entry) => (isLooseFile(entry) ? [`@/lib/${stripScriptExt(entry)}`] : [`@/lib/${entry}`, `@/lib/${entry}/**`])

// ── The plugin SDK door ────────────────────────────────────────────────────
// The host imports the plugin contract, `@quilltap/plugin-sdk`, and no other
// entry of it (`/runtime`, `/openai-compatible` and `/testing` are plugin-side)
// (refactor-4-17-plugin-contract.md §5.1). Because one file gets one
// `no-restricted-imports` setting, these patterns ride along in every block
// below that sets the rule, and a base block sets them for files no other
// block reaches.
const SDK_DOOR_PATTERNS = [
  {
    group: ['@quilltap/plugin-sdk/*'],
    message: 'The host imports only the plugin contract, `@quilltap/plugin-sdk` (refactor-4-17-plugin-contract.md §5.1).',
  },
]
const SDK_DOOR_FILES = [
  ...['lib', 'app', 'components', 'server'].map((root) => `${root}/**/*.${LINTED}`),
]


/**
 * One layer block's restriction as a regular expression (#554). The `group`
 * form uses gitignore semantics, where a `!` negation cannot re-include a path
 * whose parent directory is already excluded, so a carve-out such as
 * `lib/api/contract/**` inside a forbidden `lib/api` never took effect. Here an
 * import is restricted when it matches a forbidden specifier (or sits under one)
 * and matches no allowed one (nor sits under one), at any depth.
 */
const specifierRegex = (spec) =>
  spec
    .split(/(\/\*\*\/|\/\*\*$|\*)/)
    .map((part) => {
      if (part === '/**/') return '/(?:.*/)?'
      if (part === '/**') return '/.+'
      if (part === '*') return '[^/]*'
      return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    })
    .join('') + '(?:/.*)?'
const layerRegex = (forbidden, allowed) => {
  const any = (specs) => `(?:${[...new Set(specs)].map(specifierRegex).join('|')})`
  return allowed.length > 0 ? `^(?!${any(allowed)}$)${any(forbidden)}$` : `^${any(forbidden)}$`
}

const TEST_FILES = ['**/__tests__/**', '**/__mocks__/**', '**/*.test.*', '**/*.spec.*']
const appLeafFroms = [...new Set(layerBaseline.appLeaf.map((e) => e.from))].map(literalGlob)

function generatedLayerBlocks() {
  const rank = new Map(layerMap.layers.map((layer, i) => [layer, i]))
  const blocks = [
    {
      name: 'quilltap/layers: app/ is a leaf',
      files: ['lib', 'components', 'hooks'].map((root) => `${root}/**/*.${LINTED}`),
      ignores: [...TEST_FILES, ...appLeafFroms],
      rules: {
        'no-restricted-imports': [
          'error',
          {
            patterns: [
              {
                group: ['@/app', '@/app/**'],
                message: `Only app/ imports app/ (architecture/layers.json; the gate is ${LAYER_GATE}). Move the shared code to components/ or lib/.`,
              },
              {
                group: ['@/web', '@/web/**', '@web/**'],
                message: 'Only web/ (the Angular app) imports web/ (architecture/layers.json; the gate is __tests__/unit/architecture/layering.test.ts). Shared code goes in lib/.',
              },
              ...SDK_DOOR_PATTERNS,
            ],
          },
        ],
      },
    },
  ]
  for (const layer of layerMap.layers.slice(0, -1)) {
    const r = rank.get(layer)
    const higher = (l) => rank.get(l) > r
    const higherEntries = Object.entries(layerMap.lib).filter(([l]) => higher(l)).flatMap(([, entries]) => entries)
    const forbidden = [
      ...higherEntries.flatMap(entryImports),
      ...layerMap.pathRules.filter((p) => higher(p.layer)).flatMap((p) => globImports(p.glob)),
      ...layerMap.roots.filter((p) => higher(p.layer)).flatMap((p) => globImports(p.glob)),
      '@/app',
      '@/app/**',
    ]
    // A path rule at or below this layer that sits inside a higher entry stays importable.
    const allowedInside = layerMap.pathRules.filter((p) => !higher(p.layer)).flatMap((p) => globImports(p.glob))
    const message = `${layer} code may not import a higher layer (architecture/layers.json; the gate is ${LAYER_GATE}).`
    const ignores = [
      ...TEST_FILES,
      ...layerMap.pathRules.filter((p) => p.layer !== layer).map((p) => p.glob),
      ...[...new Set(layerBaseline.layer.filter((e) => e.fromLayer === layer).map((e) => e.from))].map(literalGlob),
      ...appLeafFroms,
    ]
    const libFiles = [
      ...(layerMap.lib[layer] ?? []).flatMap(entryFileGlobs),
      ...layerMap.pathRules.filter((p) => p.layer === layer).flatMap((p) => fileGlobs(p.glob)),
    ]
    if (libFiles.length > 0) {
      blocks.push({
        name: `quilltap/layers: ${layer} (lib/)`,
        files: libFiles,
        ignores,
        rules: { 'no-restricted-imports': ['error', { patterns: [{ regex: layerRegex(forbidden, allowedInside), message }, ...SDK_DOOR_PATTERNS] }] },
      })
    }
    // Roots outside lib/ (server/routes/ for the api layer) may import app/ at or below their own layer.
    const rootGlobs = layerMap.roots.filter((p) => p.layer === layer)
    if (rootGlobs.length > 0) {
      const ownApp = layerMap.roots.filter((p) => !higher(p.layer) && p.glob.startsWith('app/')).flatMap((p) => globImports(p.glob))
      blocks.push({
        name: `quilltap/layers: ${layer} (${rootGlobs.map((p) => p.glob).join(', ')})`,
        files: rootGlobs.flatMap((p) => fileGlobs(p.glob)),
        ignores,
        rules: { 'no-restricted-imports': ['error', { patterns: [{ regex: layerRegex(forbidden, [...allowedInside, ...ownApp]), message }, ...SDK_DOOR_PATTERNS] }] },
      })
    }
  }
  return blocks
}

// ── The Angular app (web/; 5.0 port, spec 2 §5.1) ──────────────────────────
// angular-eslint for the app's TypeScript, and its template rules (the
// accessibility set included) for the inline templates, which the processor
// hands to ESLint as `*.html` files of their own. Selectors are prefixed `qt`.
// A web/ file runs in the browser: the Node globals are type-visible there
// only because shared `lib/` types name them (web/tsconfig.app.json), so
// using one is refused here.
const NODE_GLOBALS = ['process', 'Buffer', 'require', 'module', '__dirname', '__filename', 'global', 'setImmediate']
const angularBlocks = [
  {
    name: 'quilltap/web: angular-eslint',
    files: ['web/**/*.ts'],
    // The gates under web/scripts/ and the end-to-end harness under web/e2e/ run in Node, not in the app.
    ignores: ['web/scripts/**', 'web/e2e/**'],
    extends: [...angular.configs.tsRecommended],
    processor: angular.processInlineTemplates,
    rules: {
      '@angular-eslint/component-selector': ['error', { type: 'element', prefix: 'qt', style: 'kebab-case' }],
      '@angular-eslint/directive-selector': ['error', { type: 'attribute', prefix: 'qt', style: 'camelCase' }],
      'no-restricted-globals': [
        'error',
        ...NODE_GLOBALS.map((name) => ({ name, message: 'web/ runs in the browser: no Node globals.' })),
      ],
    },
  },
  {
    name: 'quilltap/web: angular-eslint templates',
    files: ['web/**/*.html'],
    extends: [...angular.configs.templateRecommended, ...angular.configs.templateAccessibility],
  },
]

const eslintConfig = defineConfig([
  ...nextVitals,
  // TanStack Query lint guardrails (exhaustive-deps, no-rest-destructuring, …)
  ...pluginQuery.configs['flat/recommended'],
  {
    ignores: [
      '.next/**',
      'out/**',
      'build/**',
      'next-env.d.ts',
      'node_modules/**',
      'dist/**',
      '.git/**',
      'coverage/**',
      // Claude Code tooling scratch — agent worktrees, plans, etc. These are
      // gitignored and may contain full repo checkouts whose nested build
      // artifacts (plugins/dist, pdf.worker.mjs) escape the root-anchored
      // ignores below. Never lint anything under here.
      '.claude/**',
      // The 5.0 port's donor (scripts/fetch-donor.sh): another repository's source, read only.
      '.donor/**',
      // The Angular CLI's build cache (ng build, ng serve, ng test).
      '.angular/**',
      // Bundled plugin JavaScript files (source is in TypeScript)
      'plugins/dist/**/*.js',
      // PDF.js worker file (third-party, copied from node_modules)
      'public/pdf.worker.mjs',
      // The CLI's generated bundles (scripts/build-cli-theme-engine.mjs,
      // scripts/build-cli-core.mjs, which writes the core and the plugin kit); their sources are linted where they live
      'packages/quilltap/lib/theme-engine.generated.js',
      'packages/quilltap/lib/cli-core.generated.js',
      'packages/quilltap/lib/plugin-kit.generated.js',
    ],
  },
  {
    rules: {
      // Disable no-img-element globally - we often use <img> intentionally
      // for dynamic/external images that Next.js Image can't optimize
      '@next/next/no-img-element': 'off',
    },
  },
  {
    plugins: {
      quilltap: quilltapPlugin,
    },
    rules: {
      'quilltap/no-quilltap-misspelling': 'error',
    },
  },
  {
    // The rule's own implementation, and the pattern it shares with the
    // repo-wide sweep, have to spell the forbidden word in order to match it.
    files: ['eslint-quilltap-plugin.js', 'quilltap-spelling.js'],
    rules: {
      'quilltap/no-quilltap-misspelling': 'off',
    },
  },
  {
    // Bug 65: `migrations/lib/database-utils` is an async module in the
    // bundler's server graph, so a SYNCHRONOUS `require()` of anything under
    // `migrations/` from app-side code hands back an exports object whose body
    // has never run — every property `undefined`, every call a TypeError. That
    // silently disabled the version guard from 2026-08-12 until bug 65 caught
    // it. Every other app-side reach into `migrations/` already uses
    // `await import(...)`; this makes the next sync require a build failure
    // instead of a silent one.
    //
    // The same block carries the error-to-message door (refactor-4-17
    // shared-utilities §5.3, §7): a caught value becomes text through
    // `getErrorMessage(e, fallback?)` in `lib/error-utils.ts`, never an inline
    // `e instanceof Error ? e.message : …`. It shares this block because flat
    // config replaces a rule's options per block: a second block setting
    // `no-restricted-syntax` would drop the bug-65 selector for these files.
    files: [
      'lib/**/*.ts',
      'lib/**/*.tsx',
      'app/**/*.ts',
      'app/**/*.tsx',
      'components/**/*.ts',
      'components/**/*.tsx',
      'hooks/**/*.ts',
      'hooks/**/*.tsx',
      'server/**/*.ts',
      'first-startup/**/*.ts',
    ],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector:
            'CallExpression[callee.name="require"][arguments.0.value=/^(@\\/migrations|(\\.\\.\\/)+migrations)(\\/|$)/]',
          message:
            "Bug 65: never require('@/migrations/...') synchronously from app code — modules under migrations/ are async in the bundler's server graph and a sync require returns an empty exports object. Use `await import(...)` instead.",
        },
        {
          selector:
            "ConditionalExpression[test.operator='instanceof'][test.right.name='Error'][consequent.property.name='message']",
          message: 'Use getErrorMessage(e, fallback?) from @/lib/error-utils.',
        },
      ],
    },
  },
  {
    // The plugin SDK door for every host file; the blocks after this one that
    // set `no-restricted-imports` carry the same patterns.
    name: 'quilltap/plugin-sdk: the host imports the contract only',
    files: SDK_DOOR_FILES,
    rules: { 'no-restricted-imports': ['error', { patterns: SDK_DOOR_PATTERNS }] },
  },
  // The layer map, before the stricter lib/char-insert and lib/smart-typography
  // blocks below so their rules keep winning for their files.
  ...generatedLayerBlocks(),
  ...angularBlocks,
  {
    // Tier B of the composer character-insertion engine — emoji (Layer 2.0e)
    // and Unicode (Layer 2.0u) as two dataset profiles over one implementation.
    // See docs/developer/features/complete/composer-{emoji,unicode}.md.
    //
    // `lib/char-insert/**` is framework-free by contract: the engine is plain TypeScript with no
    // React, Next or Lexical in it, and the ~120 lines that know about React and
    // Lexical live in components/chat/. This override is what MECHANICALLY
    // enforces that — without it, Tier B rots within two changes and the engine
    // can no longer be reused or tested outside the editor.
    //
    // Adding an import here is not a lint failure to silence; it means the code
    // belongs in the adapter instead.
    //
    // `lib/slash-commands/**` (composer-slash-commands.md) is under the same
    // contract; it may import `lib/char-insert/` only by relative path.
    files: ['lib/char-insert/**/*.ts', 'lib/slash-commands/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            'react',
            'react-*',
            'next',
            'next/*',
            'lexical',
            '@lexical/*',
            '@tanstack/*',
            '@/components/*',
            '@/hooks/*',
            '@/lib/*',
            '@quilltap/plugin-sdk/*',
          ],
        },
      ],
    },
  },
  {
    // Tier A of smart typography (Layer 1.6, Part B) — the `--`/`---`/`...`
    // rule engine. Same contract, same reasoning, same enforcement as
    // `lib/char-insert/**` above: the directory is plain TypeScript, and only the
    // Lexical adapter lives in components/chat/.
    //
    // See docs/developer/features/complete/composer-smart-typography.md. Adding an
    // import here is not a lint failure to silence; it means the code belongs
    // in `components/chat/lexical/plugins/SmartTypographyPlugin.tsx` instead.
    // `lib/punctuation-lint/**` (composer punctuation warnings) shares the
    // contract: the engine stays framework-free, the Lexical adapter does not.
    files: ['lib/smart-typography/**/*.ts', 'lib/punctuation-lint/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            'react',
            'react-*',
            'next',
            'next/*',
            'lexical',
            '@lexical/*',
            '@tanstack/*',
            '@/components/*',
            '@/hooks/*',
            '@/lib/*',
            '@quilltap/plugin-sdk/*',
          ],
        },
      ],
    },
  },
])

export default eslintConfig
