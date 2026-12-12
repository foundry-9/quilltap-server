/**
 * Server-side companion to `llm-json.ts`: the options that log, at debug level,
 * when a model's JSON needed a stage past `strict` to be read. `llm-json.ts`
 * itself stays client-safe and holds no logger.
 */

import { logger } from '@/lib/logger';
import type { ParseLLMJsonOptions } from './llm-json';

/** Options for `parseLLMJson` / `parseLLMJsonObject` that debug-log a rescue, naming `context`. */
export function llmJsonDebug(context: string): ParseLLMJsonOptions {
  return {
    context,
    onRescue: (message, detail) => logger.debug(message, detail),
  };
}
