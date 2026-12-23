import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import type { ProfileFormData, ProviderRequirements } from '@/lib/ui/profiles/connection-form';

import { AutoConfigureSources } from './auto-configure-sources';
import type { ConnectionProbes } from './connection-probes';

/**
 * The connection probes and what they answered, between the key and the
 * model: the port of `ConnectionTestingPanel`
 * (`components/profiles/ConnectionProfileFields.tsx`). The probes themselves
 * are {@link ConnectionProbes}.
 */
@Component({
  selector: 'qt-connection-testing-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AutoConfigureSources],
  host: { class: 'block' },
  template: `
    @let on = probes();
    <div class="border qt-border-default rounded-lg p-4 qt-bg-muted/50">
      <h4 class="font-medium text-sm mb-3">Connection Testing</h4>

      <div class="flex flex-wrap gap-3 mb-3">
        <button type="button" [class]="probeClass" [disabled]="on.connectOp.loading()" (click)="on.connect()">
          {{ on.connectOp.loading() ? 'Connecting...' : 'Connect' }}
        </button>

        <button type="button" [class]="probeClass" [disabled]="fetchDisabled()" (click)="on.fetchModels()">
          {{ on.fetchModelsOp.loading() ? 'Fetching...' : 'Fetch Models' }}
        </button>

        <button
          type="button"
          [class]="probeClass"
          [disabled]="!on.connected() || on.testMessageOp.loading() || !draft().modelName"
          (click)="on.testMessage()"
        >
          {{ on.testMessageOp.loading() ? 'Testing...' : 'Test Message' }}
        </button>

        <button
          type="button"
          [class]="probeClass"
          [disabled]="!draft().modelName || on.autoConfigureOp.loading()"
          (click)="on.autoConfigure()"
        >
          {{ on.autoConfigureOp.loading() ? 'Auto-Configuring...' : 'Auto-Configure' }}
        </button>

        <!-- Only for a provider whose own server keeps a cache of models (llama.cpp). -->
        @if (managesModels()) {
          <button
            type="button"
            class="qt-button-secondary disabled:qt-bg-muted disabled:qt-text-secondary disabled:cursor-not-allowed"
            [disabled]="!draft().baseUrl"
            (click)="manageModels.emit()"
          >
            Manage Models
          </button>
        }
      </div>

      @if (on.connectionMessage(); as message) {
        <div role="status" class="text-sm qt-alert-success"><span aria-hidden="true">✓</span> {{ message }}</div>
      }
      @for (operation of [on.connectOp, on.fetchModelsOp, on.testMessageOp, on.autoConfigureOp]; track $index) {
        @if (operation.error(); as message) {
          <div role="alert" class="qt-alert-error"><span aria-hidden="true">✗</span> {{ message }}</div>
        }
      }
      @if (on.modelsMessage(); as message) {
        <div class="text-sm qt-alert-info">✓ {{ message }}</div>
      }
      @if (on.testMessageResult(); as message) {
        <div class="text-sm qt-alert-info">✓ {{ message }}</div>
      }
      @if (on.autoConfigured(); as figures) {
        <div class="text-sm qt-alert-success">
          Configuration applied. Here is where each figure came from:
          <qt-auto-configure-sources [result]="figures" />
        </div>
      }

      <p class="qt-text-xs mt-2">
        1. Click Connect to test the connection • 2. Fetch Models • 3. Test Message to verify
      </p>
    </div>
  `,
})
export class ConnectionTestingPanel {
  readonly probes = input.required<ConnectionProbes>();
  readonly draft = input.required<ProfileFormData>();
  readonly requirements = input.required<ProviderRequirements>();
  readonly managesModels = input.required<boolean>();
  readonly manageModels = output<void>();

  protected readonly probeClass =
    'qt-button-primary disabled:qt-bg-muted disabled:qt-text-secondary disabled:cursor-not-allowed';
  protected readonly fetchDisabled = computed(
    () =>
      this.probes().fetchModelsOp.loading() ||
      (this.requirements().requiresBaseUrl && !this.draft().baseUrl) ||
      (this.requirements().requiresApiKey && !this.probes().connected()),
  );
}
