import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';

import { characterAvatarSrc } from '@/lib/characters/avatar-src';
import { resolveDefaultSystemPromptId } from '@/lib/characters/default-system-prompt';
import { resolveDefaultConnectionProfileId } from '@/lib/llm/profile-usage';
import { apiErrorMessage } from '@/lib/query/fetcher';
import { compareTitles } from '@/lib/utils/title-sort';

import { injectCharactersList } from '../../data/characters-list';
import { injectConnectionProfiles } from '../../data/profiles';
import { postAnnouncement, previewAnnouncement, type AnnouncementSender } from '../../data/salon-staff';
import { FloatingDialog } from '../../ui/floating-dialog';
import { MarkdownField } from '../../ui/markdown-field';
import { SeatThumb } from '../../ui/seat-thumb';
import { ToastService } from '../../ui/toast.service';
import { VoiceRewriteReviewPanel } from '../../ui/voice-rewrite-review-panel';
import { SalonDialogRef } from '../salon/salon-dialogs';
import { SalonSession } from '../salon/salon-session';
import { audienceCandidates, injectDiscardQuestion, presentCharacterIds } from './audience';

const STAFF = [
  { id: 'host', label: 'The Host' },
  { id: 'librarian', label: 'The Librarian' },
  { id: 'lantern', label: 'The Lantern' },
  { id: 'aurora', label: 'Aurora' },
  { id: 'concierge', label: 'The Concierge' },
  { id: 'prospero', label: 'Prospero' },
  { id: 'commonplaceBook', label: 'The Commonplace Book' },
  { id: 'ariel', label: 'Ariel' },
  { id: 'suparna', label: 'Suparṇā' },
  { id: 'pascal', label: 'Pascal the Croupier' },
] as const;

/** `fact` is Deus Ex Machina: an established fact, which nobody says. */
type Mode = 'staff' | 'character' | 'custom' | 'fact';

const MODES: ReadonlyArray<{ id: Mode; label: string }> = [
  { id: 'staff', label: 'Staff' },
  { id: 'character', label: 'Off-scene character' },
  { id: 'custom', label: 'Custom' },
  { id: 'fact', label: 'Deus Ex Machina' },
];

/** In place of a profile: the words go as they are written. */
const AS_IS = 'as-is';

interface ProfileRow {
  id: string;
  name: string;
  provider: string;
  modelName: string;
  isDefault: boolean;
}

/**
 * An announcement of the operator's own: signed by the Staff, by a character
 * who is not here (in their own words, if a model is asked to put it so), by
 * anybody at all, or by nobody, as established fact. It is for everyone unless
 * somebody is ticked.
 */
