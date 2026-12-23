import { ChangeDetectionStrategy, Component, OnInit, computed, inject, input, output, signal, viewChild } from '@angular/core';

import { jsonEqual } from '@/lib/query/draft';
import { placeholderFromHint } from '@/lib/ui/character/prose-fields';
import type { CharacterScenario } from '@/lib/ui/character/types';
import { PROMPT_FIELD_HINTS } from '@/lib/ui/prompt-fields/field-hints';
import { truncateText } from '@/lib/utils/truncate-text';

import { DeleteConfirmPopover } from '../../../ui/delete-confirm-popover';
import { Icon } from '../../../ui/icon';
import { Modal, ModalFooter } from '../../../ui/modal';
import { ToastService } from '../../../ui/toast.service';
import { characterRequest, type JsonRequest } from '../character-request';
import { elementId } from '../element-id';
import { ProseEditor } from '../fields/prose-editor';
import { CharacterPageContext } from '../page-context';
import { SECTION_CARD } from '../section-card';

/** Saves a scenario's title and text; answers whether it landed. */
export type ScenarioSave = (title: string, content: string) => Promise<boolean>;

/** Adds a scenario, or edits one. Mounted while open. */
@Component({
  selector: 'qt-scenario-editor-modal',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Modal, ModalFooter, ProseEditor],
  host: { class: 'contents' },
  template: `
    <!-- A stray click must not throw away what was typed (#516). -->
    <qt-modal [title]="heading()" maxWidth="2xl" [dirty]="dirty()" (closed)="closed.emit()">
      <div class="space-y-4">
        <div>
          <label [attr.for]="titleId" class="block qt-text-label mb-2">Title</label>
          <input
            #titleField
            [id]="titleId"
            type="text"
            maxlength="200"
            class="qt-input"
            placeholder="e.g., The Midnight Train"
            [value]="title()"
            (input)="title.set(titleField.value)"
          />
        </div>
        <div>
          <span class="block qt-text-label mb-1">{{ hint.label }}</span>
          <p class="text-xs qt-text-secondary mb-2">{{ hint.helper }}</p>
          <qt-prose-editor
            ariaLabel="Scenario content"
            minHeight="10rem"
            [placeholder]="placeholder"
            [value]="content()"
            (changed)="content.set($event)"
          />
        </div>
      </div>

      <ng-container qtModalFooter>
        <button type="button" class="qt-button-secondary" (click)="closed.emit()">Cancel</button>
        <button type="button" class="qt-button-primary" [disabled]="!canSave()" (click)="submit()">{{ saving() ? 'Saving…' : 'Save' }}</button>
      </ng-container>
    </qt-modal>
  `,
})
export class ScenarioEditorModal implements OnInit {
  /** The scenario being edited, or null for a new one. */
  readonly editing = input.required<CharacterScenario | null>();
  readonly save = input.required<ScenarioSave>();
  readonly closed = output<void>();

  protected readonly hint = PROMPT_FIELD_HINTS.scenario;
  protected readonly placeholder = placeholderFromHint(PROMPT_FIELD_HINTS.scenario);
  protected readonly titleId = elementId('scenario-title');
  protected readonly heading = computed(() => {
    const editing = this.editing();
    return editing ? `Edit scenario: ${editing.title}` : 'Add scenario';
  });
  protected readonly title = signal('');
  protected readonly content = signal('');
  private readonly opening = signal({ title: '', content: '' });
  protected readonly saving = signal(false);
  protected readonly dirty = computed(() => !jsonEqual({ title: this.title(), content: this.content() }, this.opening()));
  protected readonly canSave = computed(() => !!this.title().trim() && !!this.content().trim() && !this.saving());
  private readonly editor = viewChild.required(ProseEditor);

  ngOnInit(): void {
    const { title, content } = this.editing() ?? { title: '', content: '' };
    this.opening.set({ title, content });
    this.title.set(title);
    this.content.set(content);
  }

  protected async submit(): Promise<void> {
    this.editor().flush();
    this.saving.set(true);
    const saved = await this.save()(this.title().trim(), this.content());
    this.saving.set(false);
    if (saved) this.closed.emit();
  }
}

/**
 * The Scenarios card: a row for each, with its archived badge, the star that
 * is the one control for the default, a pencil and a bin; *Add Scenario* and
 * the pencil open one editor. The port of `ScenariosCard`
 * (`app/aurora/[id]/cards/ScenariosCard.tsx`).
 *
 * Every row writes through its own route
 * (`/api/v1/characters/[id]/scenarios?scenarioId=`), never by sending the
 * whole list through the character's PUT.
 */
