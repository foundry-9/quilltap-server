import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';

import {
  MAX_LLM_OUTPUT_CEILING,
  MAX_LLM_OUTPUT_LENGTH,
  MAX_LLM_PROMPT_LENGTH,
  MAX_MESSAGE_LENGTH,
} from '@/lib/pascal/custom-tool.types';
import type { ToolDraft } from '@/lib/pascal/tool-draft';
import { INSTANCE_RESEARCH_WARNING, RESEARCHED_CONSULT_NOTE, RESEARCH_OPTIONS } from '@/lib/ui/custom-tools/builder';
import { segmentedButtonClass } from '@/lib/ui/segmented';

import { SegmentedRadioGroup, type SegmentedOption } from '../../ui/segmented-radio-group';
import { ShownValue } from '../../ui/shown-value';
import { ToolFieldIntervention } from './intervention-toggle';
import { IssueLines } from './issue-lines';
import { WorkbenchDraft } from './workbench-draft';

const REACHES: SegmentedOption<ToolDraft['llmResearch']>[] = RESEARCH_OPTIONS.map(({ value, label, helper }) => ({
  value,
  label,
  title: helper,
}));

/** The model a run may consult, and what it is asked. The port of the oracle card of `BuilderForm`. */
@Component({
  selector: 'qt-oracle-section',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IssueLines, SegmentedRadioGroup, ShownValue, ToolFieldIntervention],
  host: { class: 'block' },
  template: `
    <section class="qt-card p-4 space-y-3">
      <div class="flex items-center justify-between">
        <h2 class="qt-card-title text-sm">The consulted oracle</h2>
        <label class="flex items-center gap-2 text-sm">
          <input #consult type="checkbox" class="qt-checkbox" [checked]="draft().llmEnabled" (change)="bench.patch({ llmEnabled: consult.checked })" />
          Consult an LLM
        </label>
      </div>

      @if (draft().llmEnabled) {
        <div class="space-y-3">
          <div>
            <span class="qt-label">Research</span>
            <qt-segmented-radio-group
              class="flex rounded overflow-hidden border qt-border-default w-fit"
              ariaLabel="Research"
              [options]="reaches"
              [value]="draft().llmResearch"
              [optionClass]="optionClass"
              (selected)="bench.patch({ llmResearch: $event })"
            />
            <p class="qt-hint mt-1">{{ researchHint() }}</p>
            @if (draft().llmResearch === 'instance') {
              <p class="qt-alert-warning text-xs mt-2" role="note">{{ warning }}</p>
            }
          </div>

          <div>
            <div class="flex items-center gap-2">
              <label for="wb-llm-prompt" class="qt-label">The question</label>
              <qt-tool-field-intervention field="llmPrompt" label="Show the oracle’s question in the hold dialog" />
            </div>
            <textarea
              #prompt
              id="wb-llm-prompt"
              rows="3"
              class="qt-textarea w-full text-sm"
              [class.qt-input-error]="promptError()"
              [value]="draft().llmPrompt"
              [attr.maxlength]="limits.prompt"
              [placeholder]="promptExample"
              (input)="bench.patch({ llmPrompt: prompt.value })"
            ></textarea>
            <p [class]="hintClass(promptError())">{{ promptError() ?? promptHint() }}</p>
            <p class="qt-hint text-right">{{ draft().llmPrompt.length }}/{{ limits.prompt }}</p>
          </div>

          <div>
            <label for="wb-llm-error" class="qt-label">When the oracle is silent</label>
            <input
              #silence
              id="wb-llm-error"
              type="text"
              class="qt-input w-full text-sm"
              [class.qt-input-error]="silenceError()"
              [value]="draft().llmErrorMessage"
              [attr.maxlength]="limits.message"
              placeholder="The wire crackles, and no answer comes."
              (input)="bench.patch({ llmErrorMessage: silence.value })"
            />
            <p [class]="hintClass(silenceError())">{{ silenceError() ?? silenceHint }}</p>
          </div>

          <div>
            <div class="flex items-center gap-2">
              <label for="wb-llm-max-output" class="qt-label">Answer cap</label>
              <qt-tool-field-intervention field="llmAnswer" label="Show the oracle’s answer in the hold dialog" />
            </div>
            <input
              #cap
              id="wb-llm-max-output"
              type="number"
              min="1"
              step="1"
              [max]="limits.ceiling"
              class="qt-input w-36 text-sm"
              [class.qt-input-error]="capError()"
              [qtShownValue]="draft().llmMaxOutput"
              [placeholder]="limits.usual"
              (input)="bench.patch({ llmMaxOutput: cap.value })"
            />
            <p [class]="hintClass(capError())">{{ capError() ?? capHint }}</p>
          </div>

          @if (warnings().length > 0) {
            <qt-issue-lines class="space-y-3" [warnings]="warnings()" />
          }
        </div>
      } @else {
        <p class="text-xs qt-text-secondary">
          Off. Enable it and every run asks a model your question — the answer becomes {{ answerRef }} in messages and a testable subject in the outcome table, with your own error line when no answer comes.
        </p>
      }
    </section>
  `,
})
export class OracleSection {
  protected readonly bench = inject(WorkbenchDraft);
  protected readonly draft = this.bench.draft;

