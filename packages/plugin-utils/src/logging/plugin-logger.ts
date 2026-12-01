/**
 * Plugin Logger Bridge
 *
 * Provides a logger factory for plugins that automatically bridges
 * to Quilltap's core logging when running inside the host application,
 * or falls back to console logging when running standalone.
 *
 * @module @quilltap/plugin-utils/logging/plugin-logger
 */

import type {
  LogContext,
  LogLevel,
  PluginLoggerFactory,
  PluginLoggerWithChild,
} from '@quilltap/plugin-types';
import { provideHostServices, readHostServices } from '@quilltap/plugin-types';

// The logger-with-child shape is part of the host contract and is defined in
// @quilltap/plugin-types. Re-exported so existing imports from this package
// keep working.
export type { PluginLoggerWithChild } from '@quilltap/plugin-types';

/**
 * Get the logger factory the host provided
 *
 * The host hands its services over through `@quilltap/plugin-types`
 * (`readHostServices`), which is the only place that knows how they travel.
 *
 * @returns The host's factory, or null when not running inside Quilltap
 */
function getCoreLoggerFactory(): PluginLoggerFactory | null {
  return readHostServices().createLogger ?? null;
}

/**
 * Inject the core logger factory from Quilltap host
 *
 * **Internal API - not for plugin use**
 *
 * @deprecated The host provides its services through `provideHostServices`
 * in `@quilltap/plugin-types`. Kept for callers that still use it; it does the
 * same thing.
 *
 * @param factory A function that creates a child logger for a plugin
 */
export function __injectCoreLoggerFactory(factory: PluginLoggerFactory): void {
  provideHostServices({ createLogger: factory });
}

/**
 * Clear the injected core logger factory
 *
 * Useful for testing or when unloading the plugin system.
 *
 * **Internal API - not for plugin use**
 *
 * @deprecated See {@link __injectCoreLoggerFactory}.
 */
export function __clearCoreLoggerFactory(): void {
  provideHostServices({ createLogger: undefined });
}

/**
 * Check if a core logger has been injected
 *
 * @returns True if running inside Quilltap with core logging available
 */
export function hasCoreLogger(): boolean {
  return getCoreLoggerFactory() !== null;
}

/**
 * Create a console logger with child support
 *
 * @param prefix Logger prefix
 * @param minLevel Minimum log level
 * @param baseContext Base context to include in all logs
 */
function createConsoleLoggerWithChild(
  prefix: string,
  minLevel: LogLevel = 'debug',
  baseContext: LogContext = {}
): PluginLoggerWithChild {
  const levels: LogLevel[] = ['debug', 'info', 'warn', 'error'];
  const shouldLog = (level: LogLevel): boolean =>
    levels.indexOf(level) >= levels.indexOf(minLevel);

  const formatContext = (context?: LogContext): string => {
    const merged = { ...baseContext, ...context };
    const entries = Object.entries(merged)
      .filter(([key]) => key !== 'context')
      .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
      .join(' ');
    return entries ? ` ${entries}` : '';
  };

  const logger: PluginLoggerWithChild = {
    debug: (message: string, context?: LogContext): void => {
      if (shouldLog('debug')) {
        console.debug(`[${prefix}] ${message}${formatContext(context)}`);
      }
    },

    info: (message: string, context?: LogContext): void => {
      if (shouldLog('info')) {
        console.info(`[${prefix}] ${message}${formatContext(context)}`);
      }
    },

    warn: (message: string, context?: LogContext): void => {
      if (shouldLog('warn')) {
        console.warn(`[${prefix}] ${message}${formatContext(context)}`);
      }
    },

    error: (message: string, context?: LogContext, error?: Error): void => {
      if (shouldLog('error')) {
        console.error(
          `[${prefix}] ${message}${formatContext(context)}`,
          error ? `\n${error.stack || error.message}` : ''
        );
      }
    },

    child: (additionalContext: LogContext): PluginLoggerWithChild => {
      return createConsoleLoggerWithChild(prefix, minLevel, {
        ...baseContext,
        ...additionalContext,
      });
    },
  };

  return logger;
}

/**
 * Create a plugin logger that bridges to Quilltap core logging
 *
 * When running inside Quilltap:
 * - Routes all logs to the core logger
 * - Tags logs with `{ plugin: pluginName, module: 'plugin' }`
 * - Logs appear in Quilltap's combined.log and console
 *
 * When running standalone:
 * - Falls back to console logging with `[pluginName]` prefix
 * - Respects the specified minimum log level
 *
 * @param pluginName - The plugin identifier (e.g., 'qtap-plugin-openai')
 * @param minLevel - Minimum log level when running standalone (default: 'debug')
 * @returns A logger instance
 *
 * @example
 * ```typescript
 * // In your plugin's provider.ts
 * import { createPluginLogger } from '@quilltap/plugin-utils';
 *
 * const logger = createPluginLogger('qtap-plugin-my-provider');
 *
 * export class MyProvider implements LLMProvider {
 *   async sendMessage(params: LLMParams, apiKey: string): Promise<LLMResponse> {
 *     logger.debug('Sending message', { model: params.model });
 *
 *     try {
 *       const response = await this.client.chat({...});
 *       logger.info('Received response', { tokens: response.usage?.total_tokens });
 *       return response;
 *     } catch (error) {
 *       logger.error('Failed to send message', { model: params.model }, error as Error);
 *       throw error;
 *     }
 *   }
 * }
 * ```
 */
export function createPluginLogger(
  pluginName: string,
  minLevel: LogLevel = 'debug'
): PluginLoggerWithChild {
  // Check for core logger factory from global namespace
  const coreFactory = getCoreLoggerFactory();
  if (coreFactory) {
    return coreFactory(pluginName);
  }

  // Standalone mode: use enhanced console logger
  return createConsoleLoggerWithChild(pluginName, minLevel);
}

/**
 * Get the minimum log level from environment
 *
 * Checks for LOG_LEVEL or QUILLTAP_LOG_LEVEL environment variables.
 * Useful for configuring standalone plugin logging.
 *
 * @returns The configured log level, or 'info' as default
 */
export function getLogLevelFromEnv(): LogLevel {
  if (typeof process !== 'undefined' && process.env) {
    const envLevel = process.env.LOG_LEVEL || process.env.QUILLTAP_LOG_LEVEL;
    if (envLevel && ['debug', 'info', 'warn', 'error'].includes(envLevel)) {
      return envLevel as LogLevel;
    }
  }
  return 'info';
}
