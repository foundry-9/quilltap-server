import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output, signal } from '@angular/core';

import { getErrorMessage } from '@/lib/error-utils';
import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import {
  createDefaultMappings,
  parseSTFile,
  validateMappings,
  type ParseResult,
  type SpeakerMapping,
} from '@/lib/sillytavern/multi-char-parser';
import { importedChatSummary, type ImportedChat } from '@/lib/ui/import-export/imported-chat';
import { formatBytes } from '@/lib/utils/format-bytes';

import { ActivateOnKey } from '../../../ui/activate-on-key';
import { Icon } from '../../../ui/icon';
import { Modal, ModalFooter } from '../../../ui/modal';
import { Spinner } from '../../../ui/spinner';
import { ToastService } from '../../../ui/toast.service';
import { WizardStepIndicator } from '../../../ui/wizard-step-indicator';
import { MemoryCreationDialog } from './memory-creation-dialog';
import { SpeakerMapper, type MappableCharacter, type MappableProfile, type MappingChange } from './speaker-mapper';

type ImportStep = 'file-select' | 'analyzing' | 'mapping' | 'importing' | 'complete';

const STEPS = [
  { key: 'file-select', label: 'Select File' },
  { key: 'mapping', label: 'Map Speakers' },
  { key: 'complete', label: 'Complete' },
] as const;

const STEP_INDEX: Record<ImportStep, number> = { 'file-select': 0, analyzing: 0, mapping: 1, importing: 1, complete: 2 };

/**
 * Bring in a SillyTavern chat: choose the file, say who each speaker is, and
 * import. The file is read in the browser; nothing is written before Import
 * Chat.
 *
 * Mount it with `@if`. A mapping that was changed by hand asks before closing
 * throws it away, and Back from it keeps it for as long as the file is the same
 * one (#811).
 *
 * @example
 * <qt-chat-import-wizard [characters]="characters()" [profiles]="profiles()"
 *   (imported)="importCompleted($event)" (closed)="importing.set(false)" />
 */
