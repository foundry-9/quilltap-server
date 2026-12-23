import { ChangeDetectionStrategy, Component, ElementRef, afterNextRender, computed, inject, input, Injector, output, viewChild } from '@angular/core';

import { MAX_MESSAGE_LENGTH, PLACEHOLDER_PATTERN } from '@/lib/pascal/custom-tool.types';
import { firstTestedKey } from '@/lib/ui/custom-tools/conditions';

import { DialogService } from '../../ui/dialog.service';
import { ItemActionMenu, type MenuEntryLike } from '../item-browser/item-action-menu';
import { WorkbenchDraft } from './workbench-draft';

/** What Pascal says when a row wins, and the menu of what he can put in it. The port of `MessageEditor` in `OutcomesSection`. */
@Component({
  selector: 'qt-outcome-message-editor',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ItemActionMenu],
  host: { class: 'block space-y-1' },
  template: `
    <div class="relative">
      <textarea
        #box
        rows="2"
        class="qt-textarea w-full text-sm"
        [value]="message()"
        [attr.maxlength]="longest"
        placeholder="What Pascal announces when this row wins…"
        aria-label="Outcome message"
        (input)="changed.emit(box.value)"
      ></textarea>
      <div class="absolute top-1 right-1">
        <qt-item-action-menu label="Insert value" minWidthClass="w-52" [trigger]="trigger" [entries]="entries()" />
      </div>
    </div>
    <div class="flex items-center gap-1 flex-wrap">
      @for (placeholder of placeholders(); track $index) {
        <code class="qt-badge qt-badge-outline font-mono">{{ placeholder }}</code>
      }
      <span class="text-xs qt-text-secondary ml-auto">{{ message().length }}/{{ longest }}</span>
    </div>
  `,
})
export class MessageEditor {
  readonly message = input.required<string>();
  readonly changed = output<string>();

  private readonly bench = inject(WorkbenchDraft);
  private readonly dialogs = inject(DialogService);
  private readonly injector = inject(Injector);
  private readonly box = viewChild.required<ElementRef<HTMLTextAreaElement>>('box');

  protected readonly longest = MAX_MESSAGE_LENGTH;
  protected readonly trigger = { content: 'Insert value ▾', className: 'qt-button qt-button-ghost qt-button-sm' };
  protected readonly placeholders = computed(() => [...this.message().matchAll(PLACEHOLDER_PATTERN)].map((match) => match[0]));

  protected readonly entries = computed<MenuEntryLike[]>(() => {
    const { llmEnabled, parameters, rollForm } = this.bench.draft();
    const entry = (key: string, label: string, text: string) => ({ key, label, onSelect: () => this.insert(text) });
    return [
      entry('value', 'Value', '{{value}}'),
      entry('roll', 'Raw roll', '{{roll}}'),
      rollForm === 'dice' && entry('dice', 'Dice breakdown', '{{dice}}'),
      ...parameters.filter((p) => p.name).map((p) => entry(`param-${p.id}`, `Parameter: ${p.name}`, `{{params.${p.name}}}`)),
      entry('character', 'Character name', '{{character}}'),
      { key: 'metadata', label: 'Metadata key…', onSelect: () => void this.insertKey('metadata') },
      { key: 'progress', label: 'Progress field…', onSelect: () => void this.insertKey('progress') },
      entry('now', 'Now (epoch ms)', '{{now}}'),
      llmEnabled && entry('llm', 'Consult answer', '{{llm}}'),
    ];
  });

  private async insertKey(kind: 'metadata' | 'progress'): Promise<void> {
    const suggested = firstTestedKey(this.bench.draft(), kind);
    const key = (
      await (kind === 'metadata'
        ? this.dialogs.prompt('Metadata key to render (any non-empty string):', suggested ?? '')
        : this.dialogs.prompt('Progress field to render, as "<progression id>.<field>":', suggested ?? 'cannon.percent'))
    )?.trim();
    if (key) this.insert(`{{${kind}.${key}}}`);
  }

  /** Puts `text` where the caret was left, and the caret after it. */
  private insert(text: string): void {
    const box = this.box().nativeElement;
    const { selectionStart: start, selectionEnd: end, value } = box;
    const next = value.slice(0, start) + text + value.slice(end);
    this.changed.emit(next);
    afterNextRender(
      () => {
        box.focus();
        box.setSelectionRange(start + text.length, start + text.length);
      },
      { injector: this.injector },
    );
  }
}
