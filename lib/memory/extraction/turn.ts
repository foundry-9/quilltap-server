/**
 * Turn-grain extraction (memory refactor §3.7): one closed turn, or one Carina
 * answer, through the `self-turn` and `other-turn` passes on one context.
 *
 * A turn is addressed by its opener (the USER message that opened it, or null
 * for a greeting / continue turn) and, in autonomous rooms, by the ASSISTANT
 * message that closes it. Carina's answer is not part of any turn transcript
 * (every staff message is skipped), so it gets a one-slice transcript of its
 * own: the question opens it, the answerer's reply is its only slice, and with
 * no user character in it only SELF memories form.
 *
 * @module memory/extraction/turn
 */

import type { Character, MessageEvent } from '@/lib/schemas/types'
import { buildTurnTranscript, type TurnTranscript } from '@/lib/services/chat-message/turn-transcript'
import { logger } from '@/lib/logger'
import type { ExtractionContext } from './context'
import { admitPass, emptyPassResult, mergePassResult, planPass, sendPass, settlePasses, withholdPass, type PassResult } from './run'
import { selfTurnPass } from './passes/self-turn'
import { otherTurnPass } from './passes/other-turn'
import { turnWindow } from './window'

export interface TurnLocator {
  turnOpenerMessageId: string | null
  extractionAnchorMessageId?: string | null
  /**
   * Lines at or before this message are context, not material (bug 245).
   * When absent, a live job takes the chat's `turn` cursor; a dry run and a
   * backfill read the whole turn.
   */
  extractAfterMessageId?: string | null
  /**
   * A live job's fallback for when the chat's `turn` cursor says nothing about
   * this turn: how far an earlier job of this turn read it, or null. Asked only
   * when the cursor has moved on to a later turn (#956), or the chat has none,
   * as when that later turn was deleted (#1122) or joined to this one (#1125).
   */
  earlierReadThrough?: () => Promise<string | null>
  /**
   * This is the turn's last reading (its job has no attempt left): should a
   * call be lost, what the others answered is saved all the same (#1113).
   */
  lastAttempt?: boolean
}

export interface TurnExtractionResult extends PassResult {
  /** The message the turn's debug log lines are kept on (its latest assistant message). */
  sourceMessageId: string | null
  /** False when the turn held no character contribution. */
  hadContributions: boolean
  /**
   * The turn's messages up to the last line read, in the chat's order, opener
   * included ({@link messagesRead}): the turn's position is placed by whichever
   * of them is left, should the last one be deleted (#1127).
   */
  readMessageIds: string[]
}

/** The cast as the transcript builder takes it. */
function castCharacters(ctx: ExtractionContext): Map<string, Character> {
  return new Map([...ctx.cast.values()].map(m => [m.characterId, m.character]))
}

/** The transcript of one turn, built against the context's cast. */
export async function turnTranscriptFor(ctx: ExtractionContext, locator: TurnLocator): Promise<TurnTranscript> {
  const user = ctx.userCharacter
  return buildTurnTranscript(await ctx.messages(), ctx.chat.participants, castCharacters(ctx), {
    turnOpenerMessageId: locator.turnOpenerMessageId,
    extractionAnchorMessageId: locator.extractionAnchorMessageId ?? null,
    extractAfterMessageId: locator.extractAfterMessageId ?? null,
    userCharacterId: user?.characterId,
    userCharacterName: user?.name,
    userCharacterPronouns: user?.pronouns ?? null,
  })
}

/**
 * Run the turn passes over a built transcript: SELF for every slice, then
 * OTHER (by mode). The two passes' model calls go out together (SELF's first
 * into the gate); SELF's memories are admitted before OTHER's, as when the
 * passes ran one after the other.
 *
 * The turn is read whole or not at all: a lost call fails the job, whose retry
 * asks every call of the turn again, so nothing of either pass is admitted
 * (#1113). With `keepPartial`, or in a dry run, no reading follows, and what
 * was answered is kept.
 */
