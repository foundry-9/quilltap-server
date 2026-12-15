
import { NanoGPTImageProvider } from '@/plugins/dist/qtap-plugin-nanogpt/image-provider';
import { createTestHost } from '@quilltap/plugin-sdk/testing';

/**
 * The image download goes through the host's guarded fetch (`hostFetch`); a
 * test host answers it with what the server would send.
 */
function hostAnswering(status: number, headers: Record<string, string>, bytes: Uint8Array = new Uint8Array()) {
  const safeFetch = jest.fn(async (url: string) => ({
    url,
    status,
    statusText: '',
    ok: status >= 200 && status < 300,
    headers: new Headers(headers),
    body: bytes,
    truncated: false,
    redirected: false,
  }));
  return { safeFetch, host: createTestHost({ safeFetch }) };
}

// Mock OpenAI (NanoGPT's images route is OpenAI-shaped)
jest.mock('openai', () => {
  return {
    __esModule: true,
    default: jest.fn().mockImplementation(() => ({
      images: { generate: jest.fn() },
      models: { list: jest.fn() },
    })),
  };
});

import OpenAI from 'openai';

describe('NanoGPTImageProvider.getAvailableModels', () => {
  let provider: NanoGPTImageProvider;
  const mockApiKey = 'test-api-key';
  const originalFetch = global.fetch;

  beforeEach(() => {
    provider = new NanoGPTImageProvider();
    jest.clearAllMocks();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('returns the curated static list without an API key', async () => {
    const models = await provider.getAvailableModels();
    expect(models).toEqual(provider.supportedModels);
  });

  it('unions capability-filtered listing entries with the curated set', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        object: 'list',
        data: [
          { id: 'hidream', capabilities: { image_generation: true } },
          { id: 'seedream-v4.5', capabilities: { image_generation: true } },
          // Edit-only and upscale-only entries must not leak into the picker
          { id: 'pruna-ai/p-image/upscale', capabilities: { image_generation: false } },
          { id: 'no-capabilities-at-all' },
        ],
      }),
    }) as unknown as typeof fetch;

    const models = await provider.getAvailableModels(mockApiKey);

    // `?detailed=true` on the same endpoint: the listing that already had to
    // happen also carries the per-model tags, resolutions and image caps the
    // options schema is built from, so the schema costs no extra round trip.
    expect(global.fetch).toHaveBeenCalledWith(
      'https://api.nano-gpt.com/api/v1/image-models?detailed=true',
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: `Bearer ${mockApiKey}` }),
      })
    );
    // Curated flagships survive even when the listing omits them
    expect(models).toContain('flux-2-pro');
    expect(models).toContain('seedream-v4.5');
    expect(models).not.toContain('pruna-ai/p-image/upscale');
    expect(models).not.toContain('no-capabilities-at-all');
    expect(models).toEqual([...models].sort());
  });

  it('propagates transport errors so callers can label the fallback honestly', async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 500 }) as unknown as typeof fetch;

    await expect(provider.getAvailableModels(mockApiKey)).rejects.toThrow('HTTP 500');
  });
});

describe('NanoGPTImageProvider.generateImage', () => {
  let provider: NanoGPTImageProvider;
  const mockApiKey = 'test-api-key';
  const originalFetch = global.fetch;

  beforeEach(() => {
    provider = new NanoGPTImageProvider();
    jest.clearAllMocks();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('requests b64_json and passes base64 entries through untouched', async () => {
    const generate = jest.fn().mockResolvedValue({
      data: [{ b64_json: 'aGVsbG8=' }],
    });
    (OpenAI as unknown as jest.Mock).mockImplementation(() => ({
      images: { generate },
      models: { list: jest.fn() },
    }));

    const result = await provider.generateImage({ prompt: 'a hat' }, mockApiKey);

    expect(generate).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'hidream', response_format: 'b64_json' })
    );
    expect(result.images[0].data).toBe('aGVsbG8=');
  });

  it('downloads URL-only responses into base64 data (Quilltap consumers read only base64)', async () => {
    (OpenAI as unknown as jest.Mock).mockImplementation(() => ({
      images: {
        generate: jest.fn().mockResolvedValue({
          data: [{ url: 'https://cdn.example/img.png' }],
        }),
      },
      models: { list: jest.fn() },
    }));

    // A JPEG signature: downloadImage refuses bytes that are not an image (#555).
    const bytes = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]);
    const { safeFetch, host } = hostAnswering(200, { 'content-type': 'image/jpeg' }, bytes);

    try {
      const result = await provider.generateImage({ prompt: 'a hat' }, mockApiKey);

      expect(safeFetch).toHaveBeenCalledWith('https://cdn.example/img.png', expect.objectContaining({ schemes: ['https:'], maxRedirects: 3 }));
      expect(result.images[0].data).toBe(Buffer.from(bytes).toString('base64'));
      expect(result.images[0].mimeType).toBe('image/jpeg');
    } finally {
      host.withdraw();
    }
  });

  it('throws when the image download fails', async () => {
    (OpenAI as unknown as jest.Mock).mockImplementation(() => ({
      images: {
        generate: jest.fn().mockResolvedValue({
          data: [{ url: 'https://cdn.example/img.png' }],
        }),
      },
      models: { list: jest.fn() },
    }));
    const { host } = hostAnswering(404, {});

    try {
      await expect(provider.generateImage({ prompt: 'a hat' }, mockApiKey)).rejects.toThrow('HTTP 404');
    } finally {
      host.withdraw();
    }
  });
});
