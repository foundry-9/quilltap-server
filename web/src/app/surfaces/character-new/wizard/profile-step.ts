import { ChangeDetectionStrategy, Component, inject } from '@angular/core';

import { Icon } from '../../../ui/icon';
import { Spinner } from '../../../ui/spinner';
import { AiWizardStore } from './ai-wizard-store';

let nextStepId = 0;

/** Step 1: the model that writes. The port of `ProfileSelectionStep` (`components/characters/ai-wizard/steps/ProfileSelectionStep.tsx`). */
@Component({
  selector: 'qt-ai-wizard-profile-step',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, Spinner],
  host: { class: 'block' },
  template: `
    @if (wizard.loadingProfiles()) {
      <div class="qt-loading-state py-12">
        <div class="flex items-center gap-3 qt-text-secondary">
          <qt-spinner svgClass="w-5 h-5" />
          <span>Loading connection profiles...</span>
        </div>
      </div>
    } @else if (wizard.error()) {
      <div class="qt-alert-error">{{ wizard.error() }}</div>
    } @else if (wizard.profiles().length === 0) {
      <div class="qt-alert-error">
        <p class="font-medium">No connection profiles available</p>
        <p class="text-sm mt-1">Please create a connection profile in Settings before using the AI Wizard.</p>
      </div>
    } @else {
      <div class="space-y-6">
        <div>
          <h3 class="qt-heading-4 qt-text mb-2">Select AI Model</h3>
          <p class="text-sm qt-text-secondary">Choose the connection profile that will generate your character&apos;s details.</p>
        </div>

        <div>
          <label [attr.for]="selectId" class="qt-label">Connection Profile *</label>
          <select [id]="selectId" #choice class="qt-select" (change)="wizard.chooseProfile(choice.value)">
            <option value="" [selected]="!wizard.profileId()">Select a profile...</option>
            @for (profile of wizard.profiles(); track profile.id) {
              <option [value]="profile.id" [selected]="profile.id === wizard.profileId()">
                {{ profile.name }} ({{ profile.provider }} - {{ profile.modelName }}){{ profile.isDefault ? ' (Default)' : '' }}
              </option>
            }
          </select>
        </div>

        @if (wizard.profile(); as profile) {
          <div class="border qt-border-default rounded-lg p-4 qt-bg-muted/30">
            <h4 class="font-medium qt-text mb-2">Selected Profile</h4>
            <dl class="grid grid-cols-2 gap-2 text-sm">
              <dt class="qt-text-secondary">Provider:</dt>
              <dd class="qt-text">{{ profile.provider }}</dd>
              <dt class="qt-text-secondary">Model:</dt>
              <dd class="qt-text">{{ profile.modelName }}</dd>
              @if (profile.isCheap) {
                <dt class="qt-text-secondary">Type:</dt>
                <dd class="qt-text">
                  <span class="inline-flex items-center px-2 py-0.5 rounded qt-text-label-xs qt-bg-success/10 qt-text-success">Cost-efficient</span>
                </dd>
              }
            </dl>
          </div>
        }

        <div class="border qt-border-default rounded-lg p-4 qt-bg-muted/20">
          <h4 class="font-medium qt-text mb-2 flex items-center gap-2">
            <qt-icon name="info" class="w-4 h-4 qt-text-info" />
            Tip
          </h4>
          <p class="text-sm qt-text-secondary">
            For best results, choose your most capable model, such as the top tier from OpenAI, Anthropic, or Google. Cost-efficient models may produce simpler results.
          </p>
        </div>
      </div>
    }
  `,
})
export class AiWizardProfileStep {
  protected readonly wizard = inject(AiWizardStore);
  protected readonly selectId = `qt-ai-wizard-profile-${++nextStepId}`;
}