export async function runTurnPasses(
  ctx: ExtractionContext,
  transcript: TurnTranscript,
  opts: { candidatePass?: 'self-turn' | 'carina'; keepPartial?: boolean } = {},
): Promise<TurnExtractionResult> {
  const result: TurnExtractionResult = {
    ...emptyPassResult('self-turn'),
    sourceMessageId: transcript.latestAssistantMessageId,
    hadContributions: transcript.characterSlices.length > 0,
    readMessageIds: [],
  }
  if (!result.hadContributions) {
    result.debugLogs.push('[Memory] Turn has no character contributions — nothing to extract')
    return result
  }
  const window = turnWindow(transcript)
  const runOther = ctx.settings.mode.otherPass !== 'fold'
  const selfSent = sendPass(await planPass(selfTurnPass(opts.candidatePass ?? 'self-turn'), ctx, window), ctx)
  const keepPartial = opts.keepPartial === true || ctx.dryRun
  // OTHER is planned and sent while SELF's calls are in flight. Should the
  // planning fail, the turn fails with it, as for a lost call: before anything
  // is admitted, unless what was answered is to be kept.
  const called = [selfSent]
  let otherPlanFailure: { error: unknown } | null = null
  if (runOther) {
    try {
      called.push(sendPass(await planPass(otherTurnPass(), ctx, window), ctx))
    } catch (error) {
      if (!keepPartial) {
        // Not left running beside the retry.
        await Promise.all(selfSent.sent)
        throw error
      }
      otherPlanFailure = { error }
    }
  }

  const { passes, whole } = await settlePasses(called, ctx)
  if (!whole && keepPartial) {
    logger.info('[Memory] A call over the turn was lost and nothing will read it again; keeping what was answered', {
      chatId: ctx.chat.id,
      turnOpenerMessageId: transcript.turnOpenerMessageId,
      dryRun: ctx.dryRun,
    })
  }
  for (const settled of passes) {
    mergePassResult(result, whole || keepPartial ? await admitPass(settled, ctx) : withholdPass(settled, ctx))
  }
  if (otherPlanFailure) throw otherPlanFailure.error
  if (!runOther) {
    result.debugLogs.push('[Memory] OTHER pass runs at fold grain only (otherPass=fold); skipping per-turn OTHER')
  }
  logger.debug('[Memory] Turn extraction complete', {
    chatId: ctx.chat.id,
    turnOpenerMessageId: transcript.turnOpenerMessageId,
    dryRun: ctx.dryRun,
    candidates: result.admitted.length,
    created: result.createdIds.length,
    reinforced: result.reinforcedIds.length,
    timedOut: result.timedOut,
  })
  return result
}

/**
 * Where a live turn job starts reading: the chat's `turn` cursor. A dry run and
 * a backfill (regenerate) read each turn whole and never consult it — a
 * regenerate's turns run in parallel, and a later turn's cursor must not hide
 * an earlier one's lines. The bound is ignored anyway unless it falls inside
 * the turn (`buildTurnTranscript`), so a cursor in another turn hides nothing;
 * one inside the turn is taken to mean its lines up to there were read.
 */
async function liveTurnBound(ctx: ExtractionContext): Promise<string | null> {
  if (ctx.dryRun || ctx.backfill) return null
  return (await ctx.cursors.read('turn')).afterMessageId
}

/**
 * The transcript a live job reads: past `cursor`, or, when the cursor says
 * nothing about this turn (it stands in a later one, or the chat has none),
 * past what an earlier job of this turn read. With neither, the turn whole; so
 * too for a dry run and a backfill, which ask for neither.
 */
async function liveTurnTranscript(ctx: ExtractionContext, locator: TurnLocator, cursor: string | null): Promise<TurnTranscript> {
  const transcript = await turnTranscriptFor(ctx, { ...locator, extractAfterMessageId: cursor })
  const last = transcript.latestAssistantMessageId
  if (ctx.dryRun || ctx.backfill || !last || !locator.earlierReadThrough) return transcript
  const messages = await ctx.messages()
  const at = (id: string) => messages.findIndex(m => m.id === id)
  // A cursor naming a message the chat no longer has counts as none.
  const cursorAt = cursor ? at(cursor) : -1
  if (cursorAt !== -1 && cursorAt <= at(last)) return transcript
  // Past the turn's last line but still inside the turn: a line after it was
  // read and then deleted, so the whole turn has been read (#1122).
  if (transcript.characterSlices.length === 0) return transcript
  const readThrough = await locator.earlierReadThrough()
  logger.debug('[Memory] The turn cursor says nothing about this turn', {
    chatId: ctx.chat.id,
    turnOpenerMessageId: transcript.turnOpenerMessageId,
    cursor,
    readThrough,
  })
  return readThrough ? turnTranscriptFor(ctx, { ...locator, extractAfterMessageId: readThrough }) : transcript
}

/**
 * The most messages a turn's position is kept with. A turn without a user
 * message can be a whole room, and the list goes onto every job's row.
 */
const READ_MESSAGE_IDS_MAX = 100

