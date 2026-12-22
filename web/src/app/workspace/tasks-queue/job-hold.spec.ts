import { jobHoldReason } from './job-hold';

describe('jobHoldReason', () => {
  it('is null for a job that is not held, whatever its type', () => {
    expect(jobHoldReason({ status: 'PENDING', type: 'CHARACTER_AVATAR_GENERATION' })).toBeNull();
    expect(jobHoldReason({ status: 'PAUSED', type: 'EMBEDDING_GENERATE' })).toBeNull();
  });

  it('a held avatar refresh waits for the next turn; a held embedding for an API key', () => {
    expect(jobHoldReason({ status: 'HELD', type: 'CHARACTER_AVATAR_GENERATION' })).toBe('next-turn');
    expect(jobHoldReason({ status: 'HELD', type: 'EMBEDDING_GENERATE' })).toBe('api-key');
  });

  it('a held job of any other type reads as waiting for the next turn', () => {
    expect(jobHoldReason({ status: 'HELD', type: 'TITLE_UPDATE' })).toBe('next-turn');
    expect(jobHoldReason({ status: 'HELD', type: 'SOMETHING_NEWER' })).toBe('next-turn');
  });
});
