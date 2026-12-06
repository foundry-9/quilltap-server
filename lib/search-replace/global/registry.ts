/**
 * Which code scans and rewrites each class in the catalogue.
 *
 * The handlers run in this order. It is not arbitrary: a chat's title is
 * rewritten before its summary (the summary's copy in each vault is filed
 * under the title), and the characters, groups and projects are rewritten
 * before the stores are walked, so a vault renamed with its character is
 * walked under its new name.
 *
 * Every id in `REPLACE_TARGETS` must be served by exactly one handler; the
 * assertion below fails the build when a class is added to the catalogue and
 * not here.
 *
 * @module search-replace/global/registry
 */

import type { ReplaceTargetId } from '../targets';
import type { ReplaceTargetHandler } from './handler';
import { messagesHandler } from './messages';
import { chatRowsHandler } from './chat-rows';
import { memoriesHandler } from './memories';
import { charactersHandler } from './characters';
import { ownerRecordsHandler } from './owner-records';
import { storeDocumentsHandler } from './store-documents';

const HANDLERS = [
  messagesHandler,
  chatRowsHandler,
  memoriesHandler,
  charactersHandler,
  ownerRecordsHandler,
  storeDocumentsHandler,
] as const;

// Compile-time exhaustiveness: errors if a catalogue id has no handler.
type ServedTargetId = (typeof HANDLERS)[number]['ids'][number];
type _UnservedTargetIds = Exclude<ReplaceTargetId, ServedTargetId>;
const _assertEveryTargetServed: _UnservedTargetIds extends never ? true : never = true;
void _assertEveryTargetServed;

export const REPLACE_HANDLERS: readonly ReplaceTargetHandler[] = HANDLERS;
