/**
 * Where the log files go, and how large they may grow.
 *
 * The one reading of `LOG_FILE_PATH`, `LOG_FILE_MAX_SIZE` and
 * `LOG_FILE_MAX_FILES`. Two loggers write to the same files: `lib/logger.ts`,
 * which passes the validated `env`, and the migration logger
 * (`migrations/lib/logger.ts`), which runs before `lib/env` may be loaded and
 * passes `process.env`. They must agree, because the process keeps one file
 * transport per directory and its first caller's limits win.
 *
 * This module must not import `lib/env` or `lib/logger`.
 */

import { getLogsDir } from '@/lib/paths';

/** The schema's default for `LOG_FILE_PATH`: it means "not set". */
const DEFAULT_LOG_FILE_PATH = './logs';

export interface FileLogSettings {
  LOG_FILE_PATH?: string;
  LOG_FILE_MAX_SIZE?: string;
  LOG_FILE_MAX_FILES?: string;
}

export interface FileLogTarget {
  dir: string;
  /** Undefined when not set, or not a whole number: the transport's default applies. */
  maxFileSize?: number;
  maxFiles?: number;
}

function wholeNumber(value: string | undefined): number | undefined {
  return value && /^\d+$/.test(value) ? Number.parseInt(value, 10) : undefined;
}

/** The log folder and limits: an explicit `LOG_FILE_PATH`, else the instance's `logs/`. */
export function fileLogTarget(settings: FileLogSettings): FileLogTarget {
  const explicit = settings.LOG_FILE_PATH;
  return {
    dir: explicit && explicit !== DEFAULT_LOG_FILE_PATH ? explicit : getLogsDir(),
    maxFileSize: wholeNumber(settings.LOG_FILE_MAX_SIZE),
    maxFiles: wholeNumber(settings.LOG_FILE_MAX_FILES),
  };
}
