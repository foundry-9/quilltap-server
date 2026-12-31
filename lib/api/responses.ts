/**
 * Standardized API Response Helpers
 *
 * Provides consistent response formatting across all API routes.
 * Consolidates error response patterns and ensures uniform API shape.
 */

import { StoreShutError, isStoreShut } from '@/lib/mount-index/file-op-error';
import { z } from 'zod';
import type { ErrorResponse } from '@/lib/api/contract/errors';
import type { DomainError } from '@/lib/domain-error';
import { GlyphSvgError } from '@/lib/glyph/svg';
import { logger } from '@/lib/logger';
import { DatabaseStoreError } from '@/lib/mount-index/database-store-error';
import { mapStrings, systemErrorCode, withoutDiskPaths, withoutKnownPaths } from '@/lib/public-error-text';

export type { ErrorResponse } from '@/lib/api/contract/errors';

/**
 * A web-standard `Response` that remembers the type of the body it was built
 * from. `__body` is a phantom: it is never set at run time, it only lets a
 * handler's declared return type carry `T` (`successResponse<T>(…)`).
 */
export type ApiResponse<T = unknown> = Response & { readonly __body?: T };

/** What an error answer may carry beside its sentence (§5.8). */
export interface ErrorResponseOptions {
  /** A stable machine code (`EMBEDDING_FAILED`, a file-operation code, …), at the top level. */
  code?: string;
  /** Machine data only: Zod issues, or a route's own data a client reads. */
  details?: unknown;
  /**
   * A route's own top-level keys (`unlockUrl`, `pepperState`, `projectId`,
   * `availableActions`, …). They never replace the standard keys.
   */
  extra?: Record<string, unknown> & { error?: never; message?: never; code?: never; details?: never };
  /**
   * Paths on disk the operator typed in this very request (a folder to browse
   * or to sync to), which the sentence may say back. Not sent as such.
   */
  typed?: readonly string[];
  /** Response headers (the 405's `Allow`). */
  headers?: HeadersInit;
}

/**
 * The one place an error body is assembled: `error`, then `message`, `code`,
 * `details`, then the route's own keys. No text in it names a file by its
 * place on disk. Under a 5xx (the server's own failure) every path is taken
 * out, in `details` and the route's own keys too; under a 4xx the sentence
 * loses a system error's path and any path under a folder this process works
 * in, and keeps other paths, which may be a document's. `typed` paths stay.
 */
function errorBody(
  error: string,
  message: string | undefined,
  status: number,
  opts: ErrorResponseOptions
): ErrorResponse {
  const failed = status >= 500;
  const told = (text: string) => (failed ? withoutDiskPaths : withoutKnownPaths)(text, opts.typed);
  const body: ErrorResponse = { error: error.trim() !== '' ? told(error) : 'Request failed' };
  if (message !== undefined) body.message = told(message);
  if (opts.code !== undefined) body.code = opts.code;
  if (opts.details !== undefined) {
    body.details = failed || typeof opts.details === 'string' ? mapStrings(opts.details, told) : opts.details;
  }
  if (!opts.extra) return body;
  return { ...body, ...(failed ? (mapStrings(opts.extra, told) as typeof opts.extra) : opts.extra) };
}

function errorJson(body: ErrorResponse, status: number, headers: HeadersInit | undefined): ApiResponse<ErrorResponse> {
  return Response.json(body, headers ? { status, headers } : { status });
}

/**
 * Create an error response: `{ error: <the sentence>, code?, details?, …extra }`.
 * The one door for an error body in the API; a grep-test
 * (`__tests__/unit/lib/api/error-body-chokepoint.test.ts`) refuses a
 * hand-built one.
 *
 * @param message - The sentence a person reads (never a category label: that is `categoryErrorResponse`)
 * @param status - HTTP status code (default: 500)
 * @param opts - `code`, `details`, the route's own `extra` keys, `headers`
 *
 * @example
 * ```ts
 * return errorResponse('Resource not found', 404);
 * return errorResponse(err.message, 400, { code: 'EMBEDDING_FAILED' });
 * return errorResponse('Locked', 423, { extra: { unlockUrl: '/unlock' } });
 * ```
 */
export function errorResponse(
  message: string,
  status: number = 500,
  opts: ErrorResponseOptions = {}
): ApiResponse<ErrorResponse> {
  return errorJson(errorBody(message, undefined, status, opts), status, opts.headers);
}

