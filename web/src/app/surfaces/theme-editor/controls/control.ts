import { Directive, InjectionToken, input, output, signal, type Signal } from '@angular/core';

import type { TokenType } from '@/lib/themes/engine/client';
import { EMPTY_RESOURCES, valueProblem, type DraftResources } from '@/lib/themes/editor-model';

/** The draft's fonts and images, for the font and image controls. */
export const DRAFT_RESOURCES = new InjectionToken<Signal<DraftResources>>('DRAFT_RESOURCES', {
  providedIn: 'root',
  factory: () => signal(EMPTY_RESOURCES),
});

/** What a control for one mode's value is given. */
export interface ControlProps {
  type: TokenType;
  /** Names the value for assistive technology: the row and mode ("Card, light"). */
  label: string;
  /** For a keyword type: the words it may be. */
  options?: readonly string[] | null;
  /** The value as written (empty for an unset optional token). */
  value: string;
  /** The value with references substituted, when it resolves. */
  literal: string | null;
  /** Shown in an empty field, and where a typed control starts: what "unset" means for an optional token. */
  placeholder?: string;
  /** For a font weight: the first family of the font in force. */
  familyInForce?: string | null;
}

/** What every value control takes and tells: the value it edits, and the text to keep instead. */
@Directive()
export abstract class ValueControlBase {
  readonly props = input.required<ControlProps>();
  /** A value to keep, as the tokens document writes it. */
  readonly committed = output<string>();
}

/** Why typed `text` will not be applied as a value of `type`, or null when it will. */
export function refusal(type: TokenType, text: string, options?: readonly string[] | null): string | null {
  const problem = valueProblem(type, text, options ?? undefined);
  if (!problem) return null;
  return type === 'color' ? 'Not a colour the atelier recognises; it will not be applied.' : `The atelier demurs: ${problem}. It will not be applied.`;
}
