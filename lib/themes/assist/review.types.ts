/**
 * What the judge finds and the author is shown of a proposal, as types only
 * (`./judge.ts`, `./proposal.ts`), so the browser can name a review without
 * reaching the validator.
 *
 * @module lib/themes/assist/review.types
 */

import type { ContrastFinding } from '../engine/client';
import type { ChangeLine } from './change-set';

export interface JudgedIssue {
  severity: 'error' | 'warning';
  /** Where it comes from: validation (incl. the type check and the scoper), the hook lint. */
  source: 'validation' | 'hooks';
  message: string;
  /** Line in the stylesheet, when the issue is in it. */
  line?: number;
}

/** One contrast pair in one mode, before and after. */
export interface ContrastChange {
  foreground: string;
  background: string;
  /** The surface a translucent background was measured over, when the pair names one. */
  over?: string;
  kind: string;
  mode: 'light' | 'dark';
  threshold: number;
  before: { status: ContrastFinding['status']; ratio?: number };
  after: { status: ContrastFinding['status']; ratio?: number; reason?: string };
}

/** What the author is shown of an offered proposal. */
export interface ProposalReview {
  /** Each operation in words, before and after. */
  lines: ChangeLine[];
  /** Warnings it brings in (a hook finding and such). */
  warnings: JudgedIssue[];
  /** Issues it clears. */
  removed: JudgedIssue[];
  /** Contrast pairs it breaks, and pairs it mends. */
  contrastWorse: ContrastChange[];
  contrastFixed: ContrastChange[];
  tokensChanged: boolean;
  cssChanged: boolean;
}
