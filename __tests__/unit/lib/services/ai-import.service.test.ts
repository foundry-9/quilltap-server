/**
 * Tests for the AI Import Service helpers
 */

import {
  stripCodeFences,
  parseLLMJson,
  repairTruncatedJson,
  escapeControlCharsInStrings,
} from '@/lib/llm/llm-json';
import {
  assembleQtapExport,
  normalizeGeneratedChat,
  normalizeGeneratedMemories,
  restampStructuralFields,
} from '@/lib/services/ai-import.service';
import { validateQtapExport } from '@/lib/validation/qtap-schema-validator';

describe('ai-import.service', () => {
  describe('stripCodeFences', () => {
    it('strips ```json ... ``` fences', () => {
      const input = '```json\n{"name": "Test"}\n```';
      expect(stripCodeFences(input)).toBe('{"name": "Test"}');
    });

    it('strips ``` ... ``` fences without language hint', () => {
      const input = '```\n{"name": "Test"}\n```';
      expect(stripCodeFences(input)).toBe('{"name": "Test"}');
    });

    it('returns plain JSON unchanged', () => {
      const input = '{"name": "Test"}';
      expect(stripCodeFences(input)).toBe('{"name": "Test"}');
    });

    it('trims surrounding whitespace', () => {
      const input = '  \n{"name": "Test"}\n  ';
      expect(stripCodeFences(input)).toBe('{"name": "Test"}');
    });

    it('handles empty string', () => {
      expect(stripCodeFences('')).toBe('');
    });

    it('handles fences with extra content after language hint', () => {
      const input = '```json\n[{"a": 1}, {"b": 2}]\n```';
      expect(stripCodeFences(input)).toBe('[{"a": 1}, {"b": 2}]');
    });
  });

  describe('parseLLMJson', () => {
    it('parses plain JSON object', () => {
      const result = parseLLMJson<{ name: string }>('{"name": "Test"}');
      expect(result).toEqual({ name: 'Test' });
    });

    it('parses JSON array', () => {
      const result = parseLLMJson<number[]>('[1, 2, 3]');
      expect(result).toEqual([1, 2, 3]);
    });

    it('parses JSON with code fences', () => {
      const result = parseLLMJson<{ name: string }>('```json\n{"name": "Test"}\n```');
      expect(result).toEqual({ name: 'Test' });
    });

    it('throws on invalid JSON', () => {
      expect(() => parseLLMJson('not json at all')).toThrow();
    });

    it('throws on empty string', () => {
      expect(() => parseLLMJson('')).toThrow();
    });

    it('parses nested objects', () => {
      const input = '```json\n{"character": {"name": "Alice", "traits": ["brave", "kind"]}}\n```';
      const result = parseLLMJson<{ character: { name: string; traits: string[] } }>(input);
      expect(result.character.name).toBe('Alice');
      expect(result.character.traits).toEqual(['brave', 'kind']);
    });

    it('handles JSON with unicode characters', () => {
      const result = parseLLMJson<{ name: string }>('{"name": "Ren\\u00e9e"}');
      expect(result.name).toBe('Ren\u00e9e');
    });

    it('parses JSON with a raw newline inside a string literal (regression: first_message step)', () => {
      // The LLM emitted a literal newline inside the value instead of \\n \u2014
      // JSON.parse would throw "Bad control character in string literal".
      const input = '{"firstMessage": "Hello there.\nHow do you do?"}';
      const result = parseLLMJson<{ firstMessage: string }>(input);
      expect(result.firstMessage).toBe('Hello there.\nHow do you do?');
    });

    it('parses JSON with raw tabs and carriage returns inside strings', () => {
      const input = '{"a": "x\ty", "b": "line1\r\nline2"}';
      const result = parseLLMJson<{ a: string; b: string }>(input);
      expect(result.a).toBe('x\ty');
      expect(result.b).toBe('line1\r\nline2');
    });

    it('leaves structural whitespace between tokens untouched', () => {
      const input = '{\n  "name": "Maya",\n  "age": 30\n}';
      const result = parseLLMJson<{ name: string; age: number }>(input);
      expect(result).toEqual({ name: 'Maya', age: 30 });
    });
  });

  describe('escapeControlCharsInStrings', () => {
    it('escapes a raw newline only when inside a string', () => {
      expect(escapeControlCharsInStrings('{"a": "x\ny"}')).toBe('{"a": "x\\ny"}');
    });

    it('does not touch newlines outside of strings', () => {
      const input = '{\n"a": 1\n}';
      expect(escapeControlCharsInStrings(input)).toBe(input);
    });

    it('respects escaped quotes when tracking string boundaries', () => {
      const input = '{"a": "she said \\"hi\\"\nthen left"}';
      expect(escapeControlCharsInStrings(input)).toBe('{"a": "she said \\"hi\\"\\nthen left"}');
    });
  });

  // ====================================================================
  // Regression: truncated JSON repair
  // ====================================================================

  describe('repairTruncatedJson', () => {
    it('returns valid JSON unchanged', () => {
      const input = '{"name": "Alice"}';
      expect(repairTruncatedJson(input)).toBe(input);
    });

    it('closes a single unclosed brace', () => {
      const input = '{"name": "Alice"';
      const repaired = repairTruncatedJson(input);
      expect(() => JSON.parse(repaired)).not.toThrow();
      expect(JSON.parse(repaired)).toEqual({ name: 'Alice' });
    });

    it('closes multiple unclosed braces', () => {
      const input = '{"outer": {"inner": "value"';
      const repaired = repairTruncatedJson(input);
      expect(() => JSON.parse(repaired)).not.toThrow();
      const parsed = JSON.parse(repaired);
      expect(parsed.outer.inner).toBe('value');
    });

    it('closes unclosed array bracket', () => {
      const input = '[1, 2, 3';
      const repaired = repairTruncatedJson(input);
      expect(() => JSON.parse(repaired)).not.toThrow();
      expect(JSON.parse(repaired)).toEqual([1, 2, 3]);
    });

    it('closes mixed unclosed braces and brackets', () => {
      const input = '{"items": [{"name": "a"}, {"name": "b"';
      const repaired = repairTruncatedJson(input);
      expect(() => JSON.parse(repaired)).not.toThrow();
      const parsed = JSON.parse(repaired);
      expect(parsed.items).toHaveLength(2);
      expect(parsed.items[1].name).toBe('b');
    });

    it('removes trailing comma before closing', () => {
      const input = '{"items": [1, 2,';
      const repaired = repairTruncatedJson(input);
      expect(() => JSON.parse(repaired)).not.toThrow();
      expect(JSON.parse(repaired)).toEqual({ items: [1, 2] });
    });

    it('closes an unclosed string', () => {
      const input = '{"name": "Alice';
      const repaired = repairTruncatedJson(input);
      expect(() => JSON.parse(repaired)).not.toThrow();
      expect(JSON.parse(repaired).name).toBe('Alice');
    });

    it('removes trailing key without value', () => {
      const input = '{"name": "Alice", "age":';
      const repaired = repairTruncatedJson(input);
      expect(() => JSON.parse(repaired)).not.toThrow();
      expect(JSON.parse(repaired)).toEqual({ name: 'Alice' });
    });
  });

  describe('parseLLMJson truncation regression', () => {
    it('handles truncated JSON with missing closing braces', () => {
      const input = '{"behavioralPatterns": [{"pattern": "speaks softly", "evidence": "whispers", "frequency": "often"}], "summary": "The character is quiet"';
      const result = parseLLMJson<{ behavioralPatterns: Array<{ pattern: string }>; summary: string }>(input);
      expect(result.behavioralPatterns[0].pattern).toBe('speaks softly');
      expect(result.summary).toBe('The character is quiet');
    });

    it('handles truncated JSON array with missing closing bracket', () => {
      const input = '[{"field": "description", "proposedValue": "A quiet soul", "significance": 0.5}';
      const result = parseLLMJson<Array<{ field: string; proposedValue: string }>>(input);
      expect(result).toHaveLength(1);
      expect(result[0].field).toBe('description');
    });

    it('handles JSON wrapped in markdown code fences (```json)', () => {
      const input = '```json\n{"behavioralPatterns": [], "summary": "No patterns found"}\n```';
      const result = parseLLMJson<{ summary: string }>(input);
      expect(result.summary).toBe('No patterns found');
    });

    it('handles JSON wrapped in plain code fences (```)', () => {
      const input = '```\n[{"field": "personality", "proposedValue": "Bold"}]\n```';
      const result = parseLLMJson<Array<{ field: string }>>(input);
      expect(result[0].field).toBe('personality');
    });

    it('handles truncated JSON inside markdown code fences', () => {
      const input = '```json\n{"patterns": [{"name": "verbose"';
      const result = parseLLMJson<{ patterns: Array<{ name: string }> }>(input);
      expect(result.patterns[0].name).toBe('verbose');
    });
  });

  describe('assembleQtapExport', () => {
    it('omits optional text fields a step did not produce instead of writing null', () => {
      const exportData = assembleQtapExport(
        {
          // first_message intentionally absent (the step failed for Maya Kapoor)
          character_basics: { name: 'Maya Kapoor', identity: 'A botanist of repute.' },
          system_prompts: [{ name: 'Main', content: 'You are Maya.', isDefault: true }],
        },
        false,
        false,
        '4.6.0'
      );
      const character = (exportData.data as { characters: Record<string, unknown>[] }).characters[0];
      expect('personality' in character).toBe(false);
      expect('firstMessage' in character).toBe(false);
      expect('exampleDialogues' in character).toBe(false);
      expect('manifesto' in character).toBe(false);
      // Fields that were produced are kept.
      expect(character.name).toBe('Maya Kapoor');
      expect(character.identity).toBe('A botanist of repute.');
    });

    it('produces a qtap-schema-valid export when a content step failed (regression: Maya Kapoor)', () => {
      const exportData = assembleQtapExport(
        {
          character_basics: { name: 'Maya Kapoor', identity: 'A botanist of repute.' },
          system_prompts: [{ name: 'Main', content: 'You are Maya.', isDefault: true }],
        },
        false,
        false,
        '4.6.0'
      );
      const result = validateQtapExport(exportData);
      expect(result.errors).toEqual([]);
      expect(result.valid).toBe(true);
    });

    it('emits schema-complete wardrobe items (componentItemIds + replace) so import does not crash', () => {
      // Regression: wardrobe.create reads componentItemIds.length in the vault
      // writer; an assembled item that omitted it threw
      // "Cannot read properties of undefined (reading 'length')" at import time.
      const exportData = assembleQtapExport(
        {
          character_basics: { name: 'Maya Kapoor' },
          wardrobe_items: [{ title: 'Wedding Guest Sari', description: 'A teal silk sari.', types: ['top', 'bottom'] }],
        },
        false,
        false,
        '4.6.0'
      );
      const item = (exportData.data as { characters: Array<{ wardrobeItems: Record<string, unknown>[] }> })
        .characters[0].wardrobeItems[0];
      expect(item.componentItemIds).toEqual([]);
      expect(item.replace).toBe(false);
      expect(item.title).toBe('Wedding Guest Sari');
    });

    it('writes extracted aliases onto the character', () => {
      const exportData = assembleQtapExport(
        {
          character_basics: { name: 'Maya Kapoor' },
          aliases: ['Em', 'The Botanist'],
        },
        false,
        false,
        '4.6.0'
      );
      const character = (exportData.data as { characters: Record<string, unknown>[] }).characters[0];
      expect(character.aliases).toEqual(['Em', 'The Botanist']);
    });

    it('resolves generated composite outfits to componentItemIds and keeps imagePrompt/isDefault/replace', () => {
      const exportData = assembleQtapExport(
        {
          character_basics: { name: 'Maya Kapoor' },
          wardrobe_items: [
            {
              title: 'Everyday Outfit',
              description: 'Her usual ensemble.',
              types: ['top', 'bottom'],
              isDefault: true,
              components: ['Field Blouse', 'Khaki Trousers'],
              replace: true,
            },
            { title: 'Field Blouse', description: 'Linen blouse.', imagePrompt: 'cream linen blouse', types: ['top'] },
            { title: 'Khaki Trousers', description: 'Practical trousers.', types: ['bottom'] },
          ],
        },
        false,
        false,
        '4.6.0'
      );
      const items = (exportData.data as { characters: Array<{ wardrobeItems: Record<string, unknown>[] }> })
        .characters[0].wardrobeItems;
      // Leaf items come before the composite that bundles them.
      expect(items.map((i) => i.title)).toEqual(['Field Blouse', 'Khaki Trousers', 'Everyday Outfit']);
      const byTitle = new Map(items.map((i) => [i.title as string, i]));
      const outfit = byTitle.get('Everyday Outfit')!;
      expect(outfit.componentItemIds).toEqual([
        byTitle.get('Field Blouse')!.id,
        byTitle.get('Khaki Trousers')!.id,
      ]);
      expect(outfit.isDefault).toBe(true);
      expect(outfit.replace).toBe(true);
      expect(byTitle.get('Field Blouse')!.imagePrompt).toBe('cream linen blouse');
      // The whole export still validates.
      const result = validateQtapExport(exportData);
      expect(result.errors).toEqual([]);
    });

    it('stamps id/createdAt/updatedAt on every system prompt', () => {
      const exportData = assembleQtapExport(
        {
          character_basics: { name: 'Maya Kapoor' },
          system_prompts: [{ name: 'Main', content: 'You are Maya.', isDefault: true }],
        },
        false,
        false,
        '4.6.0'
      );
      const sp = (exportData.data as { characters: Array<{ systemPrompts: Record<string, unknown>[] }> })
        .characters[0].systemPrompts[0];
      expect(typeof sp.id).toBe('string');
      expect(typeof sp.createdAt).toBe('string');
      expect(typeof sp.updatedAt).toBe('string');
    });
  });

  describe('restampStructuralFields', () => {
    const UUID_LIKE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const now = '2026-01-01T00:00:00.000Z';

    it('restores nested ids and timestamps an LLM repair step stripped', () => {
      // Shape a repair model might return — content kept, scaffolding dropped.
      const data = {
        characters: [
          {
            id: '11111111-1111-4111-8111-111111111111',
            name: 'Maya Kapoor',
            systemPrompts: [{ name: 'Main', content: 'You are Maya.', isDefault: true }],
            scenarios: [{ title: 'Default', content: 'A glasshouse at dawn.' }],
            physicalDescription: { shortPrompt: 'green eyes' },
            wardrobeItems: [{ title: 'Linen apron', types: ['top'] }],
          },
        ],
        memories: [{ content: 'x', summary: 'x', keywords: [], importance: 0.5 }],
      };

      const fixes = restampStructuralFields(data as never, now);
      expect(fixes).toBeGreaterThan(0);

      const character = data.characters[0] as Record<string, any>;
      expect(character.systemPrompts[0].id).toMatch(UUID_LIKE);
      expect(character.systemPrompts[0].createdAt).toBe(now);
      expect(character.systemPrompts[0].updatedAt).toBe(now);
      expect(character.scenarios[0].id).toMatch(UUID_LIKE);
      expect(character.physicalDescription.id).toMatch(UUID_LIKE);
      expect(character.wardrobeItems[0].id).toMatch(UUID_LIKE);
      expect(character.wardrobeItems[0].characterId).toBe(character.id);
      expect((data.memories[0] as Record<string, unknown>).id).toMatch(UUID_LIKE);
    });

    it('is a no-op when the scaffolding is already present', () => {
      const data = {
        characters: [
          {
            id: '11111111-1111-4111-8111-111111111111',
            name: 'Maya Kapoor',
            systemPrompts: [
              {
                id: '22222222-2222-4222-8222-222222222222',
                name: 'Main',
                content: 'You are Maya.',
                isDefault: true,
                createdAt: now,
                updatedAt: now,
              },
            ],
          },
        ],
      };
      expect(restampStructuralFields(data as never, now)).toBe(0);
    });
  });
  describe('normalizeGeneratedMemories', () => {
    it('fills a missing summary from the content instead of failing validation (regression: Calliope, memory 12)', () => {
      const memories = Array.from({ length: 13 }, (_, i) => ({
        content: `Memory ${i} happened in the studio. It mattered a great deal.`,
        summary: `Summary ${i}`,
        keywords: ['studio'],
        importance: 0.6,
      })) as Array<Record<string, unknown>>;
      delete memories[12].summary;

      const normalized = normalizeGeneratedMemories(memories);
      expect(normalized).toHaveLength(13);
      expect(normalized[12].summary).toBe('Memory 12 happened in the studio.');

      const exportData = assembleQtapExport(
        { character_basics: { name: 'Calliope' }, memories: normalized },
        true,
        false,
        '4.13.0'
      );
      expect(validateQtapExport(exportData).valid).toBe(true);
      expect((exportData.data as unknown as { memories: unknown[] }).memories).toHaveLength(13);
    });

    it('unwraps { memories: [...] } and coerces keywords and importance', () => {
      const normalized = normalizeGeneratedMemories({
        memories: [{ content: 'Knows the house.', summary: 'House', keywords: 'house, stairs', importance: '0.9' }],
      });
      expect(normalized).toEqual([
        { content: 'Knows the house.', summary: 'House', keywords: ['house', 'stairs'], importance: 0.9 },
      ]);
    });

    it('drops only entries with no content and no summary', () => {
      const normalized = normalizeGeneratedMemories([
        { content: '', summary: '' },
        null,
        { summary: 'Only a summary' },
      ]);
      expect(normalized).toEqual([
        { content: 'Only a summary', summary: 'Only a summary', keywords: [], importance: 0.5 },
      ]);
    });

    it('returns an empty list for a non-array, non-wrapped answer', () => {
      expect(normalizeGeneratedMemories('nope')).toEqual([]);
    });
  });

  describe('assembleQtapExport physical description', () => {
    it('fits overlong prompts at a boundary and keeps the full description', () => {
      const overlong = 'dark hair, grey eyes, olive skin, '.repeat(40);
      const exportData = assembleQtapExport(
        {
          character_basics: { name: 'Calliope' },
          physical_descriptions: {
            headAndShouldersPrompt: overlong,
            shortPrompt: overlong,
            mediumPrompt: overlong,
            longPrompt: overlong,
            completePrompt: overlong,
            fullDescription: '## Overview\nA painter.',
          },
        },
        false,
        false,
        '4.13.0'
      );
      const pd = (exportData.data as unknown as { characters: Array<{ physicalDescription: Record<string, string> }> })
        .characters[0].physicalDescription;
      expect(pd.shortPrompt.length).toBeLessThanOrEqual(350);
      expect(pd.shortPrompt.endsWith(',')).toBe(false);
      expect(pd.shortPrompt).toMatch(/(hair|eyes|skin)$/);
      expect(pd.completePrompt.length).toBeLessThanOrEqual(1000);
      expect(pd.fullDescription).toBe('## Overview\nA painter.');
    });
  });

  // The step ran, the review page counted its lines, and the file held none (#914).
  describe('the example chat', () => {
    const basics = { name: 'Philippa Thistlewood' };
    const talk = {
      title: 'Tea on the Observatory Roof',
      messages: [
        { role: 'ASSISTANT' as const, content: 'Mind the telescope.' },
        { role: 'USER' as const, content: 'Is that Saturn?' },
      ],
    };
    const assemble = (chats: unknown, includeChats = true) =>
      assembleQtapExport({ character_basics: basics, chats: chats as never }, false, includeChats, '5.0.1');
    const chatsOf = (bundle: ReturnType<typeof assemble>) =>
      (bundle.data as unknown as { chats?: Array<Record<string, any>> }).chats;

    it('is in the assembled export, seated with the character, dated in the past, and valid', () => {
      const bundle = assemble(talk);
      expect(validateQtapExport(bundle)).toEqual({ valid: true, errors: [] });
      expect(bundle.manifest.counts).toMatchObject({ characters: 1, chats: 1, messages: 2 });

      const characterId = (bundle.data as { characters: Array<{ id: string }> }).characters[0].id;
      const [chat] = chatsOf(bundle)!;
      const [seat] = chat.participants;
      expect(seat.characterId).toBe(characterId);
      expect(seat.id).not.toBe(characterId);
      expect(chat._participantInfo[0].participantId).toBe(seat.id);
      expect(chat.messages.map((line: any) => line.participantId)).toEqual([seat.id, undefined]);
      const times = chat.messages.map((line: any) => Date.parse(line.createdAt));
      expect(times[0]).toBeLessThan(times[1]);
      expect(times[1]).toBeLessThanOrEqual(Date.now());
      // Its character was there from the first line, and so reads it.
      expect([chat.createdAt, seat.createdAt]).toEqual([chat.messages[0].createdAt, chat.messages[0].createdAt]);
    });

    it.each([
      ['it was not asked for', talk, false],
      ['its lines are not a list', { title: 'Odd', messages: 'none' }, true],
      ['no line is usable', { title: 'Odd', messages: [{ role: 'NARRATOR', content: 'Dusk.' }, { role: 'USER', content: ' ' }, null] }, true],
    ])('is left out, and nothing throws, when %s', (_what, chats, include) => {
      const bundle = assemble(chats, include);
      expect(bundle.data).not.toHaveProperty('chats');
      expect(bundle.manifest.counts).toEqual({ characters: 1 });
      expect(validateQtapExport(bundle).valid).toBe(true);
    });

    it('is normalized: roles in any case, unusable lines dropped, a missing title made', () => {
      expect(normalizeGeneratedChat({ messages: [{ role: 'assistant', content: 'Hello.' }, { role: 'USER' }, 7] }, 'Philippa')).toEqual({
        title: 'Example chat with Philippa',
        messages: [{ role: 'ASSISTANT', content: 'Hello.' }],
      });
      expect(normalizeGeneratedChat([talk], 'Philippa')).toEqual(talk);
      expect(normalizeGeneratedChat(talk.messages, 'Philippa')?.messages).toEqual(talk.messages);
      expect(normalizeGeneratedChat({}, 'Philippa')).toBeNull();
      expect(normalizeGeneratedChat(null, 'Philippa')).toBeNull();
    });

    it('has the ids and dates a repair stripped put back, its lines still naming its seat', () => {
      const now = '2026-01-01T00:00:00.000Z';
      const bundle = assemble(talk);
      expect(restampStructuralFields(bundle.data, now)).toBe(0);

      const [chat] = chatsOf(bundle)!;
      const [seat] = chat.participants;
      const { characterId, participantId } = seat;
      chat.participants = [{ participantId, type: 'CHARACTER' }];
      chat.messages = chat.messages.map(({ role, content }: any) => ({ type: 'message', role, content }));
      delete chat.createdAt;

      expect(restampStructuralFields(bundle.data, now)).toBeGreaterThan(0);
      expect(chat.createdAt).toBe(now);
      expect(chat.participants[0]).toMatchObject({ id: participantId, characterId, createdAt: now, updatedAt: now });
      expect(chat.messages[0]).toMatchObject({ participantId, createdAt: now, id: expect.any(String) });
      expect(chat.messages[1].participantId).toBeUndefined();
      expect(validateQtapExport(bundle)).toEqual({ valid: true, errors: [] });
    });

    it.each([
      ['has no date', undefined],
      ['is dated after a line', '2026-01-01T00:00:00.000Z'],
    ])('has a seat that a repair left where it %s put at its first line', (_what, seatDate) => {
      const now = '2026-01-01T00:00:00.000Z';
      const bundle = assemble(talk);
      const [chat] = chatsOf(bundle)!;
      chat.messages[0].createdAt = '2025-12-31T23:00:00.000Z';
      chat.messages[1].createdAt = '2025-12-31T23:05:00.000Z';
      chat.participants[0].createdAt = seatDate;

      expect(restampStructuralFields(bundle.data, now)).toBeGreaterThan(0);
      expect(chat.participants[0].createdAt).toBe('2025-12-31T23:00:00.000Z');
      expect(restampStructuralFields(bundle.data, now)).toBe(0);
    });
  });
});
