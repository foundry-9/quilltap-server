import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';

import { applyCharacterFieldUpdates } from '@/lib/ui/character/apply-field-updates';
import {
  applyTemplateTransform,
  collectTemplateFields,
  countTemplateLiterals,
  countTemplateReplacements,
  replaceTemplateWithName,
  replaceWithTemplate,
} from '@/lib/ui/character/template-fields';

import { Icon } from '../../../ui/icon';
import { ToastService } from '../../../ui/toast.service';
import { CharacterPageContext } from '../page-context';
import { ReverseUserDialog } from '../reverse-user-dialog';

const TOOL_CLASS =
  'flex items-center gap-1.5 rounded-lg border px-3 py-1.5 qt-label qt-shadow-sm transition disabled:cursor-not-allowed disabled:opacity-50';

/**
 * The Dossier's template toolbar: a name to `{{char}}` or `{{user}}` and back,
 * each with its count. They rewrite every field that may hold a token (the
 * prose, every scenario and system prompt, the physical description), so they
 * live beside the fields they rewrite. The port of `TemplateTools`
 * (`app/aurora/[id]/cards/TemplateTools.tsx`).
 *
 * Pending drafts are sent first, so the change runs over what is on screen;
 * the page is read again afterwards.
 */
@Component({
  selector: 'qt-template-tools',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, ReverseUserDialog],
  host: { class: 'block' },
  template: `
    <div class="flex flex-wrap items-center gap-2" role="toolbar" aria-label="Template tools">
      <span class="qt-text-small qt-text-secondary mr-1">Template tools:</span>
      @if (nothingToDo()) {
        <span class="qt-text-small qt-text-secondary">nothing to swap — no names or <code>{{ charToken }}</code> / <code>{{ userToken }}</code> tokens in the prose.</span>
      }
      @if (counts().charCount; as count) {
        <button
          type="button"
          [class]="charClass"
          [disabled]="disabled()"
          [title]="titles().nameToChar"
          (click)="nameToChar()"
        >
          <qt-icon name="refresh" class="w-4 h-4" />
          <span class="hidden sm:inline">{{ page.name() }}</span> → <code class="rounded qt-bg-primary/20 px-1 text-xs">{{ charToken }}</code>
          <span class="text-xs">({{ count }})</span>
        </button>
      }
      @if (page.defaultPartnerName(); as partner) {
        @if (counts().userCount; as count) {
          <button
            type="button"
            [class]="userClass"
            [disabled]="disabled()"
            [title]="titles().partnerToUser"
            (click)="partnerToUser(partner)"
          >
            <qt-icon name="refresh" class="w-4 h-4" />
            <span class="hidden sm:inline">{{ partner }}</span> → <code class="rounded qt-bg-success/20 px-1 text-xs">{{ userToken }}</code>
            <span class="text-xs">({{ count }})</span>
          </button>
        }
      }
      @if (literals().charCount; as count) {
        <button
          type="button"
          [class]="charClass"
          [disabled]="disabled()"
          [title]="titles().charToName"
          (click)="charToName()"
        >
          <qt-icon name="refresh" class="w-4 h-4" />
          <code class="rounded qt-bg-primary/20 px-1 text-xs">{{ charToken }}</code> → <span class="hidden sm:inline">{{ page.name() }}</span>
          <span class="text-xs">({{ count }})</span>
        </button>
      }
      @if (partners().length > 0) {
        @if (literals().userCount; as count) {
          <button
            type="button"
            [class]="userClass"
            [disabled]="disabled()"
            [title]="titles().userToName"
            (click)="choosingName.set(true)"
          >
            <qt-icon name="refresh" class="w-4 h-4" />
            <code class="rounded qt-bg-success/20 px-1 text-xs">{{ userToken }}</code> → <span class="hidden sm:inline">name…</span>
            <span class="text-xs">({{ count }})</span>
          </button>
        }
      }
      @if (choosingName()) {
        <qt-reverse-user-dialog [characters]="partners()" (closed)="choosingName.set(false)" (confirmed)="userToName($event)" />
      }
    </div>
  `,
})
export class TemplateTools {
  protected readonly page = inject(CharacterPageContext);
  private readonly toasts = inject(ToastService);

