import { signal, type Signal } from '@angular/core';

import { apiErrorMessage } from '@/lib/query/fetcher';
import { applyChangeSet } from '@/lib/themes/assist/change-set';
import { keepProposal, tryProposal, type KeptProposal, type ProposalView, type TriedProposal } from '@/lib/ui/theme-editor/calliope-client';

import type { ToastService } from '../../../ui/toast.service';
import type { DraftEditing } from '../editing';

/** What the proposals reach in the open draft. */
export interface ProposalTarget {
  editing: DraftEditing;
  toast: ToastService;
  /** Turns the preview on, so a tried proposal is seen. */
  resumePreview: () => void;
  /** Sends everything unsaved: she judged the saved draft. */
  flushAll: () => Promise<void>;
  /** The stylesheet as edited, or null when the draft has none. */
  css: () => string | null;
  /** Attaches a stylesheet to a draft that has none; false when it could not. */
  beginStylesheet: () => Promise<boolean>;
  setCss: (text: string) => void;
}

/**
 * What Calliope's proposals do to the open draft. Try wears a proposal in the
 * preview and leaves the draft untouched; Keep applies its operations through
 * the editor: tokens, primitives and choices as one edit (one undo step), the
 * stylesheet through its own save, begun first when the draft has none. The
 * port of `useCalliopeProposalActions`
 * (`components/theme-editor/calliope/use-proposal-actions.ts`).
 */
export class ProposalActions {
  private readonly triedState = signal<TriedProposal | null>(null);
  /** The proposal the preview is wearing, if any. */
  readonly tried: Signal<TriedProposal | null> = this.triedState.asReadonly();

  constructor(private readonly target: ProposalTarget) {}

  stopTrying(): void {
    this.triedState.set(null);
  }

  async try(chatId: string, proposal: ProposalView): Promise<void> {
    await this.target.flushAll();
    try {
      this.triedState.set(await tryProposal(chatId, proposal.id));
      this.target.resumePreview();
    } catch (error) {
      this.target.toast.error(apiErrorMessage(error, 'The proposal could not be tried.'));
    }
  }

  /** Apply a proposal through the editor; resolves once it is applied (or refused). */
  async keep(chatId: string, proposal: ProposalView): Promise<void> {
    const { editing, toast } = this.target;
    await this.target.flushAll();
    let operations: KeptProposal['operations'];
    try {
      operations = (await keepProposal(chatId, proposal.id)).operations;
    } catch (error) {
      toast.error(apiErrorMessage(error, 'The proposal could not be kept.'));
      return;
    }
    this.triedState.set(null);
    const css = this.target.css();
    const applied = applyChangeSet({ tokens: editing.tokens(), css }, { operations });
    if (!applied.ok) {
      toast.error(`The proposal could not be applied: ${applied.reason}`);
      return;
    }
    // Tokens, primitives and choices: one edit, so one undo step.
    if (applied.tokensChanged) editing.edit(`calliope:${proposal.id}`, () => applied.tokens);
    // The stylesheet: through its own save (begun first when the draft has none).
    if (applied.cssChanged && applied.css !== null) {
      if (css === null && !(await this.target.beginStylesheet())) {
        toast.error('The proposal’s stylesheet could not be begun; its tokens were kept.');
        return;
      }
      this.target.setCss(applied.css);
    }
    toast.success(`Kept “${proposal.title}”.`);
  }
}
