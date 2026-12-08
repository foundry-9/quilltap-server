/**
 * @jest-environment node
 *
 * A provider moved onto the contract-1 SDK is built with `defineProvider`
 * and writes none of the boilerplate the kit derives
 * (refactor-4-17-first-party-plugins.md §5.6, §7 Phase 8).
 *
 * The eight members measured across the eleven provider `index.ts` files
 * (§1): the five tool hooks (`formatTools`, `parseToolCalls`,
 * `hasTextToolMarkers`, `parseTextToolCalls`, `stripTextToolMarkers`),
 * `validateApiKey`, `getAvailableModels` and the text part's
 * `createProvider`. For every moved plugin that declares `LLM_PROVIDER`, its
 * `index.ts` must export `plugin = defineProvider({…})`, name no tool hook
 * anywhere, give the kit nothing in `text.tools` but `format` and
 * `textMarkers` (data, not an override), and give no `text.createProvider`,
 * `text.getAvailableModels` or `validateApiKey`, except the overrides listed
 * in `ALLOWED_OVERRIDES` with the reason each is the provider's own.
 */

import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { MOVED_BUNDLED_PLUGINS } from '../../helpers/moved-bundled-plugins'
import { REPO_ROOT } from '../../helpers/source-tree'

const TOOL_HOOKS = new Set(['formatTools', 'parseToolCalls', 'hasTextToolMarkers', 'parseTextToolCalls', 'stripTextToolMarkers'])

/** What a provider may write in `text.tools`: data the kit derives from. */
const TOOL_DATA = new Set(['format', 'textMarkers'])

/** A kit member a provider gives itself, because its behaviour is really that provider's. */
const ALLOWED_OVERRIDES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  'qtap-plugin-llamacpp': {
    validateApiKey:
      'throws a sentence the profile editor shows when the server is unreachable or still loading its model; the kit answers false',
  },
}

function nameOf(prop: ts.ObjectLiteralElementLike): string | undefined {
  const name = prop.name
  if (name && (ts.isIdentifier(name) || ts.isStringLiteral(name))) return name.text
  return undefined
}

function objectProp(obj: ts.ObjectLiteralExpression, key: string): ts.ObjectLiteralExpression | undefined {
  const prop = obj.properties.find((p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && nameOf(p) === key)
  return prop && ts.isObjectLiteralExpression(prop.initializer) ? prop.initializer : undefined
}

/** What a provider's `index.ts` writes that the kit should have derived. */
function scanProviderIndex(rel: string, text: string, allowed: Readonly<Record<string, string>> = {}): string[] {
  const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const found: string[] = []
  const where = (node: ts.Node) => `${rel}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}`
  let spec: ts.ObjectLiteralExpression | undefined

  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === 'plugin' &&
      node.initializer &&
      ts.isCallExpression(node.initializer) &&
      ts.isIdentifier(node.initializer.expression) &&
      node.initializer.expression.text === 'defineProvider'
    ) {
      const arg = node.initializer.arguments[0]
      if (arg && ts.isObjectLiteralExpression(arg)) spec = arg
    }
    if (
      (ts.isPropertyAssignment(node) || ts.isMethodDeclaration(node) || ts.isShorthandPropertyAssignment(node)) &&
      TOOL_HOOKS.has(nameOf(node) ?? '')
    ) {
      found.push(`${where(node)} defines the tool hook ${nameOf(node)}`)
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)

  if (!spec) return [...found, `${rel} does not export plugin = defineProvider({…})`]

  for (const prop of spec.properties) {
    if (nameOf(prop) === 'validateApiKey' && !allowed.validateApiKey) found.push(`${where(prop)} gives its own validateApiKey`)
  }
  const textPart = objectProp(spec, 'text')
  if (!textPart) return [...found, `${where(spec)} has no text part`]
  for (const prop of textPart.properties) {
    const name = nameOf(prop)
    if ((name === 'createProvider' || name === 'getAvailableModels') && !allowed[name]) {
      found.push(`${where(prop)} gives its own text.${name}`)
    }
  }
  const tools = objectProp(textPart, 'tools')
  if (!tools) return [...found, `${where(textPart)} has no text.tools`]
  for (const prop of tools.properties) {
    const name = nameOf(prop)
    if (!name || !TOOL_DATA.has(name)) found.push(`${where(prop)} gives text.tools more than format and textMarkers`)
  }
  return found
}

function manifestOf(dir: string): { capabilities: string[] } {
  return JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'plugins/dist', dir, 'manifest.json'), 'utf-8'))
}

describe('moved providers are built with defineProvider', () => {
  const providers = MOVED_BUNDLED_PLUGINS.filter((dir) => manifestOf(dir).capabilities.includes('LLM_PROVIDER'))

  it('covers the moved providers', () => {
    expect(providers).toEqual(expect.arrayContaining(['qtap-plugin-llamacpp', 'qtap-plugin-ollama']))
  })

  it.each(providers.map((dir) => [dir]))('%s writes none of the eight members the kit derives', (dir) => {
    const rel = `plugins/dist/${dir}/index.ts`
    const text = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf-8')
    expect(scanProviderIndex(rel, text, ALLOWED_OVERRIDES[dir])).toEqual([])
  })

  it('lists overrides only for moved providers that still give them', () => {
    for (const [dir, overrides] of Object.entries(ALLOWED_OVERRIDES)) {
      expect(providers).toContain(dir)
      const rel = `plugins/dist/${dir}/index.ts`
      const text = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf-8')
      // Without the allowance the scan reports each listed override.
      const unallowed = scanProviderIndex(rel, text)
      for (const name of Object.keys(overrides)) {
        expect(unallowed.some((line) => line.includes(name))).toBe(true)
      }
    }
  })

  describe('the fence catches what it should', () => {
    const wrap = (body: string) => `export const plugin = defineProvider({ pluginName: 'p', ${body} })`
    const scan = (code: string) => scanProviderIndex('sample.ts', code)

    it('passes a provider that gives only data', () => {
      expect(scan(wrap(`provider: () => p, text: { capabilities, tools: { format: 'google', textMarkers: 'tool-use' } }`))).toEqual([])
    })

    it('flags a hand-written plugin object', () => {
      expect(scan(`export const plugin = { createProvider: () => p }`)).toEqual(['sample.ts does not export plugin = defineProvider({…})'])
    })

    it('flags a tool hook anywhere, and an override in the spec', () => {
      expect(scan(wrap(`text: { tools: { format: 'openai', parseToolCalls: (r) => [] } }`))).toHaveLength(2)
      expect(scan(wrap(`text: { tools: { format: 'openai' } }, validateApiKey: async () => true`))).toHaveLength(1)
      expect(scan(wrap(`text: { getAvailableModels: async () => [], tools: { format: 'openai' } }`))).toHaveLength(1)
      expect(scan(`const hooks = { stripTextToolMarkers(t) { return t } }\n` + wrap(`text: { tools: { format: 'openai' } }`))).toHaveLength(1)
    })
  })
})
