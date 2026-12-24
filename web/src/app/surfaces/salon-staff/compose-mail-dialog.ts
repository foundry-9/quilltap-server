import { ChangeDetectionStrategy, Component, ElementRef, computed, inject, signal, viewChild } from '@angular/core';
import { QueryClient, injectQuery } from '@tanstack/angular-query';

import { formatDate } from '@/lib/format-time';
import { apiErrorMessage } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import { compareTitles } from '@/lib/utils/title-sort';

import { injectCharactersList } from '../../data/characters-list';
import { readMailbox, sendMail, type MailboxLetter } from '../../data/salon-staff';
import { ErrorAlert } from '../../ui/error-alert';
import { FloatingDialog } from '../../ui/floating-dialog';
import { MarkdownField } from '../../ui/markdown-field';
import { ToastService } from '../../ui/toast.service';
import { injectDisguiseOverlay } from '../disguises/disguise-overlay';
import { SalonDialogRef } from '../salon/salon-dialogs';
import { SalonSession } from '../salon/salon-session';
import { injectDiscardQuestion } from './audience';

/** A disguise's value in the list of whom to write to; a character's is its bare id. */
const DISGUISE_PREFIX = 'disguise:';

/**
 * A letter from a character the operator plays here to any character in the
 * house, or to a disguise worn in this chat, answering one from the sender's
 * own mailbox if they like.
 */
@Component({
  selector: 'qt-compose-mail-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ErrorAlert, FloatingDialog, MarkdownField],
  host: { class: 'contents' },
  template: `
    <qt-floating-dialog
      [open]="true"
      title="Compose Mail"
      storageKey="quilltap:compose-mail-geometry"
      [initialGeometry]="{ width: 640, height: 600 }"
      [minWidth]="420"
      [minHeight]="460"
      (closed)="close()"
    >
      <div #inside class="flex flex-col h-full">
        <div class="flex-1 overflow-y-auto p-4">
          <div class="mb-4">
            <label for="mail-from" class="qt-label mb-2">Signed by</label>
            @if (senders().length === 0) {
              <div class="qt-text-secondary text-sm">You aren’t playing anyone in this scene, so there’s no one to sign the letter.</div>
            } @else {
              <select #sender id="mail-from" class="qt-input w-full" [disabled]="sending() || senders().length === 1" (change)="signAs(sender.value)">
                @for (one of senders(); track one.id) {
                  <option [value]="one.id" [selected]="one.id === from()">{{ one.label }}</option>
                }
              </select>
            }
          </div>

          <div class="mb-4">
            <label for="mail-to" class="qt-label mb-2">Addressed to</label>
            @if (characters.isLoading()) {
              <div class="qt-text-secondary text-sm">Fetching the address book…</div>
            } @else if (!to()) {
              @if (!unread()) {
                <div class="qt-text-secondary text-sm">There’s no one else to address a letter to.</div>
              }
            } @else {
              <select #recipient id="mail-to" class="qt-input w-full" [disabled]="sending()" (change)="toChoice.set(recipient.value)">
                @if (disguises().length > 0) {
                  <optgroup label="Characters">
                    @for (one of recipients(); track one.id) {
                      <option [value]="one.id" [selected]="one.id === to()">{{ one.label }}</option>
                    }
                  </optgroup>
                  <optgroup label="Disguises worn in this chat">
                    @for (one of disguises(); track one.id) {
                      <option [value]="one.id" [selected]="one.id === to()">{{ one.name }} (a disguise)</option>
                    }
                  </optgroup>
                } @else {
                  @for (one of recipients(); track one.id) {
                    <option [value]="one.id" [selected]="one.id === to()">{{ one.label }}</option>
                  }
                }
              </select>
            }
            @if (unread()) {
              <qt-error-alert class="block mt-2" message="The address book could not be read." retryable (retried)="characters.refetch()" />
            }
          </div>

          <div class="mb-4">
            <label for="mail-reply" class="qt-label mb-2">In reply to</label>
            <select #quoted id="mail-reply" class="qt-input w-full" [disabled]="sending() || !from() || mailbox.isLoading()" (change)="inReplyTo.set(quoted.value)">
              <option value="" [selected]="!inReplyTo()">No quoted reply.</option>
              @for (letter of letters(); track letter.path) {
                <option [value]="letter.path" [selected]="letter.path === inReplyTo()">{{ letterLabel(letter) }}</option>
              }
            </select>
            @if (mailbox.isLoading()) {
              <div class="qt-text-xs mt-1">Rummaging through the postbox…</div>
            }
          </div>

          <div class="mb-2">
            <span class="qt-label mb-2">The letter</span>
            <qt-markdown-field ariaLabel="The body of your letter" [value]="words()" [disabled]="sending()" (changed)="words.set($event)" />
          </div>

          @if (failure(); as reason) {
            <qt-error-alert class="block mt-2" [message]="reason" />
          }
        </div>

        <div class="flex-shrink-0 border-t qt-border-default px-4 py-3 flex items-center justify-end gap-3">
          <button type="button" class="qt-button qt-button-secondary" [disabled]="sending()" (click)="dialog.close()">Cancel</button>
          <button type="button" class="qt-button qt-button-primary" [disabled]="!canSend()" (click)="send()">{{ sending() ? 'Posting…' : 'Send' }}</button>
        </div>
      </div>
    </qt-floating-dialog>
  `,
})
export class ComposeMailDialog {
  protected readonly dialog = inject(SalonDialogRef);
  private readonly session = inject(SalonSession);
  private readonly toasts = inject(ToastService);
  private readonly queryClient = inject(QueryClient);
  private readonly overlay = injectDisguiseOverlay();
  private readonly mayDiscard = injectDiscardQuestion();
  private readonly inside = viewChild<ElementRef<HTMLElement>>('inside');
  private readonly chatId = this.session.chatId;

