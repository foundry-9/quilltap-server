import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';

import type { DisguiseContainer } from '@/lib/disguises/container';
import { sentLabel, type HeldLetter } from '@/lib/ui/disguises/held-mail';
import { describeDisguiseRefusal } from '@/lib/ui/disguises/refusal';

import { DialogService } from '../../ui/dialog.service';
import { ToastService } from '../../ui/toast.service';
import { injectDiscardHeldMail, injectDisguiseHeldMail } from './disguises-data';

/**
 * The letters waiting for a disguise nobody is wearing. They are delivered to
 * the wearer's own inbox when someone puts the disguise on, or at a wearer's
 * next mail check; until then the operator may read them here and discard one
 * or all. The port of `DisguiseHeldMail`
 * (`components/disguises/disguise-held-mail.tsx`).
 */
@Component({
  selector: 'qt-disguise-held-mail',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    <section
      class="space-y-2 border-t qt-border-default pt-3"
      [attr.aria-labelledby]="headingId()"
      data-testid="disguise-held-mail"
    >
      <div class="flex items-center justify-between gap-2">
        <h3 [id]="headingId()" class="text-sm qt-text">Letters waiting</h3>
        @if (mail.letters().length > 1) {
          <button
            type="button"
            class="qt-button-ghost qt-button-sm qt-text-destructive"
            [disabled]="discarding.pending()"
            (click)="discardAll()"
          >Discard all</button>
        }
      </div>
      @if (mail.loading()) {
        <p class="qt-text-xs qt-text-secondary">Sorting the post…</p>
      } @else if (mail.letters().length === 0) {
        <p class="qt-text-xs qt-text-secondary">No letters are waiting. Post addressed to {{ disguiseName() }} while nobody wears the part is kept here until someone
          does.</p>
      } @else {
        <p class="qt-text-xs qt-text-secondary">{{ mail.letters().length === 1 ? 'One letter is' : mail.letters().length + ' letters are' }} waiting. They go to the wearer’s
          own inbox when someone next puts this disguise on.</p>
        <ul class="space-y-1">
          @for (letter of mail.letters(); track letter.id) {
            <li class="qt-card py-2 px-3 space-y-1">
              <div class="flex items-center gap-2">
                <button
                  type="button"
                  class="flex-1 min-w-0 text-left text-sm qt-text truncate"
                  [attr.aria-expanded]="open() === letter.id"
                  (click)="open.set(open() === letter.id ? null : letter.id)"
                >From {{ letter.fromName }} <span class="qt-text-xs qt-text-secondary">· {{ sent(letter.sentAt) }}</span></button>
                <button
                  type="button"
                  class="qt-button-ghost qt-button-sm qt-text-destructive"
                  [disabled]="discarding.pending()"
                  [attr.aria-label]="'Discard the letter from ' + letter.fromName"
                  (click)="discardOne(letter)"
                >Discard</button>
              </div>
              @if (open() === letter.id) {
                <p class="qt-text-xs qt-text whitespace-pre-wrap">{{ letter.body }}</p>
              }
            </li>
          }
        </ul>
      }
    </section>`,
})
export class DisguiseHeldMail {
  readonly container = input.required<DisguiseContainer>();
  readonly disguiseId = input.required<string>();
  readonly disguiseName = input.required<string>();

  private readonly dialogs = inject(DialogService);
  private readonly toasts = inject(ToastService);

  protected readonly mail = injectDisguiseHeldMail(
    () => this.container(),
    () => this.disguiseId(),
  );
  protected readonly discarding = injectDiscardHeldMail(this.container, this.disguiseId);
  protected readonly headingId = computed(() => `disguise-held-mail-${this.disguiseId()}`);
  protected readonly sent = sentLabel;
  /** The letter being read. */
  protected readonly open = signal<string | null>(null);

  protected discardOne(letter: HeldLetter): void {
    void this.discard(
      [letter.id],
      `Discard the letter from ${letter.fromName}? It will never reach ${this.disguiseName()}, nor anyone wearing the part.`,
    );
  }

  protected discardAll(): void {
    void this.discard(
      'all',
      `Discard all ${this.mail.letters().length} letters waiting for ${this.disguiseName()}? None of them can be recovered.`,
    );
  }

  private async discard(ids: string[] | 'all', body: string): Promise<void> {
    const confirmed = await this.dialogs.confirm({
      body,
      confirmLabel: ids === 'all' ? 'Discard all letters' : 'Discard letter',
      tone: 'danger',
    });
    if (!confirmed) return;
    try {
      await this.discarding.discard(ids);
      this.toasts.success(ids === 'all' ? 'The post-bag is emptied into the grate' : 'The letter is consigned to the grate');
    } catch (error) {
      this.toasts.error(describeDisguiseRefusal(error, 'The letters would not be discarded'));
    }
  }
}
