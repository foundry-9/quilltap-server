import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { QueryClient, injectQuery } from '@tanstack/angular-query';

import type { MountFileWrittenResponse } from '@/lib/api/contract/responses/mount-points';
import { buildMountFileItemUrl } from '@/lib/files/mount-file-url';
import { TOOLS_FOLDER, TOOL_FILE_SUFFIX, displayTitle, formatDefinitionIssues } from '@/lib/pascal/custom-tool.types';
import { draftFromDefinition, newDraft, parseDefinitionText, serializeDraft } from '@/lib/pascal/tool-draft';
import { ApiFetchError, apiFetch, isStoreShutAnswer } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import { assessJsonText } from '@/lib/ui/custom-tools/definition-text';
import { segmentedButtonClass } from '@/lib/ui/segmented';
import { entityTabTitle } from '@/lib/workspace/tab-meta';

import { DialogService } from '../../ui/dialog.service';
import { Icon } from '../../ui/icon';
import { Modal, ModalTitle } from '../../ui/modal';
import { SegmentedRadioGroup, type SegmentedOption } from '../../ui/segmented-radio-group';
import { ToastService } from '../../ui/toast.service';
import { tabCloseGuard, tabTitle } from '../../workspace/workspace-tab';
import { BuilderForm } from './builder-form';
import { DestinationPicker, type PickedDestination } from './destination-picker';
import { OutcomesSection } from './outcomes-section';
import { ProvingBench } from './proving-bench';
import { SideEffectsSection } from './side-effects-section';
import { WorkbenchDraft } from './workbench-draft';
import { workbenchError } from './workbench-words';

/** A definition's file, in its store. */
export interface DefinitionPlace {
  mountPointId: string;
  path: string;
}

/** What a new definition begins with: the store it is headed for, or another's text. */
export interface NewDefinition {
  mountPointId?: string;
  template?: string;
}

interface FileEnvelope {
  content: string;
  mtime: number;
}

/** The definition as a save takes it. */
interface Taken {
  content: string;
  name: string | null;
  /** The count of changes it holds; any after it are still to be saved. */
  changes: number;
}

/** How long the text rests before the list of its faults is made again. */
const ASSESS_AFTER_MS = 300;
/** How long the row a roll landed on stays lit. */
const LIT_FOR_MS = 1600;

const fileOf = (name: string | null): string => `${TOOLS_FOLDER}/${name ?? 'contrivance'}${TOOL_FILE_SUFFIX}`;
const wordsFor = (error: unknown): string => workbenchError(error, 'Something went sideways at the bench.');

/** Whether the server refused a save because the file is not as it was when it was read, and not because its store is frozen. */
function hasMoved(error: unknown): boolean {
  return !isStoreShutAnswer(error) && error instanceof ApiFetchError && error.status === 409 && (error.info as { code?: unknown } | undefined)?.code === 'CONFLICT';
}

/**
 * One definition on the Workbench: the form, or its file as text, beside the
 * proving bench.
 *
 * Nothing invalid is written, but for a file that was already broken, which may
 * be saved broken again when the person says so. A save takes the definition as
 * it stood when Save was pressed, and what is typed meanwhile stays unsaved:
 * the fields are not shut for it.
 */
