import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';

import { CharacterPageContext } from '../page-context';
import { SECTION_CARD } from '../section-card';

/**
 * The Vault card: names the character's document store (a link into the
 * Scriptorium), counts its folders and says which managed files are missing.
 * It writes nothing. The port of `VaultCard`
 * (`app/aurora/[id]/cards/VaultCard.tsx`).
 */
@Component({
  selector: 'qt-character-vault-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SECTION_CARD],
  host: { class: 'block' },
  template: `
    @if (page.vault(); as vault) {
      <qt-section-card title="Vault" anchor="vault">
        <ng-template qtCardDescription>
          Everything above is kept, file by file, in <a [href]="'/scriptorium/' + vault.mountPointId" class="qt-link font-medium">{{ vault.name }}</a> in the Scriptorium.
        </ng-template>
        <dl class="grid grid-cols-2 gap-3 sm:grid-cols-5">
          @for (folder of folders(); track folder.label) {
            <div class="rounded-lg border qt-border-default p-3" [title]="folder.hint">
              <dt class="qt-text-xs">{{ folder.label }}/</dt>
              <dd class="qt-heading-4 qt-text">{{ folder.count ?? '—' }}</dd>
            </div>
          }
        </dl>
        @if (page.stats(); as stats) {
          <p class="qt-text-small">
            <strong class="qt-text">{{ stats.characterFiles }}/{{ stats.characterFilesTotal }}</strong> managed character files present@if (missing().length > 0) {
              — missing: @for (path of missing(); track path; let first = $first) {{{ first ? '' : ', ' }}<code>{{ path }}</code>}. A missing file is written afresh the next time its field is saved.
            } @else {.}
            Reserved keys such as progressions live in <code>metadata.json</code>.
          </p>
        }
      </qt-section-card>
    } @else {
      <qt-section-card title="Vault" anchor="vault">
        <p class="qt-text-small">
          {{ page.readOnly()
            ? 'Packed away with the rest of their effects while they rest in the archive.'
            : 'This character has no document vault yet. One is provisioned the first time their particulars are saved.' }}
        </p>
      </qt-section-card>
    }
  `,
})
export class VaultCard {
  protected readonly page = inject(CharacterPageContext);
  protected readonly missing = computed(() => this.page.stats()?.missingCharacterFiles ?? []);
  protected readonly folders = computed(() => {
    const stats = this.page.stats();
    return [
      { label: 'Core', count: stats?.core, hint: 'the foundational packet Aurora re-offers them' },
      { label: 'Knowledge', count: stats?.knowledge, hint: 'reference material they can draw on' },
      { label: 'Scenarios', count: stats?.scenarioFiles ?? stats?.scenarios, hint: 'the stages a chat may open on' },
      { label: 'Subprompts', count: stats?.subprompts, hint: 'the smaller per-chat instructions' },
      { label: 'Mail', count: stats?.mail, hint: 'letters delivered by Suparṇā' },
    ];
  });
}