@Component({
  selector: 'qt-chat-import-wizard',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ActivateOnKey, Icon, MemoryCreationDialog, Modal, ModalFooter, SpeakerMapper, Spinner, WizardStepIndicator],
  host: { class: 'contents' },
  template: `
    <qt-modal
      #modal
      title="Import SillyTavern Chat"
      [subtitle]="'Step ' + (stepIndex() + 1) + ' of ' + steps.length"
      [showCloseButton]="true"
      [busy]="busy()"
      [dirty]="mappingTouched()"
      maxWidth="2xl"
      dialogClass="w-[90cqw]"
      footerClass="qt-dialog-footer-default flex-shrink-0"
      (closed)="finish()"
    >
      <qt-wizard-step-indicator [steps]="steps" [current]="stepIndex()" />

      @switch (step()) {
        @case ('file-select') {
          <div class="space-y-4">
            <p class="qt-text-small qt-text-secondary">Select a SillyTavern chat file (.json or .jsonl) to import.</p>

            <div
              class="border-2 border-dashed rounded-lg p-8 text-center cursor-pointer transition-colors"
              [class]="dropClass()"
              role="button"
              tabindex="0"
              qtActivateOnKey
              [attr.aria-label]="chooserLabel()"
              (click)="chooser.click()"
              (dragenter)="drag($event)"
              (dragleave)="drag($event)"
              (dragover)="drag($event)"
              (drop)="drop($event)"
            >
              <input
                #chooser
                type="file"
                class="hidden"
                aria-label="Chat file"
                accept=".json,.jsonl"
                (click)="$event.stopPropagation()"
                (change)="choose(chooser.files?.[0])"
              />
              <qt-icon name="cloud-upload" class="w-12 h-12 mx-auto mb-3 qt-text-secondary" />
              <p class="qt-text font-medium">{{ file()?.name ?? 'Drag and drop a chat file here' }}</p>
              <p class="qt-text-secondary text-sm mt-1">{{ fileSize() ?? 'or click to browse' }}</p>
            </div>

            @if (error(); as message) {
              <div role="alert" class="text-sm qt-text-destructive whitespace-pre-wrap">{{ message }}</div>
            }
          </div>
        }

        @case ('mapping') {
          <div class="space-y-4">
            @if (parsed(); as found) {
              <div class="qt-text-small qt-text-secondary">
                Found {{ found.messages.length }} messages from {{ found.speakers.length }} speaker(s){{ found.isGroupChat ? ' (Group Chat)' : '' }}
              </div>
            }

            <qt-speaker-mapper
              [speakers]="parsed()?.speakers ?? []"
              [mappings]="mappings()"
              [characters]="characters()"
              [profiles]="profiles()"
              [defaultProfileId]="defaultProfileId()"
              (mapped)="remap($event)"
              (defaultProfilePicked)="defaultProfileId.set($event)"
            />

            <div class="border rounded-lg p-4 qt-bg-muted/30">
              <label class="flex items-start gap-3 cursor-pointer">
                <input #memories type="checkbox" class="mt-1" [checked]="createMemories()" (change)="createMemories.set(memories.checked)" />
                <div>
                  <div class="qt-text font-medium">Analyze messages for memories</div>
                  <div class="qt-text-small qt-text-secondary">
                    Queue each message for AI analysis to extract meaningful memories in the background
                  </div>
                </div>
              </label>
            </div>

            @if (error(); as message) {
              <div role="alert" class="text-sm qt-text-destructive whitespace-pre-wrap">{{ message }}</div>
            }
          </div>
        }

        @case ('complete') {
          <div class="space-y-4">
            <div class="flex flex-col items-center justify-center py-6">
              <div class="w-12 h-12 rounded-full qt-bg-success/10 flex items-center justify-center mb-4">
                <qt-icon name="check" class="w-6 h-6 qt-text-success" />
              </div>
              <h3 class="qt-heading-4 qt-text">Import Complete!</h3>
              <p class="qt-text-small qt-text-secondary mt-2 text-center">{{ summary() }}</p>
              @if (chat()?.warning; as warning) {
                <p role="alert" class="qt-alert-warning mt-4">{{ warning }}</p>
              }
            </div>
          </div>
        }

        @default {
          <div class="flex flex-col items-center justify-center py-12">
            <qt-spinner svgClass="w-6 h-6" />
            <p class="mt-4 qt-text font-medium">{{ step() === 'analyzing' ? 'Analyzing file...' : 'Importing chat...' }}</p>
          </div>
        }
      }

      <ng-container qtModalFooter>
        @switch (step()) {
          @case ('file-select') {
            <button type="button" class="qt-button qt-button-secondary" (click)="modal.requestClose()">Cancel</button>
            <button type="button" class="qt-button qt-button-primary" [disabled]="!file()" (click)="analyze()">Analyze File</button>
          }
          @case ('mapping') {
            <button type="button" class="qt-button qt-button-secondary" (click)="back()">Back</button>
            <button
              type="button"
              class="qt-button qt-button-primary"
              [disabled]="!defaultProfileId() || mappings().length === 0"
              (click)="import()"
            >
              Import Chat
            </button>
          }
          @case ('complete') {
            @if (!chat()?.memoryJobCount) {
              <button type="button" class="qt-button qt-button-secondary" (click)="offeringMemories.set(true)">Analyze for Memories...</button>
            }
            <button type="button" class="qt-button qt-button-primary" (click)="finish()">Done</button>
          }
        }
      </ng-container>
    </qt-modal>

    @if (offeringMemories() && chat(); as made) {
      <qt-memory-creation-dialog [chat]="made" (closed)="finish()" />
    }
  `,
})
export class ChatImportWizard {
  readonly characters = input.required<readonly MappableCharacter[]>();
  readonly profiles = input.required<readonly MappableProfile[]>();

  readonly closed = output<void>();
  /** The id of the chat that was made; the dialog closes with it. */
  readonly imported = output<string>();

  private readonly toasts = inject(ToastService);
  protected readonly steps = STEPS;
  protected readonly step = signal<ImportStep>('file-select');
  protected readonly stepIndex = computed(() => STEP_INDEX[this.step()]);
  protected readonly busy = computed(() => this.step() === 'analyzing' || this.step() === 'importing');

