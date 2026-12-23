import { ChangeDetectionStrategy, Component, booleanAttribute, computed, input, output, signal } from '@angular/core';

import { PROFILE_KIND_INFO, type ProfileKind } from '@/lib/profiles/kinds';
import { normalizeProfileName } from '@/lib/profiles/names';
import { EDITOR_WIDTH, NAME_PLACEHOLDER, PAIRED_FIELDS, titleCase } from '@/lib/ui/profiles/editor-frame';
import {
  defaultBaseUrl,
  keyRequirement,
  keysForProvider,
  providerRow,
  providersForKind,
  takesBaseUrl,
  type ProfileKeyRow,
  type ProfileProviderRow,
  type SharedProfileDraft,
} from '@/lib/ui/profiles/provider-facts';

import { ErrorAlert } from '../../../ui/error-alert';
import { FormActions } from '../../../ui/form-actions';
import { Modal, ModalFooter } from '../../../ui/modal';
import { ProfileModelField, type ShellModelField } from './profile-model-field';
import { ProfileTestRow, type ShellTest } from './profile-test-row';

/** One field the shell edits directly. */
export type SharedFieldChange =
  | { field: 'name' | 'apiKeyId' | 'baseUrl'; value: string }
  | { field: 'isDefault'; value: boolean };

let nextShellId = 0;

/**
 * The one profile editor: the frame and every field the three kinds share
 * (name, provider, API key, base URL, model, the default box and a Test
 * button), with the kind's own fields as its content. The port of
 * `ProfileEditorShell` (`components/profiles/ProfileEditorShell.tsx`).
 *
 * It is driven by the kind's editor (`qt-connection-profile-editor`,
 * `qt-image-profile-editor`, `qt-embedding-profile-editor`), which holds the
 * draft, decides what a provider change resets, builds the save's body and
 * lists the models. The shell asks the catalogue rows the same questions for
 * every kind (`lib/ui/profiles/provider-facts.ts`). Nothing outside this
 * folder renders it: an editor is opened through `qt-profile-editor-host`.
 *
 * Content slots, each spaced like the shell's own rows (a slot's component is
 * a block): `[qtProfileLead]` before the name, `[qtProfileProviderNote]` under
 * the provider picker, `[qtProfileTesting]` between the key and the model, the
 * kind's fields with no mark, `[qtProfileTrailing]` after the default box, and
 * `[qtProfileOverlay]` for a child dialog.
 */
