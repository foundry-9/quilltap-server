import { ChangeDetectionStrategy, Component, TemplateRef, computed, input, output, viewChild } from '@angular/core';

import { BUILTIN_PROVIDER, type EmbeddingProfile } from '@/lib/ui/profiles/embedding-form';

import { MissingApiKeyBadge } from '../../../ui/missing-api-key-badge';
import { ProviderBadge } from '../../../ui/provider-icon';
import { SettingsCard, type SettingsCardAction, type SettingsCardBadge, type SettingsCardMetadata } from '../../../ui/settings-card';

/** What a re-embedding action on a profile is asked to do. */
export type EmbeddingWork = 'everything' | 'reapply' | 'mismatched';

/** Where the two-step actions stand: which one asks to be confirmed for this profile, and whether it is being queued. */
export interface EmbeddingWorkState {
  confirming: boolean;
  queuing: boolean;
}

/**
 * One embedding profile in the By kind list, with its vectors' size, its
 * progress and, on the default profile, the re-embedding actions. The card
 * `ProfileList` draws per profile
 * (`components/settings/embedding-profiles/ProfileList.tsx`).
 */
@Component({
  selector: 'qt-embedding-profile-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MissingApiKeyBadge, ProviderBadge, SettingsCard],
  host: { class: 'contents' },
  template: `
    @let row = profile();
    <ng-template #modelName><span class="font-mono text-sm qt-text">{{ row.modelName }}</span></ng-template>
    <qt-settings-card
      [title]="row.name"
      [badges]="badges()"
      [metadata]="metadata()"
      [actions]="actions()"
      actionsPosition="footer"
      [deleteConfig]="{
        confirming: confirmingDelete(),
        message: 'Delete this profile?',
        confirmLabel: 'Delete profile',
        deleting: deleting(),
      }"
      (deleteConfirmingChange)="confirmingDeleteChange.emit($event)"
      (deleteConfirmed)="deleted.emit()"
    >
      <div class="flex flex-col gap-2 mt-1 mb-2">
        <div class="flex items-center gap-2">
          <qt-provider-badge [provider]="row.provider" />
          @if (missingKey()) {
            <qt-missing-api-key-badge />
          }
        </div>

        @if (builtin() && !row.vocabularyStats) {
          <p class="qt-text-xs qt-text-secondary">Vocabulary not yet fitted. Add some memories to get started.</p>
        }

        @if (row.embeddingStats; as stats) {
          @if (stats.total > 0) {
            <div class="qt-text-xs qt-text-secondary">
              Embedded: {{ stats.embedded }}/{{ stats.total }}
              @if (stats.pending > 0) {
                <span class="qt-text-warning ml-2">({{ stats.pending }} pending)</span>
              }
              @if (stats.failed > 0) {
                <span class="qt-text-destructive ml-2">({{ stats.failed }} failed)</span>
              }
            </div>
          }
        }
      </div>
    </qt-settings-card>
  `,
})
export class EmbeddingProfileCard {
  readonly profile = input.required<EmbeddingProfile>();
  readonly missingKey = input.required<boolean>();
  readonly confirmingDelete = input.required<boolean>();
  readonly deleting = input.required<boolean>();
  readonly reapply = input.required<EmbeddingWorkState>();
  readonly mismatched = input.required<EmbeddingWorkState>();

  readonly edited = output<void>();
  readonly confirmingDeleteChange = output<boolean>();
  readonly deleted = output<void>();
  /** A two-step action's first press: ask to have it confirmed. */
  readonly workAsked = output<EmbeddingWork>();
  /** Queue the work. */
  readonly workConfirmed = output<EmbeddingWork>();

  private readonly modelName = viewChild.required<TemplateRef<unknown>>('modelName');

  protected readonly builtin = computed(() => this.profile().provider === BUILTIN_PROVIDER);
  protected readonly badges = computed<SettingsCardBadge[]>(() =>
    this.profile().isDefault ? [{ text: 'Default', variant: 'default' }] : [],
  );

  protected readonly metadata = computed(() => {
    const profile = this.profile();
    const metadata: SettingsCardMetadata[] = [];
    // The built-in embedder has only the one model.
    if (!this.builtin()) metadata.push({ label: 'Model', value: this.modelName() });
    if (profile.dimensions) metadata.push({ label: 'Dimensions', value: profile.dimensions.toString() });
    if (profile.truncateToDimensions) {
      metadata.push({ label: 'Truncate to', value: `${profile.truncateToDimensions} (Matryoshka)` });
    }
    if (profile.apiKey) metadata.push({ label: 'API Key', value: profile.apiKey.label });
    if (profile.baseUrl) metadata.push({ label: 'Base URL', value: profile.baseUrl });
    if (this.builtin() && profile.vocabularyStats) {
      metadata.push(
        { label: 'Vocabulary', value: `${profile.vocabularyStats.vocabularySize.toLocaleString()} terms` },
        { label: 'Last Fit', value: new Date(profile.vocabularyStats.fittedAt).toLocaleString() },
      );
    }
    return metadata;
  });

  protected readonly actions = computed(() => {
    const profile = this.profile();
    const actions: SettingsCardAction[] = [{ label: 'Edit', run: () => this.edited.emit(), variant: 'secondary' }];
    if (!profile.isDefault) return actions;

    actions.push({
      label: this.builtin() ? 'Refit Vocabulary' : 'Re-embed Everything',
      run: () => this.workConfirmed.emit('everything'),
      variant: 'secondary',
    });
    // Only where the stored vectors are to be sliced.
    if (profile.truncateToDimensions) {
      actions.push(
        this.twoStep('reapply', this.reapply(), 'Re-apply (Matryoshka)', `Confirm: slice to ${profile.truncateToDimensions}d`),
      );
    }
    // Re-embeds only rows whose stored vector size differs from this
    // profile's target: what an earlier provider left behind that the slicer
    // cannot safely fix (a different embedding space, not just a size).
    const target = profile.truncateToDimensions ?? profile.dimensions;
    if (!this.builtin() && target && target > 0) {
      actions.push(
        this.twoStep('mismatched', this.mismatched(), 'Re-embed Mismatched', `Confirm: re-embed misfits at ${target}d`),
      );
    }
    return actions;
  });

  /** The first press asks for confirmation, the second runs the job. */
  private twoStep(work: EmbeddingWork, state: EmbeddingWorkState, label: string, confirm: string): SettingsCardAction {
    return {
      label: !state.confirming ? label : state.queuing ? 'Queuing…' : confirm,
      run: () => (state.confirming ? this.workConfirmed : this.workAsked).emit(work),
      variant: 'secondary',
    };
  }
}
