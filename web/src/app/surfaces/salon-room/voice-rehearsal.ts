import { Injectable, computed, effect, inject, signal } from '@angular/core';

import { isUserDrivenSeat } from '@/lib/chat/turn-manager/client';
import { apiErrorMessage } from '@/lib/query/fetcher';
import { postChatAction } from '@/lib/ui/salon/chat-actions';
import {
  shouldRehearseImpersonatedLine,
  voiceRehearsalTitle,
  type ImpersonationVoiceStage,
  type RehearsalTarget,
  type VoiceRehearsalCue,
} from '@/lib/ui/salon/impersonation-voice';

import { ToastService } from '../../ui/toast.service';
import { SalonDialogs } from '../salon/salon-dialogs';
import { SalonSession } from '../salon/salon-session';
import type { Submission } from '../salon/turn-streams';

/**
 * In Their Own Words: a line typed as a seat the operator has taken over is
 * looked at before it is sent, and may be said again by the character's own
 * model. The port of `useImpersonationVoice`; the dialog is `voice-dialog.ts`.
 *
 * Nothing reaches the chat until the operator says so. Under `ask` no model is
 * called until they ask for a restatement; under `always` one starts at once.
 * Every way out that does not send leaves the composer as it was.
 */
@Injectable()
export class VoiceRehearsal {
  private readonly session = inject(SalonSession);
  private readonly dialogs = inject(SalonDialogs);
  private readonly toasts = inject(ToastService);

  /** The line taken over, as it was in the composer; null when nothing is under review. */
  private line: Submission | null = null;
  /** Tells a restatement for a review that is over from the one on screen. */
  private asked = 0;

  readonly target = signal<RehearsalTarget | null>(null);
  readonly stage = signal<ImpersonationVoiceStage>('idle');
  /** The operator's words, which the dialog lets them change. */
  readonly seed = signal('');
  readonly proposal = signal('');
  readonly profileOverride = signal<string | null>(null);
  readonly systemPromptOverride = signal<string | null>(null);
  /** The voice the last restatement was spoken through. */
  readonly resolvedVoice = signal<{ profileName: string; modelName: string } | null>(null);

  /** What a send from the seat now speaking does, or null: the portrait's mark and the words on Send. */
  readonly cue = computed<VoiceRehearsalCue | null>(() => {
    const mode = this.session.settings()?.impersonationVoiceMode ?? 'off';
    const seat = this.session.speakingSeat();
    if (mode === 'off' || !seat || seat.controlledBy === 'user') return null;
    return this.session.impersonatingParticipantIds().includes(seat.id) ? mode : null;
  });

  constructor() {
    this.session.interceptSend = (submission) => this.intercept(submission);
    effect(() => {
      const cue = this.cue();
      const seat = this.session.speakingSeat();
      const name = seat?.character && (this.session.participantNames()[seat.id] ?? seat.character.name);
      this.session.sendCue.set(cue && name ? voiceRehearsalTitle(cue, name, 'send') : null);
    });
  }

  /** Take a line over before it is sent. True when it has been: the words stay in the composer meanwhile. */
  private intercept(submission: Submission): boolean {
    const seat = this.session.speakingSeat();
    const armed = shouldRehearseImpersonatedLine({
      mode: this.session.settings()?.impersonationVoiceMode ?? 'off',
      seat: seat && { id: seat.id, type: seat.type, controlledBy: seat.controlledBy },
      impersonatingParticipantIds: this.session.impersonatingParticipantIds(),
      text: submission.text,
      hasAttachmentsOnly: !submission.text.trim(),
      bypassOnce: false,
      establishedFact: submission.establishedFact,
    });
    if (!armed || !seat?.character) return false;
    // The page behind the dialog stays usable, Send with it. Work done in the dialog is not thrown away for it.
    if (this.line && (this.waiting() || this.stage() !== 'draft' || this.seed() !== this.line.text)) {
      this.toasts.info('Your last line is still under review. Send it, or put it away, and this one may follow.');
      return true;
    }

    const { character, connectionProfile } = seat;
    this.line = submission;
    this.seed.set(submission.text);
    this.proposal.set('');
    this.profileOverride.set(null);
    this.systemPromptOverride.set(null);
    this.resolvedVoice.set(null);
    this.target.set({
      participantId: seat.id,
      characterName: character.name,
      characterTitle: character.title ?? null,
      avatarSrc: { defaultImage: character.defaultImage ?? null, avatarUrl: character.avatarUrl ?? null },
      profileName: connectionProfile?.name ?? null,
      modelName: connectionProfile?.modelName ?? null,
      systemPrompts: character.systemPrompts ?? [],
      selectedSystemPromptId: seat.selectedSystemPromptId ?? null,
    });
    this.stage.set('draft');
    void this.dialogs.open('impersonation-voice');
    if (this.session.settings()?.impersonationVoiceMode === 'always') void this.restate();
    return true;
  }

