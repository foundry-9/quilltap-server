/** "Could not read the prompts" is not "the character has no such prompt". */

import { fakeRepositories } from '../../../helpers/fake-repositories'

it('hasSystemPrompt throws when the read fails', async () => {
  const repos = fakeRepositories()
  repos.failReads('characters', 'hasSystemPrompt')
  await expect(
    repos.container.characters.hasSystemPrompt('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'),
  ).rejects.toThrow()
})
