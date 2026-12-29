import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { injectQuery } from '@tanstack/angular-query';

import { getErrorMessage } from '@/lib/error-utils';
import { jsonEqual } from '@/lib/query/draft';
import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import { endpointConfig, type StateEntityType, type StateResponse } from '@/lib/ui/state-editor';

import { draftOf } from '../../data/draft';
import { DialogService } from '../../ui/dialog.service';
import { ErrorAlert } from '../../ui/error-alert';
import { Modal, ModalFooter } from '../../ui/modal';
import { Spinner } from '../../ui/spinner';
import { ToastService } from '../../ui/toast.service';

type State = Readonly<Record<string, unknown>>;

const EMPTY: State = {};
let nextEditorId = 0;

/**
 * What a tier is to hold after an edit: its own state as it now stands, with
 * the keys the person changed, added or took out. A key they left alone keeps
 * what the tier has for it, which for a chat is nothing where the value was
 * inherited, and may be newer than what they were shown.
 */
export function applyStateEdit(own: State, shown: State, edited: State): Record<string, unknown> {
  const next: Record<string, unknown> = { ...own };
  for (const key of new Set([...Object.keys(shown), ...Object.keys(edited)])) {
    if (key in edited) {
      if (!(key in shown) || !jsonEqual(edited[key], shown[key])) next[key] = edited[key];
    } else {
      delete next[key];
    }
  }
  return next;
}

/**
 * The state of a chat, a project, a group or the whole instance, as JSON. A
 * chat's shows what it inherits too. Mounted while it is open.
 *
 * Only what was changed is saved ({@link applyStateEdit}). Saving the whole
 * text on show would, in a chat, copy every inherited key into the chat, where
 * it would hide the project's from then on, and in any tier undo what a
 * character wrote meanwhile.
 */
@Component({
  selector: 'qt-state-editor',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ErrorAlert, Modal, ModalFooter, Spinner],
  host: { class: 'contents' },
  template: `
    <qt-modal [title]="title()" maxWidth="2xl" [dirty]="editing() && draft.dirty()" (closed)="closed.emit()">
      @if (query.isPending()) {
        <div class="qt-loading-state">
          <qt-spinner svgClass="h-6 w-6" />
          <span class="ml-2">Loading state...</span>
        </div>
      } @else if (loadError(); as reason) {
        <qt-error-alert [message]="reason" retryable (retried)="query.refetch()" />
      } @else {
        <div class="space-y-4">
          @if (inherited().length > 0 || groupsApplying() > 0) {
            <div class="qt-text-xs p-3 qt-bg-muted rounded-md">
              <p class="mb-1">
                <strong>Note:</strong> The merged state below layers the cascade (chat over project over group over general — narrower tiers win).
              </p>
              @for (layer of inherited(); track layer.label) {
                <p class="qt-text-secondary">Inherited from {{ layer.label }}: {{ layer.keys.join(', ') }}</p>
              }
              @if (groupsApplying() > 0) {
                <p class="qt-text-secondary mt-1">
                  {{ groupsApplying() }} groups apply — group state is not merged here. Edit each group&rsquo;s state from its own page.
                </p>
              }
            </div>
          }

          @if (unreadTiers(); as tiers) {
            <div class="qt-alert-warning" role="alert">
              <p>
                <strong>A layer of this state has gone astray.</strong> The state of these could not be read just now: {{ tiers }}. Whatever they hold is missing from the merged state below. You may edit this chat&rsquo;s own state all the same.
              </p>
            </div>
          }

          @if (unreadable(); as file) {
            <div class="qt-alert-warning" role="alert">
              <p class="mb-1">
                <strong>This state.json cannot be read.</strong> Its contents are in a frightful muddle, so characters presently see this state as empty. The text below is the file exactly as it stands: set it right as proper JSON and save, and all will be well again.
              </p>
              <p class="qt-text-xs qt-text-secondary font-mono">{{ file.error }}</p>
            </div>
          }

          <div>
            <label [attr.for]="fieldId" class="qt-label mb-2 flex items-center justify-between">
              <span>State (JSON)</span>
              @if (!hasState() && !editing()) {
                <span class="qt-text-xs qt-text-secondary">No state data</span>
              }
            </label>
            <textarea
              #text
              [id]="fieldId"
              rows="12"
              class="qt-textarea font-mono text-sm w-full"
              [class.qt-bg-muted]="!editing()"
              [class.cursor-default]="!editing()"
              [class.qt-border-destructive]="!!jsonError()"
              [readOnly]="!editing()"
              [placeholder]="editing() ? example : 'No state data'"
              [value]="draft.value()"
              (input)="type(text.value)"
            ></textarea>
            @if (jsonError() && editing()) {
              <p class="qt-text-xs qt-text-destructive mt-1">{{ jsonError() }}</p>
            }
          </div>

          <div class="qt-text-xs qt-text-secondary">
            <p class="mb-1">
              State is persistent JSON data that can be used for games, inventory tracking, session data, and other information.
            </p>
            <p>Keys starting with underscore (_) are user-only and will not be modified by AI.</p>
          </div>
        </div>
      }

      <ng-container qtModalFooter>
        <div class="flex justify-between gap-2">
          <div>
            @if (resettable()) {
              <button type="button" class="qt-button qt-button-secondary hover:qt-text-destructive" [disabled]="busy()" (click)="reset()">
                {{ resetting() ? 'Resetting...' : 'Reset State' }}
              </button>
            }
          </div>
          <div class="flex gap-2">
            @if (editing()) {
              <button type="button" class="qt-button qt-button-secondary" [disabled]="busy()" (click)="cancel()">Cancel</button>
              <button type="button" class="qt-button qt-button-primary" [disabled]="busy() || !!jsonError() || untouched()" (click)="save()">
                {{ saving() ? 'Saving...' : 'Save' }}
              </button>
            } @else {
              <button type="button" class="qt-button qt-button-secondary" [disabled]="busy()" (click)="closed.emit()">Close</button>
              @if (!loadError()) {
                <button type="button" class="qt-button qt-button-primary" [disabled]="busy()" (click)="editing.set(true)">Edit</button>
              }
            }
          </div>
        </div>
      </ng-container>
    </qt-modal>
  `,
})
export class StateEditor {
  readonly entityType = input.required<StateEntityType>();
  /** The chat's, project's or group's id; none for the instance's. */
  readonly entityId = input('');
  readonly entityName = input<string>();
  readonly closed = output<void>();