@Component({
  selector: 'qt-insert-announcement-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FloatingDialog, MarkdownField, SeatThumb, VoiceRewriteReviewPanel],
  host: { class: 'contents' },
  template: `
    <qt-floating-dialog
      [open]="true"
      title="Insert Announcement"
      storageKey="quilltap:insert-announcement-geometry"
      [initialGeometry]="{ width: 640, height: 600 }"
      [minWidth]="420"
      [minHeight]="460"
      (closed)="close()"
    >
      <div #inside class="flex flex-col h-full">
        <div class="flex-1 overflow-y-auto p-4">
          <div class="mb-4">
            <span class="qt-label mb-2">Sender</span>
            <div class="flex gap-2" role="tablist" aria-label="Announcement sender type">
              @for (one of modes; track one.id) {
                <button
                  type="button"
                  role="tab"
                  class="qt-button"
                  [class]="mode() === one.id ? 'qt-button-primary' : 'qt-button-secondary'"
                  [attr.aria-selected]="mode() === one.id"
                  [disabled]="posting() || stage() !== 'compose'"
                  (click)="signAs(one.id)"
                >
                  {{ one.label }}
                </button>
              }
            </div>
          </div>

          <div class="mb-4">
            @switch (mode()) {
              @case ('staff') {
                <label for="announce-staff" class="qt-label mb-2">Staff member</label>
                <select #staff id="announce-staff" class="qt-input w-full" [disabled]="posting()" (change)="staffId.set(staff.value)">
                  @for (one of staffMembers; track one.id) {
                    <option [value]="one.id" [selected]="one.id === staffId()">{{ one.label }}</option>
                  }
                </select>
              }
              @case ('character') {
                <label for="announce-character-search" class="qt-label mb-2">Off-scene character</label>
                <input
                  #search
                  id="announce-character-search"
                  type="text"
                  class="qt-input w-full mb-2"
                  placeholder="Search by name…"
                  [value]="sought()"
                  [disabled]="posting() || characters.isLoading() || stage() !== 'compose'"
                  (input)="sought.set(search.value)"
                />
                @if (characters.isLoading()) {
                  <div class="qt-text-secondary text-sm">Loading characters…</div>
                } @else if (offScene().length === 0) {
                  <div class="qt-text-secondary text-sm">No matching workspace characters are absent from this chat.</div>
                } @else {
                  <!-- While its buttons are disabled the list itself takes the keyboard, so that it can still be scrolled. -->
                  <div
                    class="max-h-40 overflow-y-auto qt-border-primary border rounded mb-3"
                    role="group"
                    aria-label="Characters absent from this chat"
                    [attr.tabindex]="posting() || stage() !== 'compose' ? 0 : null"
                  >
                    @for (one of offScene(); track one.id) {
                      <button
                        type="button"
                        class="w-full px-3 py-2 text-left text-sm flex items-center gap-3"
                        [class]="characterId() === one.id ? 'qt-bg-primary/20' : 'hover:qt-bg-primary/10'"
                        [attr.aria-pressed]="characterId() === one.id"
                        [disabled]="posting() || stage() !== 'compose'"
                        (click)="choose(one.id)"
                      >
                        <qt-seat-thumb [avatarUrl]="faceOf(one)" sizeClass="w-8 h-8" />
                        <div class="min-w-0">
                          <div class="font-medium truncate">{{ one.name }}</div>
                          @if (one.title) {
                            <div class="text-xs qt-text-secondary truncate">{{ one.title }}</div>
                          }
                        </div>
                      </button>
                    }
                  </div>
                }
                @if (character(); as speaker) {
                  <div class="space-y-3">
                    <div>
                      <label for="announce-profile" class="qt-label mb-2">How should they say it?</label>
                      <select
                        #profile
                        id="announce-profile"
                        class="qt-input w-full"
                        [disabled]="posting() || stage() !== 'compose'"
                        (change)="profileChoice.set(profile.value)"
                      >
                        <option [value]="asIs" [selected]="profileId() === asIs">Use as-is, do not process in-character</option>
                        @for (one of profiles.data() ?? []; track one.id) {
                          <option [value]="one.id" [selected]="one.id === profileId()">{{ one.name }} — {{ one.modelName }}{{ one.isDefault ? ' (default)' : '' }}</option>
                        }
                      </select>
                      @if (speaker.controlledBy === 'user' && profileId() === asIs) {
                        <div class="qt-text-xs mt-1">You play {{ speaker.name }} — by default the announcement is posted verbatim.</div>
                      }
                    </div>
                    @if (prompts().length > 1 && profileId() !== asIs) {
                      <div>
                        <label for="announce-prompt" class="qt-label mb-2">System prompt</label>
                        <select
                          #prompt
                          id="announce-prompt"
                          class="qt-input w-full"
                          [disabled]="posting() || stage() !== 'compose'"
                          (change)="promptChoice.set(prompt.value || null)"
                        >
                          @for (one of prompts(); track one.id) {
                            <option [value]="one.id" [selected]="one.id === promptId()">{{ one.name }}{{ one.isDefault ? ' (default)' : '' }}</option>
                          }
                        </select>
                      </div>
                    }
                  </div>
                }
              }
              @case ('fact') {
                <div class="qt-text-xs">Posted as established fact: true, known to everyone, needing no verification.</div>
              }
              @case ('custom') {
                <label for="announce-custom-name" class="qt-label mb-2">Display name</label>
                <input
                  #custom
                  id="announce-custom-name"
                  type="text"
                  class="qt-input w-full"
                  maxlength="120"
                  placeholder="e.g. The Narrator, A Distant Voice"
                  [value]="customName()"
                  [disabled]="posting()"
                  (input)="customName.set(custom.value)"
                />
                <div class="qt-text-xs mt-1">The bubble shows this name beside a placeholder avatar.</div>
              }
            }
          </div>

          @if (candidates().length > 0 && mode() !== 'fact') {
            <div class="mb-4">
              <span class="qt-label mb-2" id="announce-audience-label">Who hears it</span>
              <div role="group" aria-labelledby="announce-audience-label" class="qt-border-primary border rounded max-h-40 overflow-y-auto">
                @for (seat of candidates(); track seat.participantId) {
                  <label
                    class="w-full px-3 py-2 text-sm flex items-center gap-3 cursor-pointer"
                    [class]="audience().includes(seat.participantId) ? 'qt-bg-primary/20' : 'hover:qt-bg-primary/10'"
                  >
                    <input
                      #tick
                      type="checkbox"
                      class="qt-checkbox flex-shrink-0"
                      [checked]="audience().includes(seat.participantId)"
                      [disabled]="posting() || stage() === 'generating'"
                      (change)="toggleAudience(seat.participantId, tick)"
                    />
                    <qt-seat-thumb [avatarUrl]="seat.avatarUrl" sizeClass="w-6 h-6" />
                    <span class="min-w-0 truncate">{{ seat.name }}</span>
                    @if (seat.controlledBy === 'user') {
                      <span class="qt-text-xs flex-shrink-0">(you)</span>
                    }
                    @if (seat.status === 'silent' || seat.status === 'absent') {
                      <span class="qt-text-xs flex-shrink-0">({{ seat.status }})</span>
                    }
                  </label>
                }
              </div>
              <div class="qt-text-xs mt-1">
                @if (audience().length === 0) {
                  Everyone present hears this — it is posted as a public announcement.
                } @else {
                  Whispered to {{ audienceNames() }}. No other character receives it in their context.
                  <button type="button" class="qt-action underline" [disabled]="posting() || stage() === 'generating'" (click)="setAudience([])">Make it public</button>
                }
              </div>
            </div>
          }

          <div class="mb-4">
            <div class="flex items-center justify-between mb-2">
              <span class="qt-label">{{ wordsLabel() }}</span>
              @if (inTheirWords() && stage() === 'review') {
                <button type="button" class="text-xs qt-action underline" [disabled]="posting()" (click)="backToWords()">Edit seed</button>
              }
            </div>
            <qt-markdown-field
              [ariaLabel]="mode() === 'fact' ? 'Fact' : 'Announcement body'"
              [value]="words()"
              [disabled]="posting() || stage() !== 'compose'"
              (changed)="words.set($event)"
            />
          </div>

          @if (inTheirWords() && stage() !== 'compose') {
            <qt-voice-rewrite-review-panel
              [characterName]="character()?.name || 'the character'"
              [generating]="stage() === 'generating'"
              [value]="proposal()"
              [disabled]="posting()"
              ariaLabel="Proposed announcement"
              (changed)="proposal.set($event)"
            />
          }
        </div>

        <div class="flex-shrink-0 border-t qt-border-default px-4 py-3 flex items-center justify-end gap-3">
          <button type="button" class="qt-button qt-button-secondary" [disabled]="busy()" (click)="dialog.close()">Cancel</button>
          @if (mode() === 'character' && stage() === 'review') {
            <button type="button" class="qt-button qt-button-secondary" [disabled]="posting() || !words().trim()" (click)="askAgain()">Regenerate</button>
          }
          <button type="button" class="qt-button qt-button-primary" [disabled]="!canGo()" (click)="go()">{{ goLabel() }}</button>
        </div>
      </div>
    </qt-floating-dialog>
  `,
})
export class InsertAnnouncementDialog {
  protected readonly dialog = inject(SalonDialogRef);
  private readonly session = inject(SalonSession);
  private readonly toasts = inject(ToastService);
  private readonly mayDiscard = injectDiscardQuestion();
  private readonly inside = viewChild<ElementRef<HTMLElement>>('inside');
  protected readonly modes = MODES;
  protected readonly staffMembers = STAFF;
  protected readonly asIs = AS_IS;
  protected readonly faceOf = characterAvatarSrc;

