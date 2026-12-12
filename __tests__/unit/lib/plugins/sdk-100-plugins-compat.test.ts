/**
 * A plugin built against @quilltap/plugin-sdk 1.0.0 keeps loading and working
 * on a host that provides SDK 1.2.0 (refactor-4-17-plugin-contract.md §6
 * items 15 and 17; the contract is still 1, and 1.1.0 and 1.2.0 only add).
 *
 * Three plugins stamped `{ contract: 1, sdkVersion: "1.0.0" }`, as esbuild
 * writes them with the lent modules external
 * (`__tests__/fixtures/plugins/sdk-1.0.0-built/`): a tool plugin, a chat
 * provider on `OpenAICompatibleProvider`, and a search plugin on
 * `defineSearchProvider` whose `request` takes three parameters.
 *
 * - The stamp: the host's manifest check (`readManifestData`) accepts each.
 * - Lending and use: each is loaded through the host's loader
 *   (`loadPluginModuleFile`, lending `plugins/dist/_sdk/`) from an npm-shaped
 *   folder and called. Jest replaces Node's module system, so that runs in a
 *   plain Node child (through `tsx`), with a stand-in `fetch`.
 *
 * `quilltap plugins validate` for a plugin folder with SDK 1.0.0 installed is
 * in `packages/quilltap/lib/__tests__/plugin-commands.test.js`.
 *
 * @jest-environment node
 */

import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { SDK_VERSION } from '@quilltap/plugin-sdk';
import { readManifestData } from '@/lib/plugins/manifest-loader';

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const TSX = path.join(REPO_ROOT, 'node_modules', '.bin', 'tsx');
const BUILT = path.join(REPO_ROOT, '__tests__', 'fixtures', 'plugins', 'sdk-1.0.0-built');
const KINDS = ['tool', 'provider', 'search'] as const;

const manifestOf = (kind: string) => JSON.parse(fs.readFileSync(path.join(BUILT, kind, 'manifest.json'), 'utf8'));

describe('the stamp', () => {
  it('this host provides SDK 1.2.0', () => {
    expect(SDK_VERSION).toBe('1.2.0');
  });

  it.each(KINDS)('a %s plugin stamped for SDK 1.0.0 passes the host’s manifest check', (kind) => {
    const manifest = manifestOf(kind);
    expect({ contract: manifest.contract, sdkVersion: manifest.sdkVersion }).toEqual({ contract: 1, sdkVersion: '1.0.0' });
    const read = readManifestData(manifest, 'npm');
    expect(read).toMatchObject({ success: true });
  });

  it('a plugin stamped for a newer SDK than the host’s is still refused', () => {
    const read = readManifestData({ ...manifestOf('tool'), sdkVersion: '1.3.0' }, 'npm');
    expect(read).toMatchObject({ success: false, details: { code: 'SDK_TOO_NEW' } });
  });
});

interface ChildReport {
  ok: boolean;
  error?: string;
  report?: {
    tool: { result: unknown; formatted: string };
    provider: { content: string; authCode: unknown; authStatus: unknown; authMessage: string };
    search: { output: unknown; keyValid: boolean };
    fetched: string[];
    sdkPaths: string[];
  };
}

let root: string;

beforeAll(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'qt-sdk-100-compat-')));
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

/** Copy a fixture to where npm installs a plugin, and give its main file's path. */
function installed(kind: string): string {
  const name = manifestOf(kind).name as string;
  const dir = path.join(root, 'plugins', 'npm', name, 'node_modules', name);
  fs.cpSync(path.join(BUILT, kind), dir, { recursive: true });
  return path.join(dir, 'index.js');
}

