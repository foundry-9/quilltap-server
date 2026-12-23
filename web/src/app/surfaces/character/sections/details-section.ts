import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';

import { resolveCharacterKind, type CharacterKind } from '@/lib/characters/kind';
import type { DossierField, Pronouns } from '@/lib/ui/character/prose-fields';

import { TagEditor } from '../../aurora/tags/tag-editor';
import { CharacterKindPicker } from '../../character-new/kind-picker';
import { TemplateTools } from '../cards/template-tools';
import { MetadataCard } from '../cards/metadata-card';
import { VaultCard } from '../cards/vault-card';
import { markdownBinding, textBinding, valueBinding, type MarkdownFieldBinding, type ValueBinding } from '../field-bindings';
import { CharacterDossierFields } from '../fields/character-dossier-fields';
import { CharacterFactsFields } from '../fields/character-facts-fields';
import { CharacterPageContext } from '../page-context';
import { ProgressionsSection } from '../progressions/progressions-section';
import { SECTION_CARD } from '../section-card';

/**
 * Details, *Who are they?*: the facts, the Dossier with the template tools,
 * the progressions, the vault and the metadata fact sheet. The port of
 * `DetailsSection` (`app/aurora/[id]/sections/DetailsSection.tsx`).
 */
@Component({
  selector: 'qt-character-details-section',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CharacterDossierFields, CharacterFactsFields, CharacterKindPicker, MetadataCard, ProgressionsSection, SECTION_CARD, TagEditor, TemplateTools, VaultCard],
  host: { class: 'block space-y-6' },
  template: `
    <qt-section-card title="Facts" anchor="facts" description="The particulars: what they are called, by whom, and since when.">
      <qt-character-facts-fields [name]="name" [title]="title" [aliases]="aliases" [pronouns]="pronouns" [birthday]="birthday" [disabled]="page.readOnly()">
        <qt-character-kind-picker [kind]="kind()" [disabled]="page.readOnly()" (changed)="saveKind($event)" />
        <qt-tag-editor entityType="character" [entityId]="page.characterId()" />
      </qt-character-facts-fields>
    </qt-section-card>

    <qt-section-card
      title="Dossier"
      anchor="dossier"
      description="Who they are from every side: what the world knows, what others see, what holds them together, what they know of themselves — and how they open a conversation."
    >
      <qt-character-dossier-fields [bindings]="dossier" [disabled]="page.readOnly()" [templateHighlight]="templateNames()">
        <qt-template-tools />
      </qt-character-dossier-fields>
    </qt-section-card>

    <!-- It has a heading of its own. A progression is a time-reckoned fact about
         the character, the genus of a birthday. -->
    <div id="progressions" class="qt-card scroll-mt-48">
      <qt-progressions-section [characterId]="page.characterId()" [characterName]="page.name()" />
    </div>

    <qt-character-vault-card />
    <qt-character-metadata-card />
  `,
})
export class DetailsSection {
  protected readonly page = inject(CharacterPageContext);
  private readonly autosave = this.page.autosave;

  protected readonly name = textBinding(this.autosave, 'name', () => this.page.character().name);
  protected readonly title = textBinding(this.autosave, 'title', () => this.page.character().title);
  protected readonly pronouns = valueBinding<Pronouns | null>(this.autosave, 'pronouns', () => this.page.character().pronouns ?? null);
  protected readonly birthday = valueBinding<string | null>(this.autosave, 'birthday', () => this.page.character().birthday ?? null);
  protected readonly aliases: ValueBinding<string[]> = {
    value: computed(() => this.page.character().aliases ?? []),
    change: (aliases) => void this.autosave.saveNow({ aliases }, 'The aliases could not be saved.'),
  };
  protected readonly templateNames = computed(() => ({ characterName: this.page.name(), userName: this.page.defaultPartnerName() }));
  protected readonly kind = computed(() => resolveCharacterKind(this.page.character()));
  protected readonly dossier: Record<DossierField, MarkdownFieldBinding> = {
    identity: this.prose('identity'),
    description: this.prose('description'),
    manifesto: this.prose('manifesto'),
    personality: this.prose('personality'),
    firstMessage: this.prose('firstMessage'),
    exampleDialogues: this.prose('exampleDialogues'),
  };

  protected saveKind(kind: CharacterKind): void {
    void this.autosave.saveNow({ kind }, 'The kind of character could not be saved.');
  }

  private prose(field: DossierField): MarkdownFieldBinding {
    return markdownBinding(this.autosave, field, () => this.page.character()[field], this.page.externalToken);
  }
}
