/**
 * Roleplay Templates Repository
 *
 * Backend-agnostic repository for RoleplayTemplate entities.
 * Works with SQLite through the database abstraction layer.
 * Manages roleplay templates including built-in and user-created templates.
 */

import {
  RoleplayTemplate,
} from '@/lib/schemas/types';
import { logger } from '@/lib/logger';
import { NOVEL_TEMPLATE } from '@/lib/chat/novel-template';
import { UNDERSCORE_WRAP_REGEX } from '@/lib/chat/annotations';
import { EMPHASIS_CLASS } from '@/lib/chat/roleplay-rendering';
import { builtInRoleplayTemplateId } from '@/lib/roleplay-templates/built-in-ids';
import {
  encodeNarrationDelimiters,
  decodeNarrationDelimiters,
} from './roleplay-template-narration-codec';
import { AbstractBaseRepository } from './base.repository';
import type { EveryRow } from './every-row';
import { TypedQueryFilter, QueryOptions } from '../interfaces';
import { roleplayTemplates } from '../tables/settings';

/**
 * Built-in roleplay templates that are seeded on first access.
 * These templates are read-only and always available.
 */
const BUILT_IN_TEMPLATES: Omit<RoleplayTemplate, 'id' | 'createdAt' | 'updatedAt'>[] = [
  // Standard is the default/recommended option
  {
    name: 'Standard',
    description: 'Traditional roleplay formatting with *actions* in asterisks and "dialogue" in quotes.',
    systemPrompt: `[SYSTEM INSTRUCTION: STANDARD ROLEPLAY FORMATTING]
You must adhere to the following standard roleplay syntax for all outputs.

1. ACTION & NARRATION: Enclose all physical movements, sensory details, and narration in ASTERISKS *.
   - Example: *I sighed heavily, wiping the rain from my eyes.*
   - Example: *She drew her sword, the steel glinting in the firelight.*

2. SPOKEN DIALOGUE: Enclose all spoken words in DOUBLE QUOTES ".
   - Example: "I don't think that's a good idea, Captain."

3. OUT-OF-CHARACTER (OOC): Enclose meta-comments, questions, or clarifications in PARENTHESES ( ) or DOUBLE PARENTHESES (( )).
   - Example: ((Should we skip to the next morning?))

4. EMPHASIS: Put one UNDERSCORE on each side of a stressed word or short phrase, in dialogue or in narration. Use it sparingly: vocal stress, a title, a foreign word.
   - Example: "I said I would _try_."
   - Never use single asterisks for emphasis. Asterisks mark actions.
   - Markdown bold (**text**) is for force, such as a shout, and should be rare.
   - Example: "I said **stop** moving!"

5. STRICT COMPLIANCE: Ensure a clear visual separation between actions (* *) and speech (" ").`,
    isBuiltIn: true,
    tags: [],
    delimiters: [
      { kind: 'wrap', name: 'Narration', buttonName: 'Nar', delimiters: '*', style: 'qt-chat-narration' },
      { kind: 'wrap', name: 'Emphasis', buttonName: 'Emph', delimiters: '_', style: EMPHASIS_CLASS, hideDelimiter: true },
      { kind: 'wrap', name: 'Out of Character', buttonName: 'OOC', delimiters: ['((', '))'], style: 'qt-chat-ooc' },
    ],
    // Rendering patterns for message content styling
    renderingPatterns: [
      // OOC: ((comments)) - double parentheses
      { pattern: '\\(\\([^)]+\\)\\)', className: 'qt-chat-ooc' },
      // Dialogue: "speech" - straight and curly quotes (inline detection as fallback)
      { pattern: '[""\u201c][^""\u201d]+[""\u201d]', className: 'qt-chat-dialogue' },
      // Narration: *actions* - single asterisks (not bold **)
      { pattern: '(?<!\\*)\\*[^*]+\\*(?!\\*)', className: 'qt-chat-narration' },
      // Emphasis: _stress_ - where Markdown has not already read it (inside
      // narration, whose interior is escaped); elsewhere Markdown's <em> is
      // styled the same way.
      { pattern: UNDERSCORE_WRAP_REGEX, className: EMPHASIS_CLASS, hideDelimiters: true },
    ],
    // Paragraph-level dialogue detection (handles dialogue with formatting inside)
    dialogueDetection: {
      openingChars: ['"', '\u201c'],
      closingChars: ['"', '\u201d'],
      className: 'qt-chat-dialogue',
    },
    // Narration uses single asterisks
    narrationDelimiters: '*',
    unmarkedStyle: null,
    markdownAsterisks: true,
  },
  // Quilltap RP - bracket-based formatting (migrated from plugin)
  {
    name: 'Quilltap RP',
    description: 'Custom formatting protocol with dialogue as bare text, actions in [brackets], thoughts in {braces}, and OOC with // prefix.',
    systemPrompt: `[SYSTEM INSTRUCTION: INTERACTION FORMATTING PROTOCOL]
You must adhere to the following custom syntax for all outputs. Do NOT use standard roleplay formatting.

1. SPOKEN DIALOGUE: Write as bare text. Do NOT use quotation marks.
   - Example: Put the gun down, John.
   - Single asterisks (*text*) denote EMPHASIS only (vocal stress, a title, a foreign word), never action. They may be used inside brackets and braces too.

2. ACTION & NARRATION: Enclose all physical movements, facial expressions, and environmental descriptions in SQUARE BRACKETS [ ].
   - Example: [I lean back in the chair, crossing my arms.]

3. INTERNAL MONOLOGUE: Enclose private thoughts and feelings in CURLY BRACES { }.
   - Example: {He's lying to me. I can feel it.}

4. META/OOC: Any Out-of-Character comments or instructions must start with "// ".
   - Example: // The user is simulating a high-gravity environment now.

5. STRICT COMPLIANCE: You must mirror this formatting in your responses. Never use asterisks for actions.`,
    isBuiltIn: true,
    tags: [],
    delimiters: [
      { kind: 'wrap', name: 'Narration', buttonName: 'Nar', delimiters: ['[', ']'], style: 'qt-chat-narration' },
      { kind: 'wrap', name: 'Internal Monologue', buttonName: 'Int', delimiters: ['{', '}'], style: 'qt-chat-inner-monologue' },
      { kind: 'wrap', name: 'Emphasis', buttonName: 'Emph', delimiters: '*', style: EMPHASIS_CLASS, hideDelimiter: true },
      { kind: 'linePrefix', name: 'Out of Character', buttonName: 'OOC', marker: '// ', style: 'qt-chat-ooc' },
    ],
    renderingPatterns: [
      { pattern: '^// .+$', className: 'qt-chat-ooc', flags: 'm', scope: 'line' },
      { pattern: '\\[[^\\]]+\\](?!\\()', className: 'qt-chat-narration' },
      { pattern: '\\{[^}]+\\}', className: 'qt-chat-inner-monologue' },
      // Emphasis: *stress* - where Markdown has not already read it (inside
      // brackets and braces, whose interiors are escaped); elsewhere
      // Markdown's <em> is styled the same way.
      { pattern: '(?<!\\*)\\*(?<rpBody>[^*]+)\\*(?!\\*)', className: EMPHASIS_CLASS, hideDelimiters: true },
    ],
    dialogueDetection: null,
    narrationDelimiters: ['[', ']'],
    unmarkedStyle: null,
    markdownAsterisks: true,
  },
  // Novel - prose as a published novel prints it (see lib/chat/novel-template.ts)
  NOVEL_TEMPLATE,
];

