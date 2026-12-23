import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';

import { PROFILE_KIND_INFO, type ProfileKind } from '@/lib/profiles/kinds';
import { apiErrorMessage } from '@/lib/query/fetcher';
import { passedText } from '@/lib/ui/profiles/editor-frame';
import type { ProviderProbeInput } from '@/lib/ui/provider-models';

import { injectProviderProbe } from '../provider-models';

/** The Test button: one probe of the provider. */
export interface ShellTest {
  /** What the probe sends; a change to it clears the last outcome. */
  input: ProviderProbeInput;
  disabled: boolean;
  title?: string;
}

/**
 * The profile editor's Test button and what the provider answered: the port of
 * `ProfileTestRow` (`components/profiles/ProfileEditorShell.tsx`).
 */
@Component({
  selector: 'qt-profile-test-row',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    <div class="flex flex-wrap items-center gap-3">
      <button
        type="button"
        class="qt-button-secondary qt-button-sm"
        [disabled]="test().disabled || probe.isPending()"
        [attr.title]="test().title ?? null"
        (click)="run()"
      >
        {{ probe.isPending() ? 'Testing...' : 'Test' }}
      </button>
      @if (shown(); as outcome) {
        <p
          class="qt-text-small"
          [class]="outcome.ok ? 'qt-text-success' : 'qt-text-destructive'"
          [attr.role]="outcome.ok ? 'status' : 'alert'"
        >
          <span aria-hidden="true">{{ outcome.ok ? '✓' : '✗' }}</span> {{ outcome.text }}
        </p>
      }
    </div>
  `,
})
export class ProfileTestRow {
  readonly kind = input.required<ProfileKind>();
  readonly test = input.required<ShellTest>();

  protected readonly probe = injectProviderProbe(() => PROFILE_KIND_INFO[this.kind()].capability);
  private readonly outcome = signal<{ ok: boolean; text: string; signature: string } | null>(null);
  private readonly signature = computed(() => JSON.stringify(this.test().input));

  /** An outcome speaks only for the provider, key, address and model it tested. */
  protected readonly shown = computed(() => {
    const outcome = this.outcome();
    return outcome && outcome.signature === this.signature() ? outcome : null;
  });

  protected async run(): Promise<void> {
    const signature = this.signature();
    try {
      const result = await this.probe.mutateAsync(this.test().input);
      this.outcome.set({
        ok: result.ok,
        text: result.ok ? passedText(result) : result.error || 'The provider did not pass the test.',
        signature,
      });
    } catch (error) {
      // A refused request carries its reason (a key that does not exist or
      // was saved for another provider, a provider that is not available).
      this.outcome.set({ ok: false, text: apiErrorMessage(error, 'The test could not be put to the provider.'), signature });
    }
  }
}