@Component({
  selector: 'qt-workbench-editor',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [BuilderForm, DestinationPicker, Icon, Modal, ModalTitle, OutcomesSection, ProvingBench, SegmentedRadioGroup, SideEffectsSection],
  providers: [WorkbenchDraft],
  host: { class: 'contents' },
  template: `
    @if (!ready()) {
      @if (file.error(); as error) {
        <div class="p-6 space-y-2">
          <p class="text-sm qt-text-destructive">{{ wordsFor(error) }}</p>
          <button type="button" class="qt-button qt-button-secondary" (click)="left.emit()">Back to the library</button>
        </div>
      } @else {
        <div class="p-6 text-sm qt-text-secondary">Fetching the card from its store…</div>
      }
    } @else {
      <div class="h-full overflow-y-auto">
        <div class="max-w-6xl mx-auto p-4 space-y-3">
          <div class="flex items-center gap-3 flex-wrap">
            <button type="button" class="qt-button qt-button-ghost qt-button-sm" (click)="leave()"><qt-icon name="arrow-left" class="w-4 h-4" /> Library</button>
            <div class="min-w-0">
              <h1 class="qt-card-title text-base truncate">{{ heading() }}@if (dirty()) {<span class="qt-text-secondary" title="Unsaved changes"> •</span>}</h1>
              <p class="text-xs qt-text-secondary truncate">{{ place()?.path ?? 'unsaved — Pascal has nowhere to keep it yet' }}</p>
            </div>

            <div class="ml-auto flex items-center gap-2">
              <qt-segmented-radio-group
                class="flex rounded overflow-hidden border qt-border-default"
                ariaLabel="Editor mode"
                [options]="modes()"
                [value]="mode()"
                [optionClass]="optionClass"
                (selected)="setMode($event)"
              />
              <button
                type="button"
                class="qt-button qt-button-ghost qt-button-sm"
                [attr.aria-pressed]="benchOpen()"
                [attr.title]="benchWords()"
                [attr.aria-label]="benchWords()"
                (click)="benchOpen.set(!benchOpen())"
              ><qt-icon name="dice" class="w-4 h-4" /></button>
              <button
                type="button"
                class="qt-button qt-button-primary qt-button-sm"
                [disabled]="blocked() || saving()"
                [attr.title]="blocked() ? 'The draft has errors to resolve first' : null"
                (click)="save()"
              >{{ saving() ? 'Saving…' : 'Save' }}</button>
              <button
                type="button"
                class="qt-button qt-button-secondary qt-button-sm"
                [disabled]="blocked() || saving()"
                title="Write a copy to another store; the original stays put"
                (click)="picking.set(true)"
              >Save As…</button>
            </div>
          </div>

          @if (repairReason(); as reason) {
            <div class="qt-card p-3 border qt-input-error space-y-1">
              <p class="text-sm"><strong>Repair mode.</strong> This card would not read, so the form is off the table until it validates.</p>
              <p class="text-xs qt-text-destructive">{{ reason }}</p>
            </div>
          }

          <div class="flex gap-4 items-start">
            <div class="flex-1 min-w-0 space-y-4">
              @if (mode() === 'form') {
                <qt-builder-form />
                <qt-side-effects-section />
                <qt-outcomes-section />
              } @else {
                <div class="space-y-2">
                  <textarea
                    #json
                    rows="28"
                    class="qt-textarea w-full font-mono text-xs"
                    [value]="text()"
                    aria-label="Definition JSON"
                    spellcheck="false"
                    (input)="type(json.value)"
                  ></textarea>
                  @if (faults().length > 0) {
                    <div class="qt-card p-2 space-y-1">
                      @for (fault of faults(); track $index) {
                        <p class="text-xs qt-text-destructive">{{ fault }}</p>
                      }
                    </div>
                  }
                </div>
              }
              @if (unknownKeys(); as keys) {
                <p class="text-xs qt-text-secondary">Carries keys this build doesn’t know: {{ keys }} — they’ll be kept as-is.</p>
              }
            </div>

            <!-- Put out of sight, not away: a sheet typed on the bench is there when it is shown again. -->
            @if (bench.loaded()) {
              <div class="w-80 flex-shrink-0 sticky top-0" [class.hidden]="!benchOpen() || mode() === 'json'">
                <qt-proving-bench (matched)="light($event)" />
              </div>
            }
          </div>
        </div>
      </div>

      @if (picking()) {
        <qt-destination-picker
          [toolName]="currentName() ?? ''"
          [initialMountPointId]="create()?.mountPointId ?? null"
          (picked)="fileIn($event)"
          (cancelled)="picking.set(false)"
          (existingAsked)="openExisting($event)"
        />
      }

      @if (moved() && place(); as here) {
        <!-- Dismissed, the draft is as it was; the next save meets the same question. -->
        <qt-modal
          [headerless]="true"
          role="alertdialog"
          maxWidth="md"
          dialogClass="w-full"
          bodyClass="p-4 space-y-3"
          [busy]="saving()"
          [dirty]="false"
          (closed)="moved.set(false)"
        >
          <qt-modal-title class="*:mb-3" titleClass="qt-card-title text-base">The file has moved under your hand</qt-modal-title>
          <p class="text-sm">{{ here.path }} was changed by someone else since you opened it. Take theirs, or press yours?</p>
          <div class="flex justify-end gap-2">
            <button type="button" class="qt-button qt-button-secondary" [disabled]="saving()" (click)="takeTheirs()">Reload theirs</button>
            <button type="button" class="qt-button qt-button-destructive" [disabled]="saving()" (click)="write(here, true)">Overwrite with mine</button>
          </div>
        </qt-modal>
      }
    }
  `,
})
export class WorkbenchEditor {
  /** A file to open. Without one the definition is new. */
  readonly source = input<DefinitionPlace>();
  readonly create = input<NewDefinition>();
  /** Back to the library. */
  readonly left = output<void>();
  /** Open another definition in this one's place. */
  readonly otherAsked = output<DefinitionPlace>();

