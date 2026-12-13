/**
 * One generation's options over an image profile's stored ones (#592). Pure:
 * the Generate Image dialog pre-fills its options panel with it, and the
 * image tool lays the same overrides over the profile it paints with, so the
 * panel shows exactly what is sent.
 *
 * @module image-gen/parameter-overrides
 */

/**
 * Keys a per-generation override may not touch: the adapters are the
 * profile's own (the dialog has no LoRA editor), and the model is the
 * profile's identity, not an option.
 */
const NON_OVERRIDABLE_PARAMETER_KEYS: ReadonlySet<string> = new Set(['loras', 'model', 'prompt', 'n']);

/**
 * A profile's stored `parameters` with one generation's overrides laid over
 * them (#592): the Generate Image dialog's options panel changes a picture,
 * never the profile. A `null` override clears the stored value for this
 * call; `undefined` leaves it. The adapters, the model, the prompt and the
 * count are never overridden here. Returns a new object; the stored one is
 * untouched.
 */
export function applyParameterOverrides(
  stored: Record<string, unknown> | null | undefined,
  overrides: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...(stored ?? {}) };
  for (const [key, value] of Object.entries(overrides ?? {})) {
    if (NON_OVERRIDABLE_PARAMETER_KEYS.has(key) || value === undefined) continue;
    if (value === null || value === '') {
      delete merged[key];
    } else {
      merged[key] = value;
    }
  }
  return merged;
}
