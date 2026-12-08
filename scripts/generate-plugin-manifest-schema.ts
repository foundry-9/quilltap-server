#!/usr/bin/env tsx
/**
 * Generates the published JSON Schema for the plugin manifest from the
 * contract's Zod schema (`PluginManifestSchema` in `@quilltap/plugin-sdk`).
 *
 * `--check` generates in memory, compares with the committed file and exits 1
 * when it is stale, writing nothing (`npm run lint` runs it).
 */

import { toJSONSchema } from 'zod';
import { PluginManifestSchema } from '../packages/plugin-sdk/src/index';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const jsonSchema = toJSONSchema(PluginManifestSchema, {
  reused: 'inline', // Equivalent to $refStrategy: 'none' - inline all schemas instead of using $ref
});

const outputPath = join(__dirname, '../public/schemas/plugin-manifest.schema.json');

const output = JSON.stringify(jsonSchema, null, 2);

if (process.argv.includes('--check')) {
  const committed = existsSync(outputPath) ? readFileSync(outputPath, 'utf-8') : null;
  if (committed !== output) {
    console.error(
      `check-plugin-manifest-schema: public/schemas/plugin-manifest.schema.json is ${committed === null ? 'missing' : 'stale'}: run \`npm run generate:schemas\`.`,
    );
    process.exit(1);
  }
  console.log('check-plugin-manifest-schema: public/schemas/plugin-manifest.schema.json is current.');
} else {
  writeFileSync(outputPath, output, 'utf-8');
  console.log(`✅ Generated JSON Schema at: ${outputPath}`);
}
