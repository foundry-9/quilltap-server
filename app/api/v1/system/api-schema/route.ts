/**
 * API Schema v1
 *
 * GET /api/v1/system/api-schema - The API's shape as JSON: every route, verb
 * and `?action=` with its summary, effect, what it returns and its body and
 * query schemas (JSON Schema, draft 7), from the registry in
 * `lib/api/contract/` (`buildApiSchema`). `docs/developer/API.md`'s generated
 * reference is written from the same value.
 *
 * **Context-free.** The body depends only on the registry and the version, so
 * it needs no database: an HTTP client (the CLI, a script, an agent) can read
 * the API's shape whatever the start-up phase, and while the instance is
 * locked. It takes no query parameters and no actions (an `?action=` is the
 * usual 400). Built once per process.
 */

import { NextResponse } from 'next/server';
import packageJson from '@/package.json';
import { buildApiSchema, type ApiSchema } from '@/lib/api/contract';
import { serverError } from '@/lib/api/responses';
import { logger } from '@/lib/logger';
import { createContextFreeHandler } from '@/lib/api/middleware';

export const dynamic = 'force-dynamic';

let built: ApiSchema | null = null;

/** The schema, built on first use and kept: the registry does not change while the process runs. */
function apiSchema(): ApiSchema {
  if (!built) {
    built = buildApiSchema(packageJson.version);
    logger.debug('API schema built', {
      context: 'api.v1.system.api-schema.GET',
      resources: built.resources.length,
      hash: built.hash,
    });
  }
  return built;
}

export const GET = createContextFreeHandler(async () => {
  try {
    const body = apiSchema();
    logger.debug('API schema served', { context: 'api.v1.system.api-schema.GET', hash: body.hash });
    return NextResponse.json(body);
  } catch (error) {
    logger.error(
      'Error building the API schema',
      { context: 'api.v1.system.api-schema.GET' },
      error instanceof Error ? error : new Error(String(error))
    );
    return serverError('Failed to build the API schema');
  }
});
