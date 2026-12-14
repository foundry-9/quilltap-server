/**
 * ImageGenerationDialog Component Integration Tests
 * Phase 5: UI Integration for Image Generation
 *
 * Tests the image generation dialog component API integration, and that its
 * per-picture choices come from the provider plugin's image options schema.
 */

import React from 'react';
import { screen, fireEvent, waitFor, within } from '@testing-library/react';
import { ImageGenerationDialog } from '@/components/images/image-generation-dialog';
import { renderWithQuery } from '../../../helpers/renderWithQuery';

type Profile = { id: string; name: string; provider: string; modelName: string; isDefault?: boolean; apiKey?: unknown };

/**
 * Serve the dialog's requests by URL: the image profiles, the providers list
 * (for the "No API Key" mark), the provider's image options schema for the
 * profile's model, and generation.
 */
function serve(profile: Profile | Profile[], optionsSchema: unknown = null, generated: unknown = { data: [] }) {
  const profiles = Array.isArray(profile) ? profile : [profile];
  (global.fetch as jest.Mock).mockImplementation(async (url: string) => {
    if (url.startsWith('/api/v1/image-profiles')) {
      return { ok: true, json: async () => ({ profiles }) };
    }
    if (url.startsWith('/api/v1/providers')) {
      return { ok: true, json: async () => ({ providers: [] }) };
    }
    if (url.includes('action=options-schema')) {
      return { ok: true, status: 200, json: async () => ({ optionsSchema, loraSupport: null }) };
    }
    return { ok: true, json: async () => generated };
  });
}

function generateCall() {
  const calls = (global.fetch as jest.Mock).mock.calls;
  return calls.find(([url]) => url === '/api/v1/images?action=generate');
}

async function generate(props: Partial<React.ComponentProps<typeof ImageGenerationDialog>> = {}) {
  renderWithQuery(<ImageGenerationDialog isOpen={true} onClose={jest.fn()} {...props} />);
  await waitFor(() => expect(screen.getByText(/^Generate$/)).not.toBeDisabled(), { timeout: 4000 });
  return {
    async submit() {
      fireEvent.change(screen.getByPlaceholderText('Describe the image you want to generate...'), {
        target: { value: 'A likeness' },
      });
      fireEvent.click(screen.getByText(/^Generate$/));
      await waitFor(() => expect(generateCall()).toBeDefined(), { timeout: 4000 });
      return JSON.parse(generateCall()![1].body);
    },
  };
}

const OPENAI_PROFILE: Profile = { id: 'profile-1', name: 'OpenAI GPT', provider: 'OPENAI', modelName: 'gpt-image-1' };

// The shape the OpenAI plugin answers for a GPT Image model: quality and size, no style.
const GPT_IMAGE_SCHEMA = {
  groups: [
    {
      title: 'Image Parameters',
      fields: [
        {
          key: 'quality', label: 'Quality', type: 'enum', default: '',
          enumValues: [
            { value: '', label: '(model default)' },
            { value: 'low', label: 'Low' },
            { value: 'high', label: 'High' },
          ],
        },
        {
          key: 'size', label: 'Default Size', type: 'enum', default: '',
          enumValues: [
            { value: '', label: '(model default)' },
            { value: '1024x1024', label: 'Square (1024×1024)' },
            { value: '1536x1024', label: 'Landscape (1536×1024)' },
          ],
        },
      ],
    },
  ],
};

// The Google plugin's schema: an aspect ratio and a negative prompt.
const GOOGLE_SCHEMA = {
  groups: [
    {
      title: 'Google Image Options',
      fields: [
        {
          key: 'aspectRatio', label: 'Default Aspect Ratio', type: 'enum', default: '1:1',
          enumValues: [
            { value: '1:1', label: 'Square (1:1)' },
            { value: '16:9', label: 'Landscape (16:9)' },
          ],
        },
        { key: 'negativePrompt', label: 'Default Negative Prompt', type: 'string' },
      ],
    },
  ],
};