  protected readonly bench = inject(WorkbenchDraft);
  private readonly queryClient = inject(QueryClient);
  private readonly dialogs = inject(DialogService);
  private readonly toasts = inject(ToastService);

  protected readonly wordsFor = wordsFor;
  protected readonly optionClass = segmentedButtonClass('sm');

  /** The definition is in hand. Until then nothing can be typed. */
  protected readonly ready = signal(false);
  protected readonly place = signal<DefinitionPlace | null>(null);
  private mtime: number | null = null;
  /** The name the file was last read or saved under. */
  private readonly savedName = signal<string | null>(null);
  protected readonly mode = signal<'form' | 'json'>('form');
  protected readonly text = signal('');
  /** Why a file that will not read is open as text. */
  protected readonly repairReason = signal<string | null>(null);
  protected readonly benchOpen = signal(true);
  protected readonly benchWords = computed(() => (this.benchOpen() ? 'Hide the proving bench' : 'Show the proving bench'));
  protected readonly picking = signal(false);
  /** The file was changed elsewhere since it was read, and the person has not said whose to keep. */
  protected readonly moved = signal(false);
  protected readonly saving = signal(false);

  private readonly savedChanges = signal(0);
  protected readonly dirty = computed(() => this.bench.changes() !== this.savedChanges());

  /**
   * Read once, for the file as it is now: another tab may have left an older
   * copy in the cache. Not read again after, when a save says the tools have
   * changed: the editor would ask for a file it has itself just renamed, and
   * put "not found" where the form was.
   */
  protected readonly file = injectQuery(() => {
    const source = this.source() ?? null;
    return {
      queryKey: queryKeys.customTools.file(source),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        apiFetch<FileEnvelope>(buildMountFileItemUrl(source!.mountPointId, source!.path), { signal }),
      enabled: source !== null && !this.ready(),
      staleTime: 0,
      gcTime: 0,
    };
  });

  /** The text as last judged: a moment behind the typing. Save judges it as it stands (#315). */
  private readonly restedText = signal('');
  private rest: ReturnType<typeof setTimeout> | undefined;
  private readonly verdict = computed(() => (this.mode() === 'json' ? assessJsonText(this.restedText()) : null));
  protected readonly faults = computed(() => this.verdict()?.issues ?? []);
  protected readonly unknownKeys = computed(() => {
    const keys = this.verdict() ? this.verdict()!.valid && this.verdict()!.unknownKeys : this.bench.draft().unknownKeys.map(([key]) => key);
    return keys && keys.length > 0 ? keys.map((key) => '`' + key + '`').join(', ') : null;
  });

