import { ChangeDetectionStrategy, Component, inject } from '@angular/core';

import { SummonStore } from './summon-store';

/** Step 2, the model and what else to make. The port of `ConfigurationStep` in `AIImportWizard.tsx`. */
@Component({
  selector: 'qt-summon-settings-step',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block space-y-6' },
  template: `
    <div>
      <h3 class="qt-heading-3 mb-2">Connection Profile</h3>
      <p class="qt-text-small qt-text-muted mb-3">Select the AI provider to use for character generation.</p>
      @if (summon.loadingProfiles()) {
        <p class="qt-text-muted">Loading profiles...</p>
      } @else if (summon.profiles().length === 0) {
        <p class="qt-text-destructive">No connection profiles found. Create one in Settings first.</p>
      } @else {
        <select #profile aria-label="Connection profile" class="qt-input w-full" (change)="summon.pickedProfileId.set(profile.value)">
          @for (one of summon.profiles(); track one.id) {
            <option [value]="one.id" [selected]="one.id === summon.profileId()">{{ one.name }} ({{ one.provider }} / {{ one.modelName }})</option>
          }
        </select>
      }
    </div>

    <div class="space-y-3">
      <h3 class="qt-heading-3">Options</h3>

      <label class="flex items-center gap-3 cursor-pointer">
        <input #memories type="checkbox" class="qt-checkbox" [checked]="summon.includeMemories()" (change)="summon.includeMemories.set(memories.checked)" />
        <div>
          <span class="qt-text font-medium">Generate Memories</span>
          <p class="qt-text-small qt-text-muted">Extract key facts and experiences as Commonplace Book memories</p>
        </div>
      </label>

      <label class="flex items-center gap-3 cursor-pointer">
        <input #chats type="checkbox" class="qt-checkbox" [checked]="summon.includeChats()" (change)="summon.includeChats.set(chats.checked)" />
        <div>
          <span class="qt-text font-medium">Generate Example Chat</span>
          <p class="qt-text-small qt-text-muted">Create a sample conversation demonstrating the character&apos;s voice</p>
        </div>
      </label>
    </div>
  `,
})
export class SummonSettingsStep {
  protected readonly summon = inject(SummonStore);
}
