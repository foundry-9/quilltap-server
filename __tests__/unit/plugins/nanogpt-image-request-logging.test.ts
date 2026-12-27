/**
 * Bug 111 — a failed NanoGPT image generation was undiagnosable from the logs.
 *
 * The request body was recorded at `debug` on the way out and nowhere at all on
 * the way back. NanoGPT answers a rejected adapter, an unreachable weights repo
 * and a filtered prompt with the same generic 400 — "try a different prompt or
 * image" — so the body that was posted is the only thing separating those
 * causes, and at the `info` an instance actually runs at, the debug line is not
 * there to consult. Diagnosis cost another paid generation per guess.
 *
 * The fix logs the same facts at `error` on the failure path before re-raising.
 * The privacy half is as load-bearing as the diagnostic half: LoRA and
 * passthrough *key names* only, never values, which is what keeps `hf_api_token`
 * out of the log.
 */

import { NanoGPTImageProvider } from '@/plugins/dist/qtap-plugin-nanogpt/image-provider';
import { ADAPTER_FAILURE_HINT } from '@/plugins/dist/qtap-plugin-nanogpt/image-loras';
import * as pluginRuntime from '@quilltap/plugin-sdk/runtime';

// Mock OpenAI (NanoGPT's images route is OpenAI-shaped).
jest.mock('openai', () => {
  return {
    __esModule: true,
    default: jest.fn().mockImplementation(() => ({
      images: { generate: jest.fn() },
      models: { list: jest.fn() },
    })),
  };
});

// Intercept the plugin logger. `createPluginLogger` runs at module load, so the
// recorder has to be installed by the mock factory rather than injected after.
jest.mock('@quilltap/plugin-sdk/runtime', () => {
  const actual = jest.requireActual('@quilltap/plugin-sdk/runtime');
  const records: { level: string; message: string; context: Record<string, unknown> }[] = [];
  const record = (level: string) => (message: string, context: Record<string, unknown> = {}) => {
    records.push({ level, message, context });
  };
  const logger = {
    debug: record('debug'),
    info: record('info'),
    warn: record('warn'),
    error: record('error'),
    child: () => logger,
  };
  return {
    ...actual,
    __esModule: true,
    createPluginLogger: () => logger,
    __records: records,
  };
});

import OpenAI from 'openai';

type LogRecord = { level: string; message: string; context: Record<string, unknown> };

function logRecords(): LogRecord[] {
  return (pluginRuntime as unknown as { __records: LogRecord[] }).__records;
}

function generateMock(): jest.Mock {
  const MockOpenAI = OpenAI as unknown as jest.MockedClass<typeof OpenAI>;
  const instance = MockOpenAI.mock.results[MockOpenAI.mock.results.length - 1]?.value;
  return instance.images.generate as jest.Mock;
}

const LORA_PARAMS = {
  prompt: 'a drawing room at dusk',
  model: 'fal-ai/flux-lora',
  size: '1024x1024',
  n: 1,
  loras: [{ source: 'owner/name', scale: 0.8 }],
  profileParameters: { hf_api_token: 'hf_SUPERSECRETTOKEN' },
};

beforeEach(() => {
  jest.clearAllMocks();
  logRecords().length = 0;
});

describe('bug 111 — the failure path records the body that was posted', () => {
  it('logs at error, not only at debug, when the generate call throws', async () => {
    const MockOpenAI = OpenAI as unknown as jest.MockedClass<typeof OpenAI>;
    (MockOpenAI as unknown as jest.Mock).mockImplementation(() => ({
      images: { generate: jest.fn().mockRejectedValue(new Error('400 try a different prompt')) },
      models: { list: jest.fn() },
    }));

    await expect(
      new NanoGPTImageProvider().generateImage(LORA_PARAMS as never, 'test-key'),
    ).rejects.toThrow('400 try a different prompt');

    const errors = logRecords().filter(r => r.level === 'error');
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toBe('NanoGPT image request failed');
  });

  it('names the model, size, LoRA dialect and every key that was posted', async () => {
    const MockOpenAI = OpenAI as unknown as jest.MockedClass<typeof OpenAI>;
    (MockOpenAI as unknown as jest.Mock).mockImplementation(() => ({
      images: { generate: jest.fn().mockRejectedValue(new Error('400 bad request')) },
      models: { list: jest.fn() },
    }));

    await expect(
      new NanoGPTImageProvider().generateImage(LORA_PARAMS as never, 'test-key'),
    ).rejects.toThrow();

    const context = logRecords().find(r => r.level === 'error')!.context;
    expect(context).toMatchObject({
      context: 'NanoGPTImageProvider.generateImage',
      model: 'fal-ai/flux-lora',
      size: '1024x1024',
      n: 1,
      error: '400 bad request',
    });
    expect(context).toHaveProperty('loraDialect');
    expect(context).toHaveProperty('loraKeys');
    expect(context).toHaveProperty('loraDropped');
    expect(context).toHaveProperty('passthroughKeys');
  });

  it('records key NAMES only — no credential reaches the log', async () => {
    const MockOpenAI = OpenAI as unknown as jest.MockedClass<typeof OpenAI>;
    (MockOpenAI as unknown as jest.Mock).mockImplementation(() => ({
      images: { generate: jest.fn().mockRejectedValue(new Error('400 bad request')) },
      models: { list: jest.fn() },
    }));

    await expect(
      new NanoGPTImageProvider().generateImage(LORA_PARAMS as never, 'test-key'),
    ).rejects.toThrow();

    const serialized = JSON.stringify(logRecords());
    expect(serialized).not.toContain('hf_SUPERSECRETTOKEN');
    expect(serialized).not.toContain('test-key');
  });

  it('re-raises the original error rather than swallowing it', async () => {
    const original = new Error('upstream exploded');
    const MockOpenAI = OpenAI as unknown as jest.MockedClass<typeof OpenAI>;
    (MockOpenAI as unknown as jest.Mock).mockImplementation(() => ({
      images: { generate: jest.fn().mockRejectedValue(original) },
      models: { list: jest.fn() },
    }));

    await expect(
      new NanoGPTImageProvider().generateImage(LORA_PARAMS as never, 'test-key'),
    ).rejects.toBe(original);
  });

  it('stringifies a non-Error rejection instead of logging "[object Object]"', async () => {
    const MockOpenAI = OpenAI as unknown as jest.MockedClass<typeof OpenAI>;
    (MockOpenAI as unknown as jest.Mock).mockImplementation(() => ({
      images: { generate: jest.fn().mockRejectedValue('plain string failure') },
      models: { list: jest.fn() },
    }));

    await expect(
      new NanoGPTImageProvider().generateImage(LORA_PARAMS as never, 'test-key'),
    ).rejects.toBe('plain string failure');

    expect(logRecords().find(r => r.level === 'error')!.context.error).toBe('plain string failure');
  });
});