  private readonly dialogs = inject(DialogService);
  private readonly toasts = inject(ToastService);

  protected readonly fieldId = `qt-state-editor-${++nextEditorId}`;
  protected readonly example = '{\n  "key": "value"\n}';

  private readonly tier = computed(() => endpointConfig(this.entityType(), this.entityId()));
  protected readonly query = injectQuery(() => ({
    queryKey: this.tier().queryKey,
    queryFn: ({ signal }: { signal: AbortSignal }) => apiFetch<StateResponse>(this.tier().getUrl, { signal }),
  }));
  private readonly answer = computed(() => this.query.data() as StateResponse | undefined);
  /** Why there is no state to show. An empty editor in its place would be saved over what is stored. */
  protected readonly loadError = computed(() =>
    this.query.isError() && !this.answer() ? apiErrorMessage(this.query.error(), 'Failed to load state') : null,
  );
  private readonly isChat = computed(() => this.entityType() === 'chat');
  private readonly state = computed<State>(() => this.answer()?.state ?? EMPTY);
  /** The file is there and is not a JSON object: its own text is shown, never `{}`, so it can be mended (#700). */
  protected readonly unreadable = computed(() => (this.isChat() ? null : (this.answer()?.unreadable ?? null)));
  private readonly serverText = computed(() => this.unreadable()?.raw ?? JSON.stringify(this.state(), null, 2));

  protected readonly draft = draftOf(this.serverText);
  /** The state the text being edited was made from. */
  private shown: State = EMPTY;
  protected readonly editing = signal(false);
  protected readonly jsonError = signal<string | null>(null);
  protected readonly saving = signal(false);
  protected readonly resetting = signal(false);
  protected readonly busy = computed(() => this.query.isPending() || this.saving() || this.resetting());
  protected readonly hasState = computed(() => Object.keys(this.state()).length > 0 || this.unreadable() !== null);
  /** A chat's reset empties the chat alone, so what it only inherits is nothing to reset. */
  protected readonly resettable = computed(() =>
    this.isChat() ? Object.keys(this.answer()?.chatState ?? EMPTY).length > 0 : this.hasState(),
  );
  /** The unreadable file as it was found is the only copy of what it holds: it is not saved until it is changed. */
  protected readonly untouched = computed(() => this.draft.value() === this.unreadable()?.raw);

