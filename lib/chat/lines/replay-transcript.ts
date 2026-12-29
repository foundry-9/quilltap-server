/**
 * The replay door: how an old transcript gets into a chat that has just been
 * made, from an archive, a SillyTavern file or another chat (Continue
 * Elsewhere).
 *
 * Nobody is speaking when a transcript is replayed, so its lines
 * do not go through `chats.addMessage`. They go in by batches
 * (`chats.insertTranscript`), and the chat's row is written once from the
 * lines that are in: its message count, its dates, the turn order it was
 * archived with, and its transcript version.
 *
 * The door queues no conversation render, because a render names the speakers:
 * each caller queues it once the chat's seats and their names are final.
 *
 * @module chat/lines/replay-transcript
 */

import { logger } from '@/lib/logger';
import {
  TranscriptInsertError,
  type TranscriptInsertOptions,
  type TranscriptInsertReport,
} from '@/lib/database/repositories/chats-transcript.ops';
import { publicErrorMessage } from '@/lib/public-error-text';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import type { ChatEvent } from '@/lib/schemas/types';

const moduleLogger = logger.child({ module: 'chat:lines:replay-transcript' });

export type ReplayOptions = TranscriptInsertOptions;
export type ReplayReport = TranscriptInsertReport;

type ReplayingChats = Pick<RepositoryContainer['chats'], 'insertTranscript'>;

/** The chat being filled: its id here, and what the person knows it by. */
export interface ReplayTarget {
  id: string;
  title: string;
}

/** What the person was doing, for a warning's words. */
export type ReplayVerb = 'restore' | 'import' | 'copy';

/** One sentence for each row that was at fault and left out. */
export function refusedRowWarnings(report: ReplayReport, title: string, verb: ReplayVerb): string[] {
  return report.refused.map((row) => `Failed to ${verb} message in chat "${title}": ${publicErrorMessage(row.detail)}`);
}

/**
 * Put an old transcript into a chat that has none yet. A row at fault (its
 * schema refuses it, its id is taken, or another constraint refuses it) is
 * left out and reported.
 *
 * @throws {TranscriptInsertError} when the lines, or the chat's row after
 *   them, could not be written. Inside a caller's transaction the caller rolls
 *   it back; {@link replayWhatLands} is for a chat that is to stay.
 */
export async function replayTranscript(
  chats: ReplayingChats,
  chatId: string,
  rows: readonly ChatEvent[],
  options: ReplayOptions,
): Promise<ReplayReport> {
  const report = await chats.insertTranscript(chatId, rows, options);
  moduleLogger.debug('Transcript replayed', {
    chatId,
    rows: rows.length,
    landed: report.landed.length,
    refused: report.refused.length,
  });
  return report;
}

/**
 * {@link replayTranscript} for a chat that stays, whatever becomes of its
 * lines: what landed is kept, and what did not is said in `warnings`, by the
 * chat's title.
 *
 * @throws {TranscriptInsertError} when the chat was deleted meanwhile
 *   (`chatGone`). It does not stay then: the caller must not count it, map its
 *   id or write anything else for it. Nothing is added to `warnings`: the
 *   caller says it, once (for a restore and a `.qtap` import, the insert policy
 *   they create a chat under does).
 */
export async function replayWhatLands(
  chats: ReplayingChats,
  chat: ReplayTarget,
  rows: readonly ChatEvent[],
  options: ReplayOptions,
  verb: ReplayVerb,
  warnings: string[],
): Promise<ReplayReport> {
  let report: ReplayReport;
  let failure: TranscriptInsertError | undefined;
  try {
    report = await replayTranscript(chats, chat.id, rows, options);
  } catch (error) {
    if (!(error instanceof TranscriptInsertError)) throw error;
    if (error.chatGone) {
      moduleLogger.warn('A chat was deleted while its transcript went in; nothing more is written for it', {
        chatId: chat.id,
        verb,
        landed: error.report.landed.length,
        rows: rows.length,
      });
      throw error;
    }
    failure = error;
    report = error.report;
  }
  const refused = refusedRowWarnings(report, chat.title, verb);
  warnings.push(...refused);
  if (refused.length > 0) {
    moduleLogger.warn('Transcript rows were at fault and left out', {
      chatId: chat.id,
      verb,
      refused: report.refused.length,
      first: report.refused[0],
    });
  }
  if (failure) {
    const why = publicErrorMessage(failure);
    warnings.push(
      failure.stage === 'lines'
        ? `Failed to ${verb} all of chat "${chat.title}": ${report.landed.length} of its ${rows.length} line(s) are in. ${why}`
        : `Failed to ${verb} the last-activity date and message count of chat "${chat.title}": ${why}`,
    );
    moduleLogger.warn('A transcript was not replayed in full', {
      chatId: chat.id,
      verb,
      stage: failure.stage,
      landed: report.landed.length,
      rows: rows.length,
      error: failure.message,
    });
  }
  return report;
}