  protected readonly charToken = '{{char}}';
  protected readonly userToken = '{{user}}';
  protected readonly charClass = `${TOOL_CLASS} qt-border-primary/40 qt-bg-primary/10 qt-text hover:qt-bg-primary/15`;
  protected readonly userClass = `${TOOL_CLASS} qt-border-success/40 qt-bg-success/10 qt-text hover:qt-bg-success/20`;

  private readonly busy = signal(false);
  protected readonly choosingName = signal(false);
  protected readonly disabled = computed(() => this.page.readOnly() || this.busy());

  private readonly fields = computed(() => collectTemplateFields(this.page.character()));
  protected readonly counts = computed(() =>
    countTemplateReplacements(
      Object.fromEntries(this.fields().map(({ key, value }) => [key, value])),
      this.page.name(),
      this.page.defaultPartnerName(),
    ),
  );
  protected readonly literals = computed(() => countTemplateLiterals(this.fields().map(({ value }) => value)));
  protected readonly titles = computed(() => ({
    nameToChar: `Replace ${this.counts().charCount} occurrences of "${this.page.name()}" with {{char}}`,
    partnerToUser: `Replace ${this.counts().userCount} occurrences of "${this.page.defaultPartnerName()}" with {{user}}`,
    charToName: `Replace ${this.literals().charCount} occurrences of {{char}} with "${this.page.name()}"`,
    userToName: `Replace ${this.literals().userCount} occurrences of {{user}} with the name of a character you play`,
  }));
  /** The other characters the operator plays, whose names may take `{{user}}`'s place. */
  protected readonly partners = computed(() =>
    this.page.userControlledCharacters().filter((one) => one.id !== this.page.characterId()),
  );
  protected readonly nothingToDo = computed(
    () =>
      this.counts().charCount === 0 &&
      !(this.page.defaultPartnerName() && this.counts().userCount > 0) &&
      this.literals().charCount === 0 &&
      !(this.literals().userCount > 0 && this.partners().length > 0),
  );

  protected nameToChar(): void {
    const name = this.page.name();
    void this.rewrite((text) => replaceWithTemplate(text, name, this.charToken), 'Replaced the character name with {{char}}');
  }

  protected partnerToUser(partner: string): void {
    void this.rewrite((text) => replaceWithTemplate(text, partner, this.userToken), 'Replaced the partner name with {{user}}');
  }

  protected charToName(): void {
    const name = this.page.name();
    void this.rewrite((text) => replaceTemplateWithName(text, 'char', name), `Restored {{char}} to ${name}`);
  }

  protected userToName(name: string): void {
    this.choosingName.set(false);
    void this.rewrite((text) => replaceTemplateWithName(text, 'user', name), `Restored {{user}} to ${name}`);
  }

  private async rewrite(transform: (text: string) => string, done: string): Promise<void> {
    this.busy.set(true);
    try {
      await this.page.autosave.flush();
      const { mainUpdates, changedSystemPrompts, changedScenarios } = applyTemplateTransform(this.page.latest(), transform);
      if (Object.keys(mainUpdates).length === 0 && changedSystemPrompts.length === 0 && changedScenarios.length === 0) {
        this.toasts.success('No replacements needed');
        return;
      }
      const result = await this.page.autosave.run(
        () =>
          applyCharacterFieldUpdates(this.page.characterId(), {
            mainUpdates,
            promptUpdates: changedSystemPrompts,
            scenarioUpdates: changedScenarios,
          }),
        'The replacement could not be saved.',
      );
      await this.page.reload();
      if (result && result.errors.length > 0) this.toasts.error(result.errors.join(' '));
      else if (result) this.toasts.success(done);
    } finally {
      this.busy.set(false);
    }
  }
}