/**
 * The messages of the turn from its opener (or the chat's first message) to
 * its latest line, staff rows included, as a cursor may rest on one. All of
 * them have been read once the turn's passes have run. Past
 * {@link READ_MESSAGE_IDS_MAX}, the first and the newest are kept.
 */
async function messagesRead(ctx: ExtractionContext, transcript: TurnTranscript): Promise<string[]> {
  const ids = (await ctx.messages()).map(m => m.id)
  const start = transcript.turnOpenerMessageId ? ids.indexOf(transcript.turnOpenerMessageId) : 0
  const end = transcript.latestAssistantMessageId ? ids.indexOf(transcript.latestAssistantMessageId) : -1
  if (start === -1 || end === -1) return []
  const read = ids.slice(start, end + 1)
  return read.length > READ_MESSAGE_IDS_MAX ? [read[0], ...read.slice(1 - READ_MESSAGE_IDS_MAX)] : read
}

/**
 * Move the `turn` cursor to the turn's latest line, never backwards: a
 * regenerate's turns, and an autonomous room's speakers, can commit out of
 * order. The write is applied when the job completes, and is placed then by
 * what is left of `readMessageIds` (`setCursor`, #1127). A dry run moves
 * nothing.
 */
async function advanceTurnCursor(ctx: ExtractionContext, transcript: TurnTranscript, readMessageIds: string[]): Promise<void> {
  const messageId = transcript.latestAssistantMessageId
  if (ctx.dryRun || !messageId) return
  const current = (await ctx.cursors.read('turn')).afterMessageId
  if (current === messageId) return
  if (current) {
    const messages = await ctx.messages()
    const at = (id: string) => messages.findIndex(m => m.id === id)
    if (at(current) > at(messageId)) return
  }
  await ctx.cursors.advance('turn', messageId, readMessageIds, transcript.turnOpenerMessageId)
}

/**
 * One closed turn, located in the chat. Lines an earlier extraction covered
 * (bug 245) ride along as context; the cursor moves past this turn's lines
 * once its passes have run.
 */
export async function runTurnExtraction(ctx: ExtractionContext, locator: TurnLocator): Promise<TurnExtractionResult> {
  const transcript = locator.extractAfterMessageId
    ? await turnTranscriptFor(ctx, locator)
    : await liveTurnTranscript(ctx, locator, await liveTurnBound(ctx))
  if (transcript.priorSlices?.length) {
    logger.debug('[Memory] Turn read past lines already extracted', {
      chatId: ctx.chat.id,
      turnOpenerMessageId: transcript.turnOpenerMessageId,
      priorSpeakers: transcript.priorSlices.length,
      newSpeakers: transcript.characterSlices.length,
    })
  }
  const result = await runTurnPasses(ctx, transcript, { keepPartial: locator.lastAttempt === true })
  const readMessageIds = await messagesRead(ctx, transcript)
  await advanceTurnCursor(ctx, transcript, readMessageIds)
  return { ...result, readMessageIds }
}

/**
 * The one-slice transcript of a Carina answer: the question opens it, the
 * answer is the answerer's only contribution. Null when the answer is empty
 * or the answerer is not in the context's cast.
 */
export function carinaTranscript(ctx: ExtractionContext, message: MessageEvent, answererId: string): TurnTranscript | null {
  const answerer = ctx.cast.get(answererId)
  const answer = message.content?.trim() ?? ''
  if (!answerer || !answer) return null
  const question = message.carinaMeta?.question?.trim() ?? ''
  return {
    turnOpenerMessageId: null,
    userMessage: question.length > 0 ? question : null,
    userCharacterId: undefined,
    userCharacterName: undefined,
    userCharacterPronouns: null,
    characterSlices: [{
      characterId: answerer.characterId,
      characterName: answerer.name,
      characterPronouns: answerer.pronouns,
      text: answer,
      contributingMessageIds: [message.id],
      lastMessageCreatedAt: message.createdAt ?? null,
    }],
    latestAssistantMessageId: message.id,
    turnTimestamp: message.createdAt ?? null,
  }
}

/**
 * A Carina answer's memories: SELF only, with the `carina` provenance. The
 * context's user character is set aside, so the answerer forms nothing about
 * the asker.
 */
export async function runCarinaExtraction(
  ctx: ExtractionContext,
  message: MessageEvent,
  answererId: string,
): Promise<TurnExtractionResult | null> {
  const transcript = carinaTranscript(ctx, message, answererId)
  if (!transcript) return null
  // With the answerer the only speaker and no user character, the OTHER pass has no subject.
  return runTurnPasses({ ...ctx, userCharacter: null }, transcript, { candidatePass: 'carina' })
}
