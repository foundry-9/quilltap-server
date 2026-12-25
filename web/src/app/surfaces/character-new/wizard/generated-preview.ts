import { normalizeGeneratedScenarios, type GeneratableField, type GeneratedCharacterData } from '@/lib/ui/character/ai-wizard';

/**
 * What was written for one field, as the review shows it, or null when nothing
 * was. The port of `getFieldContent` in `GenerationStep`
 * (`components/characters/ai-wizard/steps/GenerationStep.tsx`).
 */
export function generatedFieldText(data: GeneratedCharacterData | null, field: GeneratableField): string | null {
  if (!data) return null;
  switch (field) {
    case 'physicalDescription':
      return data.physicalDescription ? data.physicalDescription.fullDescription || 'Physical description generated' : null;
    case 'scenarios':
      return (
        normalizeGeneratedScenarios(data.scenarios)
          .map((one) => `**${one.title}**\n${one.content}`)
          .join('\n\n') || null
      );
    case 'wardrobeItems':
      return (
        (data.wardrobeItems ?? [])
          .map((item) => {
            const outfit = item.components && item.components.length > 0 ? ' (outfit)' : '';
            const isDefault = item.isDefault ? ' [default]' : '';
            return `${item.title}${outfit}${isDefault} — ${item.types.join(', ')}`;
          })
          .join('\n') || null
      );
    case 'properties': {
      if (!data.properties) return null;
      const { pronouns, aliases } = data.properties;
      const parts: string[] = [];
      if (pronouns) parts.push(`Pronouns: ${pronouns.subject}/${pronouns.object}/${pronouns.possessive}`);
      if (aliases.length > 0) parts.push(`Aliases: ${aliases.join(', ')}`);
      return parts.length > 0 ? parts.join('\n') : 'No pronouns or aliases derivable';
    }
    default: {
      const text = data[field];
      return typeof text === 'string' ? text || null : null;
    }
  }
}
