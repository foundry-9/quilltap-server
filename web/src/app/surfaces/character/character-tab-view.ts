import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';

import { isCharacterPageSection, resolveCharacterPageAnchor } from '@/lib/characters/page-sections';
import type { CharacterTabPayload } from '@/lib/workspace/types';

import { WorkspaceTabRef, injectCloseSelfTab } from '../../workspace/workspace-tab';
import { CharacterPage } from './character-page';

/**
 * The `character` tab: the character page on its own, which is what an
 * address or a link to `/aurora/<id>` opens. The port of `CharacterTab`
 * (`app/workspace/views.tsx`). Its Back closes the tab, and focus returns to
 * the one it was opened from. The Characters tab draws the same page in place
 * of its shelf instead.
 */
@Component({
  selector: 'qt-character-tab-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CharacterPage],
  host: { class: 'contents' },
  template: `<qt-character-page [characterId]="payload().characterId" [initialSection]="section()" [initialAnchor]="anchor()" (back)="closeSelf()" />`,
})
export class CharacterTabView {
  private readonly tab = inject(WorkspaceTabRef);
  protected readonly closeSelf = injectCloseSelfTab();
  protected readonly payload = computed(() => this.tab.tab().payload as CharacterTabPayload);
  protected readonly section = computed(() => {
    const { section } = this.payload();
    return isCharacterPageSection(section) ? section : undefined;
  });
  protected readonly anchor = computed(() => resolveCharacterPageAnchor(this.payload().anchor));
}
