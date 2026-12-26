/**
 * Reading the errors an Ollama server reports, whether as the body of a
 * refused request or as a line of a reply that had already started.
 */

/**
 * The words of an error body. Ollama answers `{ error: "..." }`; a server or
 * proxy that speaks the OpenAI shape in its place answers
 * `{ error: { message: "..." } }`, which must not reach the person as
 * "[object Object]".
 */
export function refusalReason(body: unknown, fallback: string): string {
  const error = (body as { error?: unknown } | null)?.error;
  if (!error) return fallback;
  if (typeof error === 'string') return error;
  const message = (error as { message?: unknown }).message;
  return typeof message === 'string' && message ? message : JSON.stringify(error);
}

/** The words of an error body still in text form; one that is not JSON is its own words. */
export function refusalReasonFromText(text: string): string {
  try {
    return refusalReason(JSON.parse(text), text);
  } catch {
    return text;
  }
}

/**
 * The tool whose call the reply was still writing when it stopped, when that
 * is what the server is complaining about; otherwise undefined.
 *
 * Ollama does not hand over a half-written call. It fails the reply with
 * `... invalid tool call arguments for "write_file": unexpected end of JSON
 * input` (seen on 0.40.25). Only that ending means the arguments stopped
 * partway: any other complaint about them (an invalid character, say) is a
 * call the model wrote badly, and stays an ordinary error.
 */
export function cutOffToolName(errorText: string): string | undefined {
  return /invalid tool call arguments for "([^"]+)": unexpected end of JSON input/i.exec(errorText)?.[1];
}
