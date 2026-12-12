/**
 * Which pictures are fit to hang in a collage — the only place that is
 * judged (spec §5, `docs/developer/features/complete/dynamic-backgrounds.md`).
 *
 * With `allowUncensored` on, every picture is fit. Otherwise, per picture:
 *   1. bytes that carry an uncensored record anywhere (`findUncensoredImages`,
 *      the galleries' badge rule) → out;
 *   2. `generationModeration === 'moderated'` → in;
 *   3. unknown (`null`, every picture made before the column existed) → the
 *      guess: out when a chat it is filed for (its link's subjects, what
 *      `files.linkedTo` held) is Unmoderated now or was flagged by the
 *      danger classifier, otherwise in.
 *
 * Judged from the link meta (refactor 4.17 file identity spec, Phase 8): a
 * picture's own verdict is its meta's `generationModeration`, and the chats
 * it is for are its subjects (`doc_mount_link_subjects`).
 *
 * A recorded value always outranks the guess. The guess is fallible in both
 * directions, and the help page says so.
 *
 * @module dynamic-backgrounds/eligibility
 */

import { logger } from '@/lib/logger';
import { findUncensoredImages, type UncensoredImagesRepos } from '@/lib/photos/uncensored-images';
import { getConciergeState } from '@/lib/concierge/chat-override';
import type { ChatMetadata } from '@/lib/schemas/chat.types';
import type { DynamicBackgroundsSettings } from '@/lib/schemas/settings.types';
import type { DocMountLinkMeta } from '@/lib/schemas/mount-index.types';
import type { DocMountLinkMetaRepository } from '@/lib/database/repositories/doc-mount-link-meta.repository';

const log = logger.child({ module: 'dynamic-backgrounds.eligibility' });

/** The slice of the repositories this needs. */
export interface EligibilityRepos extends UncensoredImagesRepos {
  docMountLinkMeta: UncensoredImagesRepos['docMountLinkMeta'] &
    Pick<DocMountLinkMetaRepository, 'findSubjectsByLinkIds'>;
  chats: { findByIds(ids: string[]): Promise<ChatMetadata[]> };
}

/** What the judge needs of a picture: its link, its bytes' hash, its meta's verdict. */
export interface CollageCandidate {
  linkId: string;
  sha256: string;
  meta: Pick<DocMountLinkMeta, 'generationModeration'> | null;
}

/**
 * Whether a chat's posture taints the unknown pictures linked to it.
 *
 * DELIBERATE EXCEPTION to the standing rule that `isDangerousChat` is
 * classifier telemetry no routing or display decision reads: it is the only
 * evidence left about pictures made before `generationModeration` was
 * recorded, so this one function reads it, for `null` pictures only. A grep-test
 * (`__tests__/unit/lib/dynamic-backgrounds/dangerous-chat-exception.test.ts`)
 * keeps the read here.
 */
function chatTaintsUnknownPictures(chat: ChatMetadata): boolean {
  return getConciergeState(chat) === 'unmoderated' || chat.isDangerousChat === true;
}

export async function filterForCollage<T extends CollageCandidate>(
  files: readonly T[],
  settings: Pick<DynamicBackgroundsSettings, 'allowUncensored'>,
  repos: EligibilityRepos,
): Promise<T[]> {
  if (settings.allowUncensored) {
    log.debug('Uncensored pictures allowed; every picture is fit', { count: files.length });
    return [...files];
  }

  const uncensored = await findUncensoredImages(repos, files.map((f) => f.sha256));
  const moderationOf = (f: T) => f.meta?.generationModeration ?? null;

  // The chats each unknown picture is filed for: its link's subjects.
  const unknown = files.filter((f) => !uncensored.has(f.sha256) && moderationOf(f) == null);
  const subjectsByLink = unknown.length > 0
    ? await repos.docMountLinkMeta.findSubjectsByLinkIds(unknown.map((f) => f.linkId))
    : new Map<string, string[]>();
  const chatIds = Array.from(new Set(Array.from(subjectsByLink.values()).flat()));
  const tainted = new Set<string>();
  if (chatIds.length > 0) {
    const chats = await repos.chats.findByIds(chatIds);
    for (const chat of chats) {
      if (chatTaintsUnknownPictures(chat)) tainted.add(chat.id);
    }
  }

  let byBytes = 0;
  let byGuess = 0;
  let byRecord = 0;
  const kept = files.filter((file) => {
    if (uncensored.has(file.sha256)) {
      byBytes += 1;
      return false;
    }
    const moderation = moderationOf(file);
    if (moderation === 'moderated') return true;
    if (moderation != null) {
      // An uncensored record on this very picture (its sha256 lookup failed soft).
      byRecord += 1;
      return false;
    }
    if ((subjectsByLink.get(file.linkId) ?? []).some((id) => tainted.has(id))) {
      byGuess += 1;
      return false;
    }
    return true;
  });

  log.debug('Filtered collage pool', {
    before: files.length,
    after: kept.length,
    uncensoredByBytes: byBytes,
    uncensoredByRecord: byRecord,
    unknownLeftOutByGuess: byGuess,
    unknownSubjectsRead: unknown.length,
    taintedChats: tainted.size,
  });
  return kept;
}
