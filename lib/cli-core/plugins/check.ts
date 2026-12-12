/**
 * The plugin check behind `quilltap plugins validate` (and `link`, which
 * validates first): one plugin folder held to what the host will ask of it
 * (refactor-4-17-plugin-contract.md §5.10).
 *
 * Errors: the manifest against the schema, with the path of each problem;
 * `assessContract`; the `package.json` stamp equals the manifest's (when there
 * is a `package.json`); the main file exists and loads; each declared
 * capability's export has the shape the host reads (`checkExportShape`), and an
 * `API_ROUTES` handler file exists; a provider part (`text`, `image`,
 * `embedding`) is declared by its capability; one family per module; a tool
 * plugin's definitions have unique names that are not reserved. Warnings: a
 * tool with no declared effect (it counts as `write`), and the SDK runtime
 * bundled inline instead of lent.
 *
 * The SDK the check runs against is lent the way the host lends it, from the
 * plugin's side: inside a Quilltap checkout, the checkout's host copy
 * (`plugins/dist/_sdk/`) and its `node_modules`; anywhere else, the plugin's
 * own `node_modules`, so a plugin is checked against the SDK its author built
 * with (§8). The contract (schema, `assessContract`, `checkExportShape`) comes
 * from that SDK too.
 *
 * The check is not the host, so it provides no host services: the plugin runs
 * as it would standalone, and whatever it prints (its logger included) is
 * captured into the report rather than written to the CLI's output.
 *
 * Pure in the CLI core's sense: Node built-ins and other core files only, no
 * logger. A caller that wants lines logged passes `log`.
 *
 * @module cli-core/plugins/check
 */

import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type {
  CONTRACT_VERSION,
  PluginCapability,
  SDK_VERSION,
  assessContract,
  checkExportShape,
  readModuleExport,
  safeValidateManifest,
} from '@quilltap/plugin-sdk';
import { isReservedToolName } from '../../constants/reserved-tool-names';
import { getErrorMessage } from '../../error-utils';
import {
  type LoadModuleLog,
  hostSdkDir,
  loadPluginModuleFile,
  resolveModuleFrom,
  resolvePluginMain,
} from './load-module';

// ============================================================================
// THE REPORT
// ============================================================================

/** One finding: a stable code, where it is (a manifest path, a file), and a sentence. */
export interface PluginCheckProblem {
  code: string;
  path: string | null;
  message: string;
}

/** A tool the plugin offers, with the effect it declares (`null`: none). */
export interface PluginCheckTool {
  name: string;
  effect: string | null;
}

/** Where the SDK the check ran against came from. */
export interface PluginCheckSdk {
  /** `checkout`: a Quilltap checkout's host copy; `node-modules`: the plugin's own install. */
  source: 'checkout' | 'node-modules';
  path: string;
  version: string;
}

/** What `checkPlugin` found. `valid` is true when there are no errors. */
export interface PluginCheckReport {
  dir: string;
  name: string | null;
  version: string | null;
  main: string | null;
  capabilities: string[];
  contract: number | null;
  sdkVersion: string | null;
  sdk: PluginCheckSdk | null;
  permissions: Record<string, unknown> | null;
  tools: PluginCheckTool[];
  /** Lines the plugin wrote to the console while it was loaded and called. */
  output: string[];
  errors: PluginCheckProblem[];
  warnings: PluginCheckProblem[];
  valid: boolean;
}

export interface CheckPluginOptions {
  /** How long a plugin call (`getToolDefinitions`, `getToolEffects`) may take. Default 10 s. */
  callTimeoutMs?: number;
  log?: LoadModuleLog;
}

// ============================================================================
// THE SDK
// ============================================================================

/** The parts of the contract entry the check uses. */
interface KitSdk {
  SDK_VERSION: typeof SDK_VERSION;
  CONTRACT_VERSION: typeof CONTRACT_VERSION;
  safeValidateManifest: typeof safeValidateManifest;
  assessContract: typeof assessContract;
  checkExportShape: typeof checkExportShape;
  readModuleExport: typeof readModuleExport;
}

interface LocatedSdk {
  source: 'checkout' | 'node-modules';
  /** The root lent modules come from: the checkout, or the plugin folder. */
  appRoot: string;
  indexPath: string;
  runtimePath: string | null;
}

/**
 * The Quilltap checkout `dir` sits in, or null: the nearest folder above it
 * with the SDK's host copy and the SDK's source.
 */
