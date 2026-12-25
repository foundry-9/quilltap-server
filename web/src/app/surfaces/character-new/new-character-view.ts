import { ChangeDetectionStrategy, Component, computed, inject, signal, viewChild } from '@angular/core';

import type { CharacterCreatedResponse } from '@/lib/api/contract/responses/characters';
import { DEFAULT_CHARACTER_KIND, type CharacterKind } from '@/lib/characters/kind';
import { getErrorMessage } from '@/lib/error-utils';
import { orderProfilesByChatUse } from '@/lib/llm/profile-usage';
import {
  normalizeGeneratedScenarios,
  type GeneratedCharacterData,
  type GeneratedPhysicalDescription,
  type GeneratedWardrobeItem,
} from '@/lib/ui/character/ai-wizard';
import {
  buildWizardCurrentData,
  generatedSystemPrompt,
  getGeneratedCharacterTextEntries,
  systemPromptsForCreate,
} from '@/lib/ui/character/generated-fields';
import type { DossierField, Pronouns } from '@/lib/ui/character/prose-fields';
import { saveGeneratedScenarios, scenarioFailureMessage } from '@/lib/ui/character/save-generated';
import type { PromptTemplate } from '@/lib/ui/character/system-prompts';
import { PROMPT_FIELD_HINTS } from '@/lib/ui/prompt-fields/field-hints';

import { injectConnectionProfiles, injectPromptTemplates } from '../../data/profiles';
import { DialogService } from '../../ui/dialog.service';
import { Icon } from '../../ui/icon';
import { ToastService } from '../../ui/toast.service';
import { injectWorkspaceNavigate } from '../../workspace/workspace-navigate';
import { injectCloseSelfTab, tabCloseGuard } from '../../workspace/workspace-tab';
import { characterRequest } from '../character/character-request';
import type { MarkdownFieldBinding, TextFieldBinding, ValueBinding } from '../character/field-bindings';
import { CharacterDossierFields } from '../character/fields/character-dossier-fields';
import { CharacterFactsFields } from '../character/fields/character-facts-fields';
import { CharacterMarkdownField } from '../character/fields/markdown-field';
import { ImportModal } from '../character/prompts/import-modal';
import { injectGeneratedWrites } from './generated-writes';
import { CharacterKindPicker } from './kind-picker';
import { AiWizardModal } from './wizard/ai-wizard-modal';

type ProseField = DossierField | 'systemPrompt' | 'scenario';

const EMPTY_PROSE: Record<ProseField, string> = {
  identity: '',
  description: '',
  manifesto: '',
  personality: '',
  firstMessage: '',
  exampleDialogues: '',
  systemPrompt: '',
  scenario: '',
};

const NO_TEMPLATES: PromptTemplate[] = [];

/** The name the form's opening scenario is saved under. */
const FIRST_SCENARIO_TITLE = 'Opening scene';

/** What the wizard wrote that is saved once the character exists. */
interface Extras {
  physicalDescription: GeneratedPhysicalDescription | null;
  scenarios: Array<{ title: string; content: string }>;
  wardrobe: GeneratedWardrobeItem[];
}

const NO_EXTRAS: Extras = { physicalDescription: null, scenarios: [], wardrobe: [] };

let nextViewId = 0;

/**
 * Create a character: the `character-new` workspace tab, and the one form in
 * Aurora with a Create button, because there is no row to autosave against
 * until there is one. Its field blocks are the character page's own, bound to
 * signals here.
 *
 * What the POST takes goes in its body, the System Prompt and the opening
 * Scenario as a named prompt and a named scenario (#146). What the AI Wizard
 * wrote beyond the form follows in writes against the new id; then the new
 * character's page opens and this tab closes.
 *
 * A template asks before it takes the place of a system prompt already written,
 * and a second run of the wizard adds its scenarios and wardrobe to the first's
 * instead of dropping those (`v5-0-cutover.md` §9, L12). Closing the tab on a
 * form with anything in it asks first (#811).
 */
