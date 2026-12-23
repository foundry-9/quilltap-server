import { injectQuery } from '@tanstack/angular-query';

import { queryKeys } from '@/lib/query/keys';
import { fetchImageOptionsSchema, type ImageOptionsSchemaAnswer } from '@/lib/ui/image-generation/options-schema';

import { readReactive, type Reactive } from '../../data/reactive';

export type { ImageOptionsSchemaAnswer } from '@/lib/ui/image-generation/options-schema';

/** Whose options are asked for. */
export interface ImageOptionsOf {
  provider: string | null | undefined;
  modelName: string | null | undefined;
}

/**
 * The browser's one read of an image provider's options for a model:
 * `GET /api/v1/image-profiles?action=options-schema`. The port of
 * `useImageOptionsSchema` (`lib/hooks/use-image-options-schema.ts`).
 *
 * The answer is the plugin's own: which options the model takes, under which
 * stored keys, with which choices and defaults, and whether it takes LoRA
 * adapters. Nothing in the browser asks a provider's name what it supports.
 *
 * Disabled without a provider. While the next answer is in flight the previous
 * one stays up only if it came from the same provider: a model switch keeps
 * its panel, a provider switch does not show the old provider's options
 * against the new one. Call it in an injection context.
 */
export function injectImageOptionsSchema(of: Reactive<ImageOptionsOf>) {
  return injectQuery<ImageOptionsSchemaAnswer>(() => {
    const { provider, modelName } = readReactive(of);
    const providerName = provider ?? '';
    const model = modelName ?? '';
    return {
      queryKey: queryKeys.imageProfiles.optionsSchema(providerName, model),
      queryFn: ({ signal }) => fetchImageOptionsSchema(providerName, model, signal),
      enabled: providerName !== '',
      placeholderData: (previousData, previousQuery) =>
        previousQuery?.queryKey[2] === providerName ? previousData : undefined,
      retry: false,
    };
  });
}