  protected readonly words = signal('');
  protected readonly sending = signal(false);
  protected readonly failure = signal<string | null>(null);
  protected readonly inReplyTo = signal('');
  protected readonly toChoice = signal('');
  private readonly fromChoice = signal('');

  /** The characters the operator plays here. One in disguise is "P (W)": the disguise signs. */
  protected readonly senders = computed(() =>
    (this.session.chat()?.participants ?? [])
      .filter((p) => p.type === 'CHARACTER' && !p.removedAt && p.character && p.controlledBy === 'user')
      .map((p) => ({ id: p.character!.id, participantId: p.id, label: this.overlay().operatorLabel(p.id, p.character!.name) })),
  );
  protected readonly from = computed(
    () => (this.senders().find((one) => one.id === this.fromChoice()) ?? this.senders()[0])?.id ?? '',
  );

  protected readonly characters = injectCharactersList();
  /** The list of characters was refused, and nothing of it is known: that is not the same as there being nobody. */
  protected readonly unread = computed(() => this.characters.isError() && !this.characters.data());
  protected readonly recipients = computed(() =>
    (this.characters.data() ?? [])
      .filter((one) => one.id !== this.from())
      .sort((a, b) => compareTitles(a.name, b.name))
      .map(({ id, name, title }) => ({ id, label: title ? `${name} — ${title}` : name })),
  );
  /** Every disguise ever worn here but the sender's own of the moment: a letter to one reaches whoever wears it. */
  protected readonly disguises = computed(() => {
    const seat = this.senders().find((one) => one.id === this.from())?.participantId;
    const own = this.overlay().disguiseAt(seat)?.wearing.disguiseId;
    const names = new Map<string, string>();
    for (const { disguiseId, disguiseName } of this.overlay().ledger.rows) {
      if (disguiseId && disguiseName && disguiseId !== own) names.set(disguiseId, disguiseName);
    }
    return [...names].map(([id, name]) => ({ id: DISGUISE_PREFIX + id, name })).sort((a, b) => compareTitles(a.name, b.name));
  });
  /** Whom it goes to: the one chosen while they can be, else the first there is. */
  protected readonly to = computed(() => {
    const all = [...this.recipients(), ...this.disguises()];
    return (all.find((one) => one.id === this.toChoice()) ?? all[0])?.id ?? '';
  });

  protected readonly mailbox = injectQuery(() => ({
    queryKey: queryKeys.mailbox.byCharacter(this.chatId(), this.from()),
    queryFn: ({ signal: abort }: { signal: AbortSignal }) => readMailbox(this.chatId(), this.from(), abort),
    enabled: !!this.from(),
  }));
  protected readonly letters = computed(() => this.mailbox.data()?.letters ?? []);

  protected readonly canSend = computed(() => !this.sending() && !!this.from() && !!this.to() && this.words().trim().length > 0);

  protected letterLabel({ from, sentAt, forDisguiseName }: MailboxLetter): string {
    return `From ${from} · ${formatDate(sentAt, { includeYear: false })}${forDisguiseName ? ` · addressed to ${forDisguiseName}` : ''}`;
  }

  protected signAs(characterId: string): void {
    this.fromChoice.set(characterId);
    // Another sender has another mailbox.
    this.inReplyTo.set('');
  }

  protected async close(): Promise<void> {
    if (!this.sending() && (await this.mayDiscard(this.words().trim() !== '', this.inside()))) this.dialog.close();
  }

  protected async send(): Promise<void> {
    if (!this.canSend()) return;
    const to = this.to();
    this.failure.set(null);
    this.sending.set(true);
    try {
      await sendMail(this.chatId(), {
        fromCharacterId: this.from(),
        ...(to.startsWith(DISGUISE_PREFIX) ? { toDisguiseId: to.slice(DISGUISE_PREFIX.length) } : { toCharacterId: to }),
        bodyMarkdown: this.words().trim(),
        inReplyToPath: this.inReplyTo() || null,
      });
      this.toasts.success('Suparṇā has the letter and is already aloft.');
      void this.queryClient.invalidateQueries({ queryKey: queryKeys.chats.detail(this.chatId()) });
      void this.session.data.fetchChat();
      this.dialog.close();
    } catch (error) {
      const reason = apiErrorMessage(error, 'The letter could not be posted.');
      this.failure.set(reason);
      this.toasts.error(reason);
    } finally {
      this.sending.set(false);
    }
  }
}
