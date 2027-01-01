import { DestroyRef, Injectable, computed, inject, signal, type WritableSignal } from '@angular/core';
import type { AttachmentSupport } from '@quilltap/plugin-sdk';

import { getErrorMessage } from '@/lib/error-utils';
import type { SourceNote } from '@/lib/files/source-note';
import { declarationSendsImages, profileAcceptsMimeType } from '@/lib/llm/attachment-support';
import { pickProfileId } from '@/lib/profiles/pick';
import type { ConnectionProfile } from '@/lib/schemas/types';
import type {
  AIWizardRequest,
  DescriptionSourceType,
  GeneratableField,
  GeneratedCharacterData,
  GenerationProgress,
  WizardCharacterData,
  WizardStep,
} from '@/lib/ui/character/ai-wizard';

import { postEventStream } from '../../../data/event-stream';
import { injectConnectionProfiles, injectProviders } from '../../../data/profiles';

/** A picture or a paper chosen for the wizard to look at. */
export interface ChosenFile {
  id: string;
  /** A picture's address, or a paper's name. */
  shown: string;
}

/** The character the wizard writes for, as it stands. */
export interface WizardSubject {
  characterId: () => string | undefined;
  characterName: () => string;
  currentData: () => WizardCharacterData;
  /** The model picked by hand, empty until then; the caller's, so the next opening starts on it. */
  pickedProfileId: WritableSignal<string>;
}

/** One event of the `ai-wizard-stream` answer. */
interface WizardStreamEvent {
  type?: string;
  note?: SourceNote;
  field?: string;
  snippet?: string;
  error?: string;
  errors?: Record<string, string>;
  fullContent?: GeneratedCharacterData;
}

/** A provider's row, as far as the vision check reads one. */
interface ProviderAttachmentRow {
  name: string;
  attachmentSupport?: AttachmentSupport | null;
}

const NOTHING_YET: GenerationProgress = { inFlightFields: [], completedFields: [], snippets: {}, errors: {}, sourceNotes: [] };
const NO_PROFILES: ConnectionProfile[] = [];

type SupportByProvider = Map<string, AttachmentSupport | null | undefined>;
const supportByProvider = (rows: ProviderAttachmentRow[]): SupportByProvider =>
  new Map(rows.map((row) => [row.name.toUpperCase(), row.attachmentSupport]));

/**
 * The AI Wizard's state: the model, what the physical description is drawn
 * from, the fields asked for, and the run. Provided by `qt-ai-wizard-modal`, so
 * it lasts as long as the dialog; its steps inject it.
 *
 * Choosing to skip the physical description also takes it off the list of
 * fields, and closing the dialog's tab stops the run (`v5-0-cutover.md` §9,
 * L12).
 */
@Injectable()
export class AiWizardStore {
  private subject!: WizardSubject;

  private readonly profilesQuery = injectConnectionProfiles<ConnectionProfile>();
  private readonly providersQuery = injectProviders<ProviderAttachmentRow, SupportByProvider>({ select: supportByProvider });
  readonly profiles = computed(() => this.profilesQuery.data() ?? NO_PROFILES);
  readonly loadingProfiles = this.profilesQuery.isLoading;

  readonly step = signal<WizardStep>(1);
  /** Until one is picked, the default profile (else the first) is in force. */
  readonly profileId = computed(() => this.subject.pickedProfileId() || pickProfileId(this.profiles(), { lastResort: 'first' }) || '');
  readonly profile = computed(() => this.profiles().find((one) => one.id === this.profileId()) ?? null);

  readonly source = signal<DescriptionSourceType>('existing');
  readonly uploadedImage = signal<ChosenFile | null>(null);
  readonly galleryImage = signal<ChosenFile | null>(null);
  readonly uploadedDocument = signal<ChosenFile | null>(null);
  readonly visionProfileId = signal<string | null>(null);

  readonly background = signal('');
  readonly selected = signal<ReadonlySet<GeneratableField>>(new Set());
  /** What was asked for, in the order it was ticked. */
  readonly selectedFields = computed(() => [...this.selected()]);

  readonly generating = signal(false);
  readonly progress = signal<GenerationProgress>(NOTHING_YET);
  readonly generated = signal<GeneratedCharacterData | null>(null);
  private readonly actionError = signal<string | null>(null);
  readonly error = computed(
    () => this.actionError() ?? (this.profilesQuery.isError() ? 'Failed to load connection profiles' : null),
  );