  protected readonly title = computed(() => {
    if (this.entityType() === 'general') return 'General State';
    const name = this.entityName();
    return `${this.tier().label} State${name ? ` - ${name}` : ''}`;
  });
  protected readonly inherited = computed(() => {
    const answer = this.answer();
    if (!this.isChat() || !answer) return [];
    return [
      { label: 'project', keys: Object.keys(answer.projectState ?? {}) },
      { label: 'group', keys: Object.keys(answer.groupState ?? {}) },
      { label: 'general', keys: Object.keys(answer.generalState ?? {}) },
    ].filter((layer) => layer.keys.length > 0);
  });
  /** The inherited tiers the server could not read, or null: a layer that is missing is not an empty one. */
  protected readonly unreadTiers = computed(() => (this.isChat() && this.answer()?.unreadableTiers?.join(', ')) || null);
  protected readonly groupsApplying = computed(() => {
    const tier = this.isChat() ? this.answer()?.groupTier : null;
    return tier?.status === 'ambiguous' ? tier.candidates.length : 0;
  });

  protected type(text: string): void {
    // Until the first change, the text is the server's as it stands now.
    if (this.draft.value() === this.serverText()) this.shown = this.state();
    this.draft.set(text);
    try {
      JSON.parse(text);
      this.jsonError.set(null);
    } catch (error) {
      this.jsonError.set(getErrorMessage(error, 'Invalid JSON'));
    }
  }

  protected cancel(): void {
    this.draft.reset();
    this.jsonError.set(null);
    this.editing.set(false);
  }

  protected async save(): Promise<void> {
    if (this.untouched()) {
      this.toasts.error('Mend the unreadable state before saving it');
      return;
    }
    const edited: unknown = JSON.parse(this.draft.value());
    if (typeof edited !== 'object' || edited === null || Array.isArray(edited)) {
      this.toasts.error('State must be a JSON object');
      return;
    }
    if (!this.draft.dirty()) this.shown = this.state();
    const mended = this.unreadable() !== null;

    this.saving.set(true);
    try {
      let state = edited as State;
      if (!mended) {
        const now = await apiFetch<StateResponse>(this.tier().getUrl);
        if (now.unreadable && !this.isChat()) {
          // Broken by hand since it was opened: shown as it stands, and not written over.
          await this.query.refetch();
          this.toasts.error('Mend the unreadable state before saving it');
          return;
        }
        state = applyStateEdit((this.isChat() ? now.chatState : now.state) ?? EMPTY, this.shown, state);
      }
      await this.write('PUT', state);
      this.toasts.success('State saved');
    } catch (error) {
      this.toasts.error(apiErrorMessage(error, 'Failed to save state'));
    } finally {
      this.saving.set(false);
    }
  }

  protected async reset(): Promise<void> {
    const confirmed = await this.dialogs.confirm({
      body: 'Sweep this state clean? Every key in it goes back to nothing, and it cannot be undone.',
      confirmLabel: 'Reset state',
      tone: 'danger',
    });
    if (!confirmed) return;
    this.resetting.set(true);
    try {
      await this.write('DELETE');
      this.toasts.success('State reset');
    } catch (error) {
      this.toasts.error(apiErrorMessage(error, 'Failed to reset state'));
    } finally {
      this.resetting.set(false);
    }
  }

  /** Writes the tier, and shows it as the server then has it. */
  private async write(method: 'PUT' | 'DELETE', state?: State): Promise<void> {
    const { setUrl, resetUrl } = this.tier();
    await apiFetch(method === 'PUT' ? setUrl : resetUrl, {
      method,
      ...(state && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ state }) }),
    });
    const read = await this.query.refetch();
    // Written, and not to be read back: what is on screen would be what stood before.
    if (read.isError) this.closed.emit();
    else this.cancel();
  }
}