function runInChild(): ChildReport {
  const mains = Object.fromEntries(KINDS.map((kind) => [kind, installed(kind)]));
  const runner = path.join(root, 'run.ts');
  fs.writeFileSync(runner, `
import { loadPluginModuleFile } from ${JSON.stringify(path.join(REPO_ROOT, 'lib', 'cli-core', 'plugins', 'load-module'))};
const mains = ${JSON.stringify(mains)};
const fetched: string[] = [];
let chatAnswers = 0;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
globalThis.fetch = (async (input: unknown) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url;
  fetched.push(url);
  if (url.startsWith('https://api.gearworks.example/v1/chat/completions')) {
    chatAnswers += 1;
    if (chatAnswers === 1) {
      return json(200, { id: 'c1', object: 'chat.completion', created: 0, model: 'gear-1', choices: [{ index: 0, message: { role: 'assistant', content: 'Tick, tock.' }, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } });
    }
    return json(401, { error: { message: 'Incorrect API key provided', code: 'invalid_api_key' } });
  }
  if (url.startsWith('https://search.gearworks.example/find')) {
    return json(200, { hits: [{ title: 'Mainspring', url: 'https://gearworks.example/mainspring', snippet: 'A coiled spring.' }] });
  }
  return json(404, { error: { message: 'Not here' } });
}) as typeof fetch;

(async () => {
  try {
    const load = (kind: string) => loadPluginModuleFile(mains[kind], { fresh: true, appRoot: ${JSON.stringify(REPO_ROOT)} }) as { plugin: any };
    const sdkPaths = new Set<string>();

    const tool = load('tool').plugin;
    const result = await tool.executeByName('cog_count', { cogs: ['a', 'b', 'c'] }, { userId: 'u', chatId: 'c', toolConfig: {} });

    const provider = load('provider').plugin;
    const text = provider.text.createProvider();
    const params = { model: 'gear-1', messages: [{ role: 'user', content: 'What time is it?' }], requestTimeoutMs: 5000 };
    const answer = await text.sendMessage(params, 'gear-key');
    let refused: any = null;
    try { await text.sendMessage(params, 'gear-key'); } catch (error) { refused = error; }

    const search = load('search').plugin;
    const output = await search.executeSearch('mainspring', 3, 'search-key', 'https://self-hosted.example');
    const keyValid = await search.validateApiKey('search-key', 'https://self-hosted.example');

    for (const key of Object.keys(require.cache)) if (key.includes('/plugins/dist/_sdk/')) sdkPaths.add(key);

    process.stdout.write(JSON.stringify({ ok: true, report: {
      tool: { result, formatted: tool.formatResults(result) },
      provider: { content: answer.content, authCode: refused?.code, authStatus: refused?.status, authMessage: String(refused?.message) },
      search: { output, keyValid },
      fetched,
      sdkPaths: [...sdkPaths].sort(),
    } }));
  } catch (error) {
    process.stdout.write(JSON.stringify({ ok: false, error: error instanceof Error ? error.stack : String(error) }));
  }
})();
`);
  const child = spawnSync(TSX, [runner], {
    cwd: REPO_ROOT,
    encoding: 'utf-8',
    env: { ...process.env, LOG_OUTPUT: 'console', LOG_LEVEL: 'error', QUILLTAP_DATA_DIR: path.join(root, 'data') },
    timeout: 60_000,
  });
  const line = child.stdout.trim().split('\n').pop() ?? '';
  try {
    return JSON.parse(line) as ChildReport;
  } catch {
    throw new Error(`child produced no result (status ${child.status}): ${child.stdout}\n${child.stderr}`);
  }
}

describe('lent the SDK 1.2.0 runtime, each works', () => {
  let child: ChildReport;

  beforeAll(() => {
    child = runInChild();
  });

  it('loads through the host’s loader, lent the host copy', () => {
    expect(child.error).toBeUndefined();
    const sdkDir = path.join(REPO_ROOT, 'plugins', 'dist', '_sdk');
    expect(child.report?.sdkPaths).toEqual([
      path.join(sdkDir, 'index.js'),
      path.join(sdkDir, 'openai-compatible.js'),
      path.join(sdkDir, 'runtime.js'),
    ]);
  });

  it('the tool runs, on the lent 1.2.0', () => {
    expect(child.report?.tool).toEqual({
      result: { success: true, result: { cogs: 3, lentSdk: '1.2.0' } },
      formatted: 'There are 3 cogs.',
    });
  });

  it('the provider on OpenAICompatibleProvider answers, and its refusal now carries the contract code', () => {
    expect(child.report?.provider).toEqual({
      content: 'Tick, tock.',
      authCode: 'AUTH',
      authStatus: 401,
      authMessage: '401 Incorrect API key provided',
    });
  });

  it('the search plugin with a three-parameter request searches and checks its key, at its own address', () => {
    expect(child.report?.search).toEqual({
      output: {
        success: true,
        results: [{ title: 'Mainspring', url: 'https://gearworks.example/mainspring', snippet: 'A coiled spring.' }],
        totalFound: 1,
        query: 'mainspring',
      },
      keyValid: true,
    });
    expect(child.report?.fetched.filter((url) => url.includes('gearworks.example/find'))).toEqual([
      'https://search.gearworks.example/find?q=mainspring&n=3',
      'https://search.gearworks.example/find?q=test&n=1',
    ]);
  });
});