  protected readonly reaches = REACHES;
  protected readonly optionClass = segmentedButtonClass('sm');
  protected readonly warning = INSTANCE_RESEARCH_WARNING;
  protected readonly answerRef = '{{llm}}';
  protected readonly limits = {
    prompt: MAX_LLM_PROMPT_LENGTH,
    message: MAX_MESSAGE_LENGTH,
    ceiling: MAX_LLM_OUTPUT_CEILING,
    usual: String(MAX_LLM_OUTPUT_LENGTH),
  };
  protected readonly promptExample =
    'The roll came up {{value}}. In one word, YES or NO: does the mechanism yield?';
  protected readonly silenceHint =
    'Stands in as the answer when the consult fails — your words, never the provider’s. ' +
    'The table can test for it with a “Consult succeeded” condition, and {{llm}} renders it.';
  protected readonly capHint =
    `Characters kept of the answer. Blank means ${MAX_LLM_OUTPUT_LENGTH.toLocaleString()}; ` +
    `up to ${MAX_LLM_OUTPUT_CEILING.toLocaleString()}. Keep it short for a verdict, ` +
    'or let a long-winded oracle run on — the call’s token budget follows suit.';

  protected readonly promptError = computed(() => this.bench.fault((w) => w.section === 'llm' && w.field === 'prompt'));
  protected readonly silenceError = computed(() => this.bench.fault((w) => w.section === 'llm' && w.field === 'errorMessage'));
  protected readonly capError = computed(() => this.bench.fault((w) => w.section === 'llm' && w.field === 'maxOutput'));
  protected readonly warnings = computed(() => this.bench.messages('warning', (w) => w.section === 'llm'));

  protected readonly researchHint = computed(() => {
    const reach = this.draft().llmResearch;
    const helper = RESEARCH_OPTIONS.find((option) => option.value === reach)?.helper ?? '';
    return reach === 'none' ? helper : `${helper} ${RESEARCHED_CONSULT_NOTE}`;
  });
  protected readonly promptHint = computed(
    () =>
      (this.draft().llmResearch === 'none'
        ? 'Posed to the instance’s cheap utility model after the roll, before the outcome table. '
        : 'Handed to the researcher after the roll, before the outcome table, with the conversation beside it. ') +
      'Takes {{value}}, {{roll}}, {{dice}}, {{params.name}}, and {{metadata.key}}. ' +
      'Ask for the answer shape the table means to test — a bare word, a number, a sentence.',
  );

  protected hintClass(error: string | null): string {
    return error ? 'text-xs qt-text-destructive mt-1' : 'qt-hint';
  }
}
