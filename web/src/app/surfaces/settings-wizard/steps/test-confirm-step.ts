import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { QueryClient } from '@tanstack/angular-query';

import { getErrorMessage } from '@/lib/error-utils';
import { queryKeys } from '@/lib/query/keys';
import { existingProfilesFrom, profileAddressesAfterSave, saveStackConfiguration } from '@/lib/ui/first-run/save-configuration';
import { loadExistingConfig, testEmbedding, testMessage } from '@/lib/ui/first-run/wizard-api';
import { BUILTIN_PROVIDER } from '@/lib/ui/profiles/embedding-form';
import {
  addressOf,
  connectionProfileProvidersAfterSave,
  losesAddress,
  providersWithoutProfile,
  stackSaveInput,
  testedSummary,
  type TestStatus,
} from '@/lib/ui/first-run/wizard-state';

import { injectInvalidateProfileLists } from '../../../data/profiles';
import { Icon } from '../../../ui/icon';
import { ProviderWizardState } from '../provider-wizard-state';

/** The parts Test All can test, in the order it tests them. */
type TestedPart = 'chat' | 'cheap' | 'embedding';

/** How one part's test stands. */
@Component({
  selector: 'qt-test-status-indicator',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: { class: 'contents' },
  template: `
    @switch (status()) {
      @case ('testing') {
        <span class="qt-spinner-sm" role="status"><span class="sr-only">Testing</span></span>
      }
      @case ('success') {
        <qt-icon name="check" class="w-5 h-5 qt-text-success" title="Test passed" />
      }
      @case ('error') {
        <div class="flex items-center gap-2">
          <qt-icon name="close" class="w-5 h-5 qt-text-destructive flex-shrink-0" title="Test failed" />
          @if (error(); as failure) {
            <span class="qt-text-xs qt-text-destructive">{{ failure }}</span>
          }
        </div>
      }
      @default {
        <span class="w-3 h-3 rounded-full qt-bg-muted inline-block" aria-hidden="true"></span>
      }
    }
  `,
})
export class TestStatusIndicator {
  readonly status = input<TestStatus>();
  readonly error = input<string>();
}

/**
 * Step 6: the choices in one table, Test All, and Save & Complete.
 *
 * Chat, a Manual background model and embeddings are tested with a real call.
 * Images are not: a test would draw, and bill, a picture, so the row says so
 * instead. Auto needs no test of its own: it uses the chat provider's cheapest
 * model on the key the chat test just proved.
 *
 * A chat provider that was set up and chosen for nothing gets no profile, so
 * the step names it and says where to add one (#991), and whether its address
 * is kept: a saved embedding or image profile may hold it (#1085).
 */
