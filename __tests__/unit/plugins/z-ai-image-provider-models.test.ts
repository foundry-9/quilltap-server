
import { ZAIImageProvider } from '@/plugins/dist/qtap-plugin-z-ai/image-provider';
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

// Mock OpenAI (Z.AI's endpoint is OpenAI-shaped)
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

describe('ZAIImageProvider.getAvailableModels', () => {
  let provider: ZAIImageProvider;
  const mockApiKey = 'test-api-key';

  beforeEach(() => {
    provider = new ZAIImageProvider();
    jest.clearAllMocks();
  });

  it('returns the curated static list without an API key', async () => {
    const models = await provider.getAvailableModels();
    expect(models).toEqual(provider.supportedModels);
  });

  it('unions API-listed image models with the documented set, excluding chat models', async () => {
    const mockClient = {
      images: { generate: jest.fn() },
      models: {
        list: jest.fn().mockResolvedValue({
          data: [
            { id: 'glm-4.6' },
            { id: 'cogview-4-250304' },
            { id: 'cogview-5' },
            { id: 'glm-4.5-flash' },
          ],
        }),
      },
    };
    (OpenAI as unknown as jest.Mock).mockImplementation(() => mockClient);

    const models = await provider.getAvailableModels(mockApiKey);

    // Chat models never leak in; documented image models survive even when
    // the endpoint under-reports them (glm-image was absent from the API list)
    expect(models).toEqual(['cogview-4-250304', 'cogview-5', 'glm-image']);
  });

  it('propagates transport errors so callers can label the fallback honestly', async () => {
    const mockClient = {
      images: { generate: jest.fn() },
      models: { list: jest.fn().mockRejectedValue(new Error('boom')) },
    };
    (OpenAI as unknown as jest.Mock).mockImplementation(() => mockClient);

    await expect(provider.getAvailableModels(mockApiKey)).rejects.toThrow('boom');
  });
});

describe('ZAIImageProvider.generateImage', () => {
  let provider: ZAIImageProvider;
  const mockApiKey = 'test-api-key';
  const originalFetch = global.fetch;

  beforeEach(() => {
    provider = new ZAIImageProvider();
    jest.clearAllMocks();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('downloads URL-only responses into base64 data (Quilltap consumers read only base64)', async () => {
    const mockClient = {
      images: {
        generate: jest.fn().mockResolvedValue({
          data: [{ url: 'https://cdn.example/img.png' }],
        }),
      },
      models: { list: jest.fn() },
    };
    (OpenAI as unknown as jest.Mock).mockImplementation(() => mockClient);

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
    const mockClient = {
      images: {
        generate: jest.fn().mockResolvedValue({
          data: [{ url: 'https://cdn.example/img.png' }],
        }),
      },
      models: { list: jest.fn() },
    };
    (OpenAI as unknown as jest.Mock).mockImplementation(() => mockClient);
    const { host } = hostAnswering(404, {});

    try {
      await expect(provider.generateImage({ prompt: 'a hat' }, mockApiKey)).rejects.toThrow('HTTP 404');
    } finally {
      host.withdraw();
    }
  });
});
