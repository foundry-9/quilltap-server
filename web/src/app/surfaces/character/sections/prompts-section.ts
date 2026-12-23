import { ChangeDetectionStrategy, Component, inject } from '@angular/core';

import { ScenariosCard } from '../cards/scenarios-card';
import { CharacterPageContext } from '../page-context';
import { SystemPromptsEditor } from '../prompts/system-prompts-editor';
import { SubpromptsSection } from '../subprompts/subprompts-section';

/**
 * Prompts, *What are they told, and what stage are they on?*: the named
 * system prompts, the subprompts and the scenarios. The port of
 * `PromptsSection` (`app/aurora/[id]/sections/PromptsSection.tsx`).
 */
@Component({
  selector: 'qt-character-prompts-section',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ScenariosCard, SubpromptsSection, SystemPromptsEditor],
  host: { class: 'block space-y-6' },
  template: `
    <div id="system-prompts" class="qt-card scroll-mt-48">
      <qt-system-prompts-editor [characterId]="page.characterId()" [characterName]="page.name()" (updated)="page.reload()" />
    </div>
    <div id="subprompts" class="qt-card scroll-mt-48">
      <qt-subprompts-section [characterId]="page.characterId()" [characterName]="page.name()" />
    </div>
    <qt-character-scenarios-card />
  `,
})
export class PromptsSection {
  protected readonly page = inject(CharacterPageContext);
}