  protected readonly mode = signal<Mode>('staff');
  protected readonly staffId = signal<string>('host');
  protected readonly characterId = signal('');
  protected readonly customName = signal('');
  protected readonly sought = signal('');
  protected readonly words = signal('');
  protected readonly stage = signal<'compose' | 'generating' | 'review'>('compose');
  protected readonly proposal = signal('');
  /** The proposal as the model gave it: what differs from it a person wrote. */
  private readonly given = signal('');
  protected readonly posting = signal(false);
  /** The seats it is whispered to. None is everyone. */
  protected readonly audience = signal<string[]>([]);
  /** Null until chosen by hand: until then the default follows the character. */
  protected readonly profileChoice = signal<string | null>(null);
  protected readonly promptChoice = signal<string | null>(null);

  protected readonly candidates = computed(() => audienceCandidates(this.session.chat()));
  protected readonly audienceNames = computed(() =>
    this.audience()
      .map((id) => this.candidates().find((seat) => seat.participantId === id)?.name)
      .filter(Boolean)
      .join(', '),
  );

  /** Read once the tab that needs them has been opened. */
  private readonly charactersWanted = signal(false);
  protected readonly characters = injectCharactersList(undefined, () => ({ enabled: this.charactersWanted() }));
  protected readonly profiles = injectConnectionProfiles<ProfileRow>();
  protected readonly offScene = computed(() => {
    const present = presentCharacterIds(this.session.chat());
    const sought = this.sought().trim().toLowerCase();
    return (this.characters.data() ?? [])
      .filter((one) => !present.has(one.id) && one.name.toLowerCase().includes(sought))
      .sort((a, b) => compareTitles(a.name, b.name));
  });
  protected readonly character = computed(() => this.characters.data()?.find((one) => one.id === this.characterId()) ?? null);
  protected readonly prompts = computed(() => this.character()?.systemPrompts ?? []);
  protected readonly profileId = computed(() => {
    const speaker = this.character();
    if (this.mode() !== 'character' || !speaker) return AS_IS;
    if (this.profileChoice()) return this.profileChoice()!;
    // A character the operator plays speaks in the operator's words.
    return speaker.controlledBy === 'user' ? AS_IS : (resolveDefaultConnectionProfileId(speaker, this.profiles.data() ?? []) ?? AS_IS);
  });
  protected readonly promptId = computed(() => {
    const speaker = this.character();
    return this.promptChoice() ?? (speaker ? resolveDefaultSystemPromptId(speaker) : null);
  });

