/**
 * Structured logging utility for Quilltap
 * Provides consistent logging format across the application
 */

import { LogTransport, ConsoleTransport, getFileTransport } from '@/lib/logging/transports';
import { env } from '@/lib/env';
import { getLogsDir, isDockerEnvironment } from '@/lib/paths';
import { hasParentChannel, isJobChild } from '@/lib/process/runtime';

export enum LogLevel {
  ERROR = 'error',
  WARN = 'warn',
  INFO = 'info',
  DEBUG = 'debug',
  TRACE = 'trace',
}

const LOG_LEVELS = {
  [LogLevel.ERROR]: 0,
  [LogLevel.WARN]: 1,
  [LogLevel.INFO]: 2,
  [LogLevel.DEBUG]: 3,
  [LogLevel.TRACE]: 4,
};

const CURRENT_LEVEL =
  LOG_LEVELS[
    (process.env.LOG_LEVEL as LogLevel) || LogLevel.INFO
  ];

interface LogContext {
  [key: string]: any;
}

/**
 * Initialize transports based on environment configuration
 *
 * Uses centralized path resolution from lib/paths.ts for log directory,
 * with fallback to LOG_FILE_PATH env var if explicitly set to a custom value.
 *
 * The file transport is the process's one transport for its directory
 * (`getFileTransport`), however many bundle copies of this module build a
 * logger (#475). In the background-job child the only transport is the
 * parent channel: the parent owns the only file logger, so the child never
 * opens or purges the log directory, and a record logged while the child's
 * imports are still evaluating already goes to the parent.
 */
function initializeTransports(): LogTransport[] {
  if (isJobChild()) {
    return [createParentChannelTransport()];
  }

  const transports: LogTransport[] = [];
  const output = env.LOG_OUTPUT || 'console';

  if (output === 'console' || output === 'both') {
    transports.push(new ConsoleTransport());
  }

  if (output === 'file' || output === 'both') {
    const maxFileSize = env.LOG_FILE_MAX_SIZE ? Number.parseInt(env.LOG_FILE_MAX_SIZE) : undefined;
    const maxFiles = env.LOG_FILE_MAX_FILES ? Number.parseInt(env.LOG_FILE_MAX_FILES) : undefined;

    // Use explicit LOG_FILE_PATH if set to a non-default value, otherwise use centralized path
    // Default value from env schema is './logs', so check if it's been explicitly changed
    const logPath = env.LOG_FILE_PATH && env.LOG_FILE_PATH !== './logs'
      ? env.LOG_FILE_PATH
      : getLogsDir();

    transports.push(getFileTransport(
      logPath,
      maxFileSize,
      maxFiles
    ));
  }

  return transports;
}

/**
 * The job child's transport. Lazily required, so the parent process never
 * loads child-only code.
 */
function createParentChannelTransport(): LogTransport {
  const { ParentChannelTransport } = require('@/lib/logging/transports/parent-channel') as {
    ParentChannelTransport: new () => LogTransport;
  };
  return new ParentChannelTransport();
}

class Logger {
  private context: LogContext;
  private transports: LogTransport[];
  private minLevel: number;

  constructor(context: LogContext = {}, transports?: LogTransport[], minLevel?: LogLevel) {
    this.context = context;
    this.transports = transports || initializeTransports();
    this.minLevel = minLevel ? LOG_LEVELS[minLevel] : CURRENT_LEVEL;
  }

  /**
   * Create a child logger with additional context
   */
  child(additionalContext: LogContext): Logger {
    // Find the LogLevel key that matches this.minLevel value
    const levelKey = Object.keys(LOG_LEVELS).find(key => LOG_LEVELS[key as LogLevel] === this.minLevel) as LogLevel | undefined;
    return new Logger({ ...this.context, ...additionalContext }, this.transports, levelKey);
  }

  /**
   * Log an error message
   */
  error(message: string, context?: LogContext, error?: Error): void {
    this.log(LogLevel.ERROR, message, context, error);
  }

