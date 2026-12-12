/**
 * Logger types for Quilltap plugin development
 *
 * The logger factories (`createConsoleLogger`, `createNoopLogger`,
 * `createPluginLogger`) are runtime code, in `@quilltap/plugin-sdk/runtime`.
 *
 * @module @quilltap/plugin-sdk/contract/logger
 */

/**
 * Log level type
 */
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

/**
 * Log context metadata
 */
export interface LogContext {
  /** Context identifier (e.g., module name) */
  context?: string;
  /** Additional metadata */
  [key: string]: unknown;
}

/**
 * Logger interface that plugins can implement or receive
 *
 * This interface is compatible with Quilltap's built-in logger.
 * Plugins can use this interface to accept a logger from the host
 * application or implement their own logging.
 */
export interface PluginLogger {
  /**
   * Log a debug message
   * @param message Message to log
   * @param context Optional context metadata
   */
  debug(message: string, context?: LogContext): void;

  /**
   * Log an info message
   * @param message Message to log
   * @param context Optional context metadata
   */
  info(message: string, context?: LogContext): void;

  /**
   * Log a warning message
   * @param message Message to log
   * @param context Optional context metadata
   */
  warn(message: string, context?: LogContext): void;

  /**
   * Log an error message
   * @param message Message to log
   * @param context Optional context metadata
   * @param error Optional error object
   */
  error(message: string, context?: LogContext, error?: Error): void;
}
