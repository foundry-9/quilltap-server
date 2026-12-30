/**
 * The `/api/v1/theme-drafts` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource, destructive, read, write } from '../define';
import {
  ClearIconSchema,
  ClearStylesFileSchema,
  CreateDraftSchema,
  RemoveFileSchema,
  RemoveFontSchema,
  SetManifestSchema,
  SetStylesFileSchema,
  SetSubsystemSchema,
  UpdateFontSchema,
  exportDraftQuery,
} from '../schemas/theme-drafts';

export const themeDrafts = defineResource({
  name: 'theme-drafts',
  houseName: 'Calliope',
  summary: 'Theme drafts edited in the Atelier: tokens, stylesheet, manifest, fonts, icons and images, kept under Themes/ in Quilltap General',
  routes: {
    '/api/v1/theme-drafts': {
      GET: { default: read('List the theme drafts') },
      POST: {
        default: write('Create a draft, blank or as a copy of an installed theme', { input: CreateDraftSchema }),
        actions: {
          import: write('Open a .qtap-theme archive (multipart) as a new draft; 413 past the bundle limits, 422 when it would not install'),
        },
      },
    },
    '/api/v1/theme-drafts/[id]': {
      GET: {
        default: read('Get a draft: tokens, revisions, compiled parts, files and their users, totals and issues'),
        actions: {
          export: read('Download the draft as a .qtap-theme: `form=theme` the installable build, `form=draft` every file as stored', { returns: 'bytes', query: exportDraftQuery }),
        },
      },
      POST: {
        actions: {
          install: write('Install the draft as a theme; 422 when it has errors, 409 when another install or removal of that theme is under way'),
          'read-font': read('Read what an uploaded font (multipart) says it is; writes nothing'),
          'add-font': write('Add a font (multipart) to the draft with its licence'),
          'update-font': write('Change a font entry\'s family, weight, style, display or licence', { input: UpdateFontSchema }),
          'remove-font': destructive('Remove a font entry; its file goes too when nothing else uses it', { input: RemoveFontSchema }),
          'add-licence-file': write('Add a .txt or .md licence file (multipart) to the draft'),
          'add-image': write('Add an image (multipart) to the draft'),
          'remove-file': destructive('Delete a file from the draft; 409 with `usedBy` while anything uses it', { input: RemoveFileSchema }),
          'set-icon': write('Set an icon override from an uploaded .svg or .webp (multipart)'),
          'clear-icon': destructive('Clear an icon override; its file goes too when nothing else uses it', { input: ClearIconSchema }),
          'set-subsystem': write('Set a subsystem override\'s fields; an empty field clears it', { input: SetSubsystemSchema }),
          'set-manifest': write('Set manifest fields: name, description, author, licence, tags, dark mode, preview image', { input: SetManifestSchema }),
          'set-styles-file': write('Use styles.css as the custom stylesheet, creating it when absent', { input: SetStylesFileSchema }),
          'clear-styles-file': destructive('Stop using the custom stylesheet; `deleteFile` deletes the file too', { input: ClearStylesFileSchema }),
        },
      },
      PUT: { default: write('Save the draft\'s tokens or its stylesheet; 409 when the revision is stale') },
      DELETE: { default: destructive('Delete the draft folder; an installed copy stays') },
    },
  },
});