describe('#1149 — a failure that may be an unreachable adapter says so', () => {
  const WITH_ADAPTER = { ...LORA_PARAMS, model: 'flux-lora' };
  const failure = (status: number, message: string) => Object.assign(new Error(message), { status });
  const run = async (params: unknown, error: unknown): Promise<unknown> => {
    (OpenAI as unknown as jest.Mock).mockImplementationOnce(() => ({
      images: { generate: jest.fn().mockRejectedValue(error) },
      models: { list: jest.fn() },
    }));
    return new NanoGPTImageProvider().generateImage(params as never, 'test-key').catch((e: unknown) => e);
  };

  it('adds the hint to a 400 about input pictures when an adapter was sent, and keeps the status', async () => {
    const original = failure(400, '400 One or more input images could not be processed.');
    const thrown = (await run(WITH_ADAPTER, original)) as Error & { status: number };
    expect(thrown).toBe(original);
    expect(thrown.status).toBe(400);
    expect(thrown.message).toContain('input images could not be processed');
    expect(thrown.message).toContain(ADAPTER_FAILURE_HINT);
  });

  it('adds it to a 422 too', async () => {
    const thrown = (await run(WITH_ADAPTER, failure(422, '422 Failed to download the file.'))) as Error;
    expect(thrown.message).toContain(ADAPTER_FAILURE_HINT);
  });

  it('adds nothing when the answer already names the adapter', async () => {
    const thrown = (await run(WITH_ADAPTER, failure(400, '400 Each LoRA needs a valid HTTPS file URL.'))) as Error;
    expect(thrown.message).toBe('400 Each LoRA needs a valid HTTPS file URL.');
  });

  it('adds nothing when no adapter was sent', async () => {
    const { loras: _loras, ...plain } = WITH_ADAPTER as Record<string, unknown>;
    const thrown = (await run(plain, failure(400, '400 Image generation failed.'))) as Error;
    expect(thrown.message).toBe('400 Image generation failed.');
  });

  it('adds nothing to a failure that is not a 400 or 422', async () => {
    const thrown = (await run(WITH_ADAPTER, failure(401, '401 Invalid session'))) as Error;
    expect(thrown.message).toBe('401 Invalid session');
  });
});

describe('the success path stays quiet', () => {
  it('logs nothing at error when the generation succeeds', async () => {
    const MockOpenAI = OpenAI as unknown as jest.MockedClass<typeof OpenAI>;
    (MockOpenAI as unknown as jest.Mock).mockImplementation(() => ({
      images: {
        generate: jest.fn().mockResolvedValue({ data: [{ b64_json: 'QUJD' }] }),
      },
      models: { list: jest.fn() },
    }));

    await new NanoGPTImageProvider().generateImage(LORA_PARAMS as never, 'test-key');

    expect(logRecords().filter(r => r.level === 'error')).toEqual([]);
    expect(logRecords().some(r => r.message === 'Posting NanoGPT image request')).toBe(true);
  });

  it('logs at error when the response is the wrong shape', async () => {
    const MockOpenAI = OpenAI as unknown as jest.MockedClass<typeof OpenAI>;
    (MockOpenAI as unknown as jest.Mock).mockImplementation(() => ({
      images: { generate: jest.fn().mockResolvedValue({ nothing: 'useful' }) },
      models: { list: jest.fn() },
    }));

    await expect(
      new NanoGPTImageProvider().generateImage(LORA_PARAMS as never, 'test-key'),
    ).rejects.toThrow('Invalid response from NanoGPT Images API');

    expect(logRecords().filter(r => r.level === 'error')).toHaveLength(1);
  });
});

describe('#1128 — a LoRA model the dialect table lacks is named when the catalog is read', () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
  });

  it('warns with the unmapped ids only', async () => {
    const entry = (id: string, tags: string[]) => ({ id, tags, capabilities: { image_generation: true } });
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        data: [
          entry('qwen-image-2.1/text-to-image-lora', ['lora']),
          entry('hidream', ['text-to-image']),
          entry('novelty/brand-new-lora', ['lora']),
          // Untagged, but the listing names its fields, as MiniMax H3's does.
          { ...entry('novelty/untagged', ['text-to-image']), supported_parameters: { loras: { max_items: 3 } } },
        ],
      }),
    }) as never;

    await new NanoGPTImageProvider().getAvailableModels('test-key');

    const warnings = logRecords().filter(r => r.level === 'warn');
    expect(warnings).toHaveLength(1);
    expect(warnings[0].context.models).toEqual(['novelty/brand-new-lora', 'novelty/untagged']);
  });
});
