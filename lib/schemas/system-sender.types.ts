/**
 * The staff who may author a synthetic message.
 *
 * In a file of its own, importing only Zod, because the theme hook catalogue
 * (`lib/themes/hooks/salon.ts`) reads the list and the browser reads the
 * catalogue: `chat.types.ts` reaches the logger, which a browser build cannot
 * load. `chat.types.ts` re-exports both names.
 *
 * @module schemas/system-sender.types
 */

import { z } from 'zod';

/**
 * The personified features ("the Staff") that may author a message in lieu of a
 * participant. THE authoritative list — adding a member means extending this
 * enum, the matching `chat_messages` column, the `getMessageAvatar` branch, the
 * display-name table in `lib/chat/staff-display-names.ts`, and the value list in
 * `public/schemas/qtap-export.schema.json`. Per-member responsibilities are
 * documented on `MessageEventSchema.systemSender` in `chat.types.ts`.
 */
export const SystemSenderEnum = z.enum([
  'lantern',
  'aurora',
  'librarian',
  'concierge',
  'prospero',
  'host',
  'commonplaceBook',
  'ariel',
  'carina',
  'suparna',
  'pascal',
]);
export type SystemSender = z.infer<typeof SystemSenderEnum>;