/**
 * Roleplay Templates Repository
 * Manages RoleplayTemplate entities including built-in and user-created templates
 * Note: built-in templates are told apart by `isBuiltIn`; the table's legacy
 * `userId` column is NULL for them and for every new user template
 */
export class RoleplayTemplatesRepository extends AbstractBaseRepository<RoleplayTemplate> {
  private seedingPromise: Promise<void> | null = null;

  constructor() {
    super(roleplayTemplates);
  }

  // ============================================================================
  // NARRATION STORAGE CODEC
  // ============================================================================
  // narrationDelimiters is written as JSON text and decoded on every read (see
  // roleplay-template-narration-codec.ts) so a pair and a null both survive.

  /** A template as read: narrationDelimiters decoded from its stored text. */
  private decoded(template: RoleplayTemplate): RoleplayTemplate {
    return { ...template, narrationDelimiters: decodeNarrationDelimiters(template.narrationDelimiters) };
  }

  /** A template as written: narrationDelimiters encoded as JSON text. */
  private encoded<P extends Partial<RoleplayTemplate>>(template: P): P {
    if (!('narrationDelimiters' in template)) return template;
    return {
      ...template,
      narrationDelimiters: encodeNarrationDelimiters(template.narrationDelimiters ?? null),
    };
  }

