import { closedBeforeFinishing, extractFinishReason, extractRefusalText, isTruncatedFinishReason, endedWithoutFinishReason } from '../extract-finish-reason';

describe('extractFinishReason', () => {
  it('reads OpenAI Chat Completions / Z.AI / OpenRouter shape', () => {
    expect(extractFinishReason({ choices: [{ finish_reason: 'stop' }] })).toBe('stop');
    expect(extractFinishReason({ choices: [{ finish_reason: 'tool_calls' }] })).toBe('tool_calls');
    expect(extractFinishReason({ choices: [{ finish_reason: 'length' }] })).toBe('length');
    expect(extractFinishReason({ choices: [{ finish_reason: 'content_filter' }] })).toBe('content_filter');
  });

  it('reads Anthropic stop_reason', () => {
    expect(extractFinishReason({ stop_reason: 'end_turn' })).toBe('end_turn');
    expect(extractFinishReason({ stop_reason: 'max_tokens' })).toBe('max_tokens');
    expect(extractFinishReason({ stop_reason: 'tool_use' })).toBe('tool_use');
  });

  it('reads Google candidates[0].finishReason', () => {
    expect(extractFinishReason({ candidates: [{ finishReason: 'STOP' }] })).toBe('STOP');
    expect(extractFinishReason({ candidates: [{ finishReason: 'MAX_TOKENS' }] })).toBe('MAX_TOKENS');
    expect(extractFinishReason({ candidates: [{ finishReason: 'SAFETY' }] })).toBe('SAFETY');
  });

  it('reads OpenAI Responses / Grok status', () => {
    expect(extractFinishReason({ status: 'completed' })).toBe('completed');
    expect(extractFinishReason({ status: 'incomplete' })).toBe('incomplete');
  });

  it('prefers choices over stop_reason if both present', () => {
    expect(extractFinishReason({ choices: [{ finish_reason: 'stop' }], stop_reason: 'end_turn' })).toBe('stop');
  });

  it('returns null for unrecognized shapes', () => {
    expect(extractFinishReason(null)).toBeNull();
    expect(extractFinishReason(undefined)).toBeNull();
    expect(extractFinishReason({})).toBeNull();
    expect(extractFinishReason({ choices: [] })).toBeNull();
    expect(extractFinishReason({ choices: [{}] })).toBeNull();
    expect(extractFinishReason({ candidates: [] })).toBeNull();
    expect(extractFinishReason('stop')).toBeNull();
  });
});

describe('isTruncatedFinishReason', () => {
  it('matches every provider spelling of "hit the token ceiling"', () => {
    expect(isTruncatedFinishReason('max_tokens')).toBe(true);
    expect(isTruncatedFinishReason('MAX_TOKENS')).toBe(true);
    expect(isTruncatedFinishReason('length')).toBe(true);
    expect(isTruncatedFinishReason('model_length')).toBe(true);
    expect(isTruncatedFinishReason('max_output_tokens')).toBe(true); // Responses API (#228)
    expect(isTruncatedFinishReason('model_context_window_exceeded')).toBe(true); // Anthropic
  });

  it('does not match a natural stop or a missing reason', () => {
    expect(isTruncatedFinishReason('end_turn')).toBe(false);
    expect(isTruncatedFinishReason('stop')).toBe(false);
    expect(isTruncatedFinishReason(null)).toBe(false);
    expect(isTruncatedFinishReason(undefined)).toBe(false);
  });
});

describe('closedBeforeFinishing', () => {
  it('takes a missing reason, or no raw response at all, for a closed stream from a provider that always gives one', () => {
    expect(closedBeforeFinishing({ type: 'message', stop_reason: null }, 'ANTHROPIC')).toBe(true);
    expect(closedBeforeFinishing({ candidates: [{}] }, 'GOOGLE')).toBe(true);
    expect(closedBeforeFinishing({ choices: [{ finish_reason: null }] }, 'OPENROUTER')).toBe(true);
    expect(closedBeforeFinishing(undefined, 'OPENAI')).toBe(true);
    expect(closedBeforeFinishing(null, 'OLLAMA')).toBe(true);
  });

  it('says nothing about a stated reason, or a provider that may leave it out', () => {
    expect(closedBeforeFinishing({ choices: [{ finish_reason: 'stop' }] }, 'OLLAMA')).toBe(false);
    expect(closedBeforeFinishing({ choices: [{ finish_reason: null }] }, 'OPENAI_COMPATIBLE')).toBe(false);
    expect(closedBeforeFinishing(undefined, 'DEEPSEEK')).toBe(false);
    expect(closedBeforeFinishing(undefined, undefined)).toBe(false);
  });
});

describe('extractRefusalText (#640)', () => {
  it('reads the refusal sentence from the chat shape the OpenAI and Grok plugins write', () => {
    const raw = { choices: [{ message: { role: 'assistant', content: '', refusal: ' I cannot help with that. ' }, finish_reason: 'refusal' }] };
    expect(extractRefusalText(raw)).toBe('I cannot help with that.');
  });

  it('is null when there is no sentence, a blank one, or no recognisable shape', () => {
    expect(extractRefusalText({ choices: [{ message: { content: '' }, finish_reason: 'refusal' }] })).toBeNull();
    expect(extractRefusalText({ choices: [{ message: { refusal: '   ' } }] })).toBeNull();
    expect(extractRefusalText({ choices: [{ message: { refusal: 42 } }] })).toBeNull();
    expect(extractRefusalText({ stop_reason: 'refusal' })).toBeNull();
    expect(extractRefusalText(null)).toBeNull();
    expect(extractRefusalText('refusal')).toBeNull();
  });
});

describe('endedWithoutFinishReason (#1091)', () => {
  const unstated = { choices: [{ finish_reason: null }] };

  it.each(['OPENROUTER', 'LLAMA_CPP'])('is true for a %s reply that gives no reason', (provider) => {
    expect(endedWithoutFinishReason(unstated, provider)).toBe(true);
    expect(endedWithoutFinishReason({ choices: [{ finish_reason: 'stop' }] }, provider)).toBe(false);
    expect(endedWithoutFinishReason({ choices: [{ finish_reason: 'length' }] }, provider)).toBe(false);
  });

  it('is false for a provider that may never give one, and with nothing to judge by', () => {
    expect(endedWithoutFinishReason(unstated, 'OPENAI_COMPATIBLE')).toBe(false);
    expect(endedWithoutFinishReason(unstated, undefined)).toBe(false);
    expect(endedWithoutFinishReason(null, 'OPENROUTER')).toBe(false);
    expect(endedWithoutFinishReason(undefined, 'LLAMA_CPP')).toBe(false);
  });
});
