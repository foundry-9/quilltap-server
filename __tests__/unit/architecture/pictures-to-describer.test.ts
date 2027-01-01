/**
 * Who may have a picture put into words by a vision model. What Quilltap does of
 * its own accord goes through `autoDescribeChatImageAttachment`, which leaves out a
 * picture that is closed to embedding (`isPictureClosed`). Every other place here
 * sends a picture because a person or a character asked, or attached it.
 */

import { defineFence } from '../../helpers/fence'

defineFence({
  name: 'a picture sent to a vision model outside the known places',
  door: '`autoDescribeChatImageAttachment` (lib/photos/auto-describe-attachment.ts) for what nobody asked for; add a place where somebody did, with who asks',
  roots: ['lib', 'server'],
  sees: ['lib/photos/auto-describe-attachment.ts', 'lib/chat/file-attachment-fallback.ts', 'lib/llm/vision-request.ts'],
  find: /(?<!function )\b(?:generateImageDescription|processFileAttachmentFallback|sendVisionRequest)\s*\(/,
  allowed: {
    'lib/photos/auto-describe-attachment.ts#autoDescribeChatImageAttachment': { matches: 1, reason: 'the door, which asks isPictureClosed first' },
    'lib/chat/file-attachment-fallback.ts#describeImageWithProfile': { matches: 1, reason: 'the describer itself, for the callers listed here' },
    'lib/chat/file-attachment-fallback.ts#processFileAttachmentFallback': { matches: 1, reason: 'a picture of a chat, for a model that cannot see' },
    'lib/chat/image-transport-budget.ts': { matches: 2, reason: 'pictures of a chat that are too many or too large to send as they are' },
    'lib/services/chat-message/context-builder.service.ts': { matches: 2, reason: 'pictures of a chat, for a model that cannot see' },
    'lib/services/console-engine/picture-gate.ts': { matches: 1, reason: 'a picture that the operator attached to a console and clicked Send for' },
    'lib/services/character-wizard.service.ts': { matches: 1, reason: 'the picture that the operator gave to the wizard' },
    'lib/wardrobe/image-analysis.ts': { matches: 1, reason: 'the picture that the operator gave to the wardrobe analyzer' },
    'server/routes/v1/chats/[id]/files/route.ts': { matches: 1, reason: 'a picture that the operator attaches to a chat from a store' },
  },
  catches: [
    `export async function caption(file: FileAttachment) { return generateImageDescription(file, repos, userId) }`,
    `const sent = await sendVisionRequest({ attachment, profile })`,
  ],
  passes: [
    `await autoDescribeChatImageAttachment({ linkId, userId, repos })`,
    `export async function generateImageDescription(file: FileAttachment) { return null }`,
  ],
})
