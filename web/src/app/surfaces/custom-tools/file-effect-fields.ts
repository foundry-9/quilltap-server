import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import { MAX_FILE_FOLDER_LENGTH, MAX_MESSAGE_LENGTH, type FileEffectStore } from '@/lib/pascal/custom-tool.types';
import type { DraftFileGesture } from '@/lib/pascal/tool-draft';
import { FILE_STORES, type FileEffectField } from '@/lib/ui/custom-tools/effects';

import { takenChoice } from '../../ui/taken-choice';

/** A filing: which store, a folder in it, and templates for the title and the content. The port of `FileEffectFields`. */
@Component({
  selector: 'qt-file-effect-fields',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block space-y-2 text-sm' },
  template: `
    <div class="flex items-center gap-2 flex-wrap">
      <label [attr.for]="id() + 'store'">Store</label>
      <select #store [id]="id() + 'store'" class="qt-select qt-select-sm" (change)="setStore(store)">
        @for (one of stores; track one.value) {
          <option [value]="one.value" [selected]="one.value === gesture().store">{{ one.label }}</option>
        }
      </select>
      <label [attr.for]="id() + 'folder'">Folder</label>
      <input
        #folder
        type="text"
        class="qt-input flex-1 min-w-48"
        [class.qt-input-error]="faults().has('folder')"
        [id]="id() + 'folder'"
        [value]="gesture().folder"
        [attr.maxlength]="longestFolder"
        placeholder="Archive Answers"
        (input)="changed.emit({ folder: folder.value })"
      />
    </div>
    <div class="flex flex-col gap-1">
      <label [attr.for]="id() + 'title'">Title</label>
      <input
        #title
        type="text"
        class="qt-input w-full"
        [class.qt-input-error]="faults().has('title')"
        [id]="id() + 'title'"
        [value]="gesture().title"
        [attr.maxlength]="longest"
        [placeholder]="titleExample"
        (input)="changed.emit({ title: title.value })"
      />
    </div>
    <div class="flex flex-col gap-1">
      <label [attr.for]="id() + 'content'">Content</label>
      <textarea
        #content
        rows="4"
        class="qt-textarea w-full"
        [class.qt-input-error]="faults().has('content')"
        [id]="id() + 'content'"
        [value]="gesture().content"
        [attr.maxlength]="longest"
        [placeholder]="answer"
        (input)="changed.emit({ content: content.value })"
      ></textarea>
    </div>
    <p class="qt-hint">
      One document per run, filed in Markdown. The folder is written literally — no placeholders — and made if it is missing; the title and content are templates like a log line, and {{ answer }} files the oracle’s answer. The house names the file itself, from the date and the title, and never overwrites a thing.
    </p>
  `,
})
export class FileEffectFields {
  readonly effectId = input.required<string>();
  readonly gesture = input.required<DraftFileGesture>();
  /** The fields a fault names. */
  readonly faults = input.required<ReadonlySet<FileEffectField>>();
  readonly changed = output<Partial<DraftFileGesture>>();

  protected readonly stores = FILE_STORES;
  protected readonly longest = MAX_MESSAGE_LENGTH;
  protected readonly longestFolder = MAX_FILE_FOLDER_LENGTH;
  protected readonly titleExample = '{{params.question}}';
  protected readonly answer = '{{llm}}';
  protected readonly id = computed(() => `wb-effect-${this.effectId()}-file-`);

  protected setStore(select: HTMLSelectElement): void {
    this.changed.emit({ store: takenChoice(select, this.gesture().store) as FileEffectStore });
  }
}
