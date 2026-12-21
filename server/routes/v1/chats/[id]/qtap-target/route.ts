/**
 * Chat-scoped qtap:// target streaming.
 *
 * GET /api/v1/chats/:id/qtap-target?scope=...&filePath=...&mountPoint=...
 *
 * Resolves a qtap-addressed target through the same chat access rules as the
 * Salon's Document Mode, then streams the raw bytes. Used by global qtap image
 * links so non-Salon surfaces can reuse the existing fullscreen image viewer.
 */

import { requestUrl } from '@/lib/api/request-url';
import { promises as fs } from 'fs'
import { createContextParamsHandler, type RequestContext } from '@/lib/api/middleware'
import { badRequest, notFound, serverError } from '@/lib/api/responses'
import { logger } from '@/lib/logger'
import type { DocEditScope } from '@/lib/doc-edit'
import { documentAccessContextForChat, resolveOperatorDocPath } from '@/lib/documents/operator-doc-actions'
import { readMountFileBytes } from '@/lib/mount-index/read-file'
import { mimeForExtension } from '@/lib/mount-index/path-utils'
import { dispositionFor } from '@/lib/api/content-disposition'
import { serveStoredBytes } from '@/lib/api/serve-stored-bytes'
import { qtapTargetQuerySchema } from '@/lib/api/contract/schemas/chats'
import { getErrorMessage } from '@/lib/error-utils'

type Params = { id: string }

export const GET = createContextParamsHandler<Params>(
  async (req: Request, ctx: RequestContext, { id: chatId }) => {
    const parsed = qtapTargetQuerySchema.safeParse({
      filePath: requestUrl(req).searchParams.get('filePath') ?? undefined,
      scope: requestUrl(req).searchParams.get('scope') ?? undefined,
      mountPoint: requestUrl(req).searchParams.get('mountPoint') ?? undefined,
    })
    if (!parsed.success) {
      return badRequest(`Invalid query: ${parsed.error.issues.map((issue) => issue.message).join(', ')}`)
    }

    const chat = await ctx.repos.chats.findById(chatId)
    if (!chat) {
      return badRequest('Chat not found')
    }

    try {
      const resolved = await resolveOperatorDocPath(documentAccessContextForChat(chat), {
        scope: parsed.data.scope as DocEditScope,
        filePath: parsed.data.filePath,
        mountPoint: parsed.data.mountPoint,
      })

      let bytes: Buffer
      let mimeType: string

      if (resolved.mountPointId) {
        const raw = await readMountFileBytes(resolved.mountPointId, resolved.relativePath)
        bytes = raw.bytes
        mimeType = raw.mimeType
      } else {
        bytes = await fs.readFile(resolved.absolutePath)
        mimeType = mimeForExtension(resolved.relativePath)
      }

      const body = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      logger.debug('[Chats v1] Streaming qtap target', { chatId, scope: parsed.data.scope, mimeType })
      return serveStoredBytes(body, {
        mimeType,
        filename: resolved.relativePath.split('/').pop() || 'file',
        requested: dispositionFor(req),
        cacheControl: 'private, max-age=3600',
      })
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? (error as NodeJS.ErrnoException).code : undefined
      if (code === 'ENOENT' || code === 'SOURCE_NOT_FOUND') {
        return notFound('File')
      }
      logger.error('[Chats v1] Failed to stream qtap target', {
        chatId,
        filePath: parsed.data.filePath,
        scope: parsed.data.scope,
        mountPoint: parsed.data.mountPoint,
        error: getErrorMessage(error),
      })
      return serverError('Failed to stream qtap target')
    }
  }
)