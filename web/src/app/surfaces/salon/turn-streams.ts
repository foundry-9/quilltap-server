import { DestroyRef, Injectable, computed, effect, inject, signal, untracked } from '@angular/core';

import { errorSentence } from '@/lib/api/contract/errors';
import { notifyQueueChange } from '@/lib/background-jobs/queue-status';
import type { DoneFrame, GreenRoomEvent, ResponseStatus } from '@/lib/chat/stream-frame-schema';
import { findActiveUserParticipant, isAllLLMChat } from '@/lib/chat/turn-manager/client';
import { getErrorMessage } from '@/lib/error-utils';
import type { ChatParticipantBase } from '@/lib/schemas/types';
import type { StorytellerOrder } from '@/lib/schemas/storyteller.types';
import { readGreenRoomFramesWith, readTurnStreamWith, type TurnStreamCallbacks } from '@/lib/ui/salon/read-turn-stream';
import {
  appendMessageOnce,
  assistantMessageFromDone,
  failedTurnToastText,
  isHandUp,
  SalonSendError,
  sendFailureToastText,
  settleHandAtStreamEnd,
  type ConcurrentStream,
  type RaisedHandStatus,
  type StorytellerStreamEvent,
  type TurnError,
  type TurnFailure,
} from '@/lib/ui/salon/stream-helpers';
import type { AttachedFile, Message, PendingToolResult } from '@/lib/ui/salon/types';

import { doneLeavesNoReply, parseFrame } from '../../data/frame-stream';
import { postOpening, postStorytellerRun, postTurn, requestRaiseHand } from '../../data/salon-turn';
import { RealtimeService } from '../../data/realtime.service';
import { RUN_POLL_MS, RunStop, SALON_API, requestStopTurn, type StopAnswer } from '../../data/stop-turn';
import { ToastService } from '../../ui/toast.service';
import { SalonChatData } from './chat-data';
import { LiveTools } from './live-tools';
import { Regeneration } from './regeneration';
import { frameBuffer } from './streaming-buffers';

/** The four kinds of turn stream the Salon opens, each a request over the one {@link TurnStreams.run}. */
export type StreamKind = 'send' | 'open' | 'continue' | 'storyteller';

/** What a person sends: their words, and what goes with them. */
export interface Submission {
  text: string;
  attachedFiles: AttachedFile[];
  pendingToolResults: PendingToolResult[];
  /** Post this line as established fact (Deus Ex Machina). */
  establishedFact?: boolean;
}

/** What the streams read of the room, and what they ask of the page around them. */
export interface TurnStreamHost {
  chatId: string;
  isMultiChar: () => boolean;
  hasActiveCharacters: () => boolean;
  participantsAsBase: () => ChatParticipantBase[];
  isPaused: () => boolean;
  activeTypingParticipantId: () => string | null;
  impersonatingParticipantIds: () => string[];
  firstCharacterParticipantId: () => string | null;
  setPauseState: (paused: boolean) => void;
  scrollOnUserMessage: () => void;
  scrollOnStreamComplete: () => void;
  focusComposer: () => void;
  /** Empty the composer, its draft, attachments and tool results: the words are on their way. */
  clearComposer: () => void;
  /** Put back what the server never saved. Says whether anything went back. */
  restoreToComposer: (unsaved: Partial<Submission>) => boolean;
  onStorytellerEvent: (event: StorytellerStreamEvent) => void;
  onGreenRoom: (event: GreenRoomEvent) => void;
}

/** The responder of the turn a stream is carrying. */
interface TurnCursor {
  participantId: string | null;
}

interface RunOptions {
  kind: StreamKind;
  /** Said when another stream holds the floor; silent when absent. */
  refusal?: string;
  participantId?: string | null;
  /** Once the floor is claimed, before the request. False declines the run. */
  before?: () => boolean | void;
  request: (signal: AbortSignal) => Promise<Response>;
  handlers: (turn: TurnCursor) => Partial<TurnStreamCallbacks> & Pick<TurnStreamCallbacks, 'onDone'>;
  onError?: (err: unknown) => Promise<void>;
  /** The stream was let go on this side alone, by Stop. */
  onAbandoned?: () => Promise<unknown>;
  after?: () => void | Promise<void>;
}

