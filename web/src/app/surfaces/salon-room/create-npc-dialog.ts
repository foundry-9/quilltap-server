import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, inject, output, signal, viewChild } from '@angular/core';
import { QueryClient } from '@tanstack/angular-query';

import type { CharacterCreatedResponse } from '@/lib/api/contract/responses/characters';
import type { ImageCreatedResponse } from '@/lib/api/contract/responses/images';
import { orderProfilesByChatUse, resolveDefaultConnectionProfileId } from '@/lib/llm/profile-usage';
import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';

import { injectConnectionProfiles } from '../../data/profiles';
import { Icon } from '../../ui/icon';
import { MarkdownField } from '../../ui/markdown-field';
import { Modal, ModalFooter } from '../../ui/modal';
import { Spinner } from '../../ui/spinner';
import { ToastService } from '../../ui/toast.service';

interface ProfileRow {
  id: string;
  name: string;
  provider: string;
  modelName: string;
}

const postJson = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

/**
 * A character made on the spot, over Add Character: the port of
 * `CreateNPCDialog`. Mount it with `@if`; `created` carries their id.
 */
@Component({
  selector: 'qt-create-npc-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, MarkdownField, Modal, ModalFooter, Spinner],
  host: { class: 'contents' },
  template: `
    <qt-modal
      title="Create Ad-hoc NPC"
      maxWidth="2xl"
      [busy]="creating()"
      [dirty]="dirty()"
      [showCloseButton]="true"
      footerClass="qt-dialog-footer-default flex items-center justify-end gap-3"
      (closed)="closed.emit()"
    >
      @if (profiles.isLoading()) {
        <div class="qt-loading-state py-12"><qt-spinner class="h-8 w-8 qt-text-brand" /></div>
      } @else {
        <div class="space-y-4">
          <div>
            <label for="npc-name" class="qt-label mb-2">Name <span class="qt-text-destructive">*</span></label>
            <input #nameBox id="npc-name" type="text" placeholder="Enter NPC name" class="qt-input" [value]="name()" [disabled]="creating()" (input)="name.set(nameBox.value)" />
          </div>
          <div>
            <span class="qt-label mb-2">Description <span class="qt-text-destructive">*</span></span>
            <p class="qt-text-xs mb-2">Describe the NPC’s personality and characteristics. Used as both description and personality.</p>
            <qt-markdown-field ariaLabel="NPC description" minHeight="8rem" [value]="description()" [disabled]="creating()" (changed)="description.set($event)" />
          </div>
          <div>
            <span class="qt-label mb-2">Physical Description <span class="qt-text-secondary font-normal">(optional)</span></span>
            <p class="qt-text-xs mb-2">Describe the NPC’s physical appearance.</p>
            <qt-markdown-field ariaLabel="Physical description" minHeight="6rem" [value]="looks()" [disabled]="creating()" (changed)="looks.set($event)" />
          </div>
          <div>
            <span class="qt-label mb-2">Scenario <span class="qt-text-secondary font-normal">(optional)</span></span>
            <p class="qt-text-xs mb-2">Describe the scenario or context for this NPC.</p>
            <qt-markdown-field ariaLabel="Scenario" minHeight="6rem" [value]="scenario()" [disabled]="creating()" (changed)="scenario.set($event)" />
          </div>
          <div>
            <span class="qt-label mb-2">System Prompt <span class="qt-text-secondary font-normal">(optional)</span></span>
            <p class="qt-text-xs mb-2">Custom system prompt for this NPC.</p>
            <qt-markdown-field ariaLabel="System prompt" minHeight="6rem" [value]="systemPrompt()" [disabled]="creating()" (changed)="systemPrompt.set($event)" />
          </div>
          <div>
            <label for="npc-profile" class="qt-label mb-2">Connection Profile <span class="qt-text-destructive">*</span></label>
            <select #profile id="npc-profile" class="qt-select" [disabled]="creating()" (change)="picked.set(profile.value || null)">
              <option value="" [selected]="!profileId()">Select a connection profile...</option>
              @for (row of profiles.data() ?? []; track row.id) {
                <option [value]="row.id" [selected]="row.id === profileId()">{{ row.name }} ({{ row.provider }}: {{ row.modelName }})</option>
              }
            </select>
            @if ((profiles.data() ?? []).length === 0) {
              <p class="text-sm qt-text-warning mt-1">No connection profiles available. Please create one in Settings.</p>
            }
          </div>
          <div>
            <span class="qt-label mb-2">Avatar <span class="qt-text-secondary font-normal">(optional)</span></span>
            <div class="flex items-center gap-3">
              <button type="button" class="qt-button qt-button-secondary" [disabled]="creating()" (click)="files.click()">
                <qt-icon name="image" class="w-4 h-4 mr-2" />
                Choose Image
              </button>
              <input #files type="file" accept="image/*" class="hidden" aria-label="Avatar image" tabindex="-1" [disabled]="creating()" (change)="chooseAvatar(files)" />
              @if (avatar(); as file) {
                <span class="text-sm qt-text-success flex items-center gap-2"><qt-icon name="check" class="w-4 h-4" />{{ file.name }}</span>
              } @else {
                <span class="qt-text-muted text-sm">No image selected</span>
              }
            </div>
          </div>
        </div>
      }
      <ng-container qtModalFooter>
        <button type="button" class="qt-button qt-button-secondary" [disabled]="creating()" (click)="closed.emit()">Cancel</button>
        <button type="button" class="qt-button qt-button-primary" [disabled]="creating() || !name().trim() || !description().trim() || !profileId()" (click)="create()">
          @if (creating()) {
            <qt-spinner class="h-4 w-4" />
            Creating...
          } @else {
            <qt-icon name="plus" class="w-4 h-4" />
            Create NPC
          }
        </button>
      </ng-container>
    </qt-modal>
  `,
})
export class CreateNpcDialog {
  readonly created = output<string>();
  readonly closed = output<void>();

