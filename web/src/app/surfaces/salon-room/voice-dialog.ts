import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, inject, untracked, viewChild } from '@angular/core';

import { getAvatarSrc } from '@/lib/ui/avatar';

import { injectConnectionProfiles } from '../../data/profiles';
import { IMAGES_HIDDEN } from '../../ui/avatar';
import { FloatingDialog } from '../../ui/floating-dialog';
import { MarkdownField } from '../../ui/markdown-field';
import { ToastService } from '../../ui/toast.service';
import { VoiceRehearsal } from './voice-rehearsal';

interface ProfileCard {
  id: string;
  name: string;
  modelName: string;
  isDefault: boolean;
}

/**
 * The review of a line typed as a seat the operator has taken over: the port
 * of `ImpersonationVoiceDialog`. What it holds is {@link VoiceRehearsal}'s.
 *
 * It opens on the draft, where the operator is presumed to speak for the
 * character and *Send as written* is the first choice; or, once a restatement
 * has been asked for, on what the character would say. A provider that fails
 * never holds the draft: their own words can always be sent.
 */
@Component({
  selector: 'qt-impersonation-voice-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FloatingDialog, MarkdownField],
  host: { class: 'contents' },
  template: `
    @if (voice.target(); as target) {
      <qt-floating-dialog
        [open]="true"
        title="In {{ target.characterName }}'s own words"
        storageKey="quilltap:impersonation-voice-geometry"
        [initialGeometry]="{ width: 640, height: 720 }"
        [minWidth]="420"
        [minHeight]="460"
        (closed)="generating() || voice.cancel()"
      >
        <div class="flex flex-col h-full">
          <div class="flex-1 overflow-y-auto p-4">
            <div class="mb-4 flex items-center gap-3">
              @if (avatar(); as src) {
                <img [src]="src" alt="" class="w-10 h-10 rounded-full object-cover flex-shrink-0" />
              } @else {
                <div class="w-10 h-10 rounded-full qt-bg-secondary flex items-center justify-center flex-shrink-0">
                  <span class="font-bold qt-text-secondary">{{ target.characterName.charAt(0).toUpperCase() }}</span>
                </div>
              }
              <div class="min-w-0">
                <div class="font-medium truncate">{{ target.characterName }}</div>
                @if (target.characterTitle) {
                  <div class="text-xs qt-text-secondary truncate">{{ target.characterTitle }}</div>
                }
                @if (voiceLine(); as line) {
                  <div class="qt-text-xs truncate">{{ line }}</div>
                }
              </div>
            </div>

            <!-- The keys are the editor's; the chord that sends is heard on its way out of it. -->
            <!-- eslint-disable-next-line @angular-eslint/template/interactive-supports-focus -->
            <div class="mb-4" (keydown)="sendChord($event, 'draft')">
              <span class="qt-label mb-2">Your draft</span>
              <qt-markdown-field ariaLabel="Your draft" [value]="voice.seed()" [disabled]="held()" (changed)="voice.seed.set($event)" />
            </div>

            <div class="mb-4 space-y-3">
              <div>
                <label for="impersonation-voice-profile" class="qt-label mb-2">How should they say it?</label>
                <select #profile id="impersonation-voice-profile" class="qt-input w-full" [disabled]="held()" (change)="voice.changeProfile(profile.value || null)">
                  <option value="" [selected]="!voice.profileOverride()">Their own voice{{ ownVoice() ? ' (' + ownVoice() + ')' : '' }}</option>
                  @for (row of profiles(); track row.id) {
                    <option [value]="row.id" [selected]="row.id === voice.profileOverride()">{{ row.name }} — {{ row.modelName }}{{ row.isDefault ? ' (default)' : '' }}</option>
                  }
                </select>
              </div>
              @if ((target.systemPrompts ?? []).length > 1) {
                <div>
                  <label for="impersonation-voice-prompt" class="qt-label mb-2">System prompt</label>
                  <select #prompt id="impersonation-voice-prompt" class="qt-input w-full" [disabled]="held()" (change)="voice.changeSystemPrompt(prompt.value || null)">
                    @for (row of target.systemPrompts; track row.id) {
                      <option [value]="row.id" [selected]="row.id === (voice.systemPromptOverride() ?? target.selectedSystemPromptId)">{{ row.name }}{{ row.isDefault ? ' (default)' : '' }}</option>
                    }
                  </select>
                </div>
              }
            </div>

            @if (draft()) {
              <div class="qt-text-xs">
                Sending as written posts your words under {{ target.characterName }}'s name exactly as typed (Cmd/Ctrl+Enter). Ask for a
                restatement only if you want {{ target.characterName }} to put it in their own voice first.
              </div>
            } @else {
              <!-- eslint-disable-next-line @angular-eslint/template/interactive-supports-focus -->
              <div #answer (keydown)="sendChord($event, 'proposal')">
                <!-- SEAM: ui/voice-rewrite-review-panel.ts (L5) takes the place of this block, and lets the words be changed. -->
                <span class="qt-label mb-2">What {{ target.characterName }} will say</span>
                @if (generating()) {
                  <p class="qt-text-small">Generating in character…</p>
                } @else if (voice.proposal().trim()) {
                  <div class="qt-border-primary border rounded p-3 whitespace-pre-wrap break-words">{{ voice.proposal() }}</div>
                }
                @if (!generating() && !voice.proposal().trim()) {
                  <div class="qt-text-xs mt-2">Nothing came back. Send your own words as written, or go back and rewrite them.</div>
                }
              </div>
            }
          </div>

          <div class="flex-shrink-0 border-t qt-border-default px-4 py-3 flex items-center justify-end gap-2 flex-wrap">
            <button type="button" class="qt-button qt-button-secondary" [disabled]="generating()" (click)="voice.cancel()">Cancel</button>
            <button type="button" class="qt-button qt-button-secondary" [disabled]="generating()" (click)="voice.cancel()">Edit original</button>
            @if (draft()) {
              <button type="button" class="qt-button qt-button-secondary" [disabled]="held() || !hasDraft()" (click)="voice.restate()">Restate in their voice</button>
              <button type="button" class="qt-button qt-button-primary" [disabled]="held() || !hasDraft()" (click)="voice.send(voice.seed())">Send as written</button>
            } @else {
              <button type="button" class="qt-button qt-button-secondary" [disabled]="held() || !hasDraft()" (click)="voice.send(voice.seed())">Send as written</button>
              <button type="button" class="qt-button qt-button-secondary" [disabled]="held() || !hasDraft()" (click)="voice.restate()">Regenerate</button>
              <button type="button" class="qt-button qt-button-primary" [disabled]="!canSend()" (click)="voice.send(voice.proposal())">{{ generating() ? 'Rehearsing…' : 'Send' }}</button>
            }
          </div>
        </div>
      </qt-floating-dialog>
    }
  `,
})
export class ImpersonationVoiceDialog {
  protected readonly voice = inject(VoiceRehearsal);
  private readonly imagesHidden = inject(IMAGES_HIDDEN);
  private readonly toasts = inject(ToastService);
  private readonly profileList = injectConnectionProfiles<ProfileCard>();
  private readonly answer = viewChild<ElementRef<HTMLElement>>('answer');