  protected readonly file = signal<File | null>(null);
  protected readonly dragActive = signal(false);
  protected readonly parsed = signal<ParseResult | null>(null);
  /** The file `parsed` and `mappings` are of. */
  private mappedFile: File | null = null;
  protected readonly mappings = signal<SpeakerMapping[]>([]);
  /** Someone was mapped by hand: closing asks first. */
  protected readonly mappingTouched = signal(false);
  protected readonly defaultProfileId = linkedSignal(() => this.profiles()[0]?.id ?? '');
  protected readonly createMemories = signal(false);
  protected readonly chat = signal<ImportedChat | null>(null);
  protected readonly offeringMemories = signal(false);
  protected readonly error = signal<string | null>(null);

  protected readonly fileSize = computed(() => {
    const file = this.file();
    return file ? formatBytes(file.size) : null;
  });
  protected readonly chooserLabel = computed(() => {
    const file = this.file();
    return file ? `Chosen file: ${file.name}. Press to choose another` : 'Choose a chat file: drop one here or press to browse';
  });
  protected readonly dropClass = computed(() => {
    if (this.dragActive()) return 'qt-border-primary qt-bg-primary/10';
    return this.file() ? 'qt-border-primary/50 qt-bg-primary/5' : 'qt-border-default hover:qt-border-primary/50';
  });
  protected readonly summary = computed(() => importedChatSummary(this.chat()));

  protected choose(file: File | null | undefined): void {
    if (!file) return;
    this.file.set(file);
    this.error.set(null);
  }

  protected drag(event: DragEvent): void {
    // Without this the browser opens or downloads the dropped file.
    event.preventDefault();
    event.stopPropagation();
    if (event.type !== 'dragover') this.dragActive.set(event.type === 'dragenter');
  }

  protected drop(event: DragEvent): void {
    event.preventDefault();
    event.stopPropagation();
    this.dragActive.set(false);
    const file = event.dataTransfer?.files[0];
    if (file && !/\.jsonl?$/.test(file.name)) this.error.set('Please select a JSON or JSONL file');
    else this.choose(file);
  }

  protected async analyze(): Promise<void> {
    const file = this.file();
    if (!file) return;
    this.error.set(null);
    if (file === this.mappedFile) {
      this.step.set('mapping');
      return;
    }
    this.step.set('analyzing');
    try {
      const parsed = parseSTFile(await file.text(), file.name);
      this.parsed.set(parsed);
      this.mappings.set(createDefaultMappings(parsed.speakers, this.characters().slice()));
      this.mappingTouched.set(false);
      this.mappedFile = file;
      this.step.set('mapping');
    } catch (error) {
      const message = getErrorMessage(error, 'Failed to parse file');
      this.error.set(message);
      this.step.set('file-select');
      console.error('Error analyzing file', { error: message });
    }
  }

  protected remap({ index, change }: MappingChange): void {
    this.mappingTouched.set(true);
    this.mappings.update((now) => now.map((mapping, at) => (at === index ? { ...mapping, ...change } : mapping)));
  }

  protected back(): void {
    this.step.set('file-select');
    this.error.set(null);
  }

  protected async import(): Promise<void> {
    const parsed = this.parsed();
    const mappings = this.mappings();
    const defaultConnectionProfileId = this.defaultProfileId();
    if (!parsed || mappings.length === 0 || !defaultConnectionProfileId) return;
    const { valid, errors } = validateMappings(mappings, defaultConnectionProfileId);
    if (!valid) {
      this.error.set(errors.join('\n'));
      return;
    }

    this.step.set('importing');
    this.error.set(null);
    const { chatMetadata, characterName, userName, createDate } = parsed.metadata;
    try {
      const chat = await apiFetch<ImportedChat>('/api/v1/chats?action=import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chatData: {
            messages: parsed.messages,
            chat_metadata: chatMetadata,
            character_name: characterName,
            user_name: userName,
            create_date: createDate,
          },
          mappings,
          defaultConnectionProfileId,
          triggerTitleGeneration: true,
          createMemories: this.createMemories(),
        }),
      });
      this.chat.set(chat);
      this.mappingTouched.set(false);
      this.step.set('complete');
      this.toasts.success('Chat imported successfully!');
    } catch (error) {
      const message = apiErrorMessage(error, 'Failed to import chat');
      this.error.set(message);
      this.step.set('mapping');
      this.toasts.error(message);
      console.error('Error importing chat', { error: message });
    }
  }

  /** Every way out: once a chat was made the caller hears of it, whichever was taken. */
  protected finish(): void {
    const chat = this.chat();
    if (chat) this.imported.emit(chat.id);
    this.closed.emit();
  }
}
