import { ChangeDetectionStrategy, Component, ElementRef, computed, inject, signal, viewChild } from '@angular/core';
import { QueryClient } from '@tanstack/angular-query';

import { apiErrorMessage } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';

import { postInform } from '../../data/salon-staff';
import { FloatingDialog } from '../../ui/floating-dialog';
import { MarkdownField } from '../../ui/markdown-field';
import { SeatThumb } from '../../ui/seat-thumb';
import { ToastService } from '../../ui/toast.service';
import { SalonDialogRef } from '../salon/salon-dialogs';
import { SalonSession } from '../salon/salon-session';
import { audienceCandidates, injectDiscardQuestion } from './audience';

/** Wide enough for the whole formatting toolbar on one line (the sum is in React's `InformDialog.tsx`). */
const TOOLBAR_MIN_WIDTH = 720;

/**
 * A quiet word, out of character, to one, several or every seat a model
 * plays: each is given the passage before their next turn, or on every turn
 * until it is withdrawn. The port of `InformDialog`.
 */
@Component({
  selector: 'qt-inform-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FloatingDialog, MarkdownField, SeatThumb],
  host: { class: 'contents' },
  template: `
    <qt-floating-dialog
      [open]="true"
      title="Inform the cast"
      storageKey="quilltap:inform-geometry"
      [initialGeometry]="{ width: 780, height: 620 }"
      [minWidth]="minWidth"
      [minHeight]="460"
      (closed)="close()"
    >
      <div #inside class="flex flex-col h-full">
        <div class="flex-1 overflow-y-auto p-4 flex flex-col">
          <div class="mb-4">
            <span class="qt-label mb-2" id="inform-audience-label">Who is told</span>
            @if (eligible().length === 0) {
              <div class="qt-text-secondary text-sm">No seat in this chat is played by a model, so there is nobody to take the note aside.</div>
            } @else {
              <div role="group" aria-labelledby="inform-audience-label" class="flex flex-wrap gap-2">
                <button
                  type="button"
                  class="px-3 py-1.5 text-sm rounded-full border qt-border-primary flex items-center gap-2"
                  [class]="everyone() ? 'qt-bg-primary/20' : 'hover:qt-bg-primary/10'"
                  [attr.aria-pressed]="everyone()"
                  [disabled]="posting()"
                  (click)="chosen.set([])"
                >
                  Everyone
                </button>
                @for (seat of eligible(); track seat.participantId) {
                  <button
                    type="button"
                    class="px-3 py-1.5 text-sm rounded-full border qt-border-primary flex items-center gap-2"
                    [class]="chosen().includes(seat.participantId) ? 'qt-bg-primary/20' : 'hover:qt-bg-primary/10'"
                    [attr.aria-pressed]="chosen().includes(seat.participantId)"
                    [disabled]="posting()"
                    (click)="toggle(seat.participantId)"
                  >
                    <qt-seat-thumb [avatarUrl]="seat.avatarUrl" sizeClass="w-5 h-5" />
                    <span class="min-w-0 truncate">{{ seat.name }}</span>
                    @if (seat.status === 'silent' || seat.status === 'absent') {
                      <span class="qt-text-xs flex-shrink-0">({{ seat.status }})</span>
                    }
                  </button>
                }
              </div>
            }
          </div>

          <div class="mb-4 qt-text-xs">
            Write it <em>to</em> them, in the second person, as something they now know or notice — <em>You see that Alice slipped the letter into her sleeve.</em>
            <em> You remember that Bob and Carol were at school together.</em> Everyone you tick receives the identical words before their next turn, so set down a passage that is true from each of their chairs. It is never spoken aloud, and
            {{
              permanent()
                ? 'it stays at their elbow for every turn they take in this chat, until you withdraw it.'
                : 'once they have had their turn it is gone, like a note fed to the fire.'
            }}
          </div>

          <div class="flex-1 flex flex-col min-h-0">
            <span class="qt-label mb-2">What they are told</span>
            <qt-markdown-field class="flex-1" ariaLabel="What they are told" [value]="words()" [disabled]="posting()" (changed)="words.set($event)" />
          </div>
        </div>

        <div class="flex-shrink-0 border-t qt-border-default px-4 py-3 flex items-center justify-end gap-3">
          <label class="mr-auto flex items-start gap-2 cursor-pointer">
            <input
              #standing
              type="checkbox"
              class="qt-checkbox mt-0.5"
              aria-describedby="inform-permanent-hint"
              [checked]="permanent()"
              [disabled]="posting()"
              (change)="permanent.set(standing.checked)"
            />
            <span class="flex flex-col">
              <span class="qt-text-small">Keep it standing in this chat</span>
              <span id="inform-permanent-hint" class="qt-text-xs">Every turn they take here, until you withdraw it. This chat only — it follows no one anywhere else.</span>
            </span>
          </label>
          <button type="button" class="qt-button qt-button-secondary" [disabled]="posting()" (click)="dialog.close()">Cancel</button>
          <button type="button" class="qt-button qt-button-primary" [disabled]="!canPost()" (click)="post()">{{ posting() ? 'Informing…' : 'Inform' }}</button>
        </div>
      </div>
    </qt-floating-dialog>
  `,
})
export class InformDialog {
  protected readonly dialog = inject(SalonDialogRef);
  private readonly session = inject(SalonSession);
  private readonly toasts = inject(ToastService);
  private readonly queryClient = inject(QueryClient);
  private readonly mayDiscard = injectDiscardQuestion();
  private readonly inside = viewChild<ElementRef<HTMLElement>>('inside');
  protected readonly minWidth = TOOLBAR_MIN_WIDTH;

  protected readonly words = signal('');
  /** The seats ticked. None is everyone, and so is all of them. */
  protected readonly chosen = signal<string[]>([]);
  protected readonly permanent = signal(false);
  protected readonly posting = signal(false);

  /** A seat a person plays has no turn to be told before. */
  protected readonly eligible = computed(() => audienceCandidates(this.session.chat()).filter((seat) => seat.controlledBy !== 'user'));
  protected readonly everyone = computed(() => this.chosen().length === 0 || this.chosen().length === this.eligible().length);
  protected readonly canPost = computed(() => !this.posting() && this.words().trim().length > 0 && this.eligible().length > 0);

  protected toggle(id: string): void {
    this.chosen.update((ids) => (ids.includes(id) ? ids.filter((other) => other !== id) : [...ids, id]));
  }

  protected async close(): Promise<void> {
    if (!this.posting() && (await this.mayDiscard(this.words().trim() !== '', this.inside()))) this.dialog.close();
  }

  protected async post(): Promise<void> {
    if (!this.canPost()) return;
    const everyone = this.everyone();
    const permanent = this.permanent();
    const names = this.eligible().filter((seat) => this.chosen().includes(seat.participantId)).map((seat) => seat.name);
    const chatId = this.session.chatId();
    this.posting.set(true);
    try {
      await postInform(chatId, {
        contentMarkdown: this.words().trim(),
        targetParticipantIds: everyone ? null : this.chosen(),
        permanent,
      });
      const whom = everyone ? 'the company' : names.join(', ');
      this.toasts.success(
        permanent
          ? `A standing note for ${whom}, for the rest of this chat`
          : everyone
            ? 'The company has been informed'
            : `Informed ${whom}`,
      );
      void this.session.data.fetchChat();
      void this.queryClient.invalidateQueries({ queryKey: queryKeys.chats.informs(chatId) });
      this.dialog.close();
    } catch (error) {
      this.toasts.error(apiErrorMessage(error, 'Failed to post the inform'));
    } finally {
      this.posting.set(false);
    }
  }
}