@Component({
  selector: 'qt-new-character-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AiWizardModal, CharacterDossierFields, CharacterFactsFields, CharacterKindPicker, CharacterMarkdownField, Icon, ImportModal],
  host: { class: 'contents' },
  template: `
    <div class="qt-page-container">
      <div class="mb-8">
        <a href="/aurora" class="qt-link mb-4 inline-block">← Back to Characters</a>
        <div class="flex items-center justify-between">
          <h1 class="qt-heading-1">Create Character</h1>
          <button
            type="button"
            class="qt-button-secondary flex items-center gap-2"
            title="Use AI to generate character details"
            (click)="wizardOpen.set(true)"
          >
            <qt-icon name="wand" class="w-4 h-4" />
            AI Wizard
          </button>
        </div>
      </div>

      @if (error(); as message) {
        <div class="qt-alert-error mb-4">{{ message }}</div>
      }

      <form class="space-y-8" (submit)="submit($event)">
        <section class="qt-card space-y-4" [attr.aria-labelledby]="id + '-facts'">
          <h2 [id]="id + '-facts'" class="qt-heading-4">Facts</h2>
          <qt-character-facts-fields [name]="nameBinding" [title]="titleBinding" [aliases]="aliasesBinding" [pronouns]="pronounsBinding" [birthday]="birthdayBinding">
            <qt-character-kind-picker [kind]="kind()" (changed)="kind.set($event)" />
          </qt-character-facts-fields>
        </section>

        <section class="qt-card space-y-4" [attr.aria-labelledby]="id + '-dossier'">
          <h2 [id]="id + '-dossier'" class="qt-heading-4">Dossier</h2>
          <qt-character-dossier-fields [bindings]="dossier" [templateHighlight]="templateNames()" />
        </section>

        <section class="qt-card space-y-4" [attr.aria-labelledby]="id + '-start'">
          <h2 [id]="id + '-start'" class="qt-heading-4">How a chat begins</h2>
          <div class="space-y-1">
            <div class="flex justify-end">
              <button type="button" class="qt-button-secondary text-xs px-2 py-1" (click)="openTemplates()">Import Template</button>
            </div>
            <qt-character-markdown-field [binding]="systemPrompt" [hint]="hints.systemPrompt" minHeight="8rem" />
            <p class="qt-text-xs">Saved as their first named system prompt, &ldquo;Default&rdquo;. More can be added on their page.</p>
          </div>
          <div class="space-y-1">
            <qt-character-markdown-field [binding]="scenario" [hint]="hints.scenario" minHeight="6rem" />
            <p class="qt-text-xs">Saved as their first scenario, &ldquo;{{ scenarioTitle }}&rdquo;. Rename it, or add others, on their page.</p>
          </div>
          <div>
            <label [attr.for]="id + '-profile'" class="block qt-label mb-2 qt-text">Default connection profile</label>
            <select #profileChoice [id]="id + '-profile'" class="qt-select" (change)="defaultProfileId.set(profileChoice.value)">
              <option value="" [selected]="!defaultProfileId()">No default profile</option>
              @for (profile of profiles.data(); track profile.id) {
                <option [value]="profile.id" [selected]="profile.id === defaultProfileId()">{{ profile.name }}</option>
              }
            </select>
            <p class="mt-1 qt-text-xs">Can be overridden for individual chats.</p>
          </div>
        </section>

        <div class="flex gap-4">
          <button type="submit" class="qt-button flex-1 qt-button-primary" [disabled]="creating()">
            {{ creating() ? 'Creating...' : 'Create Character' }}
          </button>
          <a href="/aurora" class="qt-button px-6 py-3 qt-button-secondary text-center">Cancel</a>
        </div>
      </form>

      @if (choosingTemplate()) {
        <qt-prompt-import-modal
          [loading]="templates.isLoading()"
          [templates]="templates.data() ?? noTemplates"
          (picked)="importTemplate($event)"
          (closed)="choosingTemplate.set(false)"
        />
      }
      @if (wizardOpen()) {
        <qt-ai-wizard-modal
          [characterName]="name()"
          [currentData]="wizardData()"
          [(profileId)]="wizardProfileId"
          (applied)="applyWizard($event)"
          (closed)="wizardOpen.set(false)"
        />
      }
    </div>
  `,
})
export class NewCharacterView {
  private readonly toasts = inject(ToastService);
  private readonly dialogs = inject(DialogService);
  private readonly navigate = injectWorkspaceNavigate();
  private readonly closeSelf = injectCloseSelfTab();
  private readonly writes = injectGeneratedWrites();