const STILL_SPEAKING = 'One moment — the room is still speaking.';
const STILL_SPEAKING_KEEP_TEXT = 'One moment — the room is still speaking. Your remark waits in the composer.';

/** How long a stopped stream has to drain its closing frames, or a stopped message to reach the server, before it is let go. */
const STOP_DRAIN_MS = 3000;


/** Long enough to read a provider's sentence. */
const FAILED_TURN_TOAST_MS = 15_000;

/** The answer, or an error with the server's sentence (or `fallback`) when it refused. */
async function accepted(response: Promise<Response>, fallback: string): Promise<Response> {
  const res = await response;
  if (res.ok) return res;
  const body: unknown = await res.json().catch(() => null);
  throw new Error(errorSentence(body) ?? fallback);
}

function errorText(err: unknown): string {
  if (err instanceof Error) return err.message || err.name || 'Unknown error';
  if (typeof err === 'string') return err;
  return errorSentence(err) ?? 'Unknown error';
}

/**
 * The Salon's live transport: sending, asking a seat to speak, opening a chat,
 * a Storyteller's selection, stopping, and the raised hand.
 *
 * {@link run} is the one place a stream is opened: it holds the abort
 * controller, the single claim to the floor (#172) and the `finally`. The
 * stream keeps running while its tab is hidden, because the view that provides
 * this service is kept alive; nothing here asks whether the tab is on screen.
 */
@Injectable()
export class TurnStreams {
  private readonly data = inject(SalonChatData);
  private readonly tools = inject(LiveTools);
  private readonly regeneration = inject(Regeneration);
  private readonly toasts = inject(ToastService);
  private readonly realtime = inject(RealtimeService);
  private host!: TurnStreamHost;

  readonly streaming = signal(false);
  readonly waitingForResponse = signal(false);
  readonly responseStatus = signal<ResponseStatus | null>(null);
  readonly respondingParticipantId = signal<string | null>(null);
  /** Storyteller "all at once": a live bubble per speaker. */
  readonly concurrentStreams = signal<ConcurrentStream[]>([]);
  readonly handStatus = signal<RaisedHandStatus | null>(null);
  readonly handRaised = computed(() => isHandUp(this.handStatus()));
  readonly stopping = signal(false);
  /** Why the last send got no reply, for the line that offers Resend. */
  readonly turnError = signal<TurnError | null>(null);

  private readonly prose = frameBuffer();
  private readonly thinking = frameBuffer();
  readonly streamingContent = this.prose.text;
  readonly streamingReasoning = this.thinking.text;

  private readonly kind = signal<StreamKind | null>(null);
  /** A turn stream of any kind is open. */
  readonly inFlight = computed(() => this.kind() !== null);
  /** A reply is on the wire: awaited, or arriving. */
  readonly responding = computed(() => this.streaming() || this.waitingForResponse() || this.runElsewhere());
  /**
   * The server is writing a reply this page holds no stream of: the page was
   * read again mid-reply, the connection dropped, or another page asked. The
   * floor is taken, and the reply is shown when it has been saved.
   */
  readonly runElsewhere = computed(() => !this.inFlight() && !this.regeneration.running() && this.data.runOpen());
  /** There is a run to stop: a reply on the wire, or a line this page is having re-rolled. */
  readonly stoppable = computed(() => this.responding() || this.regeneration.running());
  /** The run has failed, and what the server did not save is on its way back to the composer. */
  private readonly failed = signal(false);
  /**
   * Nobody is speaking, though the stream is still open: the reply is whole and
   * the chat is being read again. Stop is dimmed, so the floor looks free, and a
   * line sent now is taken ({@link whenFree}) and goes as soon as it is.
   */
  readonly closing = computed(() => this.inFlight() && !this.responding() && !this.failed());
  /** Settles the line that waits for the floor: whether it may go. */
  private readonly line = signal<((free: boolean) => void) | null>(null);
  /** A person's send, or one waiting to go, holds the composer shut; the other kinds leave it open for typing ahead, and so does a send that is over. */
  readonly sending = computed(() => this.line() !== null || (this.kind() === 'send' && !this.closing()));