  /**
   * Log a warning message
   */
  warn(message: string, context?: LogContext): void {
    this.log(LogLevel.WARN, message, context);
  }

  /**
   * Log an info message
   */
  info(message: string, context?: LogContext): void {
    this.log(LogLevel.INFO, message, context);
  }

  /**
   * Log a debug message
   */
  debug(message: string, context?: LogContext): void {
    this.log(LogLevel.DEBUG, message, context);
  }

  /**
   * Log a trace message (most verbose, below debug)
   */
  trace(message: string, context?: LogContext): void {
    this.log(LogLevel.TRACE, message, context);
  }

  /**
   * Internal logging implementation
   */
  private log(
    level: LogLevel,
    message: string,
    context?: LogContext,
    error?: Error
  ): void {
    if (LOG_LEVELS[level] > this.minLevel) {
      return;
    }

    const timestamp = new Date().toISOString();
    const logData = {
      timestamp,
      level,
      message,
      context: {
        ...this.context,
        ...context,
      },
      error: error ? {
        name: error.name,
        message: error.message,
        stack: error.stack,
      } : undefined,
    };

    // Write to all configured transports
    for (const transport of this.transports) {
      try {
        const result = transport.write(logData);
        // Handle async transports
        if (result instanceof Promise) {
          result.catch((err) => {
            console.error('Transport write failed:', err);
          });
        }
      } catch (err) {
        console.error('Transport write failed:', err);
      }
    }
  }

  /**
   * Log an HTTP request
   */
  logRequest(
    method: string,
    path: string,
    statusCode: number,
    duration: number,
    context?: LogContext
  ): void {
    this.info('HTTP request', {
      method,
      path,
      statusCode,
      duration,
      ...context,
    });
  }

  /**
   * Log an API key operation (without exposing the key)
   */
  logApiKeyOperation(
    operation: 'encrypt' | 'decrypt' | 'test' | 'create' | 'delete',
    provider: string,
    userId: string,
    success: boolean
  ): void {
    this.info('API key operation', {
      operation,
      provider,
      userId,
      success,
    });
  }

  /**
   * Log LLM API call (without exposing API key or full content)
   */
  logLLMCall(
    provider: string,
    model: string,
    tokenCount: number | null,
    success: boolean,
    duration: number
  ): void {
    this.info('LLM API call', {
      provider,
      model,
      tokenCount,
      success,
      duration,
    });
  }

  /**
   * Log authentication events
   */
  logAuth(
    event: 'signin' | 'signout' | 'signup' | 'error',
    provider: string | null,
    userId: string | null,
    success: boolean
  ): void {
    this.info('Authentication event', {
      event,
      provider,
      userId,
      success,
    });
  }
}

// Export singleton instance
export const logger = new Logger({
  service: 'quilltap',
  environment: process.env.NODE_ENV || 'development',
});

// Export class for creating child loggers
export { Logger };

/**
 * Replace the singleton logger's transports with a single
 * ParentChannelTransport. Called once at the top of the forked job-runner
 * child's bootstrap so every log record produced inside the child
 * (including from `child` loggers spun off via `.child(...)`) is forwarded
 * to the parent process for unified file writing.
 *
 * In the child, `initializeTransports()` already starts the singleton on
 * the parent channel; this swap also covers a logger module evaluated before
 * the job-child variable was set, and gives the child a fresh channel
 * transport whatever it started with.
 *
 * Safe no-op if `process.send` is unavailable (i.e. running standalone).
 */
export function installChildLoggerTransport(): void {
  if (!hasParentChannel()) return;

  const transport = createParentChannelTransport();

  // Cast through unknown — we are intentionally mutating the singleton's
  // private `transports` field. Child loggers created via `.child(...)`
  // share the same transports array reference, so a single splice swap
  // propagates to every existing child logger as well.
  const internal = logger as unknown as { transports: LogTransport[] };
  internal.transports.splice(0, internal.transports.length, transport);
}