@Component({
  selector: 'qt-character-scenarios-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DeleteConfirmPopover, Icon, SECTION_CARD, ScenarioEditorModal],
  host: { class: 'block' },
  template: `
    <qt-section-card title="Scenarios" anchor="scenarios">
      <ng-template qtCardDescription>
        Named settings for a conversation — the stage, never the actor. One is chosen when a chat begins; the starred one is chosen for you. Archiving hides a scenario from the chat pickers without deleting it. Kept in the vault’s <code>Scenarios/</code> folder.
      </ng-template>
      <ng-template qtCardActions>
        <button type="button" class="qt-button-primary" [disabled]="page.readOnly()" (click)="editing.set('new')">+ Add Scenario</button>
      </ng-template>

      @if (scenarios().length === 0) {
        <p class="qt-text-small qt-text-secondary">No scenarios yet. Written as: <em>{{ example }}</em></p>
      } @else {
        <ul class="space-y-3">
          @for (scenario of scenarios(); track scenario.id) {
            @let isDefault = page.character().defaultScenarioId === scenario.id;
            <li class="rounded-lg border qt-border-default p-3">
              <div class="flex items-start justify-between gap-3">
                <div class="min-w-0 flex-1">
                  <div class="flex flex-wrap items-center gap-2 mb-1">
                    <h3 class="qt-text-primary truncate">{{ scenario.title }}</h3>
                    @if (isDefault) {
                      <span class="qt-badge-primary">Default</span>
                    }
                    @if (scenario.archived) {
                      <span class="qt-badge-secondary">Archived</span>
                    }
                  </div>
                  <p class="qt-text-small line-clamp-2">{{ excerpt(scenario) }}</p>
                </div>
                <div class="flex flex-shrink-0 items-center gap-1">
                  <button
                    type="button"
                    class="qt-button-icon qt-button-ghost"
                    [class]="isDefault ? 'qt-text-favorite' : 'hover:qt-text-brand'"
                    [disabled]="page.readOnly()"
                    [attr.aria-pressed]="isDefault"
                    [attr.aria-label]="isDefault ? 'Stop using ' + scenario.title + ' by default' : 'Use ' + scenario.title + ' by default'"
                    [title]="isDefault ? 'The default scenario — click to clear' : 'Set as the default scenario'"
                    (click)="setDefault(isDefault ? null : scenario.id)"
                  >
                    <qt-icon name="star" class="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    class="qt-button-ghost qt-button-sm"
                    [disabled]="page.readOnly()"
                    [title]="scenario.archived ? 'Restore to the chat pickers' : 'Hide from the chat pickers'"
                    (click)="toggleArchived(scenario)"
                  >{{ scenario.archived ? 'Restore' : 'Archive' }}</button>
                  <button
                    type="button"
                    class="qt-button-icon qt-button-ghost"
                    [disabled]="page.readOnly()"
                    [attr.aria-label]="'Edit scenario ' + scenario.title"
                    (click)="editing.set(scenario)"
                  >
                    <qt-icon name="pencil" class="w-4 h-4" />
                  </button>
                  <div class="relative">
                    <button
                      type="button"
                      class="qt-button-icon qt-button-ghost hover:qt-text-destructive"
                      [disabled]="page.readOnly()"
                      [attr.aria-label]="'Delete scenario ' + scenario.title"
                      [attr.aria-expanded]="deleting() === scenario.id"
                      [attr.aria-controls]="'delete-scenario-' + scenario.id"
                      (click)="deleting.set(deleting() === scenario.id ? null : scenario.id)"
                    >
                      <qt-icon name="trash" class="w-4 h-4" />
                    </button>
                    <qt-delete-confirm-popover
                      [popoverId]="'delete-scenario-' + scenario.id"
                      align="end"
                      [open]="deleting() === scenario.id"
                      message="Delete this scenario? Chats already begun keep their scene."
                      confirmLabel="Delete scenario"
                      (cancelled)="deleting.set(null)"
                      (confirmed)="remove(scenario)"
                    />
                  </div>
                </div>
              </div>
            </li>
          }
        </ul>
      }
    </qt-section-card>

    @if (editing(); as target) {
      <qt-scenario-editor-modal [editing]="target === 'new' ? null : target" [save]="save" (closed)="editing.set(null)" />
    }
  `,
})
export class ScenariosCard {
  protected readonly page = inject(CharacterPageContext);
  private readonly toasts = inject(ToastService);

  protected readonly example = PROMPT_FIELD_HINTS.scenario.example;
  protected readonly scenarios = computed(() => this.page.character().scenarios ?? []);
  protected readonly editing = signal<CharacterScenario | 'new' | null>(null);
  protected readonly deleting = signal<string | null>(null);

  protected excerpt(scenario: CharacterScenario): string {
    return truncateText(scenario.content, 160);
  }

  protected readonly save: ScenarioSave = (title, content) => {
    const target = this.editing();
    const request: JsonRequest = { method: target === 'new' ? 'POST' : 'PUT', body: { title, content } };
    return this.write(request, target === 'new' ? null : target, 'The scenario could not be saved.');
  };

  protected toggleArchived(scenario: CharacterScenario): void {
    void this.write({ method: 'PUT', body: { archived: !scenario.archived } }, scenario, 'The scenario could not be updated.');
  }

  protected async remove(scenario: CharacterScenario): Promise<void> {
    this.deleting.set(null);
    await this.write({ method: 'DELETE' }, scenario, 'The scenario could not be deleted.', () => this.toasts.success('Scenario deleted'));
  }

  protected setDefault(defaultScenarioId: string | null): void {
    void this.page.autosave.saveNow({ defaultScenarioId }, 'The default scenario could not be saved.');
  }

  /** One scenario's write under the page's status, then the row again. Answers whether it landed. */
  private async write(request: JsonRequest, scenario: CharacterScenario | null, failure: string, onDone?: () => void): Promise<boolean> {
    const query = scenario ? `?scenarioId=${encodeURIComponent(scenario.id)}` : '';
    const url = `/api/v1/characters/${this.page.characterId()}/scenarios${query}`;
    const written = await this.page.autosave.run(
      // A refusal with no words of its own is told in the same ones whatever was asked, as in React.
      () => characterRequest(url, request, 'The scenario could not be saved.').then(() => true),
      failure,
    );
    if (!written) return false;
    onDone?.();
    await this.page.reload();
    return true;
  }
}
