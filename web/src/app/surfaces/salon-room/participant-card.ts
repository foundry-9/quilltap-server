import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';

import { isUserDrivenSeat, type ParticipantData, type TurnOrderEntry } from '@/lib/chat/turn-manager/client';

import { draftOf } from '../../data/draft';
import { Avatar } from '../../ui/avatar';
import { Icon } from '../../ui/icon';
import { ProviderModelBadge } from '../../ui/provider-model-badge';
import { takenChoice } from '../../ui/taken-choice';
import { SubpromptPicker } from '../character/subprompts/subprompt-picker';
import { DisguisePortrait } from '../disguises/disguise-preview';
import { RoomControls } from '../salon/room-controls';
import { SalonDialogs } from '../salon/salon-dialogs';
import { SalonSession } from '../salon/salon-session';
import { RoomSeats } from './room-seats';
import { RoomTurns } from './room-turns';
import { positionClass } from './turn-position';

/** The profile select's value for "a person types for this character". */
const USER_IMPERSONATION_VALUE = '__user__';

let nextId = 0;

/**
 * One seat in the drawer: who sits there and as whom they go, whether it is
 * their turn, who plays them and with what instructions, and what can be asked
 * of them.
 *
 * Two questions that sound alike: a seat that is the operator's *own* (`own`;
 * there may be several) has none of a model's settings or buttons; a seat the
 * operator *plays* (`played`, their own or one taken over) has Skip, and is
 * queued and never nudged (#672).
 */