  protected toPersistedRow(validated: RoleplayTemplate): RoleplayTemplate {
    return this.encoded(validated);
  }

  protected async readForUpdate(id: string): Promise<RoleplayTemplate | null> {
    const stored = await super.readForUpdate(id);
    return stored ? this.decoded(stored) : null;
  }

  protected async _findById(id: string): Promise<RoleplayTemplate | null> {
    const found = await super._findById(id);
    return found ? this.decoded(found) : null;
  }

  protected async _findAll(): Promise<RoleplayTemplate[]> {
    return (await super._findAll()).map((t) => this.decoded(t));
  }

  protected async findByFilter(
    filter: TypedQueryFilter<RoleplayTemplate>,
    options?: QueryOptions,
  ): Promise<RoleplayTemplate[]> {
    return (await super.findByFilter(filter, options)).map((t) => this.decoded(t));
  }

  protected async readEveryWhere(filter: TypedQueryFilter<RoleplayTemplate>, options?: QueryOptions): Promise<EveryRow<RoleplayTemplate>> {
    const { rows, skipped } = await super.readEveryWhere(filter, options);
    return { rows: rows.map((row) => this.decoded(row)), skipped };
  }

  protected async findOneByFilter(filter: TypedQueryFilter<RoleplayTemplate>): Promise<RoleplayTemplate | null> {
    const found = await super.findOneByFilter(filter);
    return found ? this.decoded(found) : null;
  }

  // ============================================================================
  // SEEDING OPERATIONS
  // ============================================================================

  /**
   * Seed built-in templates if they don't exist
   * Called automatically on first access to ensure built-in templates are available
   */
  async seedBuiltInTemplates(): Promise<void> {
    // Use a promise to prevent concurrent seeding
    if (this.seedingPromise) {
      return this.seedingPromise;
    }

    this.seedingPromise = this._doSeedBuiltInTemplates();
    try {
      await this.seedingPromise;
    } finally {
      this.seedingPromise = null;
    }
  }

  private async _doSeedBuiltInTemplates(): Promise<void> {
    return this.safeQuery(
      async () => {
        const collection = await this.getCollection();

        for (const template of BUILT_IN_TEMPLATES) {
          // Check if template already exists by name and isBuiltIn
          const existing = await collection.findOne({
            name: template.name,
            isBuiltIn: true,
          });

          if (!existing) {
            // The same id on every instance, so a restored or imported chat
            // that names a built-in finds it here (#190).
            const id = builtInRoleplayTemplateId(template.name);
            const now = this.getCurrentTimestamp();

            const newTemplate: RoleplayTemplate = {
              ...template,
              id,
              createdAt: now,
              updatedAt: now,
            };

            const validated = this.validate(newTemplate);
            await collection.insertOne(this.encoded(validated));

            logger.info('Built-in roleplay template seeded', {
              templateId: id,
              templateName: template.name,
            });
          } else {
            // Update existing built-in template with new fields
            // This ensures built-in templates stay in sync with code changes
            const now = this.getCurrentTimestamp();
            const updateData: Partial<RoleplayTemplate> = {
              systemPrompt: template.systemPrompt,
              description: template.description,
              delimiters: template.delimiters,
              renderingPatterns: template.renderingPatterns,
              dialogueDetection: template.dialogueDetection,
              narrationDelimiters: template.narrationDelimiters,
              unmarkedStyle: template.unmarkedStyle,
              markdownAsterisks: template.markdownAsterisks,
              updatedAt: now,
            };

            await collection.updateOne(
              { id: existing.id },
              { $set: this.encoded(updateData) }
            );
          }
        }
      },
      'Error seeding built-in roleplay templates',
      {},
      undefined
    );
  }

