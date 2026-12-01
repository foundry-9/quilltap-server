/**
 * Plugin Logger Bridge
 *
 * Builds the logger a plugin writes through: every call is forwarded to
 * Quilltap's core logger, tagged with the plugin's name. This is the host's
 * implementation of the `createLogger` service in `QuilltapHostServices`
 * (`@quilltap/plugin-types`); it is handed to plugins, together with the other
 * host services, by `lib/plugins/host-services.ts`.
 *
 * @module plugins/plugin-logger-bridge
 */

import type { LogContext, PluginLoggerWithChild } from '@quilltap/plugin-types';
import { logger } from '@/lib/logger';

/**
 * Create a child logger with plugin context
 *
 * @param pluginName - The plugin's name
 * @param additionalContext - Additional context to merge
 * @returns A logger that routes to Quilltap core
 */
function createPluginChildLogger(
  pluginName: string,
  additionalContext: LogContext = {}
): PluginLoggerWithChild {
  const baseContext = { plugin: pluginName, module: 'plugin', ...additionalContext };

  return {
    debug: (message: string, context?: LogContext) => {
      logger.debug(message, { ...baseContext, ...context });
    },

    info: (message: string, context?: LogContext) => {
      logger.info(message, { ...baseContext, ...context });
    },

    warn: (message: string, context?: LogContext) => {
      logger.warn(message, { ...baseContext, ...context });
    },

    error: (message: string, context?: LogContext, error?: Error) => {
      logger.error(message, { ...baseContext, ...context }, error);
    },

    child: (moreContext: LogContext): PluginLoggerWithChild => {
      return createPluginChildLogger(pluginName, { ...additionalContext, ...moreContext });
    },
  };
}

/**
 * Factory function that creates loggers for plugins
 *
 * @param pluginName - The plugin's name (e.g., 'qtap-plugin-openai')
 * @returns A logger that bridges to Quilltap core logging
 */
export function pluginLoggerFactory(pluginName: string): PluginLoggerWithChild {
  return createPluginChildLogger(pluginName);
}