describe('ImageGenerationDialog - actual component requests', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    global.fetch = jest.fn();
  });

  // Regression guard for bug 150: the dialog must post to the v1 action-dispatch
  // route. Earlier tests below only asserted against a fetch() call the test
  // itself made, never against what the rendered component actually requests,
  // so a wrong URL in the component (/api/v1/images/generate, which no route
  // serves) went unnoticed.
  it('posts generation requests to the v1 action-dispatch route', async () => {
    serve(
      { id: 'profile-1', name: 'OpenAI GPT', provider: 'OPENAI', modelName: 'dall-e-3' },
      null,
      {
        data: [{ id: 'img-1', url: 'data:image/png;base64,...', mimeType: 'image/png' }],
        metadata: { prompt: 'test', provider: 'OpenAI', model: 'dall-e-3', count: 1 },
      },
    );
    const dialog = await generate();
    await dialog.submit();

    expect(global.fetch).toHaveBeenCalledWith(
      '/api/v1/images?action=generate',
      expect.objectContaining({ method: 'POST' })
    );
  });

  it('sends a fixed orientation instead of a size when one is given (the avatar picker)', async () => {
    serve(OPENAI_PROFILE);
    const body = await (await generate({ orientation: 'portrait' })).submit();
    expect(body.options.orientation).toBe('portrait');
    expect(body.options.size).toBeUndefined();
    expect(screen.queryByText('Size')).toBeNull();
  });

  it('sends the chosen size when no orientation is given', async () => {
    serve(OPENAI_PROFILE);
    const body = await (await generate()).submit();
    expect(body.options.size).toBe('1024x1024');
    expect(body.options.orientation).toBeUndefined();
  });

  it('offers no quality, style or aspect ratio when the plugin declares no options', async () => {
    serve(OPENAI_PROFILE, null);
    const body = await (await generate()).submit();
    expect(screen.queryByLabelText('Quality')).toBeNull();
    expect(screen.queryByLabelText('Style')).toBeNull();
    expect(screen.queryByLabelText('Aspect Ratio')).toBeNull();
    const sizes = within(screen.getByLabelText('Size')).getAllByRole('option').map((o) => o.getAttribute('value'));
    expect(sizes).toEqual(['1024x1024', '512x512']);
    expect(body.options).toEqual({ size: '1024x1024' });
  });

  it("offers the plugin's quality and sizes for the model, and no style it does not list", async () => {
    serve(OPENAI_PROFILE, GPT_IMAGE_SCHEMA);
    const dialog = await generate();
    const quality = await screen.findByLabelText('Quality', {}, { timeout: 4000 });
    expect(within(quality).getAllByRole('option').map((o) => o.getAttribute('value'))).toEqual(['', 'low', 'high']);
    expect(screen.queryByLabelText('Style')).toBeNull();
    const sizes = within(screen.getByLabelText('Size')).getAllByRole('option').map((o) => o.getAttribute('value'));
    expect(sizes).toEqual(['', '1024x1024', '1536x1024']);

    fireEvent.change(quality, { target: { value: 'high' } });
    const body = await dialog.submit();
    expect(body.options).toEqual({ size: '1024x1024', quality: 'high' });
  });

  it("offers the plugin's aspect ratios for a provider that takes one, sending nothing by default", async () => {
    serve({ id: 'profile-2', name: 'Gemini', provider: 'GOOGLE', modelName: 'gemini-2.5-flash-image' }, GOOGLE_SCHEMA);
    const dialog = await generate();
    const aspect = await screen.findByLabelText('Aspect Ratio', {}, { timeout: 4000 });
    expect(within(aspect).getAllByRole('option').map((o) => o.getAttribute('value'))).toEqual(['', '1:1', '16:9']);
    expect(screen.queryByLabelText('Quality')).toBeNull();

    const untouched = await dialog.submit();
    expect(untouched.options.aspectRatio).toBeUndefined();
  });

  it('sends a chosen aspect ratio, and none when the shape is fixed', async () => {
    serve({ id: 'profile-2', name: 'Gemini', provider: 'GOOGLE', modelName: 'gemini-2.5-flash-image' }, GOOGLE_SCHEMA);
    const dialog = await generate();
    fireEvent.change(await screen.findByLabelText('Aspect Ratio', {}, { timeout: 4000 }), { target: { value: '16:9' } });
    const body = await dialog.submit();
    expect(body.options.aspectRatio).toBe('16:9');
  });

  // #634: the dialog offered connection profiles, whose models are text models.
  it('offers image profiles, named as the other image-profile pickers name them, starting on the default', async () => {
    serve([
      { id: 'profile-1', name: 'Brass Easel', provider: 'OPENAI', modelName: 'gpt-image-1', isDefault: false, apiKey: { id: 'k1' } },
      { id: 'profile-2', name: 'Copper Canvas', provider: 'GOOGLE', modelName: 'gemini-2.5-flash-image', isDefault: true, apiKey: { id: 'k2' } },
    ]);
    const body = await (await generate()).submit();

    const picker = screen.getByLabelText('Image Profile');
    expect(within(picker).getAllByRole('option').map((o) => o.textContent)).toEqual([
      'Brass Easel (gpt-image-1)',
      'Copper Canvas (gemini-2.5-flash-image) [Default]',
    ]);
    expect((picker as HTMLSelectElement).value).toBe('profile-2');
    expect(body.profileId).toBe('profile-2');
    const asked = (global.fetch as jest.Mock).mock.calls.map(([url]) => String(url));
    expect(asked).toContain('/api/v1/image-profiles');
    expect(asked.some((url) => url.startsWith('/api/v1/connection-profiles'))).toBe(false);
  });

  it('says there is no image profile, and where to make one, when there is none', async () => {
    serve([]);
    renderWithQuery(<ImageGenerationDialog isOpen={true} onClose={jest.fn()} />);

    expect(await screen.findByText(/no image profile has yet been engaged/i, {}, { timeout: 4000 })).toBeInTheDocument();
    expect(screen.getByText(/Connections group/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Image Profile')).toBeNull();
    expect(screen.getByText(/^Generate$/)).toBeDisabled();
  });

  it('asks the options schema for the profile\'s provider and model', async () => {
    serve(OPENAI_PROFILE, GPT_IMAGE_SCHEMA);
    await generate();
    await waitFor(() => {
      const asked = (global.fetch as jest.Mock).mock.calls.map(([url]) => String(url)).find((url) => url.includes('options-schema'));
      expect(asked).toBeDefined();
      const query = new URL(asked!).searchParams;
      expect(query.get('provider')).toBe('OPENAI');
      expect(query.get('model')).toBe('gpt-image-1');
    }, { timeout: 4000 });
  });
});