  protected readonly blocked = computed(() => {
    const verdict = this.verdict();
    return verdict ? !verdict.valid && this.repairReason() === null : !this.bench.valid();
  });

  protected readonly modes = computed<SegmentedOption<'form' | 'json'>[]>(() => {
    const verdict = this.verdict();
    return [
      {
        value: 'form',
        label: 'Form',
        disabled: verdict !== null && !verdict.valid,
        title: verdict && !verdict.valid ? (verdict.issues[0] ?? 'The JSON must validate before the form can hold it') : undefined,
      },
      { value: 'json', label: 'JSON' },
    ];
  });

  protected readonly heading = computed(() => {
    if (this.mode() === 'json') return this.place()?.path ?? 'A new contrivance';
    const { name, title } = this.bench.draft();
    return name || title ? displayTitle({ name: name || 'contrivance', title: title || undefined }) : 'A new contrivance';
  });

  constructor() {
    tabTitle(() => entityTabTitle('custom-tools', this.savedName()));
    tabCloseGuard(() => this.mayLeave());

    effect(() => {
      const source = this.source();
      const { template, mountPointId } = this.create() ?? {};
      const read = source && this.file.isFetchedAfterMount() ? this.file.data() : undefined;
      untracked(() => {
        if (this.ready()) return;
        if (source) {
          if (!read) return;
          this.settleIn(source);
          this.open(read.content, read.mtime);
        } else {
          this.bench.headedFor.set(mountPointId ?? null);
          if (template === undefined) this.bench.load(newDraft());
          else {
            this.open(template, null);
            this.savedName.set(null);
          }
        }
        this.ready.set(true);
      });
    });
    inject(DestroyRef).onDestroy(() => clearTimeout(this.rest));
    effect((onCleanup) => {
      if (this.bench.litOutcomeId() === null) return;
      const timer = setTimeout(() => this.bench.litOutcomeId.set(null), LIT_FOR_MS);
      onCleanup(() => clearTimeout(timer));
    });
  }

  /** Whether what is here may be left behind: asked of the person when it is not saved. */
  async mayLeave(): Promise<boolean> {
    if (!this.dirty()) return true;
    return this.dialogs.confirm({
      body: 'Leave the workbench? Unsaved changes will be lost.',
      confirmLabel: 'Discard changes',
      cancelLabel: 'Keep editing',
      tone: 'danger',
    });
  }

  protected async leave(): Promise<void> {
    if (await this.mayLeave()) this.left.emit();
  }

  /** Takes a file's text in hand: as a form, or as text to be mended where it will not read. */
  private open(content: string, mtime: number | null): void {
    const parsed = parseDefinitionText(content);
    const draft = parsed.ok ? draftFromDefinition(parsed.raw) : null;
    this.show(content);
    this.mtime = mtime;
    this.savedChanges.set(this.bench.changes());
    this.bench.load(draft);
    this.mode.set(draft ? 'form' : 'json');
    if (parsed.ok) this.savedName.set(parsed.definition.name);
    this.repairReason.set(
      parsed.ok ? null : parsed.stage === 'json' ? `This file is not valid JSON: ${parsed.reason}` : formatDefinitionIssues(parsed.error),
    );
  }

  private settleIn(place: DefinitionPlace): void {
    this.place.set(place);
    this.bench.keptIn.set(place.mountPointId);
  }

  /** Puts text in the box that nobody typed, so it is judged at once. */
  private show(text: string): void {
    clearTimeout(this.rest);
    this.text.set(text);
    this.restedText.set(text);
  }

  protected type(text: string): void {
    this.text.set(text);
    clearTimeout(this.rest);
    this.rest = setTimeout(() => this.restedText.set(text), ASSESS_AFTER_MS);
    this.bench.changes.update((count) => count + 1);
  }

