/**
 * The two classes the Gemini client hands out: a response (or streamed chunk)
 * with the SDK's `text` and `functionCalls` getters, and the SDK's `ApiError`.
 * Their own module so the client and its continuation logic share them.
 */

type Json = Record<string, any>;

/** An HTTP error status, or an error event in a stream. */
export class GeminiApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

/**
 * One answer, or one streamed chunk: the wire fields, plus the SDK's `text`
 * and `functionCalls` getters (on the prototype, so a JSON round trip leaves
 * them out, as it left out the SDK's).
 */
export class GeminiResponse {
  declare sdkHttpResponse?: { headers: Record<string, string> };
  declare candidates?: Json[];
  declare modelVersion?: string;
  declare promptFeedback?: Json;
  declare responseId?: string;
  declare usageMetadata?: Json;
  declare modelStatus?: Json;

  private firstParts(): Json[] | undefined {
    return this.candidates?.[0]?.content?.parts;
  }

  /** The first candidate's text parts, thought parts left out; `undefined` when it has none. */
  get text(): string | undefined {
    const parts = this.firstParts();
    if (parts?.length === 0) return undefined;
    let text = '';
    let anyText = false;
    for (const part of parts ?? []) {
      if (typeof part.text === 'string') {
        if (typeof part.thought === 'boolean' && part.thought) continue;
        anyText = true;
        text += part.text;
      }
    }
    return anyText ? text : undefined;
  }

  /** The first candidate's function calls; `undefined` when it has none. */
  get functionCalls(): Json[] | undefined {
    const parts = this.firstParts();
    if (parts?.length === 0) return undefined;
    const calls = parts
      ?.filter((part) => part.functionCall)
      .map((part) => part.functionCall)
      .filter((call) => call !== undefined);
    return calls?.length === 0 ? undefined : calls;
  }
}
