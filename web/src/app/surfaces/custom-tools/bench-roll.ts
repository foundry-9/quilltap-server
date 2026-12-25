import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import { displayTitle } from '@/lib/pascal/custom-tool.types';
import { formatValue } from '@/lib/pascal/expressions';
import type { ToolGateVerdict } from '@/lib/pascal/tool-gate';
import { formatSlotLabels } from '@/lib/schemas/wardrobe.types';
import {
  FILE_STORE_LABEL,
  RESEARCH_REACH_LABEL,
  describeBenchGesture,
  describeBenchInventoryGesture,
  gestureVerb,
  type BenchRoll,
} from '@/lib/ui/custom-tools/bench';
import { wardrobeOriginLabel } from '@/lib/wardrobe/wardrobe-container';

import { ItemThumbnail } from '../item-browser/item-thumbnail';

/** One line of what a run would have done. */
interface EffectLine {
  text: string;
  /** The piece it found, whose picture stands before its title. */
  piece?: { title: string; imageFileId: string | null | undefined; after: string };
  /** What the bench would have made of it. */
  fate?: string;
}

type Effect = NonNullable<BenchRoll['effects']>[number];

/** The lines of one effect. With somebody in the chair, a change of outfit says of each piece whether it was found. */
function linesOf(effect: Effect, roll: BenchRoll): EffectLine[] {
  if ('target' in effect) return [{ text: `→ ${effect.target.raw} = ${JSON.stringify(effect.value)}`, fate: '(would write)' }];
  if ('inventory' in effect) return [{ text: `→ inventory: ${describeBenchInventoryGesture(effect.inventory)}`, fate: '(would attempt)' }];
  if ('log' in effect) return [{ text: `→ log: ${JSON.stringify(effect.log)}`, fate: '(would write)' }];
  if ('file' in effect) {
    const { store, folder, title } = effect.file;
    return [{ text: `→ file into ${FILE_STORE_LABEL[store]} / ${folder}: ${JSON.stringify(title)}`, fate: '(would file)' }];
  }
  if (!('wardrobe' in effect)) return [{ text: `· effect ${effect.index + 1} skipped: ${effect.skipped}` }];

  const gesture = effect.wardrobe;
  const resolution = roll.wardrobeResolution?.find((entry) => entry.index === effect.index);
  if (!resolution || gesture.action === 'clear_slot') {
    return [{ text: `→ wardrobe: ${describeBenchGesture(gesture)}`, fate: '(would attempt)' }];
  }
  const { verb, suffix } = gestureVerb(gesture);
  return resolution.items.map((entry): EffectLine => {
    if (entry.found) {
      const { title, imageFileId, origin, types } = entry.found;
      const detail = [formatSlotLabels(types), wardrobeOriginLabel(origin)].filter(Boolean).join(' · ');
      return { text: `→ wardrobe: ${verb}`, piece: { title, imageFileId, after: `${detail ? ` (${detail})` : ''}${suffix}` }, fate: '(would apply)' };
    }
    const chair = roll.chairName ? `${roll.chairName}’s` : 'the chair’s';
    const why = entry.reason === 'not_found' ? `not in ${chair} reach` : entry.message;
    return { text: `→ wardrobe: ${verb} “${entry.ref}”${suffix} — ${why}`, fate: '(would skip)' };
  });
}

/**
 * A bench roll, drawn as the Salon would announce it, and under it what the
 * Salon never shows: the raw draw, the row that won, the sheet it read, and its
 * effects, which are worked out and never applied.
 */
