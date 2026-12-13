/**
 * The names and templates of `quilltap plugins create`
 * (refactor-4-17-plugin-contract.md §5.10). The whole round trip (create,
 * build, the template's own tests, validate) runs in
 * `packages/quilltap/lib/__tests__/plugin-commands.test.js`; this holds the
 * parts a template cannot check itself: the names it derives, the
 * dependency ranges it pins, the externals its build marks and the files it
 * writes.
 *
 * @jest-environment node
 */

import fs from 'fs';
import path from 'path';

import { PLUGIN_KINDS, TEMPLATE_DEV_DEPENDENCIES, pluginTemplateFiles } from '@/lib/cli-core/plugins/templates';
import {
  isPluginName,
  pluginAbbreviation,
  pluginFolderName,
  pluginNameFromFolder,
  pluginProviderName,
  pluginTitle,
  pluginToolName,
} from '@/lib/cli-core/plugins/templates/names';
import { PluginManifestSchema } from '@quilltap/plugin-sdk';
import { isReservedToolName } from '@/lib/constants/reserved-tool-names';

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const readJson = (rel: string) => JSON.parse(fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8'));

describe('names', () => {
  it.each([
    ['qtap-plugin-word-count', true],
    ['@kit/qtap-plugin-tally', true],
    ['qtap-plugin--', false],
    ['qtap-plugin-Word', false],
    ['word-count', false],
  ])('%s is a plugin name: %s', (name, ok) => {
    expect(isPluginName(name)).toBe(ok);
  });

  it.each([
    ['qtap-plugin-word-count', 'qtap-plugin-word-count'],
    ['Brass Tally', 'qtap-plugin-brass-tally'],
    ['qtap-plugin-Brass_Tally', 'qtap-plugin-brass-tally'],
    ['!!!', null],
  ])('the folder %s gives the name %s', (folder, name) => {
    expect(pluginNameFromFolder(folder)).toBe(name);
  });

  it('derives the identifiers the manifest schema accepts', () => {
    expect(pluginTitle('@kit/qtap-plugin-brass-tally')).toBe('Brass Tally');
    expect(pluginToolName('qtap-plugin-brass-tally')).toBe('brass_tally');
    expect(pluginToolName('qtap-plugin-9lives')).toBe('t_9lives');
    expect(pluginProviderName('qtap-plugin-brass-tally')).toBe('BRASS_TALLY');
    expect(pluginProviderName('qtap-plugin-9lives')).toBe('P_9LIVES');
    expect(pluginAbbreviation('qtap-plugin-brass-tally')).toBe('BT');
    expect(pluginAbbreviation('qtap-plugin-x')).toBe('XX');
    expect(pluginAbbreviation('qtap-plugin-a-b-c-d-e')).toBe('ABCD');
    expect(pluginFolderName('@kit/qtap-plugin-tally')).toBe('@kit--qtap-plugin-tally');
  });

  it('never gives a tool a built-in tool\'s name', () => {
    expect(isReservedToolName('ask_carina')).toBe(true);
    const tool = pluginToolName('qtap-plugin-ask-carina');
    expect(tool).toBe('ask_carina_tool');
    expect(isReservedToolName(tool)).toBe(false);
  });
});

describe('templates', () => {
  it.each(PLUGIN_KINDS.map((k) => [k]))('%s: the manifest passes the schema, once stamped', (kind) => {
    const files = pluginTemplateFiles({ kind, name: 'qtap-plugin-brass-tally' });
    const manifest = JSON.parse(files.find((f) => f.path === 'manifest.json')!.text);
    const parsed = PluginManifestSchema.safeParse({ ...manifest, contract: 1, sdkVersion: '1.0.0' });
    expect(parsed.success ? [] : parsed.error.issues).toEqual([]);
  });

  it.each(PLUGIN_KINDS.map((k) => [k]))('%s: writes the files §5.10 lists', (kind) => {
    const files = pluginTemplateFiles({ kind, name: 'qtap-plugin-brass-tally' });
    expect(files.map((f) => f.path)).toEqual([
      'package.json', 'manifest.json', 'tsconfig.json', 'build.mjs', 'src/index.ts', 'test/plugin.test.mjs', 'README.md', '.gitignore',
    ]);
    const pkg = JSON.parse(files[0].text);
    expect(Object.keys(pkg.scripts)).toEqual(expect.arrayContaining(['build', 'test', 'validate']));
    expect(pkg.devDependencies).toEqual(TEMPLATE_DEV_DEPENDENCIES);
  });

  it('the build marks the lent modules and Node built-ins external, then stamps both files', () => {
    const build = pluginTemplateFiles({ kind: 'tool', name: 'qtap-plugin-brass-tally' }).find((f) => f.path === 'build.mjs')!.text;
    expect(build).toMatch(/\.\.\.HOST_PROVIDED_MODULES/);
    expect(build).toMatch(/\.\.\.builtinModules/);
    expect(build).toMatch(/stampManifest/);
    expect(build).toMatch(/stampPackageJson/);
  });

  it('a tool declares its effect', () => {
    const source = pluginTemplateFiles({ kind: 'tool', name: 'qtap-plugin-brass-tally' }).find((f) => f.path === 'src/index.ts')!.text;
    expect(source).toMatch(/getToolEffects: \(\) => \(\{ \[TOOL_NAME\]: 'none' \}\)/);
  });

  // #580: the provider template on the SDK's error codes and call budgets.
  describe('the provider', () => {
    const files = () => pluginTemplateFiles({ kind: 'provider', name: 'qtap-plugin-brass-tally' });
    const source = () => files().find((f) => f.path === 'src/index.ts')!.text;
    const tests = () => files().find((f) => f.path === 'test/plugin.test.mjs')!.text;

    it('gives a refused request the error code its status means', () => {
      expect(source()).toMatch(/errorCodeForStatus\(response\.status\)/);
      expect(source()).toMatch(/pluginError\(/);
      expect(source()).toMatch(/retryAfterMsFrom\(response\.headers\)/);
    });

    it('gives an unreachable server or a timeout NETWORK', () => {
      expect(source()).toMatch(/PLUGIN_ERROR_CODES\.NETWORK/);
    });

    it('bounds a chat turn with its own budget, five minutes when the host sets none', () => {
      expect(source()).toMatch(/buildRequestAbortSignal\(params\)/);
      expect(source()).toMatch(/openWithFirstByteTimeout\(resolveRequestTimeoutMs\(params\)/);
    });

    it('takes the model list and the key check from the call-budget table, with no limit of its own', () => {
      expect(source()).toMatch(/callSignal\('modelList'\)/);
      expect(source()).toMatch(/callSignal\('keyCheck'\)/);
      expect(source()).not.toMatch(/\b\d+_000\b/);
      expect(source()).not.toMatch(/AbortSignal\.timeout/);
    });

    it('sends the Quilltap User-Agent', () => {
      expect(source()).toMatch(/'User-Agent': getQuilltapUserAgent\(\)/);
    });

    it('its own tests check the codes it throws', () => {
      expect(tests()).toMatch(/code: 'AUTH'/);
      expect(tests()).toMatch(/code: 'RATE_LIMIT'/);
      expect(tests()).toMatch(/code: 'NETWORK'/);
    });
  });

  // #604: the search and moderation templates on the SDK's call-budget table, like the provider's.
  it.each([
    ['search', 'search'],
    ['moderation', 'moderation'],
  ] as const)('%s takes its limit from the call-budget table, with no limit of its own', (kind, budget) => {
    const source = pluginTemplateFiles({ kind, name: 'qtap-plugin-brass-tally' }).find((f) => f.path === 'src/index.ts')!.text;
    expect(source).toMatch(/import \{[^}]*\bcallSignal\b[^}]*\} from '@quilltap\/plugin-sdk\/runtime'/);
    expect(source).toContain(`signal: callSignal('${budget}')`);
    expect(source).not.toMatch(/\b\d+_000\b/);
    expect(source).not.toMatch(/AbortSignal\.timeout/);
  });
});

describe('the dependency ranges follow the packages they name', () => {
  it("the SDK's range is its package's major and minor", () => {
    const { version } = readJson('packages/plugin-sdk/package.json');
    const [major, minor] = version.split('.');
    expect(TEMPLATE_DEV_DEPENDENCIES['@quilltap/plugin-sdk']).toBe(`^${major}.${minor}.0`);
  });

  it("zod's range is the SDK's peer range", () => {
    const { peerDependencies } = readJson('packages/plugin-sdk/package.json');
    expect(TEMPLATE_DEV_DEPENDENCIES.zod).toBe(peerDependencies.zod);
  });

  it.each(['esbuild', 'typescript'])("%s's range has the repository's major (and minor, for a 0.x)", (dep) => {
    const pkg = readJson('package.json');
    const ours = String(pkg.devDependencies[dep] ?? pkg.dependencies[dep]).replace(/^[^\d]*/, '').split('.');
    const range = TEMPLATE_DEV_DEPENDENCIES[dep].replace(/^\^/, '').split('.');
    expect(range[0]).toBe(ours[0]);
    if (ours[0] === '0') expect(range[1]).toBe(ours[1]);
  });
});