  protected readonly id = `qt-new-character-${++nextViewId}`;
  protected readonly hints = PROMPT_FIELD_HINTS;
  protected readonly scenarioTitle = FIRST_SCENARIO_TITLE;
  protected readonly noTemplates = NO_TEMPLATES;

  protected readonly profiles = injectConnectionProfiles<{ id: string; name: string }>({
    select: orderProfilesByChatUse,
    staleTime: Infinity,
  });
  /** Read once the template picker is first opened, then kept. */
  private readonly templatesWanted = signal(false);
  protected readonly templates = injectPromptTemplates<PromptTemplate>(() => ({ enabled: this.templatesWanted() }));

  protected readonly creating = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly choosingTemplate = signal(false);
  protected readonly wizardOpen = signal(false);
  protected readonly wizardProfileId = signal('');

  protected readonly name = signal('');
  protected readonly templateNames = computed(() => ({ characterName: this.name() || null }));
  private readonly nameError = signal<string | null>(null);
  private readonly title = signal('');
  private readonly aliases = signal<string[]>([]);
  private readonly pronouns = signal<Pronouns | null>(null);
  private readonly birthday = signal<string | null>(null);
  protected readonly kind = signal<CharacterKind>(DEFAULT_CHARACTER_KIND);
  protected readonly defaultProfileId = signal('');
  private readonly prose = signal(EMPTY_PROSE);
  /** Goes up when the wizard or a template replaced the prose: the editors take it afresh. */
  private readonly epoch = signal(0);
  private extras: Extras = NO_EXTRAS;
  private readonly wizard = viewChild(AiWizardModal);

  protected readonly nameBinding: TextFieldBinding = {
    value: this.name,
    change: (value) => {
      this.name.set(value);
      if (value.trim()) this.nameError.set(null);
    },
    error: this.nameError,
  };
  protected readonly titleBinding: TextFieldBinding = { value: this.title, change: (value) => this.title.set(value) };
  protected readonly aliasesBinding: ValueBinding<string[]> = { value: this.aliases, change: (value) => this.aliases.set(value) };
  protected readonly pronounsBinding: ValueBinding<Pronouns | null> = { value: this.pronouns, change: (value) => this.pronouns.set(value) };
  protected readonly birthdayBinding: ValueBinding<string | null> = { value: this.birthday, change: (value) => this.birthday.set(value) };
  protected readonly dossier: Record<DossierField, MarkdownFieldBinding> = {
    identity: this.proseBinding('identity'),
    description: this.proseBinding('description'),
    manifesto: this.proseBinding('manifesto'),
    personality: this.proseBinding('personality'),
    firstMessage: this.proseBinding('firstMessage'),
    exampleDialogues: this.proseBinding('exampleDialogues'),
  };
  protected readonly systemPrompt = this.proseBinding('systemPrompt');
  protected readonly scenario = this.proseBinding('scenario');

  protected readonly wizardData = computed(() =>
    buildWizardCurrentData({ ...this.prose(), title: this.title(), pronouns: this.pronouns(), aliases: this.aliases() }),
  );

  constructor() {
    tabCloseGuard(() => this.mayClose());
  }

  /** Something was typed, chosen or written, here or in the wizard, that closing would lose. */
  private dirty(): boolean {
    return (
      [this.name(), this.title(), ...Object.values(this.prose())].some((text) => text.trim() !== '') ||
      this.aliases().length > 0 ||
      !!(this.pronouns() || this.birthday() || this.defaultProfileId()) ||
      this.kind() !== DEFAULT_CHARACTER_KIND ||
      this.extras !== NO_EXTRAS ||
      !!this.wizard()?.dirty()
    );
  }

  private async mayClose(): Promise<boolean> {
    // The character is on the way to the server: the tab closes itself once they arrive.
    if (this.creating()) return false;
    if (!this.dirty()) return true;
    return this.dialogs.confirm({
      body: 'This character exists only on this page as yet. Close it now, and they vanish before making their entrance.',
      confirmLabel: 'Discard the character',
      cancelLabel: 'Keep writing',
      tone: 'danger',
    });
  }

  private proseBinding(field: ProseField): MarkdownFieldBinding {
    return {
      value: computed(() => this.prose()[field]),
      change: (value) => this.prose.update((prose) => ({ ...prose, [field]: value })),
      epoch: this.epoch,
    };
  }

  private rewriteProse(change: Partial<Record<ProseField, string>>): void {
    this.prose.update((prose) => ({ ...prose, ...change }));
    this.epoch.update((n) => n + 1);
  }