  protected setMode(mode: 'form' | 'json'): void {
    if (mode === this.mode()) return;
    if (mode === 'json') {
      this.show(serializeDraft(this.bench.draft()));
      this.mode.set('json');
      return;
    }
    const parsed = parseDefinitionText(this.text());
    const draft = parsed.ok ? draftFromDefinition(parsed.raw) : null;
    if (!draft) return;
    this.bench.load(draft);
    this.repairReason.set(null);
    this.mode.set('form');
  }

  protected light(outcomeId: string | null): void {
    this.bench.litOutcomeId.set(outcomeId);
  }

  /** The name the definition would be saved under; none while its text will not read. */
  protected currentName(): string | null {
    if (this.mode() === 'form') return this.bench.draft().name;
    const parsed = parseDefinitionText(this.text());
    return parsed.ok ? parsed.definition.name : null;
  }

  // -- Saving -------------------------------------------------------------------

  /** Text is written as it was typed; only the form's is laid out afresh. */
  private content(): string {
    return this.mode() === 'form' ? serializeDraft(this.bench.draft()) : this.text();
  }

  protected async save(): Promise<void> {
    if (this.saving()) return;
    const verdict = this.mode() === 'json' ? assessJsonText(this.text()) : null;
    if (verdict ? !verdict.valid && this.repairReason() === null : !this.bench.valid()) return;
    if (verdict && !verdict.valid) {
      const confirmed = await this.dialogs.confirm({
        body: 'Save it broken? It will stay off the table until it validates.',
        confirmLabel: 'Save anyway',
      });
      if (!confirmed) return;
    }

    const place = this.place();
    if (!place) {
      this.picking.set(true);
      return;
    }
    const name = this.currentName();
    const renamed = fileOf(name);
    if (name && this.savedName() && name !== this.savedName() && place.path !== renamed) {
      // The message names its buttons, so they are OK and Cancel.
      const answer = await this.dialogs.alert(
        `The name is now "${name}". Also rename the file to ${renamed}?\n\n` +
          'OK renames the file to match; Cancel keeps the current filename.',
        ['Cancel', 'OK'],
      );
      if (answer === 'OK' && (await this.saveRenamed(place, renamed))) return;
    }
    await this.write(place);
  }

  /** Writes the definition to a file, over the one it was read from or as a new one. */
  protected async write(to: DefinitionPlace, force = false): Promise<void> {
    if (this.saving()) return;
    const place = this.place();
    const own = place?.mountPointId === to.mountPointId && place.path === to.path;
    this.saving.set(true);
    try {
      await this.put(to, own ? this.mtime : null, force);
      this.toasts.success('Pascal has filed the contrivance.');
    } catch (error) {
      if (own && hasMoved(error)) this.moved.set(true);
      else this.toasts.error(wordsFor(error));
    } finally {
      this.saving.set(false);
    }
  }

  /** Keeps a new definition, or a copy of this one, in a store chosen for it. */
  protected async fileIn(store: PickedDestination): Promise<void> {
    if (this.saving()) return;
    const to = { mountPointId: store.mountPointId, path: fileOf(this.currentName()) };
    this.saving.set(true);
    try {
      if (await this.exists(to)) {
        this.toasts.error(`${store.mountName} already holds ${to.path} — rename this contrivance first.`);
        return;
      }
    } catch (error) {
      this.toasts.error(wordsFor(error));
      return;
    } finally {
      this.saving.set(false);
    }
    this.picking.set(false);
    await this.write(to);
  }

