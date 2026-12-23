import { NgComponentOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  forwardRef,
  inject,
  input,
  signal,
  untracked,
  type Type,
} from '@angular/core';

import type { SettingsCard } from '@/lib/settings/registry';

import { ErrorAlert } from '../../ui/error-alert';
import { notPortedSentence } from '../../workspace/doors';
import { SettingsCardContext } from './settings-card-context';
import { SETTINGS_CARD_VIEW_MAP } from './settings-card-map';

const NO_TERMS: readonly string[] = [];

/**
 * A card's body, loaded by the card's id from `SETTINGS_CARD_VIEWS` when its
 * card first opens (React's `lazyCard`, `components/settings/cards.tsx`). It
 * provides the body with {@link SettingsCardContext}. A card no lane has
 * ported says so, in the words of the workspace's not-ported pane.
 */
@Component({
  selector: 'qt-settings-card-body',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ErrorAlert, NgComponentOutlet],
  providers: [{ provide: SettingsCardContext, useExisting: forwardRef(() => SettingsCardBody) }],
  host: { class: 'contents' },
  template: `
    @if (view(); as body) {
      <ng-container [ngComponentOutlet]="body" />
    } @else if (loadError(); as message) {
      <qt-error-alert [message]="message" retryable (retried)="load()" />
    } @else if (ported()) {
      <div class="qt-text-secondary py-4">Loading...</div>
    } @else {
      <p class="qt-text-secondary">{{ notice() }}</p>
    }
  `,
})
export class SettingsCardBody implements SettingsCardContext {
  readonly card = input.required<SettingsCard>();
  readonly focusCard = input<string | null>(null);
  readonly focusProvider = input<string | null>(null);
  readonly focusKind = input<string | null>(null);
  readonly highlight = input(NO_TERMS);

  private readonly views = inject(SETTINGS_CARD_VIEW_MAP);
  protected readonly view = signal<Type<unknown> | null>(null);
  protected readonly loadError = signal<string | null>(null);
  /** Whether a lane has given this card a body. The element is tracked by its card, so the card never changes. */
  protected readonly ported = computed(() => Boolean(this.views[this.card().id]));
  protected readonly notice = computed(() => notPortedSentence(`This card (“${this.card().title}”)`));
  private loading = false;

  constructor() {
    effect(() => {
      this.card();
      untracked(() => this.load());
    });
  }

  /** Load the body once; a failed load can be tried again. */
  protected load(): void {
    const loader = this.views[this.card().id];
    if (!loader || this.view() || this.loading) return;
    this.loading = true;
    this.loadError.set(null);
    loader().then(
      (component) => {
        this.loading = false;
        this.view.set(component);
      },
      (error: unknown) => {
        this.loading = false;
        console.error('[Settings] A card failed to load', { card: this.card().id, error });
        this.loadError.set('This card could not be fetched from the server.');
      },
    );
  }
}