  // ============================================================================
  // ROLEPLAY TEMPLATE OPERATIONS
  // ============================================================================

  /**
   * Find a roleplay template by ID
   */
  async findById(id: string): Promise<RoleplayTemplate | null> {
    return this.safeQuery(
      async () => {
        return await this._findById(id);
      },
      'Error finding roleplay template by ID',
      { templateId: id },
      null
    );
  }

  /**
   * Find all roleplay templates
   */
  async findAll(): Promise<RoleplayTemplate[]> {
    return this.safeQuery(
      async () => {
        return await this._findAll();
      },
      'Error finding all roleplay templates',
      {},
      []
    );
  }

  /**
   * The user-created roleplay templates (`isBuiltIn` false)
   */
  async findUserCreated(): Promise<RoleplayTemplate[]> {
    return this.safeQuery(
      () => this.findByFilter({ isBuiltIn: false }),
      'Error finding user-created roleplay templates',
      {},
      []
    );
  }

  /**
   * Every user-created roleplay template, and the ones that had to be left out (backup).
   *
   * @throws RepositoryReadError
   */
  async readEveryUserCreated(): Promise<EveryRow<RoleplayTemplate>> {
    return this.readEveryWhere({ isBuiltIn: false });
  }

  /**
   * A user-created roleplay template by name (built-ins are never matched)
   */
  async findUserCreatedByName(name: string): Promise<RoleplayTemplate | null> {
    return this.safeQuery(
      () => this.findOneByFilter({ isBuiltIn: false, name }),
      'Error finding user-created roleplay template by name',
      { name },
      null
    );
  }

  /**
   * Update a roleplay template
   * Note: Built-in templates cannot be updated
   */
  async update(id: string, data: Partial<RoleplayTemplate>): Promise<RoleplayTemplate | null> {
    return this.safeWrite(
      async () => {
        const existing = await this.readForUpdate(id);
        if (!existing) {
          logger.warn('Roleplay template not found for update', { templateId: id });
          return null;
        }

        // Prevent updating built-in templates
        if (existing.isBuiltIn) {
          logger.warn('Cannot update built-in roleplay template', { templateId: id });
          return null;
        }

        // A patch that names the narration marks with no value means none.
        const updated = await this._update(
          id,
          'narrationDelimiters' in data ? { ...data, narrationDelimiters: data.narrationDelimiters ?? null } : data,
          existing,
        );

        if (updated) {
          logger.info('Roleplay template updated successfully', { templateId: id });
        }

        return updated;
      },
      'Error updating roleplay template',
      { templateId: id }
    );
  }

  /**
   * Delete a roleplay template
   * Note: Built-in templates cannot be deleted
   */
  async delete(id: string): Promise<boolean> {
    return this.safeWrite(
      async () => {
        const existing = await this.findById(id);
        if (!existing) {
          logger.warn('Roleplay template not found for deletion', { templateId: id });
          return false;
        }

        // Prevent deleting built-in templates
        if (existing.isBuiltIn) {
          logger.warn('Cannot delete built-in roleplay template', { templateId: id });
          return false;
        }

        const result = await this._delete(id);

        if (result) {
          logger.info('Roleplay template deleted successfully', { templateId: id });
        }

        return result;
      },
      'Error deleting roleplay template',
      { templateId: id }
    );
  }
}