@Component({
  selector: 'qt-bench-roll',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ItemThumbnail],
  host: { class: 'block' },
  template: `
    @let dealt = roll();
    <div class="qt-pascal-result text-sm py-1" [class]="tone()">
      @if (earlier()) {
        <p class="text-xs qt-text-secondary italic">An earlier roll</p>
      }
      <p>🎲 <strong>{{ heading() }}</strong></p>
      <p>{{ dealt.message }}</p>
      @if (dealt.diceBreakdown) {
        <p class="text-xs qt-text-secondary font-mono">{{ dealt.diceBreakdown }}</p>
      }
      @if (dealt.visibility === 'whisper') {
        <p class="text-xs qt-text-secondary italic">whispered</p>
      }
      <p class="text-xs qt-text-secondary font-mono">{{ reckoning() }}</p>
      @if (consult(); as words) {
        <p class="text-xs qt-text-secondary font-mono">{{ words }}</p>
      }
      @if (lines(); as lines) {
        <div class="text-xs qt-text-secondary font-mono">
          @for (line of lines; track $index) {
            <p>
              {{ line.text }}
              @if (line.piece; as piece) {<qt-item-thumbnail [fileId]="piece.imageFileId" [size]="28" imageClass="inline-block align-middle mr-1" />{{ piece.title }}{{ piece.after }}}
              @if (line.fate) {&ngsp;<em>{{ line.fate }}</em>}
            </p>
          }
          <p class="italic">The bench computes effects; it never applies them.</p>
        </div>
      }
    </div>
  `,
})
export class BenchRollBubble {
  readonly roll = input.required<BenchRoll>();
  /** An older roll, labeled as such: it is still read, so it is never dimmed. */
  readonly earlier = input(false);

  protected readonly heading = computed(() => {
    const { chipLabel, dealtDraft } = this.roll();
    return chipLabel?.trim() || displayTitle({ name: dealtDraft.name || 'contrivance', title: dealtDraft.title || undefined });
  });
  protected readonly tone = computed(() => {
    const { state, visibility } = this.roll();
    return `qt-pascal-result--${state} ${visibility === 'whisper' ? 'qt-chat-message-whisper' : ''}`;
  });
  protected readonly reckoning = computed(() => {
    const { dealtDraft, metadataTested, outcomeIndex, raw, state, value } = this.roll();
    const row = dealtDraft.outcomes[outcomeIndex]?.catchAll ? 'the catch-all' : `row ${outcomeIndex + 1}`;
    const sheet = metadataTested
      ? ` · sheet: ${Object.entries(metadataTested).map(([key, held]) => `${key}=${JSON.stringify(held)}`).join(', ')}`
      : '';
    return `raw ${formatValue(raw)} → value ${formatValue(value)} · matched ${row} (${state})${sheet}`;
  });
  protected readonly consult = computed(() => {
    const { llm, llmSkipped } = this.roll();
    if (!llm) return llmSkipped ? 'consult not posed: nothing in this outcome reads its answer' : null;
    const answered = llm.ok ? 'answered' : `failed (${llm.reason ?? 'no reason recorded'})`;
    const calls = llm.research?.toolsExecuted;
    const research = llm.research
      ? ` · researched ${RESEARCH_REACH_LABEL[llm.research.reach]}, ${calls} tool call${calls === 1 ? '' : 's'}`
      : '';
    return `consult ${answered}${research}: ${JSON.stringify(llm.output)}`;
  });
  protected readonly lines = computed(() => {
    const roll = this.roll();
    return roll.effects?.length ? roll.effects.flatMap((effect) => linesOf(effect, roll)) : null;
  });
}

/** Whether the sheet in hand would be offered the tool at all: the one thing a roll can never show. */
@Component({
  selector: 'qt-gate-verdict',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `<p class="text-xs" [class]="verdict() && !verdict()!.available ? 'qt-text-destructive' : 'qt-text-secondary'">{{ words() }}</p>`,
})
export class GateVerdict {
  readonly verdict = input.required<ToolGateVerdict | null>();

  protected readonly words = computed(() => {
    const verdict = this.verdict();
    if (!verdict) return 'This tool is gated. Roll once to learn whether this character would be offered it.';
    // A gate of several lines names the one that decided it.
    const line = verdict.heldGroup !== undefined ? verdict.heldGroup + 1 : null;
    if (verdict.available) return `✓ This sheet would be offered the tool${line !== null ? ` — passed on line ${line}` : ''}.`;
    const why =
      verdict.withheldBy === 'availableWhen'
        ? 'it passes no line of the “only show if” tests.'
        : line !== null
          ? `it passes line ${line} of the “do not show if” tests.`
          : 'it passes the “do not show if” test.';
    return `✕ This sheet would never be offered the tool — ${why} The roll below is the bench indulging you.`;
  });
}
