/**
 * Instance-Setting Route Handlers
 *
 * The GET/PUT pair every instance-wide JSON setting route exposes
 * (`/api/v1/settings/brahma-console`, `data-retention`, `taboo`, …):
 *
 *   GET → read the setting → 200 with the value, and `damaged: true` beside
 *         it when the stored one is damaged and this is what can be kept of it
 *   PUT → hand the body to the setting's patch door, which lays it over the
 *         stored value, validates and stores in one transaction → 200 with
 *         what was stored
 *
 * PUT merges rather than replaces, so a partial body (`{}` in particular)
 * never wipes a field back to its schema default. The merge is the door's and
 * never this module's: a value read here could be stale, or the defaults after
 * a failed read. Validation failures (a `ZodError` from the door) and a body
 * that is not JSON answer 400 without writing; anything else thrown, a failed
 * read included, answers 500 with a per-setting message. Response shapes and log/error strings are derived from `label` so
 * the three routes stay byte-for-byte what they were when each was
 * hand-written.
 */

import { z } from 'zod';
import { createContextHandler, type RequestContext } from '@/lib/api/middleware';
import { successResponse, serverError, validationError } from '@/lib/api/responses';
import type { SettingForEdit } from '@/lib/instance-settings';
import { logger } from '@/lib/logger';
import { toError } from '@/lib/error-utils';

export interface InstanceSettingHandlerConfig<T extends object> {
  /**
   * Kebab-case setting name as it appears in error strings
   * (`Failed to fetch <label> settings`). Capitalised for the info/debug
   * lines (`<Label> settings updated (instance-wide)`).
   */
  label: string;
  /**
   * `readSettingForEdit` from `@/lib/instance-settings`, for this setting's key.
   * It throws when the row cannot be read, which answers 500 and not defaults.
   */
  read: () => Promise<SettingForEdit<T>>;
  /**
   * The setting's patch door from `@/lib/instance-settings`
   * (`setHistorySettings` and its siblings): lay the body over what is stored,
   * validate the result, store it and answer it. A value the schema refuses is
   * a `ZodError`, with nothing written.
   */
  patch: (body: Partial<T>) => Promise<T>;
  /** Fields worth logging alongside a read or a successful update. */
  logSummary: (settings: T) => Record<string, unknown>;
  /**
   * Read-only facts to send beside the setting on GET and PUT (the
   * parallel-calls card's "is the background model local?"). Never stored:
   * the patch door drops a field its schema does not name. A failure
   * here must not fail the request, so the hook answers `{}` rather than throw.
   */
  extras?: (context: RequestContext) => Promise<Record<string, unknown>>;
}

function capitalise(label: string): string {
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/**
 * Build the `{ GET, PUT }` pair for one instance-wide JSON setting. Route
 * files export the result directly:
 *
 * ```ts
 * export const { GET, PUT } = createInstanceSettingHandlers({ ... });
 * ```
 */
export function createInstanceSettingHandlers<T extends object>(
  config: InstanceSettingHandlerConfig<T>,
) {
  const { label, read, patch, logSummary, extras } = config;
  const withExtras = async (settings: T, context: RequestContext): Promise<T | (T & Record<string, unknown>)> =>
    extras ? { ...(await extras(context)), ...settings } : settings;
  const Label = capitalise(label);

  const GET = createContextHandler(async (_req, context) => {
    try {
      const { value, damaged } = await read();
      logger.debug(`[Settings v1] ${Label} settings fetched`, { ...logSummary(value), damaged });
      const settings = await withExtras(value, context);
      // Read-only, as the extras are: the patch door drops it from a body.
      return successResponse(damaged ? { ...settings, damaged: true } : settings);
    } catch (error) {
      logger.error(
        `[Settings v1] Error fetching ${label} settings`,
        {},
        toError(error),
      );
      return serverError(`Failed to fetch ${label} settings`);
    }
  });

  // No actions on PUT: the registry declares none, so an `?action=` is the wrapper's 400, never an update.
  const PUT = createContextHandler(async (req: Request, context) => {
    // Read outside the try: a body that is not JSON is the middleware's 400.
    const body = await req.json();
    try {
      // `patch` spreads what it is given, so a body that is not an object names no field.
      const saved = await patch(body as Partial<T>);
      logger.info(`[Settings v1] ${Label} settings updated (instance-wide)`, logSummary(saved));
      return successResponse(await withExtras(saved, context));
    } catch (error) {
      if (error instanceof z.ZodError) {
        logger.debug(`[Settings v1] Refused a ${label} settings update`, { issues: error.issues.length });
        return validationError(error);
      }
      logger.error(
        `[Settings v1] Error updating ${label} settings`,
        {},
        toError(error),
      );
      return serverError(`Failed to update ${label} settings`);
    }
  });

  return { GET, PUT };
}