@Component({
  selector: 'qt-participant-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Avatar, DisguisePortrait, Icon, ProviderModelBadge, SubpromptPicker],
  host: { class: 'contents' },
  template: `
    @if (participant().character; as character) {
      <div class="participant-card" [class]="cardClass()">
        <!-- The danger tint is colour only; it is said in words too (WCAG 1.4.1). -->
        @if (session.isDangerousChat()) {
          <span class="sr-only">Unmoderated chat.</span>
        }
        @if (turn()?.position; as position) {
          <div class="qt-participant-position-badge" [class]="positionClass(turn()?.status)" data-testid="position-badge">{{ position }}</div>
        } @else if (queuePosition() > 0) {
          <div class="qt-participant-queue-badge absolute -top-2 -right-2 w-6 h-6 qt-shadow-md">{{ queuePosition() }}</div>
        }
        @if (current()) {
          <div class="qt-participant-turn-dot"></div>
        }

        <div class="qt-participant-card-header">
          <div class="flex-shrink-0">
            <div class="relative">
              @if (disguise(); as mask) {
                @if (mask.portraitUrl) {
                  <qt-avatar [name]="name()" [src]="mask.portraitUrl" size="md" [active]="current()" styleOverride="RECTANGULAR" />
                } @else {
                  <qt-disguise-portrait [url]="null" [size]="48" [height]="60" [name]="name()" />
                }
                <div class="qt-disguise-mask-badge" [title]="character.name + ', as ' + name()" aria-hidden="true">
                  <qt-icon name="mask" class="w-3 h-3" />
                </div>
              } @else {
                <qt-avatar [name]="name()" [src]="character" size="md" [active]="current()" styleOverride="RECTANGULAR" />
              }
              @if (status() === 'silent') {
                <div class="qt-participant-status-overlay qt-participant-status-overlay-silent" title="Silent"><qt-icon name="ban" class="w-3 h-3" /></div>
              }
              @if (status() === 'absent') {
                <div class="qt-participant-status-overlay qt-participant-status-overlay-absent" title="Absent"><qt-icon name="log-out" class="w-3 h-3" /></div>
              }
            </div>
          </div>

          <div class="qt-participant-card-info">
            <div class="flex items-center gap-2 flex-wrap">
              <span class="qt-participant-card-name">{{ name() }}</span>
              @if (takenOver()) {
                <span class="text-xs qt-badge-info">{{ speakingAs() ? 'Speaking as' : 'You' }}</span>
              } @else if (own()) {
                <span class="text-xs qt-badge-secondary">You</span>
              } @else if (participant().controlledBy === 'llm') {
                <span class="qt-badge-secondary text-xs opacity-60">AI</span>
                <qt-provider-model-badge [provider]="participant().connectionProfile?.provider" [modelName]="participant().connectionProfile?.modelName" size="sm" />
              }
              @if (status() === 'silent') {
                <span class="qt-badge-silent text-xs">Silent</span>
              }
              @if (status() === 'absent') {
                <span class="qt-badge-absent text-xs">Absent</span>
              }
              @if (character.archivedAt) {
                <span class="qt-badge-absent text-xs" title="Resting in the archive — rehydrate them from their character page to let them speak again">Archived</span>
              }
            </div>

            @if (disguise()) {
              <div class="qt-disguise-wearer-line" data-testid="participant-disguise-wearer">
                <qt-icon name="mask" class="w-3 h-3" />
                <span class="truncate">{{ character.name }}, in disguise</span>
              </div>
            } @else if (character.title) {
              <div class="qt-participant-card-status italic truncate">{{ character.title }}</div>
            }

            <div class="qt-participant-card-tools" role="group" attr.aria-label="{{ character.name }}'s effects">
              <button
                type="button"
                class="qt-participant-card-tool-button"
                [title]="'Regenerate avatar for ' + name()"
                [attr.aria-label]="'Regenerate avatar for ' + name()"
                (click)="controls.regenerateAvatar(participant().id)"
              >
                <qt-icon name="camera" class="w-4 h-4" />
              </button>
              <button
                type="button"
                class="qt-participant-card-tool-button"
                title="Open {{ character.name }}'s wardrobe"
                attr.aria-label="Open {{ character.name }}'s wardrobe"
                (click)="controls.openWardrobe(participant().id)"
              >
                <qt-icon name="wardrobe" class="w-4 h-4" />
              </button>
              <button
                type="button"
                class="qt-participant-card-tool-button"
                title="Open {{ character.name }}'s inventory"
                attr.aria-label="Open {{ character.name }}'s inventory"
                (click)="controls.openInventory(participant().id)"
              >
                <qt-icon name="inventory" class="w-4 h-4" />
              </button>
              <button
                type="button"
                class="qt-participant-card-tool-button"
                data-testid="participant-disguise-button"
                [title]="'A change of face for ' + character.name"
                [attr.aria-label]="'A change of face for ' + character.name"
                (click)="dialogs.open('disguise', { participantId: participant().id })"
              >
                <qt-icon name="mask" class="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>

        <div class="qt-participant-card-settings">
          <!-- On every seat, the operator's own too: one control gives any of them to a person or to a model. -->
          <div>
            <select
              #profile
              class="qt-select qt-select-sm w-full"
              title="Connection profile"
              [attr.aria-label]="'Connection profile for ' + name()"
              (change)="setProfile(takenChoice(profile, profileValue()))"
            >
              <option value="" [selected]="profileValue() === ''">Select a provider...</option>
              <option [value]="userValue" [selected]="profileValue() === userValue">User (you type)</option>
              @for (row of controls.connectionProfiles(); track row.id) {
                <option [value]="row.id" [selected]="row.id === profileValue()">{{ profileLabel(row) }}</option>
              }
            </select>
          </div>

          @if (!own() && participant().controlledBy !== 'user') {
            <div class="qt-participant-card-prompt-row">
              @if (prompts().length > 0) {
                <select
                  #prompt
                  class="qt-select qt-select-sm"
                  title="System prompt"
                  [attr.aria-label]="'System prompt for ' + name()"
                  (change)="controls.setSystemPrompt(participant().id, takenChoice(prompt, participant().selectedSystemPromptId ?? '') || null)"
                >
                  <option value="" [selected]="!participant().selectedSystemPromptId">Use default prompt</option>
                  @for (row of prompts(); track row.id) {
                    <option [value]="row.id" [selected]="row.id === participant().selectedSystemPromptId">{{ row.name }}{{ row.isDefault ? ' (Default)' : '' }}</option>
                  }
                </select>
              }
              <!-- For a change to the character that nothing else rebuilds the cached prompt for. -->
              <button
                type="button"
                class="qt-button qt-button-secondary qt-button-sm"
                title="Rebuild system prompt from latest character data"
                [attr.aria-label]="'Rebuild system prompt for ' + name()"
                (click)="controls.rebuildSystemPrompt(participant().id)"
              >
                <qt-icon name="refresh" class="w-3.5 h-3.5" />
              </button>
            </div>
            <div>
              <qt-subprompt-picker
                size="sm"
                [characterId]="character.id"
                [characterName]="name()"
                [selectedIds]="participant().selectedSubpromptIds ?? []"
                (changed)="controls.setSubprompts(participant().id, $event)"
              />
            </div>
          }

          @if (!own()) {
            <div class="qt-participant-card-talk">
              <label [attr.for]="talkId">Talkativeness</label>
              <input
                #talk
                [id]="talkId"
                type="range"
                min="0.1"
                max="1"
                step="0.1"
                class="qt-range"
                [value]="talkativeness.value()"
                (input)="setTalkativeness(talk.value)"
              />
              <span class="qt-participant-card-talk-value">{{ (talkativeness.value() * 100).toFixed(0) }}%</span>
            </div>
          }
        </div>

        <div class="qt-participant-card-actions">
          <!-- Stopping and interrupting are in the composer. -->
          <div class="qt-participant-card-turn">
            <button
              type="button"
              class="flex-1 disabled:opacity-50 disabled:cursor-not-allowed"
              [class]="turnButtonClass()"
              [disabled]="speaking() || (session.turnAsked() && turnLabel() === 'Nudge')"
              (click)="askTurn()"
            >
              {{ turnLabel() }}
            </button>
            @if (played()) {
              <button
                type="button"
                class="flex-1 qt-button qt-button-sm qt-chat-continue-button"
                [disabled]="speaking() || !canSkip() || session.turnAsked()"
                [title]="skipTip()"
                (click)="skip()"
              >
                Skip
              </button>
            }
          </div>

          <select
            #standing
            class="qt-select qt-select-sm qt-participant-status-select text-xs"
            [title]="'Status for ' + name() + ': ' + status()"
            [attr.aria-label]="'Participation status for ' + name()"
            (change)="setStatus(takenChoice(standing, status()))"
          >
            @if (status() === 'removed') {
              <option value="removed" selected>Removed</option>
            }
            <option value="active" [selected]="status() === 'active'">Active</option>
            <option value="silent" [selected]="status() === 'silent'">Silent</option>
            <option value="absent" [selected]="status() === 'absent'">Absent</option>
          </select>

          @if (!own()) {
            @if (canWhisper()) {
              <button
                type="button"
                class="qt-button qt-button-sm qt-button-secondary qt-participant-card-icon-button"
                [title]="'Whisper to ' + name()"
                [attr.aria-label]="'Whisper to ' + name()"
                (click)="dialogs.open('whisper', { participantId: participant().id })"
              >
                <qt-icon name="chat" class="w-3.5 h-3.5" />
              </button>
            }
            <button
              type="button"
              class="qt-button qt-button-sm qt-participant-card-icon-button"
              [class]="takenOver() ? 'qt-button-secondary' : 'qt-button-primary'"
              [disabled]="speaking()"
              [title]="(takenOver() ? 'Stop speaking as ' : 'Speak as ') + name()"
              [attr.aria-label]="(takenOver() ? 'Stop speaking as ' : 'Speak as ') + name()"
              (click)="takenOver() ? seats.release(participant().id) : seats.take(participant().id)"
            >
              <qt-icon [name]="takenOver() ? 'log-out' : 'user'" class="w-3.5 h-3.5" />
            </button>
            @if (canRemove()) {
              <button
                type="button"
                class="qt-button qt-button-secondary qt-button-sm qt-participant-card-icon-button hover:qt-text-destructive"
                [disabled]="speaking()"
                [title]="'Remove ' + name() + ' from chat'"
                [attr.aria-label]="'Remove ' + name() + ' from chat'"
                (click)="controls.removeCharacter(participant().id)"
              >
                <qt-icon name="close" class="w-3.5 h-3.5" />
              </button>
            }
          }
        </div>
      </div>
    }
  `,
})
export class ParticipantCard {
  readonly participant = input.required<ParticipantData>();
  /** It is this seat's turn, or they are speaking. */
  readonly current = input(false);
  /** Their place among those asked to speak, from 1; 0 when they are not. */
  readonly queuePosition = input(0);
  readonly turn = input<TurnOrderEntry>();
  /** Somebody else would be left to answer. */
  readonly canRemove = input(true);
  /** There are three here or more, so a word aside is one. */
  readonly canWhisper = input(false);

