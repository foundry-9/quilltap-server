/**
 * Log levels
 *
 * The logger's level enum and its ordering, on their own so the transports
 * can name a level without importing `lib/logger.ts` (which imports them).
 * This file imports nothing. `lib/logger.ts` re-exports `LogLevel`, so its
 * importers keep `import { LogLevel } from '@/lib/logger'`.
 */

export enum LogLevel {
  ERROR = 'error',
  WARN = 'warn',
  INFO = 'info',
  DEBUG = 'debug',
  TRACE = 'trace',
}

/** Severity order: a message is written when its level is at or below the logger's. */
export const LOG_LEVELS: Record<LogLevel, number> = {
  [LogLevel.ERROR]: 0,
  [LogLevel.WARN]: 1,
  [LogLevel.INFO]: 2,
  [LogLevel.DEBUG]: 3,
  [LogLevel.TRACE]: 4,
};