/**
 * A category answer: `{ error: <category label>, message: <the sentence>, … }`.
 * Only `validationError`, the plugin route dispatcher, the retired
 * pepper-vault route and the origin gate's 403 (`server/app.ts`) answer this
 * way; a reader shows `message`
 * (`errorSentence`, `lib/api/contract/errors.ts`).
 */
export function categoryErrorResponse(
  category: string,
  message: string,
  status: number,
  opts: ErrorResponseOptions = {}
): ApiResponse<ErrorResponse> {
  return errorJson(errorBody(category, message, status, opts), status, opts.headers);
}

/**
 * Create a success response with data
 *
 * @param data - Response data
 * @param status - HTTP status code (default: 200)
 * @returns A Response with data JSON
 *
 * @example
 * ```ts
 * const character = await repos.characters.findById(id);
 * return successResponse({ character });
 * ```
 */
export function successResponse<T>(
  data: T,
  status: number = 200
): ApiResponse<T> {
  return Response.json(data, { status });
}

/**
 * Create a success response with just a message
 *
 * @param message - Success message
 * @param status - HTTP status code (default: 200)
 * @returns A Response with message JSON
 *
 * @example
 * ```ts
 * await repos.characters.delete(id);
 * return messageResponse('Character deleted successfully');
 * ```
 */
export function messageResponse(
  message: string,
  status: number = 200
): ApiResponse<{ message: string }> {
  return Response.json({ message }, { status });
}

/**
 * Create a validation error response from Zod errors
 *
 * @param zodError - The Zod validation error
 * @returns A Response with 400 status and error details
 *
 * @example
 * ```ts
 * try {
 *   const data = schema.parse(body);
 * } catch (error) {
 *   if (error instanceof z.ZodError) {
 *     return validationError(error);
 *   }
 *   throw error;
 * }
 * ```
 */
export function validationError(
  zodError: z.ZodError
): ApiResponse<ErrorResponse> {
  return categoryErrorResponse('Validation error', summarizeZodIssues(zodError), 400, { details: zodError.issues });
}

/**
 * The issues as one readable line — `name: Name is required; maxContext: …` —
 * so a form can show what was wrong rather than "Validation error". A message
 * a schema spelled for the user (`.min(1, 'Name is required')`) arrives as
 * written.
 */
export function summarizeZodIssues(zodError: z.ZodError): string {
  return zodError.issues
    .map((issue) => (issue.path.length > 0 ? `${issue.path.join('.')}: ${issue.message}` : issue.message))
    .join('; ');
}

/**
 * Create an unauthorized response
 *
 * @param message - Optional custom message (default: 'Unauthorized')
 * @returns A Response with 401 status
 */
export function unauthorized(
  message: string = 'Unauthorized'
): ApiResponse<ErrorResponse> {
  return errorResponse(message, 401);
}

/**
 * Create a forbidden response
 *
 * @param message - Optional custom message (default: 'Forbidden')
 * @returns A Response with 403 status
 */
export function forbidden(
  message: string = 'Forbidden'
): ApiResponse<ErrorResponse> {
  return errorResponse(message, 403);
}

/**
 * Create a not found response
 *
 * @param resource - Optional resource type for message (e.g., 'Character')
 * @returns A Response with 404 status
 */
export function notFound(
  resource?: string
): ApiResponse<ErrorResponse> {
  const message = resource ? `${resource} not found` : 'Not found';
  return errorResponse(message, 404);
}

/**
 * Create a conflict response
 *
 * @param message - Conflict description
 * @returns A Response with 409 status
 */
export function conflict(
  message: string
): ApiResponse<ErrorResponse> {
  return errorResponse(message, 409);
}

/**
 * Create a bad request response
 *
 * @param message - Error description
 * @param details - Optional additional details
 * @returns A Response with 400 status
 */
export function badRequest(
  message: string,
  details?: unknown
): ApiResponse<ErrorResponse> {
  return errorResponse(message, 400, details === undefined ? {} : { details });
}

/**
 * The answer a refusal carries: its status, sentence, code, details and other
 * keys. The middleware answers with it for every {@link DomainError} that
 * leaves a handler (`mapRouteError`); a route with a mapper of its own uses it
 * until that mapper goes.
 *
 * @param typed - Paths the operator typed in this request (see {@link ErrorResponseOptions})
 */