  protected readonly inTheirWords = computed(() => this.mode() === 'character' && this.profileId() !== AS_IS);
  private readonly whispered = computed(() => this.mode() !== 'fact' && this.audience().length > 0);
  protected readonly busy = computed(() => this.posting() || this.stage() === 'generating');
  protected readonly canGo = computed(() => {
    if (this.busy()) return false;
    if (this.mode() === 'character' && !this.characterId()) return false;
    if (this.mode() === 'custom' && !this.customName().trim()) return false;
    return (this.stage() === 'review' ? this.proposal() : this.words()).trim().length > 0;
  });
  protected readonly wordsLabel = computed(() =>
    this.inTheirWords()
      ? `What you want the character to ${this.whispered() ? 'say privately' : 'announce'}`
      : this.mode() === 'fact'
        ? 'Fact'
        : this.whispered()
          ? 'Whisper'
          : 'Announcement',
  );
  protected readonly goLabel = computed(() => {
    if (this.stage() === 'generating') return 'Generating…';
    if (this.posting()) return 'Posting…';
    if (this.inTheirWords() && this.stage() === 'compose') return 'Preview in character';
    return this.mode() === 'fact' ? 'Establish' : this.whispered() ? 'Post Whisper' : 'Post Announcement';
  });

  constructor() {
    const say = (what: string, error: () => Error | null) =>
      effect(() => {
        const failed = error();
        if (failed) untracked(() => this.toasts.error(`Failed to load ${what}: ${failed.message}`));
      });
    say('characters', () => this.characters.error());
    say('connection profiles', () => this.profiles.error());
  }