@Component({
  selector: 'qt-profile-editor-shell',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ErrorAlert, FormActions, Modal, ModalFooter, ProfileModelField, ProfileTestRow],
  host: { class: 'contents' },
  template: `
    <qt-modal [title]="title()" [maxWidth]="width()" [dirty]="dirty()" (closed)="closed.emit()">
      <div class="space-y-4">
        <ng-content select="[qtProfileLead]" />

        <div [class]="providerBacked() && paired() ? 'grid grid-cols-2 gap-4' : 'space-y-4'">
          <div>
            <label [attr.for]="id + '-name'" class="block qt-text-label mb-2">Name *</label>
            <input
              #name
              type="text"
              name="name"
              class="qt-input"
              data-autofocus
              [id]="id + '-name'"
              [value]="draft().name"
              [placeholder]="namePlaceholder()"
              (input)="sharedChanged.emit({ field: 'name', value: name.value })"
            />
            @if (nameTaken()) {
              <p class="qt-text-destructive qt-text-xs mt-1">
                Another {{ info().noun }} already bears this name. Names must be unique.
              </p>
            }
          </div>

          @if (providerBacked()) {
            <div>
              <label [attr.for]="id + '-provider'" class="block qt-text-label mb-2">Provider *</label>
              @if (providersLoadError(); as message) {
                <qt-error-alert [message]="message" retryable (retried)="providersRetried.emit()" />
              } @else {
                <select
                  #provider
                  name="provider"
                  class="qt-select"
                  [id]="id + '-provider'"
                  (change)="pickProvider(provider.value)"
                >
                  @for (choice of choices(); track choice.name) {
                    <option [value]="choice.name" [selected]="choice === row()">{{ choice.displayName || choice.name }}</option>
                  }
                </select>
              }
              <ng-content select="[qtProfileProviderNote]" />
            </div>
          }
        </div>

        @if (providerBacked() && (showKey() || showBaseUrl())) {
          <div [class]="showKey() && showBaseUrl() && paired() ? 'grid grid-cols-2 gap-4' : 'space-y-4'">
            @if (showKey()) {
              <div>
                <label [attr.for]="id + '-api-key'" class="block qt-text-label mb-2">
                  {{ requirement() === 'required' ? 'API Key *' : 'API Key' }}
                </label>
                <!-- Shown when the provider takes a key; starred when it demands
                     one. OpenAI-Compatible is where those differ: a hosted
                     endpoint needs a bearer token, a local llama.cpp has nowhere
                     to put one, so its field is offered and optional (Bug 81). -->
                <select #key name="apiKeyId" class="qt-select" [id]="id + '-api-key'" (change)="pickKey(key.value)">
                  <option value="" [selected]="!draft().apiKeyId">
                    {{ requirement() === 'required' ? 'Select an API Key' : 'None — the endpoint needs no key' }}
                  </option>
                  @for (offered of offeredKeys(); track offered.id) {
                    <option [value]="offered.id" [selected]="offered.id === draft().apiKeyId">{{ offered.label }}</option>
                  }
                </select>
                @if (requirement() === 'required' && offeredKeys().length === 0) {
                  <p class="mt-1 qt-text-xs qt-text-secondary">
                    No {{ row()?.displayName || draft().provider }} API keys found. Add one on the Providers card, in the Connections group, first.
                  </p>
                }
                @if (keyNeeded() && keyMissing()) {
                  <p role="alert" class="qt-text-destructive qt-text-small mt-1">API key is required</p>
                }
              </div>
            }

            @if (showBaseUrl()) {
              <div>
                <label [attr.for]="id + '-base-url'" class="block qt-text-label mb-2">Base URL *</label>
                <input
                  #baseUrl
                  type="url"
                  name="baseUrl"
                  class="qt-input"
                  [id]="id + '-base-url'"
                  [value]="draft().baseUrl"
                  [placeholder]="baseUrlExample()"
                  (input)="sharedChanged.emit({ field: 'baseUrl', value: baseUrl.value })"
                />
              </div>
            }
          </div>
        }

        <ng-content select="[qtProfileTesting]" />

        @if (providerBacked() && model(); as field) {
          <qt-profile-model-field
            [fieldId]="id + '-model'"
            [value]="draft().modelName"
            [field]="field"
            (changed)="modelChanged.emit($event)"
          />
        }

        @if (providerBacked() && test(); as probe) {
          <qt-profile-test-row [kind]="kind()" [test]="probe" />
        }

        <ng-content />

        <div class="flex items-center gap-2">
          <input
            #isDefault
            type="checkbox"
            name="isDefault"
            class="qt-checkbox"
            [id]="id + '-default'"
            [checked]="draft().isDefault"
            (change)="sharedChanged.emit({ field: 'isDefault', value: isDefault.checked })"
          />
          <label [attr.for]="id + '-default'" class="text-sm">Set as default {{ info().noun }}</label>
        </div>

        <ng-content select="[qtProfileTrailing]" />
      </div>
      <ng-content select="[qtProfileOverlay]" />

      <ng-container qtModalFooter>
        <div class="w-full space-y-2">
          @if (saveError(); as message) {
            <div role="alert" class="qt-alert-error"><span aria-hidden="true">✗</span> {{ message }}</div>
          }
          <qt-form-actions
            [submitLabel]="submitLabel()"
            [loading]="saving()"
            [disabled]="!valid()"
            (cancelled)="closed.emit()"
            (submitted)="submit()"
          />
        </div>
      </ng-container>
    </qt-modal>
  `,
})
export class ProfileEditorShell {
  readonly kind = input.required<ProfileKind>();
  /** Editing a stored profile (Update), or making a new one (Create). */
  readonly editing = input.required<boolean>();
  readonly draft = input.required<SharedProfileDraft>();
  /** The draft differs from what the editor opened with (#516). */
  readonly dirty = input.required<boolean>();
  /** Every catalogue row (`GET /api/v1/providers`); the picker lists the kind's. */
  readonly providers = input.required<readonly ProfileProviderRow[]>();
  /** Why the providers could not be read; the picker gives way to it, with Retry. */
  readonly providersLoadError = input<string | null>(null);
  readonly apiKeys = input.required<readonly ProfileKeyRow[]>();
  /** Normalised names other profiles of this kind already hold. */
  readonly takenNames = input.required<ReadonlySet<string>>();
  /** False hides the provider, key, address, model and test (the Courier). */
  readonly providerBacked = input(true);
  /** A required key must be chosen before the profile saves (the image kind). */
  readonly enforceKey = input(false, { transform: booleanAttribute });
  readonly model = input.required<ShellModelField | null>();
  readonly test = input<ShellTest | null>(null);
  /** The kind's own fields are complete (beyond the name, which the shell checks). */
  readonly canSave = input.required<boolean>();
  readonly saving = input.required<boolean>();
  readonly saveError = input.required<string | null>();

