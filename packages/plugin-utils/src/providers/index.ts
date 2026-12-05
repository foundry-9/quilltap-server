/**
 * Provider Helpers
 *
 * Building blocks every provider plugin can use whatever SDK or transport it
 * speaks: profile-parameter forwarding, leading-system-message collapsing and
 * per-request budgets and the `fetch` transport helpers. Nothing here imports a third-party package.
 *
 * The OpenAI-compatible base class is deliberately not re-exported from this
 * entry or from the package root — it imports the OpenAI SDK, and lives at
 * `@quilltap/plugin-utils/openai-compatible`.
 *
 * @packageDocumentation
 */

export {
  applyProfileParameters,
  type ProfileParamNormalizer,
} from './profile-parameters';

export { collapseLeadingSystemMessages } from './system-messages';

export {
  DEFAULT_REQUEST_TIMEOUT_MS,
  resolveRequestTimeoutMs,
  buildSdkRequestOptions,
  buildSdkClientOptions,
  buildRequestAbortSignal,
} from './request-budget';

export {
  openWithFirstByteTimeout,
  resolveProfileTimeoutMs,
  assertFiniteEmbedding,
} from './transport';
