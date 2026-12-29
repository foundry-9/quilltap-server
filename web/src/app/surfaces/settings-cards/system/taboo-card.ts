import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';

import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';

import { Icon } from '../../../ui/icon';
import { ToastService } from '../../../ui/toast.service';
import { CONTROLLED } from '../shared/controlled';
import { DamagedSettingNotice } from '../shared/damaged-setting-notice';
import { QueryClient, injectMutation, injectQuery } from '@tanstack/angular-query';

/** The server's `TabooSettingsSchema` (`lib/schemas/settings.types.ts`). */
interface TabooList {
  phrases: string[];
  /** Sent when the stored list is damaged, and these are the phrases that could be kept. */
  damaged?: boolean;
}

const TABOO_URL = '/api/v1/settings/taboo';
const MAX_PHRASE_LENGTH = 200;
const MAX_PHRASES = 500;

/**
 * The Taboo card: the phrases no character may say. Every add and remove sends
 * the whole list; the server tidies it (trims, drops the empty and the repeated,
 * keeps the order) and its answer is what the card shows.
 */
@Component({
  selector: 'qt-taboo-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CONTROLLED, DamagedSettingNotice, Icon],
  host: { class: 'block' },
  template: `
    @if (query.isLoading()) {
      <p class="qt-text-small qt-text-muted">Consulting the list of forbidden phrases&hellip;</p>
    } @else if (loadFailure(); as message) {
      <p class="qt-text-small qt-text-destructive">{{ message }}</p>
    } @else {
      <div class="space-y-4">
        <p class="qt-text-small qt-text-muted">
          Phrases the household has agreed never to utter &mdash; strike the tired ones from every tongue in the establishment. Each entry is forbidden outright: not merely word for word, but in every inflection, rewording, and near-variant of the same weary formula. Characters are told to say what they actually mean instead, in plain and particular words, and are under strict instruction never to mention the list itself.
        </p>

        @if (damaged()) {
          <qt-damaged-setting-notice [saving]="saver.isPending()" (save)="saveAsShown()">Until then, no phrase is forbidden.</qt-damaged-setting-notice>
        }

        <form class="qt-settings-shell space-y-3" aria-label="Add a forbidden phrase" (submit)="submit($event)">
          <div class="qt-settings-section-heading">Add a phrase</div>
          <div class="flex flex-col sm:flex-row gap-2 sm:items-end">
            <label class="flex flex-col gap-1 flex-1">
              <span class="qt-text-small qt-text-secondary">Forbidden phrase</span>
              <input
                type="text"
                class="qt-input"
                aria-label="Forbidden phrase"
                placeholder="e.g. that’s not nothing"
                [maxLength]="maxLength"
                [disabled]="saver.isPending()"
                [qtValue]="draft()"
                (qtValueChange)="draft.set($event)"
                (keydown.enter)="submit($event)"
              />
            </label>
            <button type="submit" class="qt-button-primary" [disabled]="saver.isPending() || !draft().trim()">Add</button>
          </div>
          <p class="qt-text-xs qt-text-secondary">
            One phrase at a time &mdash; commas are perfectly welcome inside a phrase, so they cannot serve as separators. Press Enter or use Add.
          </p>
          @if (refusal(); as message) {
            <div class="qt-text-small qt-text-destructive">{{ message }}</div>
          }
        </form>

        <div class="qt-settings-shell space-y-2">
          <div class="qt-settings-section-heading">Forbidden phrases</div>
          @if (phrases().length === 0) {
            <p class="qt-text-small qt-text-secondary italic">
              Nothing forbidden yet &mdash; every tongue in the house runs free.
            </p>
          } @else {
            <div class="flex flex-wrap gap-2">
              @for (phrase of phrases(); track $index) {
                <span class="qt-tag-badge qt-tag-badge-md">
                  <span>{{ phrase }}</span>
                  <button
                    type="button"
                    class="qt-tag-badge-remove"
                    [attr.aria-label]="'Remove &quot;' + phrase + '&quot; from the Taboo list'"
                    [disabled]="saver.isPending()"
                    (click)="remove($index)"
                  >
                    <qt-icon name="close" class="h-3 w-3" />
                  </button>
                </span>
              }
            </div>
            <p class="qt-text-xs qt-text-secondary">{{ tally() }}</p>
          }
        </div>
      </div>
    }
  `,
})
export class TabooCard {
  private readonly queryClient = inject(QueryClient);
  private readonly toasts = inject(ToastService);