  readonly sharedChanged = output<SharedFieldChange>();
  /** A provider was picked; the kind's editor decides what follows from it. */
  readonly providerChanged = output<string>();
  readonly modelChanged = output<string>();
  readonly providersRetried = output<void>();
  readonly submitted = output<void>();
  /** Cancel, or a confirmed close: the editor is discarded. */
  readonly closed = output<void>();

  protected readonly id = `qt-profile-editor-${++nextShellId}`;
  protected readonly keyNeeded = signal(false);

  protected readonly info = computed(() => PROFILE_KIND_INFO[this.kind()]);
  protected readonly title = computed(() => `${this.editing() ? 'Edit' : 'Create'} ${titleCase(this.info().label)}`);
  protected readonly width = computed(() => EDITOR_WIDTH[this.kind()] ?? 'lg');
  protected readonly paired = computed(() => PAIRED_FIELDS[this.kind()]);
  protected readonly namePlaceholder = computed(() => NAME_PLACEHOLDER[this.kind()]);

  protected readonly row = computed(() => providerRow(this.providers(), this.draft().provider));
  protected readonly choices = computed(() => providersForKind(this.providers(), this.kind()));
  protected readonly requirement = computed(() => keyRequirement(this.row()));
  protected readonly offeredKeys = computed(() => keysForProvider(this.apiKeys(), this.draft().provider, this.providers()));
  protected readonly showBaseUrl = computed(() => takesBaseUrl(this.row()));
  protected readonly showKey = computed(() => this.requirement() !== 'none');
  protected readonly baseUrlExample = computed(() => defaultBaseUrl(this.row()) ?? 'http://localhost:11434');

  /** Names are unique per kind, ignoring capitals and spaces; `takenNames` leaves out the profile being edited. */
  protected readonly nameTaken = computed(() => {
    const name = this.draft().name;
    return name.trim().length > 0 && this.takenNames().has(normalizeProfileName(name));
  });
  protected readonly keyMissing = computed(
    () => this.providerBacked() && this.enforceKey() && this.requirement() === 'required' && !this.draft().apiKeyId,
  );
  protected readonly valid = computed(() => this.canSave() && this.draft().name.trim().length > 0 && !this.nameTaken());
  protected readonly submitLabel = computed(() =>
    this.saving() ? 'Saving...' : this.editing() ? 'Update Profile' : 'Create Profile',
  );

  protected pickProvider(provider: string): void {
    this.keyNeeded.set(false);
    this.providerChanged.emit(provider);
  }

  protected pickKey(apiKeyId: string): void {
    this.keyNeeded.set(false);
    this.sharedChanged.emit({ field: 'apiKeyId', value: apiKeyId });
  }

  protected submit(): void {
    if (this.keyMissing()) {
      this.keyNeeded.set(true);
      return;
    }
    this.submitted.emit();
  }
}