  private controller: AbortController | null = null;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.controller?.abort());
  }

  /** The dialog says whose wizard this is, once, as it is made. */
  connect(subject: WizardSubject): void {
    this.subject = subject;
  }

  readonly characterId = computed(() => this.subject.characterId());
  readonly currentData = computed(() => this.subject.currentData());

  /**
   * The model reads pictures (the profile's own box) and its provider's plugin
   * sends them, the two questions the server's `profileCanReceiveAttachment` asks.
   */
  private canSee(profile: ConnectionProfile): boolean {
    return (
      profileAcceptsMimeType(profile, 'image/jpeg', []) &&
      declarationSendsImages(this.providersQuery.data()?.get(profile.provider.toUpperCase()))
    );
  }

  readonly visionProfiles = computed(() => this.profiles().filter((profile) => this.canSee(profile)));
  /** A picture was chosen and the model cannot look at one: a second model must. */
  readonly needsVisionProfile = computed(() => {
    if (this.source() !== 'upload' && this.source() !== 'gallery') return false;
    const profile = this.profile();
    return !profile || !this.canSee(profile);
  });

  /** The fields that may be asked for: the empty ones, and those there can always be more of. */
  readonly availableFields = computed((): GeneratableField[] => {
    const data = this.currentData();
    const empty = (text: string | undefined) => !text?.trim();
    const fields: GeneratableField[] = [];
    if (empty(this.subject.characterName())) fields.push('name');
    if (empty(data.title)) fields.push('title');
    if (empty(data.identity)) fields.push('identity');
    if (empty(data.description)) fields.push('description');
    if (empty(data.manifesto)) fields.push('manifesto');
    if (empty(data.personality)) fields.push('personality');
    fields.push('scenarios');
    if (empty(data.exampleDialogues)) fields.push('exampleDialogues');
    if (empty(data.firstMessage)) fields.push('firstMessage');
    if (empty(data.systemPrompt)) fields.push('systemPrompt');
    // Aliases ride along with the pronouns.
    if (!data.pronouns) fields.push('properties');
    if (this.source() !== 'skip') fields.push('physicalDescription');
    fields.push('wardrobeItems');
    return fields;
  });

  readonly canProceed = computed(() => {
    switch (this.step()) {
      case 1:
        return !!this.profileId();
      case 2: {
        const seen = !this.needsVisionProfile() || this.visionProfiles().some((profile) => profile.id === this.visionProfileId());
        switch (this.source()) {
          case 'upload':
            return !!this.uploadedImage() && seen;
          case 'gallery':
            return !!this.galleryImage() && seen;
          case 'document':
            return !!this.uploadedDocument();
          default:
            return true;
        }
      }
      case 3:
        return this.selected().size > 0;
      case 4:
        return true;
    }
  });

  /** Something here was typed, chosen or written, and closing would lose it. */
  readonly dirty = computed(
    () =>
      this.background().trim().length > 0 ||
      this.selected().size > 0 ||
      !!(this.uploadedImage() ?? this.galleryImage() ?? this.uploadedDocument()) ||
      this.generated() !== null,
  );

  move(by: 1 | -1): void {
    const next = this.step() + by;
    if (next < 1 || next > 4) return;
    this.step.set(next as WizardStep);
    this.actionError.set(null);
  }

  chooseProfile(id: string): void {
    this.subject.pickedProfileId.set(id);
  }

  chooseSource(source: DescriptionSourceType): void {
    this.source.set(source);
    if (source === 'skip') this.selected.update((fields) => new Set([...fields].filter((field) => field !== 'physicalDescription')));
  }

  toggle(field: GeneratableField): void {
    this.selected.update((fields) => {
      const next = new Set(fields);
      if (!next.delete(field)) next.add(field);
      return next;
    });
  }

  selectAll(): void {
    this.selected.set(new Set(this.availableFields()));
  }

  clearAll(): void {
    this.selected.set(new Set());
  }

  private request(): AIWizardRequest {
    const source = this.source();
    return {
      primaryProfileId: this.profileId(),
      visionProfileId: this.needsVisionProfile() ? (this.visionProfileId() ?? undefined) : undefined,
      sourceType: source,
      imageId: (source === 'upload' ? this.uploadedImage()?.id : source === 'gallery' ? this.galleryImage()?.id : undefined) || undefined,
      documentId: (source === 'document' ? this.uploadedDocument()?.id : undefined) || undefined,
      characterName: this.subject.characterName(),
      existingData: this.currentData(),
      background: this.background(),
      fieldsToGenerate: this.selectedFields(),
      characterId: this.characterId(),
    };
  }

  async generate(): Promise<void> {
    if (this.generating()) return;
    if (this.selected().size === 0) {
      this.actionError.set('Please select at least one field to generate');
      return;
    }
    this.generating.set(true);
    this.actionError.set(null);
    this.progress.set(NOTHING_YET);
    const controller = new AbortController();
    this.controller = controller;
    let finished = false;
    try {
      await postEventStream<WizardStreamEvent>(
        '/api/v1/characters?action=ai-wizard-stream',
        { body: this.request(), signal: controller.signal, failure: 'Generation failed' },
        (event) => {
          finished ||= event.type === 'done';
          this.hear(event);
        },
      );
      // The fields come whole with the last event, so without it there are none (#811).
      if (!finished && !controller.signal.aborted) throw new Error('The generation ended before it finished — do try again.');
    } catch (error) {
      if (controller.signal.aborted) return;
      const message = getErrorMessage(error, 'Generation failed');
      this.actionError.set(message);
      console.error('AI Wizard generation failed', { error: message });
    } finally {
      this.generating.set(false);
    }
  }

  private hear(event: WizardStreamEvent): void {
    const field = event.field as GeneratableField;
    switch (event.type) {
      case 'source_note':
        if (event.note) {
          const { note } = event;
          this.progress.update((now) => ({ ...now, sourceNotes: [...now.sourceNotes, note] }));
        }
        break;
      case 'field_start':
        this.progress.update((now) => ({ ...now, inFlightFields: [...now.inFlightFields, field] }));
        break;
      case 'field_complete':
        this.progress.update((now) => ({
          ...now,
          inFlightFields: now.inFlightFields.filter((one) => one !== field),
          completedFields: [...now.completedFields, field],
          snippets: { ...now.snippets, [field]: event.snippet || '' },
        }));
        break;
      case 'field_error':
        this.progress.update((now) => ({
          ...now,
          inFlightFields: now.inFlightFields.filter((one) => one !== field),
          errors: { ...now.errors, [field]: event.error || 'Generation failed' },
        }));
        break;
      case 'done':
        this.generated.set(event.fullContent ?? null);
        if (event.error) this.actionError.set(event.error);
        this.progress.update((now) => ({ ...now, inFlightFields: [], errors: event.errors || now.errors }));
        break;
    }
  }
}
