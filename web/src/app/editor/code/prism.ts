/**
 * The Angular code editor's one door to Prism: manual mode first, then Prism
 * (whose own bundle holds the CSS grammar), then the JSON grammar, then the
 * one correction to the CSS grammar. Import order is the point of this file,
 * as it is of React's `components/code-editor/prism.ts`.
 *
 * Prism, when it loads in a browser, highlights every
 * `code[class*="language-"]` on the page on the next frame unless it finds
 * `window.Prism.manual` already set; rendered Markdown carries exactly those
 * classes. So nothing in `web/` imports `prismjs` but this file.
 */

import '@/lib/editor/code-prism-manual';
import Prism from 'prismjs';
import 'prismjs/components/prism-json';

import { tightenCssSelector } from '@/lib/editor/code-prism-css';

tightenCssSelector();

export { Prism };