  /**
   * Gives the file its new name, then writes the definition over it. The file
   * is renamed, not written anew and deleted, so a chat it is attached to
   * keeps it. When the write fails the editor stands at the renamed file, with
   * its changes still to be saved. False when the file is to be saved where it
   * is after all.
   */
  private async saveRenamed(from: DefinitionPlace, path: string): Promise<boolean> {
    const to = { mountPointId: from.mountPointId, path };
    const taken = this.taken();
    this.saving.set(true);
    try {
      if (await this.exists(to)) {
        this.toasts.error(`${path} already exists in this store; the file keeps its name.`);
        return false;
      }
      // The file is about to be written over, so a change made to it elsewhere is asked about first (#319).
      const current = await this.read(from);
      if (this.mtime !== null && current.mtime !== this.mtime) {
        this.moved.set(true);
        return true;
      }
      await this.rename(from, to);
      this.settleIn(to);
      this.refresh();
      // A rename may change the file's time, so the time alone does not say whether anyone wrote to it.
      const renamed = await this.read(to);
      if (renamed.content !== current.content) {
        this.moved.set(true);
        return true;
      }
      this.mtime = renamed.mtime;
      await this.put(to, this.mtime, false, taken);
      this.toasts.success('Filed under its new name.');
    } catch (error) {
      if (this.place()?.path === path && hasMoved(error)) this.moved.set(true);
      else this.toasts.error(wordsFor(error));
    } finally {
      this.saving.set(false);
    }
    return true;
  }

  /** Renames a file. An answer lost on the way is no failure when the file is found under its new name. */
  private async rename(from: DefinitionPlace, to: DefinitionPlace): Promise<void> {
    try {
      await apiFetch(buildMountFileItemUrl(from.mountPointId, from.path), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rename: to.path }),
      });
    } catch (error) {
      const went = async () => !(await this.exists(from)) && (await this.exists(to));
      if (!(await went().catch(() => false))) throw error;
    }
  }

  private taken(): Taken {
    return { content: this.content(), name: this.currentName(), changes: this.bench.changes() };
  }

  /** The one write. What was typed since the definition was taken is still to be saved. */
  private async put(to: DefinitionPlace, expectedMtime: number | null, force: boolean, { content, name, changes } = this.taken()): Promise<void> {
    const mended = parseDefinitionText(content).ok;
    const guarded = expectedMtime !== null && !force;
    const result = await apiFetch<MountFileWrittenResponse>(buildMountFileItemUrl(to.mountPointId, to.path), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        content,
        // A file that is there is only written over when `force` says so; the
        // time it was read at still has the server look before it does.
        ...(guarded && { expected_mtime: expectedMtime }),
        ...((guarded || force) && { force: true }),
      }),
    });
    this.settleIn(to);
    this.mtime = result.mtime;
    this.savedName.set(name);
    this.savedChanges.set(changes);
    if (mended) this.repairReason.set(null);
    this.moved.set(false);
    this.refresh();
  }

  private refresh(): void {
    void this.queryClient.invalidateQueries({ queryKey: queryKeys.customTools.all });
  }

  private read({ mountPointId, path }: DefinitionPlace): Promise<FileEnvelope> {
    return apiFetch<FileEnvelope>(buildMountFileItemUrl(mountPointId, path));
  }

  private async exists({ mountPointId, path }: DefinitionPlace): Promise<boolean> {
    try {
      await this.read({ mountPointId, path });
      return true;
    } catch (error) {
      if (error instanceof ApiFetchError && error.status === 404) return false;
      throw error;
    }
  }

  protected async takeTheirs(): Promise<void> {
    const place = this.place();
    if (!place) return;
    try {
      const fresh = await this.read(place);
      this.open(fresh.content, fresh.mtime);
      this.moved.set(false);
    } catch (error) {
      this.toasts.error(wordsFor(error));
    }
  }

  /** Opens the definition a store already has by this name, in place of this one. */
  protected async openExisting(mountPointId: string): Promise<void> {
    const path = fileOf(this.currentName());
    this.picking.set(false);
    if (await this.mayLeave()) this.otherAsked.emit({ mountPointId, path });
  }
}