  protected readonly maxLength = MAX_PHRASE_LENGTH;
  protected readonly draft = signal('');
  /** Why the phrase typed was not added. */
  protected readonly refusal = signal<string | null>(null);

  protected readonly query = injectQuery(() => ({
    queryKey: queryKeys.settings.taboo,
    queryFn: ({ signal: abort }: { signal: AbortSignal }) => apiFetch<TabooList>(TABOO_URL, { signal: abort }),
  }));
  protected readonly phrases = computed(() => this.query.data()?.phrases ?? []);
  protected readonly damaged = computed(() => this.query.data()?.damaged === true);
  protected readonly loadFailure = computed(() => {
    const error = this.query.error();
    return error ? apiErrorMessage(error, 'Failed to load the Taboo list') : null;
  });
  protected readonly tally = computed(() => {
    const count = this.phrases().length;
    const phrases = `${count} phrase${count === 1 ? '' : 's'}`;
    if (this.damaged()) return `${phrases} salvaged, and not yet in force.`;
    return `${phrases} forbidden, in the order you placed them. Applies to every character’s conversational replies across the whole establishment.`;
  });

  protected readonly saver = injectMutation(() => ({
    mutationFn: (phrases: string[]) =>
      apiFetch<TabooList>(TABOO_URL, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phrases }),
      }),
    onSuccess: (saved: TabooList) => {
      this.queryClient.setQueryData(queryKeys.settings.taboo, saved);
    },
    onError: (error: Error) => {
      this.toasts.error(apiErrorMessage(error, 'Failed to save the Taboo list'));
    },
  }));

  /** The Add button, or Enter: wired to both, so the promise in the copy does not rest on implicit submission. */
  protected submit(event: Event): void {
    event.preventDefault();
    void this.add();
  }

  private async add(): Promise<void> {
    this.refusal.set(null);
    const phrase = this.draft().trim();
    if (!phrase) return;
    const phrases = this.phrases();
    if (phrase.length > MAX_PHRASE_LENGTH) {
      this.refusal.set(`A phrase may run to ${MAX_PHRASE_LENGTH} characters at most.`);
      return;
    }
    if (phrases.length >= MAX_PHRASES) {
      this.refusal.set(`The list is full at ${MAX_PHRASES} phrases.`);
      return;
    }
    if (phrases.some((one) => one.toLowerCase() === phrase.toLowerCase())) {
      this.refusal.set('That phrase is already forbidden.');
      return;
    }
    try {
      await this.saver.mutateAsync([...phrases, phrase]);
      this.draft.set('');
      this.toasts.success('Phrase struck from the record');
    } catch {
      // Reported by the mutation; the draft stays for another try.
    }
  }

  /** Store the salvaged list, which is what puts it in force again. */
  protected async saveAsShown(): Promise<void> {
    this.refusal.set(null);
    try {
      await this.saver.mutateAsync(this.phrases());
      this.toasts.success('The Taboo list is in force once more');
    } catch {
      // Reported by the mutation.
    }
  }

  protected async remove(index: number): Promise<void> {
    this.refusal.set(null);
    try {
      await this.saver.mutateAsync(this.phrases().filter((_, at) => at !== index));
      this.toasts.success('Phrase restored to polite company');
    } catch {
      // Reported by the mutation.
    }
  }
}