  /** The owner of the floor, so a stream abandoned by Stop cannot release the one after it. */
  private floor: symbol | null = null;
  private abort: AbortController | null = null;
  private stopOf: RunStop | null = null;
  private drainTimer: ReturnType<typeof setTimeout> | null = null;
  private destroyed = false;

  // Each notice about a room gone quiet is given once: per pause, or per visit.
  private heldTurnAnnounced = false;
  private operatorFloorAnnounced = false;
  private roundCloseAnnounced = false;

  constructor() {
    // The tab is closed: the server finishes and saves the turn on its own.
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      if (this.drainTimer !== null) clearTimeout(this.drainTimer);
    });
    // A run found open has ended: whose turn it is, the pause and the lines are read whole.
    let elsewhere = false;
    effect(() => {
      const now = this.runElsewhere();
      const ended = elsewhere && !now && !untracked(this.inFlight) && !untracked(this.regeneration.running);
      elsewhere = now;
      if (!ended) return;
      untracked(() => {
        this.handStatus.update(settleHandAtStreamEnd);
        void this.refreshAfterRun();
      });
    });
    this.realtime.fallbackPoll(RUN_POLL_MS, () => void this.data.refreshTranscript(), this.runElsewhere);
  }

  connect(host: TurnStreamHost): void {
    this.host = host;
  }

  /** The pause has lifted: the next one explains itself again. */
  pauseLifted(): void {
    this.heldTurnAnnounced = false;
  }

  /**
   * Waits out a stream that is {@link closing}. False when the room speaks again
   * or the run fails first: the line then stays in the composer.
   */
  whenFree(): Promise<boolean> {
    return new Promise((settle) => this.line.set(settle));
  }

  /** Those who wait to ask for a turn ({@link floorFree}); the composer stays open for them. */
  private asking: Array<() => void> = [];

  /**
   * Whether a turn may be asked for now. One asked for as the last turn is
   * {@link closing} waits for the floor; one asked for while somebody speaks is
   * told so, and nothing should be recorded for it. A caller lets a person ask
   * once at a time: everybody who waits is told together.
   */
  async floorFree(): Promise<boolean> {
    if (this.closing()) await new Promise<void>((settle) => this.asking.push(settle));
    if (!this.inFlight() && !this.runElsewhere()) return true;
    this.toasts.info(STILL_SPEAKING);
    return false;
  }

  private settleAsking(): void {
    for (const settle of this.asking.splice(0)) settle();
  }

  private settleLine(free: boolean): void {
    const settle = this.line();
    this.line.set(null);
    settle?.(free);
  }

  // --- the four runs -----------------------------------------------------------

  /** Send a line. Resolves when its turn is over; the composer is emptied at once, and refilled if nothing was saved. */
  async send(submission: Submission): Promise<void> {
    const { attachedFiles, pendingToolResults, establishedFact } = submission;
    const text = submission.text.trim();
    // An empty composer wants no answer; a send refused mid-turn is told so (bug 136).
    if (!text && attachedFiles.length === 0 && pendingToolResults.length === 0) return;

    const now = Date.now();
    const attachments = attachedFiles.map(({ id, filename, filepath, mimeType }) => ({ id, filename, filepath, mimeType }));
    const attached = attachments.length > 0 ? `[Attached: ${attachments.map((f) => f.filename).join(', ')}]` : '';
    const toolRows: Message[] = pendingToolResults.map((result, index) => ({
      id: `temp-tool-${now}-${index}`,
      role: 'TOOL',
      content: JSON.stringify({
        tool: result.tool,
        initiatedBy: 'user',
        success: result.success,
        result: result.formattedResult,
        prompt: result.requestPrompt,
        arguments: result.arguments,
      }),
      createdAt: result.createdAt,
    }));
    const bubbleId = `temp-user-${now}`;
    const speakingAs = this.host.activeTypingParticipantId();

    /**
     * Read the chat, and put back in the composer whatever of this send the
     * server did not save. A saved line replaces its bubble in that read; a
     * bubble that still stands was not saved.
     */
    const takeBack = async (told: SalonSendError | null) => {
      await this.data.fetchChat();
      const standing = new Set(this.data.messages().map((m) => m.id));
      const lineSaved = told?.userMessagePersisted ?? !standing.has(bubbleId);
      const toolsSaved =
        toolRows.length === 0 || (told?.pendingToolResultsPersisted ?? !toolRows.some((m) => standing.has(m.id)));
      const restored =
        !(lineSaved && toolsSaved) &&
        this.host.restoreToComposer({
          ...(lineSaved ? {} : { text: submission.text, attachedFiles, establishedFact }),
          ...(toolsSaved ? {} : { pendingToolResults }),
        });
      return { restored, lineSaved };
    };

    await this.run({
      kind: 'send',
      refusal: STILL_SPEAKING_KEEP_TEXT,
      participantId: this.host.firstCharacterParticipantId(),
      before: () => {
        this.handStatus.set(null);
        this.turnError.set(null);
        this.host.clearComposer();
        // The seat the server will file the line under (Bug 45), so the bubble
        // wears the right face from the first moment.
        const author = findActiveUserParticipant(
          this.host.participantsAsBase(),
          speakingAs,
          this.host.impersonatingParticipantIds(),
        );
        const bubble: Message = {
          id: bubbleId,
          role: 'USER',
          content: attached ? `${text}${text ? '\n' : ''}${attached}` : text,
          createdAt: new Date().toISOString(),
          attachments: attachments.length > 0 ? attachments : undefined,
          participantId: author?.id ?? speakingAs ?? undefined,
          ...(establishedFact ? { isEstablishedFact: true } : {}),
        };
        this.data.setMessages((rows) => [...rows, ...toolRows, bubble]);
        this.host.scrollOnUserMessage();
      },
      request: async (signal) => {
        const res = await postTurn(
          this.host.chatId,
          {
            content: text || (attachedFiles.length > 0 ? 'Please look at the attached file(s).' : ''),
            linkIds: attachedFiles.map((f) => f.id),
            speakingAsParticipantId: speakingAs ?? undefined,
            ...(establishedFact ? { isEstablishedFact: true } : {}),
            pendingToolResults:
              pendingToolResults.length > 0
                ? pendingToolResults.map((r) => ({
                    tool: r.tool,
                    success: r.success,
                    result: r.formattedResult,
                    prompt: r.requestPrompt,
                    arguments: r.arguments,
                    createdAt: r.createdAt,
                  }))
                : undefined,
          },
          signal,
        );
        if (res.ok) return res;
        let reason = 'Failed to send message';
        try {
          reason = errorSentence(await res.json()) ?? reason;
        } catch {
          reason = res.statusText || reason;
        }
        // Refused before a stream opened: nothing of this was written.
        throw new SalonSendError(reason, { userMessagePersisted: false, pendingToolResultsPersisted: false });
      },
      handlers: (turn) => ({
        onDone: (content, frame) => this.finishSend(turn, content, frame),
        onIntermediateDone: (content, frame) => {
          if (doneLeavesNoReply(frame.outcome)) return this.finishSkippedTurn();
          if (frame.outcome === 'empty' || !content) return;
          this.data.setMessages((rows) => [...rows, assistantMessageFromDone(frame, content, { participantId: turn.participantId })]);
          this.resetProse();
          this.streaming.set(false);
        },
      }),
      onError: async (err) => {
        const said = errorText(err);
        const reason =
          (said === 'Unknown error' || said === 'TypeError' ? 'Connection lost. Please try again.' : said) ||
          'Failed to send message';
        this.resetLiveTurn();
        this.respondingParticipantId.set(null);
        this.responseStatus.set(null);
        const { restored, lineSaved } = await takeBack(err instanceof SalonSendError ? err : null);
        this.toasts.error(sendFailureToastText(reason, restored));
        if (!restored && lineSaved) this.turnError.set({ message: reason });
      },
      // Stopped, perhaps before the line had even reached the server.
      onAbandoned: () => takeBack(null),
      after: () => this.data.clearProvisionalMessages(),
    });
  }

  /** Open a chat that was cast but not yet opened; its greeting streams like any reply. */
  async open(): Promise<void> {
    await this.run({
      kind: 'open',
      request: (signal) =>
        accepted(
          postOpening(this.host.chatId, this.host.activeTypingParticipantId() ?? undefined, signal),
          'The curtain would not rise',
        ),
      handlers: (turn) => ({
        onTurnComplete: undefined,
        // A greeting with no responder named has no bubble to go in.
        onDone: (content, frame) => this.finishReply(turn, turn.participantId ? content : '', frame, 'opening'),
      }),
      after: () => this.data.fetchChat(),
    });
  }

  /**
   * Ask a seat to speak: one turn, whether or not the room is paused. A nudge
   * withholds the "nothing to add" choice.
   */
  async continueAs(participantId: string, nudge = false): Promise<void> {
    await this.run({
      kind: 'continue',
      refusal: STILL_SPEAKING,
      participantId,
      before: () => {
        if (!this.host.participantsAsBase().some((p) => p.id === participantId && p.isActive)) {
          this.toasts.error('This participant is no longer available in the chat.');
          return false;
        }
        if (!this.host.hasActiveCharacters()) {
          this.toasts.error('No characters available. Add a character to continue the conversation.');
          return false;
        }
        this.handStatus.set(null);
        return true;
      },
      request: (signal) =>
        accepted(
          postTurn(
            this.host.chatId,
            {
              continueMode: true,
              respondingParticipantId: participantId,
              speakingAsParticipantId: this.host.activeTypingParticipantId() ?? undefined,
              nudge: nudge || undefined,
            },
            signal,
          ),
          'Failed to trigger response',
        ),
      handlers: (turn) => ({
        onDone: (content, frame) => this.finishReply(turn, content, frame, 'continue'),
        onIntermediateDone: (content, frame) => this.pushReply(turn, content, frame, 'continue-chain'),
      }),
      after: () => this.refreshAfterRun(),
    });
  }

  /** Storyteller: run the operator's selection for an open round. Resolves whether it ran to its end. */
  runStorytellerSelection(
    roundId: string,
    participantIds: string[],
    order: StorytellerOrder,
    keepOrder = false,
  ): Promise<boolean> {
    return this.run({
      kind: 'storyteller',
      refusal: STILL_SPEAKING,
      before: () => this.concurrentStreams.set([]),
      request: (signal) =>
        accepted(
          postStorytellerRun(this.host.chatId, { roundId, participantIds, order, keepOrder }, signal),
          'The storyteller could not run that selection',
        ),
      handlers: (turn) => ({
        onDone: (content, frame) => this.finishReply(turn, content, frame, 'storyteller'),
        onIntermediateDone: (content, frame) => this.pushReply(turn, content, frame, 'storyteller'),
      }),
      after: async () => {
        this.concurrentStreams.set([]);
        await this.refreshAfterRun();
      },
    });
  }

  /** Read a narration-only stream (a join being watched) into the Green Room, then read the chat. Never throws. */
  async readGreenRoom(res: Response): Promise<void> {
    try {
      const reader = res.body?.getReader();
      if (!reader) return;
      await readGreenRoomFramesWith(reader, (event) => this.host.onGreenRoom(event), { parseFrame });
    } catch (err) {
      this.toasts.error(`The arrival went quiet: ${getErrorMessage(err)}`);
    } finally {
      this.host.onGreenRoom({ event: 'done' });
      await this.data.fetchChat();
    }
  }

  // --- interrupts ----------------------------------------------------------------

  /**
   * Hard stop. The server keeps the prose that streamed as the reply, pauses a
   * room with a rotation, and closes the stream, whose own frames settle this
   * side. Pressed before the server has opened the run, it is asked again as
   * the run opens. When it cannot be told, the stream is let go here, and the
   * reply is finished on the server.
   */
  async stop(): Promise<void> {
    if (this.stopping()) return;
    this.stopping.set(true);
    this.handStatus.set(null);
    if (this.host.isMultiChar()) this.host.setPauseState(true);

    const { stopOf, floor } = this;
    if (stopOf && floor) {
      const answer = await this.stopAnswer(this.data.changing(stopOf.ask()));
      if (answer) await this.stopAnswered(answer, floor);
      return;
    }
    // A run found open has no stream here to settle, and a re-roll settles its own: the chat is read instead.
    const asked: Promise<StopAnswer> = this.regeneration.running()
      ? this.regeneration.stop()
      : requestStopTurn(SALON_API, this.host.chatId).then((had) => (had ? 'stopped' : 'none'));
    const answer = await this.stopAnswer(this.data.changing(asked));
    await this.data.fetchChat();
    this.stopping.set(false);
    if (answer) this.saySettled(answer);
  }

  /** The server's answer to a Stop; `untold` when it never got the word. */
  private async stopAnswer<T>(asked: Promise<T>): Promise<T | 'untold'> {
    try {
      return await asked;
    } catch (err) {
      console.error('[Salon] Stop request failed', getErrorMessage(err));
      return 'untold';
    }
  }

  /** Settle the stream a Stop was for; nothing is left to settle when it has ended meanwhile. */
  private async stopAnswered(answer: StopAnswer | 'untold', stopped: symbol): Promise<void> {
    if (answer === 'stopped' || answer === 'waiting') {
      if (this.drainTimer !== null) clearTimeout(this.drainTimer);
      this.drainTimer = setTimeout(() => {
        this.drainTimer = null;
        if (this.stopping() && this.floor === stopped) {
          this.abandon();
          void this.data.fetchChat();
        }
      }, STOP_DRAIN_MS);
    } else {
      if (this.floor === stopped) this.abandon();
      await this.data.fetchChat();
    }
    this.saySettled(answer);
  }

  private saySettled(answer: StopAnswer | 'untold'): void {
    if (answer === 'waiting') return;
    if (answer === 'untold') {
      this.toasts.error('Word of your Stop never reached the server. The reply will be finished there, and will appear in its place.');
      return;
    }
    this.toasts.info(this.host.isMultiChar() ? 'Stopped. The floor is yours, and the room is paused.' : 'Stopped. The floor is yours.');
  }

  /** Soft interrupt: raise or lower the hand. The stream answers it; the reply here only says when nobody is speaking. */
  async toggleRaisedHand(): Promise<void> {
    const raise = !this.handRaised();
    this.handStatus.set(raise ? { kind: 'raised' } : null);
    const lowerUnlessAsked = () => this.handStatus.update((hand) => (hand?.kind === 'raised' ? null : hand));
    try {
      const { active } = await requestRaiseHand(this.host.chatId, raise);
      if (raise && active === false) {
        lowerUnlessAsked();
        this.toasts.info('Nobody is speaking just now. The floor is already yours.');
      }
    } catch (err) {
      lowerUnlessAsked();
      this.toasts.error(`Could not raise your hand: ${getErrorMessage(err)}`);
    }
  }

  dismissHandStatus(): void {
    this.handStatus.update((hand) => (isHandUp(hand) ? hand : null));
  }

  // --- the one stream ---------------------------------------------------------------

  private async run(options: RunOptions): Promise<boolean> {
    const { kind, refusal, before, request, handlers, onError, onAbandoned, after } = options;
    // An opening joins the one that runs.
    if (this.floor || (kind !== 'open' && this.runElsewhere())) {
      if (refusal) this.toasts.info(refusal);
      return false;
    }
    const token = Symbol(kind);
    this.floor = token;
    this.failed.set(false);
    this.kind.set(kind);
    if (before?.() === false) {
      this.release(token);
      return false;
    }

    this.waitingForResponse.set(true);
    this.streaming.set(false);
    this.resetProse();
    this.tools.clearBatches();
    const turn: TurnCursor = { participantId: options.participantId ?? null };
    this.respondingParticipantId.set(turn.participantId);

    const controller = new AbortController();
    this.abort = controller;
    const stopOf = new RunStop(SALON_API, this.host.chatId);
    this.stopOf = stopOf;
    try {
      const res = await request(controller.signal);
      // A Stop pressed before there was a run to stop is asked again now.
      void this.stopAnswer(stopOf.opened()).then((answer) => answer && this.stopAnswered(answer, token));
      const reader = res.body?.getReader();
      if (!reader) throw new Error('No response body');
      await readTurnStreamWith(
        reader,
        {
          setResponseStatus: (status) => this.responseStatus.set(status),
          setWaitingForResponse: (waiting) => this.waitingForResponse.set(waiting),
          setStreaming: (streaming) => this.streaming.set(streaming),
          scheduleStreamingContent: (content) => this.prose.schedule(content),
          scheduleStreamingReasoning: (reasoning) => this.thinking.schedule(reasoning),
          resetStreamingContent: () => this.resetProse(),
          setHandStatus: (status) => this.handStatus.set(status),
          setConcurrentStreams: (update) => this.concurrentStreams.update(update),
          setMessages: (update) => this.data.setMessages(update),
          surfaceMessage: (message) => this.surface(message),
          fetchChat: () => this.data.fetchChat(),
          onStorytellerEvent: (event) => this.host.onStorytellerEvent(event),
          onGreenRoom: (event) => this.host.onGreenRoom(event),
          onToolsDetected: (frame, offset) => this.tools.detected(frame, offset),
          onToolResult: (frame) => this.tools.settled(frame),
          onSurfacedMessage: (message) => this.surface(message),
          onConfirmationResult: (result) =>
            this.data.setMessages((rows) =>
              rows.map((m) =>
                m.id === result.messageId
                  ? {
                      ...m,
                      confirmed: result.confirmed,
                      confirmationChecked: true,
                      confirmationRevised: result.revised,
                      confirmationNotes: result.notes,
                      ...(typeof result.content === 'string' ? { content: result.content } : {}),
                    }
                  : m,
              ),
            ),
          onTurnStart: (event) => {
            this.settleAsking();
            if (this.line()) {
              this.settleLine(false);
              this.toasts.info(STILL_SPEAKING_KEEP_TEXT);
            }
            turn.participantId = event.participantId;
            this.respondingParticipantId.set(event.participantId);
            this.resetProse();
            this.tools.clearBatches();
            this.waitingForResponse.set(true);
            this.streaming.set(false);
          },
          onTurnComplete: async () => {
            this.resetLiveTurn();
            await this.data.fetchChat();
          },
          onChainComplete: async (event) => {
            // A line that was stopped has said so, and the person may have pressed Resume before it closed.
            const stopped = this.stopping();
            this.resetLiveTurn();
            if (kind === 'storyteller') this.concurrentStreams.set([]);
            this.respondingParticipantId.set(null);
            this.host.scrollOnStreamComplete();
            await this.data.fetchChat();
            if (kind !== 'open') {
              if (!stopped) this.announceQuietRoom(event);
              notifyQueueChange();
            }
            this.focusComposer();
          },
          ...handlers(turn),
        },
        {
          parseFrame,
          showError: (message) => this.toasts.error(message),
          showWarning: (message) => this.toasts.warning(message),
        },
      );
      // The stream was read to its end: the run is over, whatever a read made during it said.
      this.data.runOpen.set(false);
      return true;
    } catch (err) {
      this.failed.set(true);
      this.settleLine(false);
      // Only Stop aborts it.
      if (controller.signal.aborted) await onAbandoned?.();
      else if (onError) await onError(err);
      else this.toasts.error(errorText(err));
      return false;
    } finally {
      if (this.abort === controller) this.abort = null;
      if (this.stopOf === stopOf) this.stopOf = null;
      // A stream abandoned by Stop leaves alone whatever has the floor since.
      if (this.floor === null || this.floor === token) await this.settle(token, after);
    }
  }

  private async settle(token: symbol, after?: () => void | Promise<void>): Promise<void> {
    this.resetLiveTurn();
    this.respondingParticipantId.set(null);
    this.responseStatus.set(null);
    this.handStatus.update(settleHandAtStreamEnd);
    this.stopping.set(false);
    this.release(token);
    await after?.();
    this.focusComposer();
  }

  private release(token: symbol): void {
    if (this.floor !== token) return;
    this.floor = null;
    this.kind.set(null);
    this.settleLine(true);
    this.settleAsking();
  }

  /** Let go of the stream on this side alone. */
  private abandon(): void {
    this.abort?.abort();
    this.abort = null;
    this.resetLiveTurn();
    this.respondingParticipantId.set(null);
    this.tools.clearBatches();
    this.tools.dismissStatus();
    this.stopping.set(false);
    this.floor = null;
    this.kind.set(null);
    this.settleLine(false);
    this.settleAsking();
  }

  // --- how a turn ends ------------------------------------------------------------------

  private async finishSend(turn: TurnCursor, content: string, frame: DoneFrame): Promise<void> {
    if (doneLeavesNoReply(frame.outcome)) return this.finishSkippedTurn();
    if (frame.outcome === 'empty') {
      const reason = frame.emptyResponseReason || 'The AI returned an empty response. Use the Resend button to try again.';
      this.toasts.error(reason);
      this.resetLiveTurn();
      this.respondingParticipantId.set(null);
      // The line was saved: its row offers Resend, and says why.
      await this.data.fetchChat();
      this.turnError.set({ message: reason });
      return;
    }
    // The Courier's placeholder comes with the read; a bubble here would double it.
    if (!frame.pendingExternalTurn) {
      this.data.setMessages((rows) => [...rows, assistantMessageFromDone(frame, content, { participantId: turn.participantId })]);
      this.tools.clearBatches();
    }
    this.resetLiveTurn();
    this.respondingParticipantId.set(null);
    this.host.scrollOnStreamComplete();
    await this.data.fetchChat();
    if (frame.pendingExternalTurn) return;
    notifyQueueChange();
    this.tools.clearPendingStatus();
  }

  private finishReply(turn: TurnCursor, content: string, frame: DoneFrame, idPrefix: string): void {
    this.responseStatus.set(null);
    this.tools.clearPendingStatus();
    this.pushReply(turn, content, frame, idPrefix);
  }

  /** The reply's bubble, until the read after the turn replaces it; none for a pass or an empty reply. */
  private pushReply(turn: TurnCursor, content: string, frame: DoneFrame, idPrefix: string): void {
    if (doneLeavesNoReply(frame.outcome)) return this.finishSkippedTurn();
    if (!content.trim()) return;
    const reply = assistantMessageFromDone(frame, content, {
      participantId: turn.participantId,
      id: `${idPrefix}-${Date.now()}`,
    });
    this.data.setMessages((rows) => [...rows, reply]);
  }

  /** A pass: the Host's note is already in the room. */
  private finishSkippedTurn(): void {
    this.resetProse();
    this.streaming.set(false);
  }

  private async refreshAfterRun(): Promise<void> {
    this.host.scrollOnStreamComplete();
    await this.data.fetchChat();
    notifyQueueChange();
  }

  private surface(message: Message): void {
    this.data.setMessages((rows) => appendMessageOnce(rows, message));
    this.host.scrollOnStreamComplete();
  }

  private resetProse(): void {
    this.prose.reset();
    this.thinking.reset();
  }

  private resetLiveTurn(): void {
    this.resetProse();
    this.streaming.set(false);
    this.waitingForResponse.set(false);
  }

  private focusComposer(): void {
    setTimeout(() => {
      if (!this.destroyed) this.host.focusComposer();
    }, 150);
  }

  /** Say why the room has gone quiet, where it would otherwise look broken (bugs 123 and 137, #672). */
  private announceQuietRoom(event: { reason: string; paused: boolean; heldUserTurn?: boolean; failure?: TurnFailure }): void {
    if (event.reason === 'turn_complete') {
      if (this.roundCloseAnnounced) return;
      this.roundCloseAnnounced = true;
      this.toasts.info('The round is complete — everyone has had their say. Post a line, or press Next Round in the sidebar.');
      return;
    }
    if (event.heldUserTurn && !event.paused) {
      if (this.operatorFloorAnnounced) return;
      this.operatorFloorAnnounced = true;
      this.toasts.info('Your line is in the record. Every character present is yours to play, so nobody answers — stop speaking as one of them, or bring in another, should you want company.');
      return;
    }
    if (!event.paused) return;
    if (event.heldUserTurn) {
      if (this.heldTurnAnnounced) return;
      this.heldTurnAnnounced = true;
      this.toasts.info('Your remark is in the record. The room stays paused — nudge a character for a single turn, or press Resume.');
      return;
    }
    // A failure is news even where the pause it caused has already been read back.
    if (event.reason === 'error') {
      this.toasts.warning(failedTurnToastText(event.failure), FAILED_TURN_TOAST_MS);
      return;
    }
    if (this.host.isPaused() || isAllLLMChat(this.host.participantsAsBase())) return;
    this.toasts.info('Auto-responses are paused. Press Resume in the sidebar to let the others answer.');
  }
}