export function refusalResponse(error: DomainError, typed?: readonly string[]): ApiResponse<ErrorResponse> {
  const { status, code, details, extra } = error.refusal;
  return errorResponse(error.sentence, status, {
    ...(code !== null && { code }),
    ...(details !== undefined && { details }),
    ...(extra && { extra: extra as ErrorResponseOptions['extra'] }),
    typed,
  });
}

/**
 * The 400 for a glyph SVG the sanitiser refused, and null for any other error:
 * for the Inventory's own mapping, which asks it first.
 */
export function glyphSvgErrorResponse(error: unknown): ApiResponse<ErrorResponse> | null {
  return error instanceof GlyphSvgError ? refusalResponse(error) : null;
}

/**
 * The 409 for a write that a document store refused. Either its path has no
 * room: a folder is there, or a file is there or above it, and the sentence names
 * what is in the way, so the person can rename it. Or the store takes no write,
 * being switched off or converted (#1507): the sentence names the store. Null for
 * any other error.
 * The route middleware answers it as it does every refusal (`mapRouteError`); a
 * route that catches for itself asks here before it answers its own 500, or
 * lets every refusal through (`isDomainError`), and the fence in
 * `path-taken-answered.test.ts` finds the one that does not. The document routes
 * answer a 400, because their 409 says that the document changed, and so do the
 * album saves of `saveImageToAlbum`, whose 409 says that the album has the picture.
 */
export function storeWriteErrorResponse(error: unknown): ApiResponse<ErrorResponse> | null {
  if (isStoreShut(error)) {
    logger.debug('Write refused: the store takes none right now', { error: error.message });
    return refusalResponse(error);
  }
  if (!(error instanceof DatabaseStoreError && error.noRoom)) return null;
  logger.debug('Write refused: something else has the path', { error: error.message, noRoom: error.noRoom });
  return refusalResponse(error);
}

/**
 * The same 409 for the sentence alone, where the refusal reached the route as an answer
 * and not as an error (`triggerAvatarGeneration`). It carries `storeShut`, which a bare
 * {@link conflict} would leave out.
 */
export const storeShutResponse = (sentence: string): ApiResponse<ErrorResponse> => refusalResponse(new StoreShutError(sentence));

/**
 * Create an internal server error response
 *
 * @param message - Optional custom message (default: 'Internal server error')
 * @returns A Response with 500 status
 */
export function serverError(
  message: string = 'Internal server error'
): ApiResponse<ErrorResponse> {
  return errorResponse(message, 500);
}

/**
 * The 500 for an unexpected failure: the sentence, and the system's code for
 * it when there is one (`Failed to read document (EACCES)`). The error's own
 * message is for the log, which the caller writes. Where the reason is worth
 * telling, answer `serverError(publicErrorMessage(error, sentence))` instead
 * (`lib/public-error-text.ts`).
 *
 * @param sentence - What failed, in plain words
 * @param error - The caught error
 */
export function serverFailure(sentence: string, error: unknown): ApiResponse<ErrorResponse> {
  const code = systemErrorCode(error);
  return serverError(code ? `${sentence} (${code})` : sentence);
}

/**
 * Create a created response (201)
 *
 * @param data - The created resource data
 * @returns A Response with 201 status
 *
 * @example
 * ```ts
 * const character = await repos.characters.create(data);
 * return created({ character });
 * ```
 */
export function created<T>(data: T): ApiResponse<T> {
  return Response.json(data, { status: 201 });
}

/**
 * Create a no content response (204)
 *
 * @returns A Response with 204 status and no body
 */
export function noContent(): ApiResponse<null> {
  return new Response(null, { status: 204 });
}

/**
 * Wrap an async handler with standard error handling
 *
 * Catches errors and returns appropriate error responses.
 * Handles Zod validation errors specially.
 *
 * @param handler - Async handler function
 * @param errorMessage - Message for unhandled errors
 * @returns The handler result or error response
 *
 * @example
 * ```ts
 * export async function POST(req: Request) {
 *   return withErrorHandling(async () => {
 *     const body = await req.json();
 *     const data = schema.parse(body);
 *     const result = await someOperation(data);
 *     return successResponse(result);
 *   }, 'Failed to create resource');
 * }
 * ```
 */
export async function withErrorHandling(
  handler: () => Promise<ApiResponse>,
  errorMessage: string = 'Operation failed'
): Promise<ApiResponse> {
  try {
    return await handler();
  } catch (error) {
    if (error instanceof z.ZodError) {
      return validationError(error);
    }

    // Log would be done by caller typically
    return serverError(errorMessage);
  }
}