@Component({
  selector: 'qt-test-confirm-step',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TestStatusIndicator],
  host: { class: 'block' },
  template: `
    <div class="space-y-6">
      <!-- Summary table -->
      <div class="space-y-3">
        <h3 class="qt-text-label">Configuration Summary</h3>

        <div class="border qt-border-default rounded-lg divide-y qt-divide-default">
          <!-- Chat -->
          <div class="flex items-center justify-between p-3">
            <div class="flex-1">
              <span class="qt-text-label">Chat</span>
              <p class="qt-text-small qt-text-muted">
                {{ nameOf(state().chatConfig.provider) }} &mdash; {{ state().chatConfig.model }}
              </p>
            </div>
            <qt-test-status-indicator [status]="state().testResults['chat']" [error]="testErrors().chat" />
          </div>

          <!-- Cheap LLM -->
          <div class="flex items-center justify-between p-3">
            <div class="flex-1">
              <span class="qt-text-label">Cheap LLM</span>
              <p class="qt-text-small qt-text-muted">
                @if (state().cheapConfig.strategy === 'PROVIDER_CHEAPEST') {
                  Auto (provider selects cheapest model)
                } @else if (state().cheapConfig.strategy === 'LOCAL_FIRST') {
                  Local First (a local model if one is to be had)
                } @else {
                  Manual &mdash; {{ nameOf(state().cheapConfig.provider) }} &mdash; {{ state().cheapConfig.model }}
                }
              </p>
            </div>
            @if (cheapTestable()) {
              <qt-test-status-indicator [status]="state().testResults['cheap']" [error]="testErrors().cheap" />
            }
          </div>

          <!-- Embeddings -->
          <div class="flex items-center justify-between p-3">
            <div class="flex-1">
              <span class="qt-text-label">Embeddings</span>
              <p class="qt-text-small qt-text-muted">
                @if (builtinEmbedding()) {
                  Built-in (TF-IDF)
                } @else if (state().embeddingConfig; as embedding) {
                  {{ nameOf(embedding.provider) }} &mdash; {{ embedding.model }}
                  @if (embedding.dimensions) {
                    <span class="qt-text-xs">({{ embedding.dimensions }}d)</span>
                  }
                } @else {
                  Skipped
                }
              </p>
            </div>
            @if (embeddingTestable()) {
              <qt-test-status-indicator [status]="state().testResults['embedding']" [error]="testErrors().embedding" />
            }
          </div>

          <!-- Images -->
          <div class="flex items-center justify-between p-3">
            <div class="flex-1">
              <span class="qt-text-label">Images</span>
              <p class="qt-text-small qt-text-muted">
                @if (state().imageConfig; as image) {
                  {{ nameOf(image.provider) }} &mdash; {{ image.model }}
                } @else {
                  Skipped
                }
              </p>
              @if (state().imageConfig) {
                <p class="qt-text-xs qt-text-muted">
                  Not tested here, as a test would commission (and bill you for) an actual picture.
                </p>
              }
            </div>
          </div>
        </div>
      </div>

      <!-- Providers set up and chosen for nothing -->
      @if (leftOver().length) {
        <div class="qt-alert qt-alert-info space-y-2">
          <p class="qt-text-small">
            Engaged, but given no part to play among these choices, and so to receive no connection profile:
          </p>
          <ul class="qt-text-small list-disc pl-5">
            @for (provider of leftOver(); track provider.id) {
              <li>
                <strong>{{ provider.displayName }}</strong>
                @if (losesAddress(provider.id)) {
                  &mdash; its address is not kept, and must be given again
                } @else if (provider.configRequirements.requiresBaseUrl) {
                  &mdash; its address is safely on file, in an embedding or image profile that stays just as it is
                } @else if (provider.configRequirements.requiresApiKey) {
                  &mdash; its key is safely on file
                }
              </li>
            }
          </ul>
          <p class="qt-text-small">
            Go Back to give one a role, or draw up its connection profile later in The Foundry, on the Providers card
            under Connections.
          </p>
        </div>
      }

      <!-- Test button -->
      <div class="flex items-center gap-3">
        <button type="button" class="qt-button-secondary" [disabled]="state().saving || testing()" (click)="testAll()">
          @if (testing()) {
            <span class="flex items-center gap-2">
              <span class="qt-spinner-sm"></span>
              Testing...
            </span>
          } @else {
            Test All
          }
        </button>
        @if (allPassed()) {
          <span class="qt-text-small qt-text-success" role="status">{{ passedSummary() }}</span>
        }
      </div>

      <!-- Error display -->
      @if (state().error; as failure) {
        <div role="alert" class="qt-alert qt-alert-error">{{ failure }}</div>
      }

      <!-- Save button -->
      <div class="flex items-center gap-3">
        <button type="button" class="qt-button-primary" [disabled]="state().saving || saved()" (click)="save()">
          @if (state().saving) {
            <span class="flex items-center gap-2">
              <span class="qt-spinner-sm"></span>
              Saving...
            </span>
          } @else if (saved()) {
            Saved
          } @else {
            Save &amp; Complete
          }
        </button>
      </div>

      <!-- Success message -->
      @if (saved()) {
        <div class="space-y-4">
          <div class="qt-alert qt-alert-info">
            <p class="qt-text-small">
              Configuration saved successfully. Your AI workspace is ready to use. You can adjust any of these settings
              later in The Foundry.
            </p>
          </div>
          <button type="button" class="qt-button-primary w-full py-2" (click)="completed.emit()">
            Continue to Quilltap
          </button>
        </div>
      }
    </div>
  `,
})
export class TestConfirmStep {
  private readonly wizard = inject(ProviderWizardState);
  private readonly queryClient = inject(QueryClient);
  private readonly invalidateProfileLists = injectInvalidateProfileLists();
  protected readonly state = this.wizard.state;

  /** Continue to Quilltap was pressed, after a save. */
  readonly completed = output<void>();

  protected readonly testErrors = signal<Partial<Record<TestedPart, string>>>({});
  protected readonly saved = signal(false);

  protected readonly cheapTestable = computed(() => {
    const { strategy, provider, model } = this.state().cheapConfig;
    return strategy === 'USER_DEFINED' && !!provider && !!model;
  });
  protected readonly builtinEmbedding = computed(() => this.state().embeddingConfig?.provider === BUILTIN_PROVIDER);
  protected readonly embeddingTestable = computed(() => !!this.state().embeddingConfig && !this.builtinEmbedding());

  protected readonly leftOver = computed(() => providersWithoutProfile(this.state()));

  protected losesAddress(providerId: string): boolean {
    return losesAddress(this.state(), providerId);
  }