  protected applyWizard(data: GeneratedCharacterData): void {
    const prose: Partial<Record<ProseField, string>> = {};
    for (const { field, value } of getGeneratedCharacterTextEntries(data)) {
      if (field === 'name') this.nameBinding.change(value);
      else if (field === 'title') this.title.set(value);
      else prose[field] = value;
    }
    const systemPrompt = generatedSystemPrompt(data);
    if (systemPrompt) prose.systemPrompt = systemPrompt;
    this.rewriteProse(prose);

    const { pronouns, aliases = [] } = data.properties ?? {};
    if (pronouns && !this.pronouns()) this.pronouns.set(pronouns);
    const known = new Set(this.aliases().map((alias) => alias.toLowerCase()));
    this.aliases.update((mine) => mine.concat(aliases.filter((alias) => !known.has(alias.toLowerCase()))));

    this.extras = {
      physicalDescription: data.physicalDescription ?? this.extras.physicalDescription,
      scenarios: this.extras.scenarios.concat(normalizeGeneratedScenarios(data.scenarios)),
      wardrobe: this.extras.wardrobe.concat(data.wardrobeItems ?? []),
    };
  }

  protected openTemplates(): void {
    this.choosingTemplate.set(true);
    // A later opening reads again, so a first read that failed or came back
    // empty is retried.
    if (this.templatesWanted()) void this.templates.refetch();
    else this.templatesWanted.set(true);
  }

  protected async importTemplate(template: PromptTemplate): Promise<void> {
    const written = this.prose().systemPrompt.trim();
    if (written && written !== template.content.trim()) {
      const replace = await this.dialogs.confirm({
        body: 'There is a system prompt written here already. Import this template and it takes the place of every word of it.',
        confirmLabel: 'Replace the prompt',
        cancelLabel: 'Keep what is written',
        tone: 'danger',
      });
      if (!replace) return;
    }
    this.rewriteProse({ systemPrompt: template.content });
    this.choosingTemplate.set(false);
  }

  /** The POST's body: the vault-kept facts go with it, so one request makes the whole character. */
  private body(): Record<string, unknown> {
    const { systemPrompt, scenario, ...dossier } = this.prose();
    const opening = scenario.trim();
    return {
      ...dossier,
      name: this.name().trim(),
      title: this.title().trim() || undefined,
      defaultConnectionProfileId: this.defaultProfileId() || undefined,
      systemPrompts: systemPromptsForCreate(systemPrompt),
      scenarios: opening ? [{ title: FIRST_SCENARIO_TITLE, content: opening }] : undefined,
      ...(this.aliases().length > 0 && { aliases: this.aliases() }),
      ...(this.pronouns() && { pronouns: this.pronouns() }),
      ...(this.birthday() && { birthday: this.birthday() }),
      ...(this.kind() !== DEFAULT_CHARACTER_KIND && { kind: this.kind() }),
    };
  }

  protected async submit(event: Event): Promise<void> {
    event.preventDefault();
    if (this.creating()) return;
    if (!this.name().trim()) {
      this.nameError.set('A character must have a name.');
      return;
    }
    this.creating.set(true);
    this.error.set(null);
    try {
      const { character } = await characterRequest<CharacterCreatedResponse>(
        '/api/v1/characters',
        { method: 'POST', body: this.body() },
        'Failed to create character',
      );
      await this.saveExtras(character.id);
      this.closeSelf();
      this.navigate(`/aurora/${character.id}`);
    } catch (error) {
      this.error.set(getErrorMessage(error, 'An error occurred'));
    } finally {
      this.creating.set(false);
    }
  }

  private async saveExtras(characterId: string): Promise<void> {
    const { physicalDescription, scenarios, wardrobe } = this.extras;
    this.extras = NO_EXTRAS;
    if (scenarios.length > 0) {
      const { failed } = await saveGeneratedScenarios(characterId, scenarios);
      if (failed > 0) this.toasts.error(`Character created, but ${scenarioFailureMessage(failed)}`);
    }
    if (physicalDescription) {
      await this.writes.physicalDescription(characterId, physicalDescription, 'Character created, but physical description failed to save');
    }
    if (wardrobe.length > 0) await this.writes.wardrobe(characterId, wardrobe, 'Character created, but ');
  }
}