  /** Have the character say it: the one act that spends a call. It works from the words on screen. */
  async restate(): Promise<void> {
    const target = this.target();
    const seedMarkdown = this.seed().trim();
    if (!target || !seedMarkdown) return;
    const ask = ++this.asked;
    this.stage.set('generating');
    this.proposal.set('');
    try {
      const said = await postChatAction<{ proposedMarkdown?: string; profileName?: string; modelName?: string }>(
        this.session.chatId(),
        'impersonation-voice-preview',
        {
          participantId: target.participantId,
          seedMarkdown,
          connectionProfileId: this.profileOverride() || undefined,
          systemPromptId: this.systemPromptOverride() || undefined,
        },
      );
      if (ask !== this.asked) return;
      this.proposal.set(String(said.proposedMarkdown || '').trim());
      if (said.profileName || said.modelName) {
        this.resolvedVoice.set({ profileName: said.profileName ?? '', modelName: said.modelName ?? '' });
      }
    } catch (err) {
      if (ask !== this.asked) return;
      this.toasts.error(apiErrorMessage(err, 'Failed to restate the line in character'));
    }
    // A failure lands here too, with nothing proposed: the operator's own words can still be sent.
    this.stage.set('review');
  }

  changeProfile(profileId: string | null): void {
    this.profileOverride.set(profileId);
    this.dropProposal();
  }

  changeSystemPrompt(systemPromptId: string | null): void {
    this.systemPromptOverride.set(systemPromptId);
    this.dropProposal();
  }

  /** Another voice has been chosen: what the last one said is dropped, and nothing is asked until the operator asks. */
  private dropProposal(): void {
    this.proposal.set('');
    this.resolvedVoice.set(null);
    this.stage.set('draft');
  }

  /** The line is on its way, as soon as the last turn has closed: nothing in the dialog may be changed. */
  readonly waiting = signal(false);

  /**
   * Post `text` as the seat under review, waiting for a turn that is closing as
   * a line from the composer does. The dialog is left open when it cannot go:
   * somebody is speaking, or the seat is no longer the operator's to speak for.
   */
  async send(text: string): Promise<void> {
    const { line, session } = this;
    const target = this.target();
    if (!line || !target || this.waiting()) return;
    this.waiting.set(true);
    const free = await session.streams.floorFree();
    // Put away while it waited, and perhaps another taken up.
    if (this.line !== line) return;
    this.waiting.set(false);
    if (!free) return;
    const seat = session.participantsAsBase().find((p) => p.id === target.participantId);
    if (!seat || !isUserDrivenSeat(seat, session.impersonatingParticipantIds())) {
      this.toasts.error('Only a character you are speaking as can say this.');
      return;
    }
    // The composer may have been pointed at another seat meanwhile; the line is this one's.
    session.activeTypingParticipantId.set(target.participantId);

    // What was put in the composer since is not part of this line, and comes back once it has gone.
    const written = session.composer.text();
    const files = session.composer.attachedFiles().filter((file) => !line.attachedFiles.includes(file));
    const results = session.composer.pendingToolResults().filter((result) => !line.pendingToolResults.includes(result));
    void session.streams.send({ ...line, text });
    session.composer.restore({
      text: written.trim() === line.text.trim() ? '' : written,
      attachedFiles: files,
      pendingToolResults: results,
    });
    this.close();
  }

  /** Put the review away: nothing is sent, and the composer has the line as it was typed. */
  cancel(): void {
    this.close();
    this.session.composer.focus();
  }

  private close(): void {
    this.asked += 1;
    this.waiting.set(false);
    this.line = null;
    this.target.set(null);
    this.stage.set('idle');
    this.dialogs.close('impersonation-voice');
  }
}