  private readonly statuses = computed(() => {
    const parts: TestedPart[] = ['chat'];
    if (this.cheapTestable()) parts.push('cheap');
    if (this.embeddingTestable()) parts.push('embedding');
    return parts.map((part) => this.state().testResults[part]);
  });
  protected readonly testing = computed(() => this.statuses().includes('testing'));
  protected readonly allPassed = computed(() => this.statuses().every((status) => status === 'success'));
  protected readonly passedSummary = computed(() => testedSummary(this.cheapTestable(), this.embeddingTestable()));

  protected nameOf(providerId: string | undefined): string {
    return this.state().availableProviders.find((p) => p.id === providerId)?.displayName || providerId || '';
  }

  protected async testAll(): Promise<void> {
    const { chatConfig, cheapConfig, embeddingConfig } = this.state();
    const errors: Partial<Record<TestedPart, string>> = {};
    this.testErrors.set({});

    const run = async (
      part: TestedPart,
      fallback: string,
      test: () => Promise<{ success: boolean; error?: string }>,
    ): Promise<void> => {
      // A choice changed since (the step was left mid-test) has not been tested.
      const tested = this.testedChoice(part);
      const settle = (status: TestStatus) => {
        const now = this.testedChoice(part);
        if (now.every((value, i) => value === tested[i])) {
          this.wizard.dispatch({ type: 'SET_TEST_RESULT', key: part, status });
        }
      };
      settle('testing');
      try {
        const result = await test();
        settle(result.success ? 'success' : 'error');
        if (!result.success) errors[part] = result.error || fallback;
      } catch (err) {
        settle('error');
        errors[part] = getErrorMessage(err, fallback);
      }
    };

    await run('chat', 'Chat test failed', () =>
      testMessage({ ...this.credentials(chatConfig.provider), modelName: chatConfig.model }),
    );
    const { provider, model } = cheapConfig;
    if (this.cheapTestable() && provider && model) {
      await run('cheap', 'Background model test failed', () =>
        testMessage({ ...this.credentials(provider), modelName: model }),
      );
    }
    if (embeddingConfig && this.embeddingTestable()) {
      await run('embedding', 'Embedding test failed', () =>
        testEmbedding({
          ...this.credentials(embeddingConfig.provider),
          modelName: embeddingConfig.model,
          dimensions: embeddingConfig.dimensions,
        }),
      );
    }

    this.testErrors.set(errors);
  }

  private credentials(provider: string): { provider: string; apiKeyId?: string; baseUrl?: string } {
    return { provider, apiKeyId: this.state().apiKeys[provider]?.apiKeyId, baseUrl: addressOf(this.state(), provider) };
  }

  /** What a part's test depends on: the choice itself, and its provider's key and address. */
  private testedChoice(part: TestedPart): readonly unknown[] {
    const state = this.state();
    const config = { chat: state.chatConfig, cheap: state.cheapConfig, embedding: state.embeddingConfig }[part];
    const provider = config?.provider ?? '';
    return [config, state.apiKeys[provider], state.baseUrls[provider]];
  }

  protected async save(): Promise<void> {
    this.wizard.dispatch({ type: 'SET_SAVING', saving: true });
    this.wizard.dispatch({ type: 'SET_ERROR', error: null });
    this.saved.set(false);

    try {
      // Each part is kept, updated or created by `planProfileWrite` against the
      // profiles the instance holds now (#268), read at the save and not when
      // the wizard opened: a save the server refused half way has already made
      // some of them, and making those again under a taken name is refused.
      const chosen = this.state();
      const found = await loadExistingConfig();
      const input = { ...stackSaveInput(chosen), ...existingProfilesFrom(found) };
      await saveStackConfiguration(input);

      // Someone may go Back and choose again: what now has a profile keeps it, address and all.
      const connectionProfileProviders = connectionProfileProvidersAfterSave(chosen, found.connectionProfiles);
      const profileAddresses = profileAddressesAfterSave(input, found);
      this.wizard.dispatch({ type: 'LOAD_EXISTING_CONFIG', state: { connectionProfileProviders, profileAddresses } });

      // Every picker and settings view now has new rows to show.
      void this.invalidateProfileLists('apiKeys', 'connectionProfiles', 'embeddingProfiles', 'imageProfiles');
      void this.queryClient.invalidateQueries({ queryKey: queryKeys.settings.chat });

      this.saved.set(true);
    } catch (err) {
      this.wizard.dispatch({ type: 'SET_ERROR', error: getErrorMessage(err, 'Failed to save configuration') });
    } finally {
      this.wizard.dispatch({ type: 'SET_SAVING', saving: false });
    }
  }
}
