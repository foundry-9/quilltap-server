import { ChangeDetectionStrategy, Component, input } from '@angular/core';

import { DOSSIER_FIELDS, DOSSIER_MIN_HEIGHTS, type DossierField } from '@/lib/ui/character/prose-fields';
import { PROMPT_FIELD_HINTS } from '@/lib/ui/prompt-fields/field-hints';

import type { TemplateTokenNames } from '../../../editor/plugin-sets';
import type { MarkdownFieldBinding } from '../field-bindings';
import { CharacterMarkdownField } from './markdown-field';

/**
 * The Dossier's six prose fields in the glossary's vantage-point order, each
 * with its hint and its example as the empty editor's placeholder, so a blank
 * character shows its whole shape. The content (the template tools) goes above
 * them. The port of `CharacterDossierFields`
 * (`components/characters/fields/CharacterDossierFields.tsx`).
 */
@Component({
  selector: 'qt-character-dossier-fields',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CharacterMarkdownField],
  host: { class: 'block space-y-6' },
  template: `
    <ng-content />
    @for (field of fields; track field) {
      <qt-character-markdown-field [binding]="bindings()[field]" [hint]="hints[field]" [minHeight]="heights[field]" [disabled]="disabled()" [templateHighlight]="templateHighlight()" />
    }
  `,
})
export class CharacterDossierFields {
  readonly bindings = input.required<Record<DossierField, MarkdownFieldBinding>>();
  readonly disabled = input(false);
  /** Tint `{{char}}` and `{{user}}`, and these names, which could become them. */
  readonly templateHighlight = input<TemplateTokenNames | null>(null);
  protected readonly fields = DOSSIER_FIELDS;
  protected readonly hints = PROMPT_FIELD_HINTS;
  protected readonly heights = DOSSIER_MIN_HEIGHTS;
}
