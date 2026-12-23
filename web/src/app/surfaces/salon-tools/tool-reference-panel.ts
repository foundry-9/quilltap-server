import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import { referenceRows, type CustomTool } from '@/lib/ui/custom-tools/run-dialog';

import { Icon } from '../../ui/icon';

/** Names as inline code, one after another (`CodeList` in React). */
@Component({
  selector: 'qt-code-list',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `@for (name of names(); track name) {<span>{{ $first ? '' : ', ' }}<code class="font-mono qt-text">{{ name }}</code></span>}`,
})
export class CodeList {
  readonly names = input.required<readonly string[]>();
}

/**
 * What a custom tool quotes, reads and may write, and whose words those are:
 * the port of `ToolReferencePanel` (`components/chat/CustomToolRunDialog.tsx`).
 * It names the vocabulary and never the odds, which the server does not send.
 * A tool that quotes and writes nothing has no panel.
 */
@Component({
  selector: 'qt-tool-reference-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CodeList, Icon],
  host: { class: 'block', '[class.hidden]': '!says()' },
  template: `
    @if (says()) {
      <details class="rounded-lg qt-border p-5" open>
        <summary class="text-sm font-medium qt-text cursor-pointer list-none flex items-center gap-2">
          <qt-icon name="info" class="w-4 h-4 qt-text-secondary flex-shrink-0" />
          What this tool can quote
        </summary>

        <p class="text-xs qt-text-secondary mt-3 leading-relaxed">
          Pascal substitutes these when he writes the outcome. They belong to the tool&rsquo;s own messages, which its author places on
          <span class="whitespace-nowrap">Pascal&rsquo;s Workbench</span> — what you type into the form above is sent exactly as written, braces and all.
        </p>

        <dl class="mt-4 space-y-3">
          @for (row of rows(); track row.placeholder) {
            <div class="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <dt><code class="text-xs font-mono qt-text">{{ row.placeholder }}</code></dt>
              <dd class="text-xs qt-text-secondary min-w-0">{{ row.meaning }}</dd>
            </div>
          }
        </dl>

        @if (missingNote(); as note) {
          <p class="text-xs qt-text-secondary mt-4 leading-relaxed">{{ note }}</p>
        }
        @if (refs()?.progress?.length) {
          <p class="text-xs qt-text-secondary mt-4 leading-relaxed">
            It consults your timed progressions: <qt-code-list [names]="refs()!.progress!" />. A progression you are not carrying simply does not match.
          </p>
        }
        @if (writes().length > 0) {
          <p class="text-xs qt-text-secondary mt-4 leading-relaxed">
            When it runs, this tool may also write: <qt-code-list [names]="writes()" />. The record of what actually changed rides with the roll itself.
          </p>
        }
        @for (line of wardrobe(); track line.lead) {
          <p class="text-xs qt-text-secondary mt-4 leading-relaxed">
            {{ line.lead }} <qt-code-list [names]="line.names" />{{ line.after }}. Only when you run it as a character — a run made as nobody dresses nobody.
          </p>
        }
        @if (refs()?.inventoryReads?.length) {
          <p class="text-xs qt-text-secondary mt-4 leading-relaxed">
            It reads the inventory for <qt-code-list [names]="refs()!.inventoryReads!" />. Run as nobody, it finds no inventory at all.
          </p>
        }
        @if (refs()?.inventoryAggregates?.length) {
          <p class="text-xs qt-text-secondary mt-4 leading-relaxed">
            It takes stock of everything they carry, reading <qt-code-list [names]="refs()!.inventoryAggregates!" />. Run as nobody, it finds no inventory at all.
          </p>
        }
        @for (line of inventory(); track line.lead) {
          <p class="text-xs qt-text-secondary mt-4 leading-relaxed">
            {{ line.lead }} <qt-code-list [names]="line.names" />. Only when you run it as a character — a run made as nobody carries nothing.
          </p>
        }
      </details>
    }
  `,
})
export class ToolReferencePanel {
  readonly tool = input.required<CustomTool>();

  protected readonly refs = computed(() => this.tool().references);
  protected readonly rows = computed(() => referenceRows(this.tool()));
  /** What it changes is another claim than what it reads, and has a sentence of its own. */
  protected readonly writes = computed(() => {
    const refs = this.refs();
    return [
      ...(refs?.stateWrites ?? []).map((path) => `state.${path}`),
      ...(refs?.metadataWrites ?? []).map((key) => `metadata.${key}`),
      ...(refs?.progressWrites ?? []).map((id) => `progress.${id}`),
    ];
  });
  protected readonly wardrobe = computed(() => {
    const refs = this.refs();
    const slots = refs?.clearsSlots ?? [];
    return [
      { lead: 'It may dress the running character in', names: refs?.wears ?? [], after: '' },
      { lead: 'It may undress them of', names: refs?.takesOff ?? [], after: '' },
      { lead: 'It may clear their', names: slots, after: slots.length > 1 ? ' slots' : ' slot' },
    ].filter((line) => line.names.length > 0);
  });
  protected readonly inventory = computed(() => {
    const refs = this.refs();
    return [
      { lead: 'It may equip the running character with', names: refs?.equips ?? [] },
      { lead: 'It may unequip them of', names: refs?.unequips ?? [] },
      { lead: 'It may pick up for them', names: refs?.picksUp ?? [] },
    ].filter((line) => line.names.length > 0);
  });
  protected readonly says = computed(() => {
    const refs = this.refs();
    return [
      this.rows(),
      this.writes(),
      refs?.progress ?? [],
      this.wardrobe(),
      refs?.inventoryReads ?? [],
      refs?.inventoryAggregates ?? [],
      this.inventory(),
    ].some((part) => part.length > 0);
  });
  protected readonly missingNote = computed(() => {
    const readsMetadata = !!this.refs()?.metadata.length;
    const readsState = !!this.refs()?.state.length;
    if (readsMetadata && readsState) {
      return 'This tool also reads the character sheet and the story state above — a key or path that is missing simply leaves its placeholder standing.';
    }
    if (readsMetadata) return 'A metadata key the character does not have simply leaves its placeholder standing.';
    return readsState ? 'A state path that has never been set simply leaves its placeholder standing.' : null;
  });
}