  private readonly toasts = inject(ToastService);
  private readonly queryClient = inject(QueryClient);
  private readonly nameBox = viewChild<ElementRef<HTMLInputElement>>('nameBox');

  protected readonly name = signal('');
  protected readonly description = signal('');
  protected readonly looks = signal('');
  protected readonly scenario = signal('');
  protected readonly systemPrompt = signal('');
  protected readonly avatar = signal<File | null>(null);
  protected readonly picked = signal<string | null>(null);
  protected readonly creating = signal(false);

  protected readonly profiles = injectConnectionProfiles<ProfileRow>({ select: orderProfilesByChatUse });
  /** The operator's pick; until there is one, the profile marked default, then the first (#246). */
  protected readonly profileId = computed(() => {
    const rows = this.profiles.data() ?? [];
    return this.picked() ?? resolveDefaultConnectionProfileId(null, rows) ?? rows[0]?.id ?? null;
  });
  protected readonly dirty = computed(
    () =>
      [this.name(), this.description(), this.looks(), this.scenario(), this.systemPrompt()].some((text) => text !== '') ||
      this.picked() !== null ||
      this.avatar() !== null,
  );

  constructor() {
    // The dialog takes the focus first; the name has it once there is a name to fill in.
    effect((onCleanup) => {
      const box = this.nameBox()?.nativeElement;
      if (!box) return;
      const timer = setTimeout(() => box.focus(), 100);
      onCleanup(() => clearTimeout(timer));
    });
  }

  protected chooseAvatar(input: HTMLInputElement): void {
    const file = input.files?.[0];
    if (!file) return;
    if (file.type.startsWith('image/')) this.avatar.set(file);
    else this.toasts.error('Please select an image file');
  }

  protected async create(): Promise<void> {
    const name = this.name().trim();
    this.creating.set(true);
    try {
      const avatar = this.avatar();
      const imageId = avatar && (await this.upload(avatar));
      const description = this.description().trim();
      const { character } = await apiFetch<CharacterCreatedResponse>(
        '/api/v1/characters',
        postJson({
          npc: true,
          name,
          description,
          personality: description,
          defaultConnectionProfileId: this.profileId(),
          ...(this.scenario().trim() ? { scenarios: [{ title: 'Default', content: this.scenario().trim() }] } : {}),
          ...(this.systemPrompt().trim() ? { systemPrompts: [{ name: 'Default', content: this.systemPrompt().trim() }] } : {}),
          ...(this.looks().trim() ? { physicalDescription: { fullDescription: this.looks().trim() } } : {}),
        }),
      );
      // The character is made whatever becomes of the picture, so that failure is said and is not the whole's.
      if (imageId && !(await this.wear(character.id, imageId))) this.toasts.error(`NPC "${name}" was created, but the avatar could not be set`);
      else this.toasts.success(`NPC "${name}" created successfully`);
      // Every list a character is picked from shows the new one.
      void this.queryClient.invalidateQueries({ queryKey: queryKeys.characters.all });
      this.created.emit(character.id);
    } catch (err) {
      const message = apiErrorMessage(err, 'Failed to create NPC');
      console.error('[CreateNPCDialog] Error creating NPC', { error: message });
      this.toasts.error(message);
    } finally {
      this.creating.set(false);
    }
  }

  private async upload(file: File): Promise<string> {
    const form = new FormData();
    form.append('file', file);
    form.append('referenceType', 'CHARACTER');
    form.append('referenceId', 'pending');
    let id: string | undefined;
    try {
      id = (await apiFetch<ImageCreatedResponse>('/api/v1/images', { method: 'POST', body: form })).data?.id;
    } catch (err) {
      throw new Error(apiErrorMessage(err, 'Failed to upload avatar'));
    }
    if (!id) throw new Error('The avatar upload returned no image id');
    return id;
  }

  private async wear(characterId: string, imageId: string): Promise<boolean> {
    try {
      await apiFetch(`/api/v1/characters/${characterId}?action=avatar`, postJson({ imageId }));
      return true;
    } catch (err) {
      console.error('[CreateNPCDialog] Failed to set avatar', { characterId, imageId, error: apiErrorMessage(err, 'refused') });
      return false;
    }
  }
}
