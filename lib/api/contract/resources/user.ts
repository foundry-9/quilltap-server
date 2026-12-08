/**
 * The `/api/v1/user` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource, read, write } from '../define';
import { avatarSchema, themePreferenceUpdateSchema, updateProfileSchema } from '../schemas/user';

export const user = defineResource({
  name: 'user',
  summary: 'The instance\'s single user: profile, avatar and theme preference',
  routes: {
    '/api/v1/user/profile': {
      GET: {
        default: read('Get the user profile'),
        actions: { 'theme-preference': write('Get the theme preference; creates default chat settings when none exist') },
      },
      PUT: {
        default: write('Update the user\'s name, email or image; null clears name and email', { input: updateProfileSchema }),
        actions: { 'theme-preference': write('Update the active theme, colour mode or custom overrides', { input: themePreferenceUpdateSchema }) },
      },
      PATCH: { actions: { 'set-avatar': write('Set the profile avatar to an image or avatar file, or clear it', { input: avatarSchema }) } },
    },
  },
});