  protected readonly session = inject(SalonSession);
  protected readonly controls = inject(RoomControls);
  protected readonly dialogs = inject(SalonDialogs);
  protected readonly seats = inject(RoomSeats);
  protected readonly turns = inject(RoomTurns);

  protected readonly takenChoice = takenChoice;
  protected readonly positionClass = positionClass;
  protected readonly userValue = USER_IMPERSONATION_VALUE;
  protected readonly talkId = `qt-participant-talk-${++nextId}`;

  protected readonly own = computed(() => this.participant().controlledBy === 'user');
  protected readonly takenOver = computed(() => this.session.impersonatingParticipantIds().includes(this.participant().id));
  protected readonly speakingAs = computed(() => this.session.activeTypingParticipantId() === this.participant().id);
  protected readonly played = computed(() => {
    const { id, controlledBy } = this.participant();
    return isUserDrivenSeat({ id, controlledBy: controlledBy ?? 'llm' }, this.session.impersonatingParticipantIds());
  });

  /** Drawn over the real character, whose name stays on the wearer's line and on the doors to what is theirs. */
  protected readonly disguise = computed(() => this.session.disguises().disguiseAt(this.participant().id));
  protected readonly name = computed(() => this.disguise()?.name ?? this.participant().character?.name ?? '');
  protected readonly status = computed(() => this.participant().status || 'active');
  protected readonly prompts = computed(() => this.participant().character?.systemPrompts ?? []);

