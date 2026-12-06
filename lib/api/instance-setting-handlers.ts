/**
 * Instance-Setting Route Handlers
 *
 * The GET/PUT pair every instance-wide JSON setting route exposes
 * (`/api/v1/settings/brahma-console`, `data-retention`, `taboo`, …):
 *
 *   GET → read the setting → 200 with the value
 *   PUT → merge the body over the stored value → validate → store → 200 with
 *         what was stored
 *
 * PUT merges rather than replaces, so a partial body (`{}` in particular)
 * never wipes a field back to its schema default. Validation failures and a
 * body that is not JSON answer 400 without writing; anything thrown answers 500 with a per-setting
 * message. Response shapes and log/error strings are derived from `label` so
 * the three routes stay byte-for-byte what they were when each was
 * hand-written.
 */

import type { NextRequest } from 'next/server';
import type { z } from 'zod';
import { createContextHandler, type RequestContext } from '@/lib/api/middleware';
import { dispatchAction } from '@/lib/api/middleware/actions';
import { successResponse, serverError, validationError } from '@/lib/api/responses';
import { logger } from '@/lib/logger';

export interface InstanceSettingHandlerConfig<T extends object> {
  /**
   * Kebab-case setting name as it appears in error strings
   * (`Failed to fetch <label> settings`). Capitalised for the info/debug
   * lines (`<Label> settings updated (instance-wide)`).
   */
  label: string;
  /** Typed reader from `@/lib/instance-settings`. */
  get: () => Promise<T>;
  /**
   * Typed writer. When it resolves to the stored value (the way
   * `setTabooSettings` does after normalising) that value is echoed back;
   * otherwise the validated payload is.
   */
  set: (value: T) => Promise<T | void>;
  /** The setting's Zod schema — the PUT contract is `schema.safeParse({...current, ...body})`. */
  schema: z.ZodType<T>;
  /** Fields worth logging alongside a read or a successful update. */
  logSummary: (settings: T) => Record<string, unknown>;
  /**
   * Read-only facts to send beside the setting on GET and PUT (the
   * parallel-calls card's "is the background model local?"). Never stored:
   * the PUT body is validated against `schema`, which drops them. A failure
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
  const { label, get, set, schema, logSummary, extras } = config;
  const withExtras = async (settings: T, context: RequestContext): Promise<T | (T & Record<string, unknown>)> =>
    extras ? { ...(await extras(context)), ...settings } : settings;
  const Label = capitalise(label);

  const GET = createContextHandler(async (_req, context) => {
    try {
      const settings = await get();
      logger.debug(`[Settings v1] ${Label} settings fetched`, logSummary(settings));
      return successResponse(await withExtras(settings, context));
    } catch (error) {
      logger.error(
        `[Settings v1] Error fetching ${label} settings`,
        {},
        error instanceof Error ? error : undefined,
      );
      return serverError(`Failed to fetch ${label} settings`);
    }
  });

  // No actions on PUT: an unknown `?action=` is a 400, never an update.
  const PUT = createContextHandler(async (req: NextRequest, context) => dispatchAction(req, {}, async () => {
    // Read outside the try: a body that is not JSON is the middleware's 400.
    const body = await req.json();
    try {
      const current = await get();
      const parsed = schema.safeParse({ ...current, ...body });
      if (!parsed.success) {
        return validationError(parsed.error);
      }

      const saved = (await set(parsed.data)) ?? parsed.data;
      logger.info(`[Settings v1] ${Label} settings updated (instance-wide)`, logSummary(saved));
      return successResponse(await withExtras(saved, context));
    } catch (error) {
      logger.error(
        `[Settings v1] Error updating ${label} settings`,
        {},
        error instanceof Error ? error : undefined,
      );
      return serverError(`Failed to update ${label} settings`);
    }
  }));

  return { GET, PUT };
}