describe('Image Generation Dialog - API Integration', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    global.fetch = jest.fn();
  });

  describe('Image Generation Request', () => {
    it('should send correct payload for image generation', async () => {
      const requestPayload = {
        prompt: 'A beautiful sunset over mountains',
        profileId: '550e8400-e29b-41d4-a716-446655440000',
        options: {
          n: 1,
          size: '1024x1024',
          quality: 'standard',
          style: 'vivid',
        },
        tags: [
          {
            tagType: 'CHARACTER',
            tagId: 'char-123',
          },
        ],
      };

      (global.fetch as jest.Mock).mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          data: [{ id: 'img-1', url: 'data:image/png;base64,...', mimeType: 'image/png' }],
          metadata: { prompt: 'test', provider: 'OpenAI', model: 'dall-e-3', count: 1 },
        }),
      });

      await fetch('/api/images/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestPayload),
      });

      expect(global.fetch).toHaveBeenCalledWith(
        '/api/images/generate',
        expect.objectContaining({
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
        })
      );
    });

    it('should handle generation errors', async () => {
      (global.fetch as jest.Mock).mockResolvedValueOnce({
        ok: false,
        json: async () => ({ error: 'Rate limit exceeded' }),
      });

      const response = await fetch('/api/images/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: 'test', profileId: '123' }),
      });

      const data = await response.json();

      expect(response.ok).toBe(false);
      expect(data.error).toBe('Rate limit exceeded');
    });

    it('should include optional parameters for OpenAI provider', async () => {
      const requestPayload = {
        prompt: 'A beautiful sunset',
        profileId: '550e8400-e29b-41d4-a716-446655440000',
        options: {
          size: '1792x1024',
          quality: 'hd',
          style: 'natural',
        },
      };

      (global.fetch as jest.Mock).mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          data: [{ id: 'img-1', url: 'data:image/png;base64,...', mimeType: 'image/png' }],
          metadata: { prompt: 'test', provider: 'OpenAI', model: 'dall-e-3', count: 1 },
        }),
      });

      const response = await fetch('/api/images/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestPayload),
      });

      expect(response.ok).toBe(true);
      const data = await response.json();
      expect(data.data).toHaveLength(1);
    });

    it('should include aspect ratio for Gemini provider', async () => {
      const requestPayload = {
        prompt: 'A beautiful sunset',
        profileId: '550e8400-e29b-41d4-a716-446655440000',
        options: {
          aspectRatio: '16:9',
        },
      };

      (global.fetch as jest.Mock).mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          data: [{ id: 'img-1', url: 'data:image/png;base64,...', mimeType: 'image/png' }],
          metadata: { prompt: 'test', provider: 'Google', model: 'gemini-2.5-flash-image', count: 1 },
        }),
      });

      const response = await fetch('/api/images/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestPayload),
      });

      expect(response.ok).toBe(true);
    });
  });

  describe('Image Response Handling', () => {
    it('should parse generated images from response', async () => {
      const mockGeneratedImage = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

      (global.fetch as jest.Mock).mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          data: [
            {
              id: 'img-1',
              filename: 'generated-1.png',
              filepath: 'uploads/generated/user-123/generated-1.png',
              url: mockGeneratedImage,
              mimeType: 'image/png',
              size: 1024,
              revisedPrompt: 'A beautiful sunset over ocean',
              tags: [
                {
                  id: 'tag-1',
                  tagType: 'CHARACTER',
                  tagId: 'char-123',
                },
              ],
            },
          ],
          metadata: {
            prompt: 'A beautiful sunset',
            provider: 'OpenAI',
            model: 'dall-e-3',
            count: 1,
          },
        }),
      });

      const response = await fetch('/api/images/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: 'A beautiful sunset', profileId: '123' }),
      });

      const data = await response.json();

      expect(data.data).toHaveLength(1);
      expect(data.data[0].id).toBe('img-1');
      expect(data.data[0].url).toBe(mockGeneratedImage);
      expect(data.data[0].revisedPrompt).toBeDefined();
      expect(data.metadata.model).toBe('dall-e-3');
    });

    it('should handle multiple generated images', async () => {
      (global.fetch as jest.Mock).mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          data: [
            { id: 'img-1', url: 'data:image/png;base64,...', mimeType: 'image/png' },
            { id: 'img-2', url: 'data:image/png;base64,...', mimeType: 'image/png' },
            { id: 'img-3', url: 'data:image/png;base64,...', mimeType: 'image/png' },
          ],
          metadata: { prompt: 'test', provider: 'OpenAI', model: 'dall-e-3', count: 3 },
        }),
      });

      const response = await fetch('/api/images/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: 'test', profileId: '123', options: { n: 3 } }),
      });

      const data = await response.json();

      expect(data.data).toHaveLength(3);
      expect(data.metadata.count).toBe(3);
    });
  });

  describe('Image Tagging in Generation', () => {
    it('should include tags when generating with context', async () => {
      const requestPayload = {
        prompt: 'A character portrait',
        profileId: '550e8400-e29b-41d4-a716-446655440000',
        tags: [
          {
            tagType: 'CHARACTER',
            tagId: 'char-123',
          },
        ],
      };

      (global.fetch as jest.Mock).mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          data: [
            {
              id: 'img-1',
              url: 'data:image/png;base64,...',
              mimeType: 'image/png',
              tags: [
                {
                  tagType: 'CHARACTER',
                  tagId: 'char-123',
                },
              ],
            },
          ],
          metadata: { prompt: 'test', provider: 'OpenAI', model: 'dall-e-3', count: 1 },
        }),
      });

      const response = await fetch('/api/images/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestPayload),
      });

      const data = await response.json();

      expect(data.data[0].tags).toHaveLength(1);
      expect(data.data[0].tags[0].tagType).toBe('CHARACTER');
    });

    it('should support multiple tag types in generation', async () => {
      const requestPayload = {
        prompt: 'A scene from a roleplay',
        profileId: '550e8400-e29b-41d4-a716-446655440000',
        tags: [
          { tagType: 'CHARACTER', tagId: 'char-123' },
          { tagType: 'CHARACTER', tagId: 'persona-456' },
          { tagType: 'CHAT', tagId: 'chat-789' },
        ],
      };

      (global.fetch as jest.Mock).mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          data: [
            {
              id: 'img-1',
              url: 'data:image/png;base64,...',
              mimeType: 'image/png',
              tags: [
                { tagType: 'CHARACTER', tagId: 'char-123' },
                { tagType: 'CHARACTER', tagId: 'persona-456' },
                { tagType: 'CHAT', tagId: 'chat-789' },
              ],
            },
          ],
          metadata: { prompt: 'test', provider: 'OpenAI', model: 'dall-e-3', count: 1 },
        }),
      });

      const response = await fetch('/api/images/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestPayload),
      });

      const data = await response.json();

      expect(data.data[0].tags).toHaveLength(3);
    });
  });

  describe('Provider-Specific Options', () => {
    it('should accept size parameter for OpenAI', async () => {
      const sizes = ['256x256', '512x512', '1024x1024', '1792x1024', '1024x1792'];

      for (const size of sizes) {
        (global.fetch as jest.Mock).mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            data: [{ id: 'img-1', url: 'data:image/png;base64,...', mimeType: 'image/png' }],
            metadata: { prompt: 'test', provider: 'OpenAI', model: 'dall-e-3', count: 1 },
          }),
        });

        const response = await fetch('/api/images/generate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ prompt: 'test', profileId: '123', options: { size } }),
        });

        expect(response.ok).toBe(true);
      }
    });

    it('should accept aspect ratio for Gemini', async () => {
      const aspectRatios = ['1:1', '16:9', '4:3', '3:4', '9:16'];

      for (const aspectRatio of aspectRatios) {
        (global.fetch as jest.Mock).mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            data: [{ id: 'img-1', url: 'data:image/png;base64,...', mimeType: 'image/png' }],
            metadata: { prompt: 'test', provider: 'Google', model: 'gemini-2.5-flash-image', count: 1 },
          }),
        });

        const response = await fetch('/api/images/generate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ prompt: 'test', profileId: '123', options: { aspectRatio } }),
        });

        expect(response.ok).toBe(true);
      }
    });
  });

  describe('Image Metadata Storage', () => {
    it('should store generation metadata for generated images', async () => {
      (global.fetch as jest.Mock).mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          data: [
            {
              id: 'img-1',
              url: 'data:image/png;base64,...',
              mimeType: 'image/png',
              source: 'generated',
              generationPrompt: 'A beautiful sunset over mountains',
              generationModel: 'dall-e-3',
            },
          ],
          metadata: { prompt: 'A beautiful sunset over mountains', provider: 'OpenAI', model: 'dall-e-3', count: 1 },
        }),
      });

      const response = await fetch('/api/images/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: 'A beautiful sunset over mountains', profileId: '123' }),
      });

      const data = await response.json();

      expect(data.data[0].source).toBe('generated');
      expect(data.data[0].generationPrompt).toBe('A beautiful sunset over mountains');
      expect(data.data[0].generationModel).toBe('dall-e-3');
    });
  });
});