  protected readonly cardClass = computed(() => {
    const danger = this.session.isDangerousChat() ? ' qt-participant-card-dangerous' : '';
    const turn = this.turn()?.status;
    if (turn === 'inactive' || turn === 'absent') return `qt-participant-card-inactive${danger}`;
    const silent = this.status() === 'silent' ? ' qt-participant-card-silent' : '';
    return `${this.current() ? 'qt-participant-card-active' : 'qt-participant-card'}${silent}${danger}`;
  });

  // --- the turn ----------------------------------------------------------------------

  /** This seat's own reply is on its way. */
  protected readonly speaking = computed(() => this.current() && this.session.streams.responding());
  /** The turn has come to this seat, or to the operator and no seat in particular. */
  protected readonly canSkip = computed(() => {
    const { id, isActive } = this.participant();
    if (!isActive || this.session.streams.responding()) return false;
    const next = this.session.turnSelection()?.nextSpeakerId;
    return next === null || (next === id && !this.turns.mustSpeak(id));
  });
  protected readonly skipTip = computed(() => (this.canSkip() ? 'Skip your turn and let a character respond' : "It's not your turn to skip"));
  /** While anybody speaks a summons would be refused, so the button queues instead (#254). */
  private readonly mayNudge = computed(() => !this.session.streams.responding() && !this.played());
  protected readonly turnLabel = computed(() => {
    if (this.queuePosition() > 0) return 'Dequeue';
    if (this.speaking() && !this.own()) return 'Speaking...';
    return this.mayNudge() ? 'Nudge' : 'Queue';
  });
  protected readonly turnButtonClass = computed(() => {
    if (this.queuePosition() > 0) return 'qt-badge-info hover:qt-bg-info/20';
    return this.current() && !this.own() ? 'qt-participant-turn-indicator cursor-default' : 'qt-button qt-button-secondary qt-button-sm';
  });

  protected askTurn(): void {
    const { id } = this.participant();
    if (this.queuePosition() > 0) void this.turns.dequeue(id);
    else if (this.mayNudge()) void this.turns.nudge(id);
    else void this.turns.queue(id);
  }

  /** A turn that is this seat's is passed, and noted as a pass; with nobody named, the next speaker is asked for. */
  protected skip(): void {
    const { id } = this.participant();
    if (this.session.turnSelection()?.nextSpeakerId === id) void this.turns.skip(id);
    else void this.turns.next();
  }

  // --- the settings --------------------------------------------------------------------

  protected readonly profileValue = computed(() =>
    this.participant().controlledBy === 'user' ? USER_IMPERSONATION_VALUE : (this.participant().connectionProfile?.id ?? ''),
  );

  protected profileLabel({ name, modelName }: { name: string; modelName?: string }): string {
    const model = modelName?.trim();
    return (model && model !== name ? `${name} — ${model}` : name) || model || '';
  }

  protected setProfile(value: string): void {
    const user = value === USER_IMPERSONATION_VALUE;
    void this.controls.setConnectionProfile(this.participant().id, user ? null : value || null, user ? 'user' : 'llm', this.seats.confirmConversion);
  }

  protected setStatus(status: string): void {
    const chosen = status as 'active' | 'silent' | 'absent';
    void this.controls.setSeatStatus(this.participant().id, { status: chosen, isActive: chosen !== 'absent' });
  }

  /** The slider follows the hand; it is written once it rests. */
  protected readonly talkativeness = draftOf(() => this.participant().character?.talkativeness ?? 0.5);

  protected setTalkativeness(value: string): void {
    const talkativeness = parseFloat(value);
    this.talkativeness.set(talkativeness);
    this.controls.setTalkativeness(this.participant().id, talkativeness);
  }
}