export function findQuilltapCheckout(dir: string): string | null {
  let current = resolve(dir);
  for (;;) {
    if (
      existsSync(join(hostSdkDir(current), 'index.js')) &&
      existsSync(join(current, 'packages', 'plugin-sdk', 'package.json'))
    ) {
      return current;
    }
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

/** Where the SDK for `dir` is lent from, or null when there is none to lend. */
function locateSdk(dir: string): LocatedSdk | null {
  const checkout = findQuilltapCheckout(dir);
  if (checkout) {
    const sdkDir = hostSdkDir(checkout);
    const runtimePath = join(sdkDir, 'runtime.js');
    return {
      source: 'checkout',
      appRoot: checkout,
      indexPath: join(sdkDir, 'index.js'),
      runtimePath: existsSync(runtimePath) ? runtimePath : null,
    };
  }
  const indexPath = resolveModuleFrom('@quilltap/plugin-sdk', dir);
  if (!indexPath) return null;
  return {
    source: 'node-modules',
    appRoot: dir,
    indexPath,
    runtimePath: resolveModuleFrom('@quilltap/plugin-sdk/runtime', dir),
  };
}

// ============================================================================
// HELPERS
// ============================================================================

/** A schema issue's path as `toolConfig.toolName` or `capabilities[1]`. */
export function formatIssuePath(path: ReadonlyArray<PropertyKey>): string {
  let out = '';
  for (const key of path) {
    if (typeof key === 'number') out += `[${key}]`;
    else out += out ? `.${String(key)}` : String(key);
  }
  return out;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** `promise`, or a rejection after `ms`. */
async function withTimeout<T>(promise: Promise<T> | T, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      Promise.resolve(promise),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${what} did not answer within ${ms / 1000} seconds`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** The families a module provides; one module provides one (§5.3). */
const FAMILY_OF: Partial<Record<PluginCapability, string>> = {
  LLM_PROVIDER: 'provider',
  EMBEDDING_PROVIDER: 'provider',
  IMAGE_PROVIDER: 'provider',
  TOOL_PROVIDER: 'tool',
  SEARCH_PROVIDER: 'search',
  SYSTEM_PROMPT: 'system prompt',
};

/** The capabilities contract 1 knows, for a manifest the schema refused. */
const KNOWN_CAPABILITIES = new Set<string>([...Object.keys(FAMILY_OF), 'MODERATION_PROVIDER', 'API_ROUTES']);

/** A provider part and the capability that declares it. */
const PROVIDER_PARTS: ReadonlyArray<[part: string, capability: PluginCapability]> = [
  ['text', 'LLM_PROVIDER'],
  ['image', 'IMAGE_PROVIDER'],
  ['embedding', 'EMBEDDING_PROVIDER'],
];

/**
 * The host-service key the SDK's logger lookup reads, taken from the text of
 * the SDK the check lends (the contract's `HOST_SERVICE_GLOBALS`,
 * `packages/plugin-sdk/src/contract/host-services.ts`). A bundle that inlined
 * SDK 1.0.0 carries it but not the runtime marker, which a bundler dropped
 * there; see {@link findInlineSdk}. Read from the SDK rather than written
 * here, so the key has one source.
 */
export function inlineSdkSignature(sdkText: string): string | null {
  const match = /\bcreateLogger:\s*(['"])(__quilltap_[a-z0-9_]+)\1/.exec(sdkText);
  return match ? match[2] : null;
}

/** What shows that a bundle carries the SDK inline, read from the SDK the check lends. */
export interface InlineSdkSigns {
  /** The runtime's `SDK_RUNTIME_MARKER`. */
  marker: string | null;
  /** The logger factory's host-service key ({@link inlineSdkSignature}). */
  legacyKey: string | null;
}

/**
 * Whether a plugin bundle carries the SDK inline instead of having it lent,
 * and how that shows: `marker` when it carries the runtime's
 * `SDK_RUNTIME_MARKER`, which the runtime keeps in every bundle that inlines
 * its logger or `pluginError` from SDK 1.1.0 on (#574); `legacy-key` when it
 * carries only the logger factory's host-service key, as a bundle that
 * inlined SDK 1.0.0 does; null when it carries neither.
 */
export function findInlineSdk(bundleText: string, signs: InlineSdkSigns): 'marker' | 'legacy-key' | null {
  if (signs.marker && bundleText.includes(signs.marker)) return 'marker';
  if (signs.legacyKey && bundleText.includes(signs.legacyKey)) return 'legacy-key';
  return null;
}

const TOOL_EFFECTS = new Set(['none', 'read', 'write', 'destroy']);

/** A declared effect as the report shows it, or null when it is not one the host reads. */
function describeEffect(declared: unknown): string | null {
  if (typeof declared === 'string') return TOOL_EFFECTS.has(declared) ? declared : null;
  if (isRecord(declared) && typeof declared.max === 'string' && TOOL_EFFECTS.has(declared.max) && typeof declared.of === 'function') {
    return `computed (at most ${declared.max})`;
  }
  return null;
}

const CONSOLE_METHODS = ['log', 'info', 'warn', 'error', 'debug'] as const;
const MAX_OUTPUT_LINES = 50;

/**
 * Run `fn` with the console captured into `lines`, so a plugin that prints
 * cannot write into the CLI's output (stdout carries one JSON envelope).
 */
async function withConsoleCaptured<T>(lines: string[], fn: () => Promise<T>): Promise<T> {
  const saved = CONSOLE_METHODS.map((m) => console[m]);
  for (const m of CONSOLE_METHODS) {
    console[m] = (...args: unknown[]) => {
      if (lines.length < MAX_OUTPUT_LINES) lines.push(args.map((a) => (typeof a === 'string' ? a : getErrorMessage(a))).join(' '));
    };
  }
  try {
    return await fn();
  } finally {
    CONSOLE_METHODS.forEach((m, i) => {
      console[m] = saved[i];
    });
  }
}

// ============================================================================
// THE CHECK
// ============================================================================

/**
 * Check the plugin in `dirArg`.
 *
 * Never throws for a problem with the plugin: every problem is in the report.
 */
export async function checkPlugin(dirArg: string, options: CheckPluginOptions = {}): Promise<PluginCheckReport> {
  const dir = resolve(dirArg);
  const timeoutMs = options.callTimeoutMs ?? 10_000;
  const report: PluginCheckReport = {
    dir,
    name: null,
    version: null,
    main: null,
    capabilities: [],
    contract: null,
    sdkVersion: null,
    sdk: null,
    permissions: null,
    tools: [],
    output: [],
    errors: [],
    warnings: [],
    valid: false,
  };
  const error = (code: string, path: string | null, message: string) => report.errors.push({ code, path, message });
  const warning = (code: string, path: string | null, message: string) => report.warnings.push({ code, path, message });
  const done = () => {
    report.valid = report.errors.length === 0;
    options.log?.('Plugin checked', { dir, valid: report.valid, errors: report.errors.length, warnings: report.warnings.length });
    return report;
  };

  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    error('NOT_A_FOLDER', null, `${dir} is not a folder.`);
    return done();
  }

  // ---- manifest.json ----
  const manifestPath = join(dir, 'manifest.json');
  if (!existsSync(manifestPath)) {
    error('MANIFEST_MISSING', 'manifest.json', 'There is no manifest.json in the plugin folder.');
    return done();
  }
  let raw: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(readFileSync(manifestPath, 'utf8'));
    if (!isRecord(parsed)) throw new Error('it is not a JSON object');
    raw = parsed;
  } catch (e) {
    error('MANIFEST_UNREADABLE', 'manifest.json', `manifest.json cannot be read: ${getErrorMessage(e)}`);
    return done();
  }
  report.name = typeof raw.name === 'string' ? raw.name : null;
  report.version = typeof raw.version === 'string' ? raw.version : null;
  report.contract = typeof raw.contract === 'number' ? raw.contract : null;
  report.sdkVersion = typeof raw.sdkVersion === 'string' ? raw.sdkVersion : null;
  report.main = typeof raw.main === 'string' && raw.main ? raw.main : 'index.js';
  report.permissions = isRecord(raw.permissions) ? raw.permissions : null;

  // ---- the SDK ----
  const located = locateSdk(dir);
  if (!located) {
    error(
      'SDK_NOT_FOUND',
      null,
      '@quilltap/plugin-sdk is not installed in the plugin folder, so there is no contract to check against. Run "npm install" there first.',
    );
    return done();
  }
  const sdkFrom = located.source === 'checkout' ? 'host-copy' : 'node-modules';
  const load = (file: string, fresh: boolean) =>
    loadPluginModuleFile(file, { fresh, appRoot: located.appRoot, sdkFrom, log: options.log });
  let sdk: KitSdk;
  try {
    sdk = load(located.indexPath, false) as KitSdk;
    if (typeof sdk.safeValidateManifest !== 'function' || typeof sdk.assessContract !== 'function') {
      throw new Error('it is not a contract-1 @quilltap/plugin-sdk');
    }
  } catch (e) {
    error('SDK_NOT_FOUND', null, `The SDK at ${located.indexPath} cannot be loaded: ${getErrorMessage(e)}`);
    return done();
  }
  report.sdk = { source: located.source, path: located.indexPath, version: sdk.SDK_VERSION };

  // ---- the schema ----
  const validated = sdk.safeValidateManifest(raw);
  if (!validated.success) {
    for (const issue of validated.errors.issues) {
      const path = formatIssuePath(issue.path);
      error('MANIFEST_INVALID', path ? `manifest.json: ${path}` : 'manifest.json', `${path || 'manifest'}: ${issue.message}`);
    }
  }
  const capabilities: PluginCapability[] = validated.success
    ? validated.data.capabilities
    : (Array.isArray(raw.capabilities) ? raw.capabilities : []).filter(
        (c): c is PluginCapability => typeof c === 'string' && KNOWN_CAPABILITIES.has(c),
      );
  report.capabilities = [...capabilities];

  // ---- the contract stamp ----
  const assessment = sdk.assessContract({ name: report.name ?? undefined, contract: raw.contract, sdkVersion: raw.sdkVersion }, sdk.SDK_VERSION);
  if (!assessment.ok) error(assessment.code, 'manifest.json: contract', assessment.message);

  // ---- package.json's stamp ----
  const packagePath = join(dir, 'package.json');
  if (existsSync(packagePath)) {
    try {
      const pkg: unknown = JSON.parse(readFileSync(packagePath, 'utf8'));
      const stamp = isRecord(pkg) && isRecord(pkg.quilltap) ? pkg.quilltap : null;
      if (!stamp) {
        error('STAMP_MISSING', 'package.json: quilltap', 'package.json has no "quilltap" stamp; the build writes it with stampPackageJson().');
      } else {
        for (const key of ['contract', 'sdkVersion'] as const) {
          if (stamp[key] !== raw[key]) {
            error(
              'STAMP_MISMATCH',
              `package.json: quilltap.${key}`,
              `package.json says quilltap.${key} is ${JSON.stringify(stamp[key])}; manifest.json says ${JSON.stringify(raw[key])}. Rebuild, so the build stamps both.`,
            );
          }
        }
      }
    } catch (e) {
      error('PACKAGE_UNREADABLE', 'package.json', `package.json cannot be read: ${getErrorMessage(e)}`);
    }
  }

  // ---- one family per module ----
  const families = [...new Set(capabilities.map((c) => FAMILY_OF[c]).filter((f): f is string => Boolean(f)))];
  if (families.length > 1) {
    error(
      'TWO_FAMILIES',
      'manifest.json: capabilities',
      `One plugin provides one of provider, tool, search or system prompt; this one declares ${families.join(' and ')}. Split it into two plugins.`,
    );
  }

  // ---- API route handlers ----
  if (capabilities.includes('API_ROUTES')) {
    const routes = Array.isArray(raw.apiRoutes) ? raw.apiRoutes : [];
    routes.forEach((route, i) => {
      if (isRecord(route) && typeof route.handler === 'string' && !existsSync(join(dir, route.handler))) {
        error('ROUTE_HANDLER_MISSING', `manifest.json: apiRoutes[${i}].handler`, `The handler file ${route.handler} does not exist.`);
      }
    });
  }

  // ---- the main file ----
  const mainPath = resolvePluginMain(dir, report.main);
  if (!existsSync(mainPath)) {
    error('MAIN_MISSING', report.main, `The main file ${report.main} does not exist. Build the plugin first.`);
    return done();
  }

  // ---- the SDK bundled inline ----
  let marker: string | null = null;
  if (located.runtimePath) {
    try {
      const runtime = load(located.runtimePath, false) as { SDK_RUNTIME_MARKER?: unknown };
      if (typeof runtime.SDK_RUNTIME_MARKER === 'string') marker = runtime.SDK_RUNTIME_MARKER;
    } catch (e) {
      options.log?.('SDK runtime not loaded; its marker is not looked for', { error: getErrorMessage(e) });
    }
  }
  const inline = findInlineSdk(readFileSync(mainPath, 'utf8'), {
    marker,
    legacyKey: inlineSdkSignature(readFileSync(located.indexPath, 'utf8')),
  });
  if (inline) {
    options.log?.('Plugin bundle carries the SDK inline', { main: report.main, by: inline });
    warning(
      'RUNTIME_INLINE',
      report.main,
      `${report.main} carries its own copy of @quilltap/plugin-sdk. Mark @quilltap/plugin-sdk, its subpaths and zod external when bundling (HOST_PROVIDED_MODULES); Quilltap lends them.`,
    );
  }

  // ---- load and call it ----
  // No host services are provided: the check is not the host (only
  // lib/plugins/host-services.ts provides them). The plugin runs as it does
  // standalone, its logger writing to the console, which is captured.
  await withConsoleCaptured(report.output, async () => {
    let pluginModule: unknown;
    try {
      pluginModule = load(mainPath, true);
    } catch (e) {
      error('LOAD_FAILED', report.main, `${report.main} failed to load: ${getErrorMessage(e)}`);
      return;
    }

    for (const capability of capabilities) {
      const shape = sdk.checkExportShape(capability, pluginModule);
      if (!shape.ok) error('EXPORT_SHAPE', report.main, shape.error);
    }

    const exported = sdk.readModuleExport(pluginModule, 'plugin');
    if (isRecord(exported) && capabilities.some((c) => FAMILY_OF[c] === 'provider')) {
      for (const [part, capability] of PROVIDER_PARTS) {
        if (exported[part] !== undefined && !capabilities.includes(capability)) {
          error(
            'PROVIDER_PART_UNDECLARED',
            'manifest.json: capabilities',
            `plugin.${part} is present but the manifest does not declare ${capability}; Quilltap ignores an undeclared part.`,
          );
        }
      }
    }

    if (capabilities.includes('TOOL_PROVIDER') && isRecord(exported) && typeof exported.getToolDefinitions === 'function') {
      await checkTools(exported, raw, report, timeoutMs, error, warning);
    }
  });

  return done();
}

/** A tool plugin's definitions and effects, called with the manifest's `defaultConfig`. */
async function checkTools(
  exported: Record<string, unknown>,
  raw: Record<string, unknown>,
  report: PluginCheckReport,
  timeoutMs: number,
  error: (code: string, path: string | null, message: string) => void,
  warning: (code: string, path: string | null, message: string) => void,
): Promise<void> {
  const config = isRecord(raw.defaultConfig) ? raw.defaultConfig : {};
  let definitions: unknown;
  try {
    definitions = await withTimeout(
      (exported.getToolDefinitions as (c: Record<string, unknown>) => unknown)(config),
      timeoutMs,
      'plugin.getToolDefinitions',
    );
  } catch (e) {
    error('TOOL_DEFINITIONS_FAILED', report.main, `plugin.getToolDefinitions(defaultConfig) failed: ${getErrorMessage(e)}`);
    return;
  }
  if (!Array.isArray(definitions)) {
    error('TOOL_DEFINITIONS_FAILED', report.main, 'plugin.getToolDefinitions(defaultConfig) must answer an array of tool definitions.');
    return;
  }

  let effects: Record<string, unknown> = {};
  if (typeof exported.getToolEffects === 'function') {
    try {
      const answered = await withTimeout(
        (exported.getToolEffects as (c: Record<string, unknown>) => unknown)(config),
        timeoutMs,
        'plugin.getToolEffects',
      );
      if (isRecord(answered)) effects = answered;
      else warning('TOOL_EFFECTS_FAILED', report.main, 'plugin.getToolEffects(defaultConfig) did not answer an object; every tool counts as write.');
    } catch (e) {
      warning('TOOL_EFFECTS_FAILED', report.main, `plugin.getToolEffects(defaultConfig) failed (${getErrorMessage(e)}); every tool counts as write.`);
    }
  }

  const seen = new Set<string>();
  definitions.forEach((definition, i) => {
    const fn = isRecord(definition) && isRecord(definition.function) ? definition.function : null;
    const name = fn && typeof fn.name === 'string' ? fn.name : '';
    if (!name) {
      error('TOOL_NAME_MISSING', `getToolDefinitions()[${i}]`, `Tool definition ${i} has no function.name.`);
      return;
    }
    if (seen.has(name)) {
      error('TOOL_NAME_DUPLICATE', `getToolDefinitions()[${i}]`, `Two tools are named ${name}.`);
      return;
    }
    seen.add(name);
    if (isReservedToolName(name)) {
      error('TOOL_NAME_RESERVED', `getToolDefinitions()[${i}]`, `The tool name ${name} belongs to a built-in Quilltap tool; Quilltap refuses it. Choose another name.`);
    }
    const effect = describeEffect(effects[name]);
    report.tools.push({ name, effect });
    if (effect === null) {
      warning(
        'TOOL_EFFECT_UNDECLARED',
        `getToolEffects().${name}`,
        `The tool ${name} declares no effect, so it counts as write and is withheld from turns that may not change anything. Declare it in getToolEffects.`,
      );
    }
  });
}
