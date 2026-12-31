/**
 * The chat route's scene-close actions:
 *
 * - `POST ?action=scene-close-draft` — draft one slice of the stretch (calls the model).
 * - `POST ?action=scene-close-standing` — propose standing facts for the histories a world change reaches (calls the model).
 * - `POST ?action=scene-close` — file the close, or with `dismiss` record a dismissal.
 * - `POST ?action=scene-close-refile` — file a stored close to the histories that did not take their entry.
 * - `POST ?action=scene-close-dismiss-before` — dismiss everything before a message.
 * - `GET ?action=scene-closes` — the chat's closes, for the dividers.
 * - `DELETE ?action=scene-close` — remove the latest close.
 */

import { requestUrl } from '@/lib/api/request-url';
import { errorResponse, successResponse, type ApiResponse } from '@/lib/api/responses';
import {
  sceneCloseDismissBeforeSchema,
  sceneCloseDraftSchema,
  sceneCloseRefileSchema,
  sceneCloseSchema,
  sceneCloseStandingSchema,
} from '@/lib/api/contract/schemas/history';
import { HistorySettingsDamagedError } from '@/lib/history/route';
import {
  SceneCloseError,
  dismissBefore,
  dismissStretch,
  draftCloseSlice,
  fileClose,
  listCloses,
  proposeCloseStanding,
  refileClose,
  removeLatestClose,
} from '@/lib/scene-close/service';
import { logger } from '@/lib/logger';

function refusal(error: unknown): ApiResponse | null {
  if (error instanceof SceneCloseError) return errorResponse(error.message, error.status);
  if (error instanceof HistorySettingsDamagedError) return errorResponse(error.message, 409);
  return null;
}

async function guarded(fn: () => Promise<ApiResponse>): Promise<ApiResponse> {
  try {
    return await fn();
  } catch (error) {
    const answer = refusal(error);
    if (answer) return answer;
    throw error;
  }
}

export function handleSceneCloseDraft(req: Request, chatId: string): Promise<ApiResponse> {
  return guarded(async () => {
    const body = sceneCloseDraftSchema.parse(await req.json());
    logger.debug('[SceneClose] Draft requested', { chatId, throughMessageId: body.throughMessageId, after: body.afterMessageId ?? null });
    return successResponse(await draftCloseSlice(chatId, body.throughMessageId, body.afterMessageId ?? null));
  });
}

export function handleSceneCloseStanding(req: Request, chatId: string): Promise<ApiResponse> {
  return guarded(async () => {
    const body = sceneCloseStandingSchema.parse(await req.json());
    return successResponse(await proposeCloseStanding(chatId, body.items));
  });
}

export function handleSceneClose(req: Request, chatId: string): Promise<ApiResponse> {
  return guarded(async () => {
    const body = sceneCloseSchema.parse(await req.json());
    if (body.dismiss) {
      if (body.items.length > 0) return errorResponse('A dismissal files no items.', 400);
      return successResponse({ close: await dismissStretch(chatId, body.throughMessageId, body.title) });
    }
    return successResponse(await fileClose(chatId, {
      throughMessageId: body.throughMessageId,
      title: body.title,
      items: body.items,
      standing: body.standing,
    }));
  });
}

export function handleSceneCloseRefile(req: Request, chatId: string): Promise<ApiResponse> {
  return guarded(async () => {
    const body = sceneCloseRefileSchema.parse(await req.json());
    logger.debug('[SceneClose] Refile requested', { chatId, sceneCloseId: body.sceneCloseId });
    return successResponse(await refileClose(chatId, body.sceneCloseId));
  });
}

export function handleSceneCloseDismissBefore(req: Request, chatId: string): Promise<ApiResponse> {
  return guarded(async () => {
    const body = sceneCloseDismissBeforeSchema.parse(await req.json());
    return successResponse({ close: await dismissBefore(chatId, body.beforeMessageId) });
  });
}

export function handleListSceneCloses(chatId: string): Promise<ApiResponse> {
  return guarded(async () => successResponse({ closes: await listCloses(chatId) }));
}

export function handleRemoveSceneClose(req: Request, chatId: string): Promise<ApiResponse> {
  return guarded(async () => {
    const sceneCloseId = requestUrl(req).searchParams.get('sceneCloseId');
    const removed = await removeLatestClose(chatId, sceneCloseId);
    return successResponse({ removed: removed.id });
  });
}