  protected signAs(mode: Mode): void {
    this.mode.set(mode);
    this.profileChoice.set(null);
    this.promptChoice.set(null);
    // A fact is known to everyone.
    if (mode === 'fact') this.audience.set([]);
    if (mode === 'character') this.charactersWanted.set(true);
  }

  protected choose(characterId: string): void {
    this.characterId.set(characterId);
    this.profileChoice.set(null);
    this.promptChoice.set(null);
  }

  protected async toggleAudience(id: string, tick: HTMLInputElement): Promise<void> {
    const ids = this.audience();
    const next = ids.includes(id) ? ids.filter((other) => other !== id) : [...ids, id];
    if (!(await this.setAudience(next))) tick.checked = ids.includes(id);
  }

  /** A private word is put otherwise than a proclamation, so a proposal made for one audience is not kept for another. */
  protected async setAudience(ids: string[]): Promise<boolean> {
    if (!(await this.backToWords())) return false;
    this.audience.set(ids);
    return true;
  }

  /** Leave the proposal, asking first when a person has changed it. False when it stays. */
  protected async backToWords(): Promise<boolean> {
    if (!(await this.mayLeaveProposal())) return false;
    this.stage.set('compose');
    this.proposal.set('');
    this.given.set('');
    return true;
  }

  private mayLeaveProposal(): Promise<boolean> {
    return this.mayDiscard(this.stage() === 'review' && this.proposal() !== this.given(), this.inside());
  }

  protected async askAgain(): Promise<void> {
    if (await this.mayLeaveProposal()) await this.preview();
  }

  protected async close(): Promise<void> {
    const written = this.words().trim() !== '' || this.proposal().trim() !== '';
    if (!this.busy() && (await this.mayDiscard(written, this.inside()))) this.dialog.close();
  }

  protected async go(): Promise<void> {
    if (!this.canGo()) return;
    if (this.stage() === 'review') await this.post(this.proposal());
    else if (this.inTheirWords()) await this.preview();
    else await this.post(this.words());
  }

  /** Ask for the character's own words. When none come, whatever was there before is there still. */
  private async preview(): Promise<void> {
    const before = this.stage() === 'review' ? 'review' : 'compose';
    this.stage.set('generating');
    try {
      const proposed = await previewAnnouncement(this.session.chatId(), {
        seedMarkdown: this.words().trim(),
        characterId: this.characterId(),
        connectionProfileId: this.profileId(),
        systemPromptId: this.promptId() || undefined,
        targetParticipantIds: this.audience().length > 0 ? this.audience() : null,
      });
      if (!proposed) {
        this.toasts.error('The LLM returned no content. Try again or use as-is.');
        this.stage.set(before);
        return;
      }
      this.given.set(proposed);
      this.proposal.set(proposed);
      this.stage.set('review');
    } catch (error) {
      this.toasts.error(apiErrorMessage(error, 'Failed to generate in-character announcement'));
      this.stage.set(before);
    }
  }

  private async post(text: string): Promise<void> {
    const whispered = this.whispered();
    this.posting.set(true);
    try {
      await postAnnouncement(this.session.chatId(), {
        contentMarkdown: text.trim(),
        sender: this.sender(),
        targetParticipantIds: whispered ? this.audience() : null,
      });
      this.toasts.success(
        this.mode() === 'fact' ? 'Established as fact' : whispered ? 'Whispered announcement posted' : 'Announcement posted',
      );
      void this.session.data.fetchChat();
      this.dialog.close();
    } catch (error) {
      this.toasts.error(apiErrorMessage(error, 'Failed to post announcement'));
    } finally {
      this.posting.set(false);
    }
  }

  private sender(): AnnouncementSender {
    switch (this.mode()) {
      case 'staff':
        return { kind: 'staff', staffId: this.staffId() };
      case 'character':
        return { kind: 'character', characterId: this.characterId() };
      case 'custom':
        return { kind: 'custom', displayName: this.customName().trim() };
      case 'fact':
        return { kind: 'fact' };
    }
  }
}
