/**
 * @quilltap/plugin-sdk/testing — a stand-in for the Quilltap host, for a
 * plugin's own tests.
 *
 * `createTestHost()` provides fake host services (a logger that records every
 * line, an application version, a reserved tool-name check over a list the
 * test gives, and the guarded fetch the test gives) the way the host does
 * before it loads a
 * plugin, and withdraws them again. `checkExportShape` is the contract's own
 * check, so a test can hold a plugin's module to what the host will ask of
 * it, and `loadManifest` reads and validates a plugin's `manifest.json`.
 *
 * Never lent by the host: a plugin lists the SDK as a devDependency and this
 * entry is only for its tests.
 *
 * @packageDocumentation
 * @module @quilltap/plugin-sdk/testing
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  provideHostServices,
  validateManifest,
  withdrawHostServices,
  type HostFetch,
  type LogContext,
  type LogLevel,
  type PluginLoggerWithChild,
  type PluginManifest,
} from '@quilltap/plugin-sdk';

export { checkExportShape } from '@quilltap/plugin-sdk';

/** One line a plugin logged through the test host. */
export interface TestHostLogLine {
  plugin: string;
  level: LogLevel;
  message: string;
  context: LogContext;
  error?: Error;
}

/** Options for {@link createTestHost}. */
export interface TestHostOptions {
  /** The application version the host reports (default `0.0.0-test`). */
  appVersion?: string;
  /** The tool names the host reports as reserved (default none). */
  reservedToolNames?: readonly string[];
  /**
   * The host's guarded fetch, as `/runtime`'s `hostFetch` will call it
   * (default none: `hostFetch` then rejects with `HOST_SERVICE_MISSING`).
   */
  safeFetch?: HostFetch;
}

/** A fake host whose services are in place until {@link TestHost.withdraw}. */
export interface TestHost {
  /** Every line logged since the host was created (or since {@link TestHost.clearLog}). */
  readonly log: readonly TestHostLogLine[];
  /** The application version the host reports. */
  readonly appVersion: string;
  /** Forget the recorded lines. */
  clearLog(): void;
  /** Withdraw the host's services, as the host does when it unloads its plugins. */
  withdraw(): void;
}

/**
 * Provide fake host services, as Quilltap does before it loads a plugin. A
 * plugin's `createPluginLogger` then writes into {@link TestHost.log},
 * `getQuilltapVersion` returns the given version, `isReservedToolName`
 * answers from the given list and `hostFetch` calls the given `safeFetch`.
 * Call `withdraw()` when the
 * test ends (an `afterEach`).
 */
export function createTestHost(options: TestHostOptions = {}): TestHost {
  const appVersion = options.appVersion ?? '0.0.0-test';
  const lines: TestHostLogLine[] = [];
  const reserved = new Set(options.reservedToolNames ?? []);

  const makeLogger = (plugin: string, base: LogContext): PluginLoggerWithChild => {
    const write = (level: LogLevel) => (message: string, context?: LogContext, error?: Error): void => {
      lines.push({ plugin, level, message, context: { ...base, ...context }, ...(error ? { error } : {}) });
    };
    return {
      debug: write('debug'),
      info: write('info'),
      warn: write('warn'),
      error: write('error'),
      child: (additional: LogContext) => makeLogger(plugin, { ...base, ...additional }),
    };
  };

  provideHostServices({
    createLogger: (pluginName: string) => makeLogger(pluginName, { plugin: pluginName, module: 'plugin' }),
    appVersion,
    isReservedToolName: (name: string) => reserved.has(name),
    safeFetch: options.safeFetch,
  });

  return {
    get log() {
      return lines;
    },
    appVersion,
    clearLog() {
      lines.length = 0;
    },
    withdraw() {
      withdrawHostServices();
    },
  };
}

/**
 * Read and validate a plugin's `manifest.json`.
 *
 * @param dir - The plugin's directory
 * @throws When the file is missing, is not JSON, or fails the manifest schema
 */
export function loadManifest(dir: string): PluginManifest {
  const text = readFileSync(join(dir, 'manifest.json'), 'utf8');
  return validateManifest(JSON.parse(text));
}
