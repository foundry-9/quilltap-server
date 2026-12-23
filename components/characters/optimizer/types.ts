/**
 * The optimizer modal's props. The run's own types live in
 * `lib/ui/character/optimizer.ts`, shared with the Angular app; this file
 * re-exports them for React.
 */

import type { OptimizerConnectionProfile } from '@/lib/ui/character/optimizer';

export type * from '@/lib/ui/character/optimizer';

export interface CharacterOptimizerModalProps {
  characterId: string;
  characterName: string;
  profiles: OptimizerConnectionProfile[];
  defaultConnectionProfileId?: string;
  /**
   * True when the character is linked to a document-store vault and has
   * readPropertiesFromDocumentStore enabled. Gates the "save suggestions to
   * the vault instead of applying" option.
   */
  vaultAvailable?: boolean;
  onClose: () => void;
  onApplied: () => void;
}