  protected readonly profiles = computed(() => this.profileList.data() ?? []);
  protected readonly generating = computed(() => this.voice.stage() === 'generating');
  /** A restatement is under way, or the line is waiting to go. */
  protected readonly held = computed(() => this.generating() || this.voice.waiting());
  protected readonly draft = computed(() => this.voice.stage() === 'draft' || this.voice.stage() === 'idle');
  protected readonly hasDraft = computed(() => this.voice.seed().trim().length > 0);
  protected readonly canSend = computed(() => !this.held() && this.voice.proposal().trim().length > 0);
  protected readonly avatar = computed(() => (this.imagesHidden() ? null : getAvatarSrc(this.voice.target()?.avatarSrc ?? null)));
  /** The seat's own voice, or the one the last restatement came through. */
  protected readonly ownVoice = computed(() => this.voice.resolvedVoice()?.profileName ?? this.voice.target()?.profileName);

  /** Before a restatement, the voice chosen; after one, the voice the server used. */
  protected readonly voiceLine = computed(() => {
    const picked = this.draft() ? this.profiles().find((p) => p.id === this.voice.profileOverride()) : undefined;
    const name = picked ? picked.name : this.ownVoice();
    const model = picked ? picked.modelName : (this.voice.resolvedVoice()?.modelName ?? this.voice.target()?.modelName);
    if (!name && !model) return null;
    const verb = this.draft() ? 'Would be spoken through' : 'Spoken through';
    return model ? `${verb} ${name} — ${model}` : `${verb} ${name}`;
  });

  constructor() {
    effect(() => {
      const error = this.profileList.error();
      if (error) untracked(() => this.toasts.error(`Failed to load connection profiles: ${error.message}`));
    });
    // On a short screen the answer can arrive below the fold.
    effect(() => {
      if (!this.generating()) this.answer()?.nativeElement.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    });
  }

  protected sendChord(event: KeyboardEvent, from: 'draft' | 'proposal'): void {
    if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return;
    if (from === 'draft' ? this.held() || !this.hasDraft() : !this.canSend()) return;
    event.preventDefault();
    void this.voice.send(from === 'draft' ? this.voice.seed() : this.voice.proposal());
  }
}
