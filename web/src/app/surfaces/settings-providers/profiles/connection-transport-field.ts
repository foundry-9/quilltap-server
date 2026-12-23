import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

import type { ProfileFormData } from '@/lib/ui/profiles/connection-form';

/**
 * The transport choice, drawn first: the Courier hides every provider-backed
 * field. The port of `ConnectionTransportField`
 * (`components/profiles/ConnectionProfileFields.tsx`).
 */
@Component({
  selector: 'qt-connection-transport-field',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    <label for="transport" class="block qt-text-label mb-2">Transport *</label>
    <select #choice id="transport" name="transport" class="qt-select" (change)="pick(choice.value)">
      <option value="api" [selected]="transport() === 'api'">API (provider-backed)</option>
      <option value="courier" [selected]="transport() === 'courier'">The Courier (manual / clipboard)</option>
    </select>
    <p class="qt-text-xs mt-1">
      {{
        transport() === 'courier'
          ? 'Manual / clipboard mode. Quilltap will render each LLM call as Markdown for you to carry by hand to an external LLM. No API key, no tools — just copy out and paste back.'
          : 'Standard provider-backed mode. Quilltap calls the LLM directly using the API key and base URL you configure below.'
      }}
    </p>
  `,
})
export class ConnectionTransportField {
  readonly transport = input.required<ProfileFormData['transport']>();
  readonly transportChanged = output<ProfileFormData['transport']>();

  protected pick(value: string): void {
    this.transportChanged.emit(value as ProfileFormData['transport']);
  }
}
