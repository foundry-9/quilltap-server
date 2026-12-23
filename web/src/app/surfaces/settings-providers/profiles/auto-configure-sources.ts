import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import type { AutoConfigureResult } from '@/lib/services/auto-configure.types';
import { FIELD_LABELS, FIELD_ORDER, formatValue } from '@/lib/ui/profiles/auto-configure-sources';

/**
 * Where each Auto-Configure value came from, listed under the test buttons so
 * a looked-up figure can be told from a guessed one. The port of
 * `AutoConfigureSources`
 * (`components/settings/connection-profiles/AutoConfigureSources.tsx`).
 */
@Component({
  selector: 'qt-auto-configure-sources',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    <div class="qt-settings-sources">
      <dl class="qt-settings-sources-list">
        @for (row of rows(); track row.label) {
          <div class="qt-settings-sources-row">
            <dt class="qt-settings-sources-term">{{ row.label }}</dt>
            <dd>{{ row.value }} <span class="qt-text-secondary">— {{ row.source }}</span></dd>
          </div>
        }
      </dl>
      @if (result().pseudoToolMode === 'simple-json') {
        <p class="qt-text-secondary qt-settings-sources-note">
          {{
            observed()
              ? 'Native tool calls on this route have been coming back malformed or unmade, so the tool format has been set to Simple JSON.'
              : 'This route does not offer native tool calling, so the tool format has been set to Simple JSON.'
          }}
        </p>
      }
      @if (result().catalogError; as reason) {
        <p class="qt-text-secondary qt-settings-sources-note">
          The provider’s own catalogue could not be consulted ({{ reason }}); other sources were used.
        </p>
      }
    </div>
  `,
})
export class AutoConfigureSources {
  readonly result = input.required<AutoConfigureResult>();
  /** The route's own logs settled it, not a catalog. */
  protected readonly observed = computed(() => this.result().fieldSources.supportsTools?.kind === 'observed');
  protected readonly rows = computed(() => {
    const result = this.result();
    return FIELD_ORDER.map((field) => ({
      label: FIELD_LABELS[field],
      value: formatValue(field, result),
      source: result.fieldSources[field]?.label ?? 'unknown',
    }));
  });
}
