import { OPTIMIZER_FIELD_BADGE_CLASS, OPTIMIZER_FIELD_LABELS, type OptimizerSuggestion } from '@/lib/ui/character/optimizer';

/**
 * A suggestion's text, whatever the model sent for it: the service coerces
 * these fields already, but nothing drawn should trust unknown JSON to be a
 * string.
 */
export function asText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '';
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/** What a suggestion touches: the field, and the item's name where it has one (its own, or the one proposed for it). */
export function suggestionLabel({ field, subName, name, title }: OptimizerSuggestion): string {
  const label = OPTIMIZER_FIELD_LABELS[field] ?? field;
  const item = subName || (name ?? title);
  return item ? `${label}: ${item}` : label;
}

export function suggestionBadge({ field }: OptimizerSuggestion): string {
  return OPTIMIZER_FIELD_BADGE_CLASS[field] ?? 'qt-badge-secondary';
}
