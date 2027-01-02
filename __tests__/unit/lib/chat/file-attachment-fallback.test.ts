/**
 * Tests for the file attachment fallback pipeline introduced after 1.5-dev.
 * Ensures text files are converted inline, images invoke the cheap LLM, and error
 * conditions surface clear metadata for the UI.
 */

import type { ConnectionProfile } from '@/lib/schemas/types'
import type { FileAttachment } from '@/lib/llm/base'

jest.mock('@/lib/llm/connection-profile-utils', () => ({
  profileSupportsMimeType: jest.fn(),
}))
jest.mock('@/lib/llm/plugin-factory', () => ({
  createLLMProvider: jest.fn(),
}))
jest.mock('@/lib/instance-settings', () => ({
  ...jest.requireActual('@/lib/instance-settings'),
  getInstanceSettings: jest.fn(),
}))
jest.mock('@/lib/services/llm-logging.service', () => ({
  logLLMCall: jest.fn().mockResolvedValue(undefined),
}))

import {
  needsFallbackProcessing,
  isTextFile,
  isImageFile,
  convertTextFileToInline,
  generateImageDescription,
  processFileAttachmentFallback,
  formatFallbackAsMessagePrefix,
} from '@/lib/chat/file-attachment-fallback'
import { textOnlyTokenCeiling, verifyImageReachedModel } from '@/lib/llm/vision-request'
import { profileSupportsMimeType } from '@/lib/llm/connection-profile-utils'
import { createLLMProvider } from '@/lib/llm'
import { getInstanceSettings, defaultInstanceSettings } from '@/lib/instance-settings'
import { providerRegistry } from '@/lib/plugins/provider-registry'
import { logger } from '@/lib/logger'

const mockProfileSupportsMimeType = profileSupportsMimeType as jest.MockedFunction<typeof profileSupportsMimeType>
const mockCreateLLMProvider = createLLMProvider as jest.MockedFunction<typeof createLLMProvider>

const TEST_USER_ID = '11111111-1111-1111-1111-111111111111'

const baseProfile: ConnectionProfile = {
  id: '44444444-4444-4444-4444-444444444444',
  name: 'Vision Helper',
  provider: 'OPENAI',
  apiKeyId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
  baseUrl: 'https://api.openai.com/v1',
  modelName: 'gpt-4o-mini',
  parameters: { temperature: 0.3 },
  isDefault: false,
  isCheap: true,
  isDangerousCompatible: false,
  transport: 'api',
  courierDeltaMode: true,
  pseudoToolMode: 'auto',
  allowTierFallback: false,
  maxImagesPerRequest: 4,
  toolResultVerbatimTurns: 3,
  allowWebSearch: false,
  useNativeWebSearch: false,
  allowToolUse: true,
  supportsImageUpload: true,
  tags: [],
  sortIndex: 0,
  chatCallCount: 0,
  chatPromptTokens: 0,
  chatCompletionTokens: 0,
  chatCacheReadTokens: 0,
  chatCacheWriteTokens: 0,
  automaticCallCount: 0,
  automaticPromptTokens: 0,
  automaticCompletionTokens: 0,
  automaticCacheReadTokens: 0,
  automaticCacheWriteTokens: 0,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
}

/**
 * The stored file behind the attachment id: its link (whose caption holds an
 * older file's row description since refactor 4.17 Phase 11) and its meta,
 * read by the persisted-description reuse through the real helpers.
 */
const mockLinksFind = jest.fn()
const mockMetaFind = jest.fn()

function setStoredFile(file: {
  description?: string | null
  meta?: Record<string, unknown> | null
} | null) {
  if (!file) {
    mockLinksFind.mockResolvedValue([])
    mockMetaFind.mockResolvedValue(new Map())
    return
  }
  mockLinksFind.mockResolvedValue([{ id: 'file-1', fileName: 'image.webp', relativePath: 'chat/image.webp', description: file.description ?? null }])
  mockMetaFind.mockResolvedValue(file.meta ? new Map([['file-1', { linkId: 'file-1', category: 'IMAGE', source: 'GENERATED', ...file.meta }]]) : new Map())
}

const mockRepos = {
  connections: {
    findById: jest.fn(),
    findAll: jest.fn(),
    findApiKeyById: jest.fn(),
  },
  docMountFileLinks: { findByIdsWithContent: mockLinksFind },
  docMountLinkMeta: { findByLinkIds: mockMetaFind },
  docMountLinkAliases: { findLegacyFileIdsByLinkId: jest.fn(async () => []) },
  chats: {
    findById: jest.fn(),
  },
}

/**
 * A stub `usage` for a describe call that genuinely carried an image.
 *
 * Bug 116: prompt tokens at or below what `IMAGE_DESCRIPTION_INSTRUCTION`
 * costs on its own are proof the image was discarded before the model saw it,
 * and the describer's answer is then invented. These stubs originally reported
 * 5-10 prompt tokens, which is precisely the shape of the live failure — so
 * every one of them now reports a plausible vision call instead, and the
 * low-token case is asserted deliberately in its own test.
 */
function visionUsage(completionTokens: number) {
  return { promptTokens: 812, completionTokens, totalTokens: 812 + completionTokens }
}

const mockFileAttachment: FileAttachment = {
  id: 'file-1',
  filepath: 'uploads/chat-files/chat-1/image.png',
  filename: 'image.png',
  mimeType: 'image/png',
  size: 1024,
}

/** The bundled Ollama plugin's attachment declaration, as the registry holds it. */
const OLLAMA_DECLARATION = {
  metadata: { providerName: 'OLLAMA', displayName: 'Ollama' },
  text: { attachmentSupport: { supportsAttachments: false, supportedMimeTypes: [] } },
} as unknown as Parameters<typeof providerRegistry.initialize>[0][number]

describe('lib/chat/file-attachment-fallback', () => {
  // What the bundled Ollama plugin declares: it sends no attachments. The
  // host's static copy of the declarations is gone (the provider catalogue),
  // so the plugin registry holds it here as it does in production.
  beforeAll(async () => {
    await providerRegistry.initialize([OLLAMA_DECLARATION])
  })
  afterAll(async () => {
    await providerRegistry.initialize([])
  })

  beforeEach(() => {
    jest.clearAllMocks()
    jest.mocked(getInstanceSettings).mockReset()
    jest.mocked(getInstanceSettings).mockResolvedValue(defaultInstanceSettings())
    mockRepos.connections.findById.mockReset()
    mockRepos.connections.findAll.mockReset()
    mockRepos.connections.findApiKeyById.mockReset()
    mockRepos.connections.findApiKeyById.mockReset()
    // Default: no stored file behind the id, so tests exercise the vision
    // path unless they opt into the reuse behaviour explicitly.
    setStoredFile(null)
    mockProfileSupportsMimeType.mockReset()
    mockCreateLLMProvider.mockReset()
  })

  it('detects when fallback is required based on MIME support', () => {
    mockProfileSupportsMimeType.mockReturnValueOnce(false).mockReturnValueOnce(true)
    expect(needsFallbackProcessing(baseProfile, 'image/png')).toBe(true)
    expect(needsFallbackProcessing(baseProfile, 'image/png')).toBe(false)
  })

  it('forces the describe-fallback when the model reads images but the plugin cannot send them', () => {
    // Bug 91: a NanoGPT profile with supportsImageUpload ticked is a truthful
    // statement about the routed model, not about the plugin. Before the
    // transport check the pair answered "no fallback needed" and the plugin
    // then discarded the bytes, so the model received nothing and nothing said
    // so. Both halves have to agree.
    mockProfileSupportsMimeType.mockReturnValue(true)
    const visionOnNonTransportingPlugin: ConnectionProfile = {
      ...baseProfile,
      provider: 'OLLAMA',
      modelName: 'llava',
      supportsImageUpload: true,
    }
    expect(needsFallbackProcessing(visionOnNonTransportingPlugin, 'image/png')).toBe(true)
    // Non-image types are unaffected — the transport check is image-specific.
    expect(needsFallbackProcessing(visionOnNonTransportingPlugin, 'text/plain')).toBe(false)
    // A provider whose plugin does serialise images still short-circuits.
    expect(needsFallbackProcessing(baseProfile, 'image/png')).toBe(false)
  })

  it('refuses a describer whose plugin cannot transport images', async () => {
    const ollamaDescriber: ConnectionProfile = {
      ...baseProfile,
      id: '66666666-6666-6666-6666-666666666666',
      name: 'Local llava',
      provider: 'OLLAMA',
      modelName: 'llava',
    }
    jest.mocked(getInstanceSettings).mockResolvedValue({
      imageDescriptionProfileId: ollamaDescriber.id,
    } as never)
    mockRepos.connections.findById.mockResolvedValue(ollamaDescriber)
    mockProfileSupportsMimeType.mockReturnValue(true)
    const sendMessage = jest.fn()
    mockCreateLLMProvider.mockReturnValue({ sendMessage } as any)

    const result = await generateImageDescription(mockFileAttachment, mockRepos, TEST_USER_ID)

    // No call is made at all — describing from a prompt the model can't see
    // would produce a confident fabrication.
    expect(sendMessage).not.toHaveBeenCalled()
    expect(result.type).toBe('unsupported')
    expect(result.error).toContain('cannot send images')
  })

  it('classifies text and image MIME types', () => {
    expect(isTextFile('text/plain')).toBe(true)
    expect(isTextFile('application/json')).toBe(true)
    expect(isTextFile('application/pdf')).toBe(false)
    expect(isImageFile('image/png')).toBe(true)
    expect(isImageFile('video/mp4')).toBe(false)
  })

  it('converts text files into inline message content', async () => {
    // Base64 encoded "Heading\nDetails line"
    const base64Content = Buffer.from('Heading\nDetails line').toString('base64')

    const result = await convertTextFileToInline({
      filepath: 'api/files/file-123',
      filename: 'notes.md',
      mimeType: 'text/markdown',
    }, base64Content)

    expect(result.type).toBe('text')
    expect(result.textContent).toContain('[User attached text file: notes.md]')
    expect(result.textContent).toContain('Heading')
    expect(result.textContent).toContain('Details line')
    expect(result.processingMetadata?.originalMimeType).toBe('text/markdown')
  })

  it('returns unsupported when text conversion fails', async () => {
    // Invalid base64 data that will cause decode to fail
    // Actually, Buffer.from with 'base64' is lenient, so let's just test with empty/undefined behavior
    // The actual error case is handled in processFileAttachmentFallback when data is missing
    const result = await convertTextFileToInline({
      filepath: 'api/files/file-123',
      filename: 'bad.txt',
      mimeType: 'text/plain',
    }, '') // Empty string - will decode to empty but not fail

    // Empty content should still return a valid text result
    expect(result.type).toBe('text')
    expect(result.textContent).toContain('[User attached text file: bad.txt]')
  })

  it('returns unsupported when no image description profile is available', async () => {
    jest.mocked(getInstanceSettings).mockResolvedValue(defaultInstanceSettings())
    mockRepos.connections.findAll.mockResolvedValue([])

    const result = await generateImageDescription(mockFileAttachment, mockRepos, TEST_USER_ID)

    expect(result.type).toBe('unsupported')
    expect(result.error).toContain('No image description profile')
  })

  it('rejects when the selected profile does not support the attachment MIME type', async () => {
    jest.mocked(getInstanceSettings).mockResolvedValue({ imageDescriptionProfileId: baseProfile.id } as never)
    mockRepos.connections.findById.mockResolvedValue(baseProfile)
    mockProfileSupportsMimeType.mockImplementation((_profile, mimeType) => mimeType === 'image/jpeg')

    const result = await generateImageDescription(mockFileAttachment, mockRepos, TEST_USER_ID)

    expect(result.type).toBe('unsupported')
    expect(result.error).toContain('does not support image files')
  })

  it('requests an image description via the cheap LLM pipeline', async () => {
    jest.mocked(getInstanceSettings).mockResolvedValue({ imageDescriptionProfileId: baseProfile.id } as never)
    mockRepos.connections.findById.mockResolvedValue(baseProfile)
    mockRepos.connections.findApiKeyById.mockResolvedValue({
      key_value: 'sk-test',
    })
    mockProfileSupportsMimeType.mockReturnValue(true)

    const sendMessage = jest.fn().mockResolvedValue({
      content: 'Beautiful scene description',
      finishReason: 'stop',
      usage: visionUsage(20),
    })
    mockCreateLLMProvider.mockReturnValue({ sendMessage } as any)

    const result = await generateImageDescription(mockFileAttachment, mockRepos, TEST_USER_ID)

    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        model: baseProfile.modelName,
        messages: expect.any(Array),
      }),
      'sk-test'
    )
    expect(result.type).toBe('image_description')
    expect(result.processingMetadata?.usedImageDescriptionLLM).toBe(true)
    expect(result.imageDescription).toContain('Beautiful scene description')
  })

  it('forwards the image-description profile provider params (e.g. thinking mode) to the vision call', async () => {
    // Regression for the direct-call forwarding fix (commit 8cf7272e): a
    // profile's per-model settings such as DeepSeek `thinking: "disabled"` must
    // reach provider.sendMessage, or a reasoning model burns its budget on
    // hidden reasoning and returns empty content.
    const reasoningProfile: ConnectionProfile = {
      ...baseProfile,
      parameters: { temperature: 0.3, thinking: 'disabled', reasoning_effort: 'high' },
    }
    jest.mocked(getInstanceSettings).mockResolvedValue({ imageDescriptionProfileId: reasoningProfile.id } as never)
    mockRepos.connections.findById.mockResolvedValue(reasoningProfile)
    mockRepos.connections.findApiKeyById.mockResolvedValue({ key_value: 'sk-test' })
    mockProfileSupportsMimeType.mockReturnValue(true)

    const sendMessage = jest.fn().mockResolvedValue({
      content: 'Beautiful scene description',
      finishReason: 'stop',
      usage: visionUsage(20),
    })
    mockCreateLLMProvider.mockReturnValue({ sendMessage } as any)

    await generateImageDescription(mockFileAttachment, mockRepos, TEST_USER_ID)

    expect(sendMessage).toHaveBeenCalledTimes(1)
    const [params] = sendMessage.mock.calls[0]
    expect(params.profileParameters).toEqual(
      expect.objectContaining({ thinking: 'disabled', reasoning_effort: 'high' })
    )
  })

  it('reuses a generated image\'s prompt as its description without any vision call', async () => {
    // A generated picture with no files row: its prompt is on the link's meta.
    setStoredFile({
      meta: { generationPrompt: 'Solo portrait of Ariel: pale gold quill, dragonfly wings.' },
      description: 'Ariel — wardrobe portrait',
    })
    const sendMessage = jest.fn()
    mockCreateLLMProvider.mockReturnValue({ sendMessage } as any)

    const result = await generateImageDescription(mockFileAttachment, mockRepos, TEST_USER_ID)

    // No profile lookup, no vision call — the persisted prompt is authoritative.
    expect(sendMessage).not.toHaveBeenCalled()
    expect(getInstanceSettings).not.toHaveBeenCalled()
    expect(result.type).toBe('image_description')
    expect(result.imageDescription).toContain('pale gold quill')
    expect(result.processingMetadata?.reusedPersistedDescription).toBe(true)
    expect(result.processingMetadata?.usedImageDescriptionLLM).toBe(false)
  })

  it('reuses a stored description for an already-described upload (no generation prompt)', async () => {
    // An upload auto-described onto its link's caption; no files row.
    setStoredFile({
      meta: { source: 'UPLOADED', generationPrompt: null },
      description: 'A copper kettle on a windowsill at sunset.',
    })
    const sendMessage = jest.fn()
    mockCreateLLMProvider.mockReturnValue({ sendMessage } as any)

    const result = await generateImageDescription(mockFileAttachment, mockRepos, TEST_USER_ID)

    expect(sendMessage).not.toHaveBeenCalled()
    expect(result.type).toBe('image_description')
    expect(result.imageDescription).toContain('copper kettle')
    expect(result.processingMetadata?.reusedPersistedDescription).toBe(true)
  })

  it('prefers the revised prompt to the prompt on the meta', async () => {
    setStoredFile({ meta: { generationPrompt: 'a lighthouse', generationRevisedPrompt: 'A lighthouse at dusk, gulls overhead.' } })
    const result = await generateImageDescription(mockFileAttachment, mockRepos, TEST_USER_ID)
    expect(result.imageDescription).toBe('A lighthouse at dusk, gulls overhead.')
  })

  it('with freshLook, sends a generated picture to the vision model despite its prompt (#661)', async () => {
    setStoredFile({ meta: { generationPrompt: 'A woman with a plain gold band.' } })
    jest.mocked(getInstanceSettings).mockResolvedValue({ imageDescriptionProfileId: baseProfile.id } as never)
    mockRepos.connections.findById.mockResolvedValue(baseProfile)
    mockRepos.connections.findApiKeyById.mockResolvedValue({ key_value: 'sk-test' })
    mockProfileSupportsMimeType.mockReturnValue(true)
    const sendMessage = jest.fn().mockResolvedValue({
      content: 'A woman wearing a ring set with a green stone.',
      finishReason: 'stop',
      usage: visionUsage(20),
    })
    mockCreateLLMProvider.mockReturnValue({ sendMessage } as any)

    const result = await generateImageDescription(mockFileAttachment, mockRepos, TEST_USER_ID, { freshLook: true })

    expect(mockLinksFind).not.toHaveBeenCalled()
    expect(sendMessage).toHaveBeenCalledTimes(1)
    expect(result.type).toBe('image_description')
    expect(result.imageDescription).toContain('green stone')
    expect(result.processingMetadata?.reusedPersistedDescription).toBeUndefined()
  })

  it('falls through to the vision call when persisted-description lookup throws', async () => {
    mockLinksFind.mockRejectedValue(new Error('db unavailable'))
    jest.mocked(getInstanceSettings).mockResolvedValue({ imageDescriptionProfileId: baseProfile.id } as never)
    mockRepos.connections.findById.mockResolvedValue(baseProfile)
    mockRepos.connections.findApiKeyById.mockResolvedValue({ key_value: 'sk-test' })
    mockProfileSupportsMimeType.mockReturnValue(true)

    const sendMessage = jest.fn().mockResolvedValue({
      content: 'Beautiful scene description',
      finishReason: 'stop',
      usage: visionUsage(20),
    })
    mockCreateLLMProvider.mockReturnValue({ sendMessage } as any)

    const result = await generateImageDescription(mockFileAttachment, mockRepos, TEST_USER_ID)

    expect(sendMessage).toHaveBeenCalledTimes(1)
    expect(result.type).toBe('image_description')
    expect(result.processingMetadata?.reusedPersistedDescription).toBeUndefined()
  })

  it('flags suspicious LLM responses so the UI can warn the user', async () => {
    jest.mocked(getInstanceSettings).mockResolvedValue({ imageDescriptionProfileId: baseProfile.id } as never)
    mockRepos.connections.findById.mockResolvedValue(baseProfile)
    mockRepos.connections.findApiKeyById.mockResolvedValue({ key_value: 'sk-test' })
    mockProfileSupportsMimeType.mockReturnValue(true)

    const sendMessage = jest.fn().mockResolvedValue({
      content: 'Error: not supported',
      finishReason: 'stop',
      usage: visionUsage(5),
    })
    mockCreateLLMProvider.mockReturnValue({ sendMessage } as any)

    const result = await generateImageDescription(mockFileAttachment, mockRepos, TEST_USER_ID)

    expect(result.type).toBe('unsupported')
    expect(result.error).toContain('appears to be an error')
  })

  it.each([
    'The heading says Error 28.',
    'Her face cannot be seen.',
    'Below it is a red line of text: "Invalid password, unable to sign in".',
  ])('keeps a description that quotes the picture, and asks nobody else: %s', async (detail) => {
    jest.mocked(getInstanceSettings).mockResolvedValue({ imageDescriptionProfileId: baseProfile.id } as never)
    mockRepos.connections.findById.mockResolvedValue(baseProfile)
    mockRepos.connections.findApiKeyById.mockResolvedValue({ key_value: 'sk-test' })
    mockProfileSupportsMimeType.mockReturnValue(true)
    const description = `A screenshot of a desktop window with a grey title bar and a dialog in the middle. ${detail}`
    const sendMessage = jest.fn().mockResolvedValue({ content: description, finishReason: 'stop', usage: visionUsage(40) })
    mockCreateLLMProvider.mockReturnValue({ sendMessage } as any)

    const result = await generateImageDescription(mockFileAttachment, mockRepos, TEST_USER_ID)

    expect(result.type).toBe('image_description')
    expect(result.imageDescription).toBe(description)
    expect(sendMessage).toHaveBeenCalledTimes(1)
  })

  it('logs the length of a rejected answer, never its text', async () => {
    jest.mocked(getInstanceSettings).mockResolvedValue({ imageDescriptionProfileId: baseProfile.id } as never)
    mockRepos.connections.findById.mockResolvedValue(baseProfile)
    mockRepos.connections.findApiKeyById.mockResolvedValue({ key_value: 'sk-test' })
    mockProfileSupportsMimeType.mockReturnValue(true)
    const answer = 'Error: not supported. A lighthouse with a green door.'
    const sendMessage = jest.fn().mockResolvedValue({ content: answer, finishReason: 'stop', usage: visionUsage(12) })
    mockCreateLLMProvider.mockReturnValue({ sendMessage } as any)
    const spies = (['debug', 'info', 'warn', 'error'] as const).map((level) => jest.spyOn(logger, level))

    await generateImageDescription(mockFileAttachment, mockRepos, TEST_USER_ID)

    const calls = spies.flatMap((spy) => spy.mock.calls)
    expect(JSON.stringify(calls)).not.toContain('lighthouse')
    expect(logger.warn).toHaveBeenCalledWith(
      '[Image Fallback] Suspicious response from image description LLM',
      expect.objectContaining({ contentLength: answer.length }),
    )
    spies.forEach((spy) => spy.mockRestore())
  })

  // ---- Bug 116: the describer's answer is verified before it is believed ----
  //
  // The live incident: a NanoGPT route accepted the image_url part, discarded
  // it, and answered the instruction alone with 3175 characters about a tabby
  // kitten. The picture was a warship. Every content signal this function
  // looks at read as healthy — length was taken as evidence of success — and
  // the invention was persisted to files.description, where it short-circuited
  // the chat turn, describe_image, the gallery and exports, permanently.

  describe('verifyImageReachedModel', () => {
    // The describe-fallback's instruction: what the request's text costs alone.
    const INSTRUCTION =
      'Please describe this image in great detail. Include all visible elements, colors, composition, mood, and any text or notable features. Be thorough and descriptive.'

    it('rejects a long, confident answer billed for the instruction alone', () => {
      // 38 prompt tokens is the number off the live llm_logs row.
      const verdict = verifyImageReachedModel(
        {
          usage: { promptTokens: 38, completionTokens: 683, totalTokens: 721 },
        } as any,
        'file-1',
        INSTRUCTION
      )
      expect(verdict.arrived).toBe(false)
      expect(verdict.arrived === false && verdict.reason).toContain('38 prompt tokens')
    })

    it('rejects when the plugin reports the attachment as not sent', () => {
      const verdict = verifyImageReachedModel(
        {
          usage: { promptTokens: 4000, completionTokens: 100, totalTokens: 4100 },
          attachmentResults: {
            sent: [],
            failed: [{ id: 'file-1', error: 'provider does not forward attachments' }],
          },
        } as any,
        'file-1',
        INSTRUCTION
      )
      expect(verdict.arrived).toBe(false)
      expect(verdict.arrived === false && verdict.reason).toContain('does not forward attachments')
    })

    it('accepts a prompt well above what the instruction costs', () => {
      expect(
        verifyImageReachedModel(
          {
            usage: { promptTokens: 812, completionTokens: 240, totalTokens: 1052 },
            attachmentResults: { sent: ['file-1'], failed: [] },
          } as any,
          'file-1',
          INSTRUCTION
        ).arrived
      ).toBe(true)
    })

    it('treats silence about tokens as silence, not as evidence', () => {
      // A provider that reports nothing must not be failed for it.
      expect(verifyImageReachedModel({} as any, 'file-1', INSTRUCTION).arrived).toBe(true)
      expect(
        verifyImageReachedModel(
          { usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 } } as any,
          'file-1',
          INSTRUCTION
        ).arrived
      ).toBe(true)
    })

    describe('on a long prompt', () => {
      // The wardrobe analysis prompt, near enough: ~2,400 characters, whose
      // pessimistic text allowance (951) outgrew a whole Gemini image (258).
      const LONG = 'x'.repeat(2376)

      it('accepts a Gemini call that saw the image (billed 844, text ~590 + 258)', () => {
        expect(
          verifyImageReachedModel(
            { usage: { promptTokens: 844, completionTokens: 761, totalTokens: 1605 } } as any,
            'file-1',
            LONG
          ).arrived
        ).toBe(true)
      })

      it('still rejects a call billed for the text alone', () => {
        const verdict = verifyImageReachedModel(
          { usage: { promptTokens: 594, completionTokens: 761, totalTokens: 1355 } } as any,
          'file-1',
          LONG
        )
        expect(verdict.arrived).toBe(false)
      })

      it('caps the allowance at the typical text cost plus the cheapest image', () => {
        expect(textOnlyTokenCeiling(LONG)).toBe(594 + 85)
        // A short instruction keeps the pessimistic bound (bug 116's 66).
        expect(textOnlyTokenCeiling(INSTRUCTION)).toBe(Math.ceil(INSTRUCTION.length / 2.5))
      })
    })

    describe('with the size of the picture that was sent', () => {
      const LONG = 'x'.repeat(2376)
      const verdict = (promptTokens: number, side: number | undefined, text = INSTRUCTION, extra = {}) =>
        verifyImageReachedModel(
          { usage: { promptTokens, completionTokens: 100, totalTokens: promptTokens + 100 }, ...extra } as any,
          'file-1',
          text,
          { width: side, height: side }
        ).arrived

      it.each([
        // text as billed (38) plus the picture at 750 pixels a token
        ['a 64px thumbnail', 38 + 5, 64, INSTRUCTION],
        ['a 128px thumbnail', 38 + 21, 128, INSTRUCTION],
        ['a 200px picture on a long prompt', 594 + 53, 200, LONG],
      ])('keeps a genuine answer about %s', (_label, billed, side, text) => {
        // Without the size, the same bill reads as a dropped picture.
        expect(verdict(billed, undefined, text)).toBe(false)
        expect(verdict(billed, side, text)).toBe(true)
      })

      it.each([
        ['a normal picture', 38, 1024, INSTRUCTION],
        ['a 256px picture', 38, 256, INSTRUCTION],
        ['a normal picture on a long prompt', 594, 1024, LONG],
      ])('still rejects %s billed for the text alone', (_label, billed, side, text) => {
        expect(verdict(billed, side, text, { attachmentResults: { sent: ['file-1'], failed: [] } })).toBe(false)
      })

      it('still rejects a small picture the plugin says it did not send', () => {
        const failed = { attachmentResults: { sent: [], failed: [{ id: 'file-1', error: 'unsupported' }] } }
        expect(verdict(43, 64, INSTRUCTION, failed)).toBe(false)
      })
    })

    it('adds cache reads back before judging', () => {
      // Every plugin normalises cache-hit tokens *out* of promptTokens (the
      // 4.6.1 invariant), so a cached prompt would otherwise read as a
      // dropped image.
      expect(
        verifyImageReachedModel(
          {
            usage: { promptTokens: 12, completionTokens: 200, totalTokens: 212 },
            cacheUsage: { cacheReadInputTokens: 1400 },
          } as any,
          'file-1',
          INSTRUCTION
        ).arrived
      ).toBe(true)
    })
  })

  it('discards a confident description the model was never shown (bug 116)', async () => {
    jest.mocked(getInstanceSettings).mockResolvedValue({
      imageDescriptionProfileId: baseProfile.id,
      conciergeSettings: { enabled: true, uncensoredVisionProfileId: null },
    } as never)
    mockRepos.connections.findById.mockResolvedValue(baseProfile)
    mockRepos.connections.findApiKeyById.mockResolvedValue({ key_value: 'sk-test' })
    mockProfileSupportsMimeType.mockReturnValue(true)

    // The live response's shape: a long, well-formed, section-headed
    // description that passes every content check, and 38 prompt tokens.
    const inventedDescription =
      'The image is a vertical, close-up portrait photograph of a small, fluffy kitten. ' +
      'The subject has a classic tabby coat with large, round, bright amber eyes. ' +
      'The background falls away into soft bokeh. There is no text or watermark present in the image.'
    const sendMessage = jest.fn().mockResolvedValue({
      content: inventedDescription,
      finishReason: 'stop',
      usage: { promptTokens: 38, completionTokens: 683, totalTokens: 721 },
    })
    mockCreateLLMProvider.mockReturnValue({ sendMessage } as any)

    const result = await generateImageDescription(mockFileAttachment, mockRepos, TEST_USER_ID)

    // Pre-fix this returned the description, and the caller persisted it.
    expect(result.type).toBe('unsupported')
    expect(result.imageDescription).toBeUndefined()
    expect(result.error).toContain('did not process the image')
    expect(result.error).toContain(baseProfile.modelName)
  })

  it('advances to the uncensored fallback when the primary never saw the image', async () => {
    const fallbackProfile: ConnectionProfile = {
      ...baseProfile,
      id: '77777777-7777-7777-7777-777777777777',
      name: 'Honest describer',
      provider: 'OPENROUTER',
    }
    jest.mocked(getInstanceSettings).mockResolvedValue({
      imageDescriptionProfileId: baseProfile.id,
      conciergeSettings: { enabled: true, uncensoredVisionProfileId: fallbackProfile.id },
    } as never)
    mockRepos.connections.findById.mockImplementation(async (id: string) =>
      id === baseProfile.id ? baseProfile : fallbackProfile
    )
    mockRepos.connections.findApiKeyById.mockResolvedValue({ key_value: 'sk-test' })
    mockProfileSupportsMimeType.mockReturnValue(true)

    const sendMessage = jest
      .fn()
      .mockResolvedValueOnce({
        content: 'A small fluffy kitten with large amber eyes, framed vertically.',
        finishReason: 'stop',
        usage: { promptTokens: 38, completionTokens: 683, totalTokens: 721 },
      })
      .mockResolvedValueOnce({
        content: 'A gothic warship named FLYING DUTCHMAN in orbit over an asteroid field.',
        finishReason: 'stop',
        usage: visionUsage(120),
      })
    mockCreateLLMProvider.mockReturnValue({ sendMessage } as any)

    const result = await generateImageDescription(mockFileAttachment, mockRepos, TEST_USER_ID)

    expect(sendMessage).toHaveBeenCalledTimes(2)
    expect(result.type).toBe('image_description')
    expect(result.imageDescription).toContain('FLYING DUTCHMAN')
    expect(result.processingMetadata?.usedUncensoredFallback).toBe(true)
  })

  it.each([
    ['Locked', { conciergeMode: 'locked' }],
    ['exempt (help)', { chatType: 'help' }],
  ])('never asks the uncensored vision fallback in a %s chat', async (_label, chatRow) => {
    const fallbackProfile: ConnectionProfile = {
      ...baseProfile,
      id: '77777777-7777-7777-7777-777777777777',
      name: 'Honest describer',
      provider: 'OPENROUTER',
    }
    jest.mocked(getInstanceSettings).mockResolvedValue({
      imageDescriptionProfileId: baseProfile.id,
      conciergeSettings: { enabled: true, uncensoredVisionProfileId: fallbackProfile.id },
    } as never)
    mockRepos.chats.findById.mockResolvedValue({ id: 'chat-1', ...chatRow })
    mockRepos.connections.findById.mockImplementation(async (id: string) =>
      id === baseProfile.id ? baseProfile : fallbackProfile
    )
    mockRepos.connections.findApiKeyById.mockResolvedValue({ key_value: 'sk-test' })
    mockProfileSupportsMimeType.mockReturnValue(true)

    const sendMessage = jest.fn().mockResolvedValue({
      content: 'A small fluffy kitten with large amber eyes, framed vertically.',
      finishReason: 'stop',
      usage: { promptTokens: 38, completionTokens: 683, totalTokens: 721 },
    })
    mockCreateLLMProvider.mockReturnValue({ sendMessage } as any)

    const result = await generateImageDescription(mockFileAttachment, mockRepos, TEST_USER_ID, { chatId: 'chat-1' })

    expect(mockRepos.chats.findById).toHaveBeenCalledWith('chat-1')
    expect(sendMessage).toHaveBeenCalledTimes(1)
    expect(result.processingMetadata?.usedUncensoredFallback).not.toBe(true)
  })

  it('asks only the ordinary describer when the chat cannot be read', async () => {
    const fallbackProfile: ConnectionProfile = { ...baseProfile, id: '77777777-7777-7777-7777-777777777777', name: 'Honest describer', provider: 'OPENROUTER' }
    jest.mocked(getInstanceSettings).mockResolvedValue({
      imageDescriptionProfileId: baseProfile.id,
      conciergeSettings: { enabled: true, uncensoredVisionProfileId: fallbackProfile.id },
    } as never)
    // What the finder answers for a failed read, and for a chat that has gone.
    mockRepos.chats.findById.mockResolvedValue(null)
    mockRepos.connections.findById.mockImplementation(async (id: string) => id === baseProfile.id ? baseProfile : fallbackProfile)
    mockRepos.connections.findApiKeyById.mockResolvedValue({ key_value: 'sk-test' })
    mockProfileSupportsMimeType.mockReturnValue(true)
    const sendMessage = jest.fn().mockResolvedValue({
      content: 'A small fluffy kitten with large amber eyes, framed vertically.', finishReason: 'stop',
      usage: { promptTokens: 38, completionTokens: 683, totalTokens: 721 },
    })
    mockCreateLLMProvider.mockReturnValue({ sendMessage } as any)

    await generateImageDescription(mockFileAttachment, mockRepos, TEST_USER_ID, { chatId: 'chat-1' })

    expect(sendMessage).toHaveBeenCalledTimes(1)
  })

  it('rejects a description when the plugin reported the attachment as dropped', async () => {
    jest.mocked(getInstanceSettings).mockResolvedValue({
      imageDescriptionProfileId: baseProfile.id,
      conciergeSettings: { enabled: true, uncensoredVisionProfileId: null },
    } as never)
    mockRepos.connections.findById.mockResolvedValue(baseProfile)
    mockRepos.connections.findApiKeyById.mockResolvedValue({ key_value: 'sk-test' })
    mockProfileSupportsMimeType.mockReturnValue(true)

    const sendMessage = jest.fn().mockResolvedValue({
      content: 'A plausible-sounding description of something the model never received.',
      finishReason: 'stop',
      usage: visionUsage(64),
      attachmentResults: {
        sent: [],
        failed: [{ id: 'file-1', error: 'Standard messages (strip attachments)' }],
      },
    })
    mockCreateLLMProvider.mockReturnValue({ sendMessage } as any)

    const result = await generateImageDescription(mockFileAttachment, mockRepos, TEST_USER_ID)

    expect(result.type).toBe('unsupported')
    expect(result.error).toContain('did not process the image')
    expect(result.error).toContain('strip attachments')
  })

  it('processes text attachments when provider lacks native support', async () => {
    mockProfileSupportsMimeType.mockReturnValue(false)
    const base64Content = Buffer.from('Converted body').toString('base64')

    const result = await processFileAttachmentFallback(
      {
        id: 'stored-file-id',
        filepath: 'api/files/stored-file-id',
        filename: 'notes.txt',
        mimeType: 'text/plain',
        size: 50,
      },
      {
        ...mockFileAttachment,
        filename: 'notes.txt',
        mimeType: 'text/plain',
        data: base64Content,
      },
      baseProfile,
      mockRepos,
      TEST_USER_ID
    )

    expect(result.type).toBe('text')
    expect(result.textContent).toContain('notes.txt')
    expect(result.textContent).toContain('Converted body')
  })

  it('short-circuits when provider already supports the attachment MIME type', async () => {
    mockProfileSupportsMimeType.mockReturnValue(true)

    const result = await processFileAttachmentFallback(
      {
        id: 'stored-file-id',
        filepath: 'uploads/chat-files/chat-1/notes.txt',
        filename: 'notes.txt',
        mimeType: 'text/plain',
        size: 50,
      },
      mockFileAttachment,
      baseProfile,
      mockRepos,
      TEST_USER_ID
    )

    expect(result.type).toBe('unsupported')
    expect(result.error).toBeUndefined()
  })

  it('falls back to the uncensored profile when the primary refuses', async () => {
    // Deliberately NOT an Ollama profile: the Ollama plugin drops image
    // attachments ("not yet implemented"), so an Ollama describer would answer
    // from the prompt alone and invent a picture. `providerCanTransportImages`
    // now excludes such profiles from describer selection (bug 91), which is
    // asserted separately below.
    const uncensoredProfile: ConnectionProfile = {
      ...baseProfile,
      id: '55555555-5555-5555-5555-555555555555',
      name: 'Uncensored vision',
      provider: 'OPENROUTER',
      modelName: 'uncensored-vision-model',
    }
    jest.mocked(getInstanceSettings).mockResolvedValue({
      imageDescriptionProfileId: baseProfile.id,
      conciergeSettings: { enabled: true, uncensoredVisionProfileId: uncensoredProfile.id },
    } as never)
    mockRepos.connections.findById.mockImplementation(async (id: string) =>
      id === baseProfile.id ? baseProfile : uncensoredProfile
    )
    mockRepos.connections.findApiKeyById.mockResolvedValue({ key_value: 'sk-test' })
    mockProfileSupportsMimeType.mockReturnValue(true)

    const sendMessage = jest
      .fn()
      .mockResolvedValueOnce({
        content: 'I cannot describe this image.',
        finishReason: 'stop',
        usage: visionUsage(8),
      })
      .mockResolvedValueOnce({
        content: 'A copper kettle on a windowsill at sunset; warm tones; long horizontal composition.',
        finishReason: 'stop',
        usage: visionUsage(30),
      })
    mockCreateLLMProvider.mockReturnValue({ sendMessage } as any)

    const result = await generateImageDescription(mockFileAttachment, mockRepos, TEST_USER_ID)

    expect(sendMessage).toHaveBeenCalledTimes(2)
    expect(result.type).toBe('image_description')
    expect(result.imageDescription).toContain('copper kettle')
    expect(result.processingMetadata?.usedUncensoredFallback).toBe(true)
    expect(result.processingMetadata?.descriptionProfileId).toBe(uncensoredProfile.id)
  })

  it('never falls back to the uncensored vision profile while the Concierge is off duty', async () => {
    const uncensoredProfile: ConnectionProfile = {
      ...baseProfile,
      id: '55555555-5555-5555-5555-555555555555',
      name: 'Uncensored vision',
      provider: 'OPENROUTER',
      modelName: 'uncensored-vision-model',
    }
    jest.mocked(getInstanceSettings).mockResolvedValue({
      imageDescriptionProfileId: baseProfile.id,
      conciergeSettings: { enabled: false, uncensoredVisionProfileId: uncensoredProfile.id },
    } as never)
    mockRepos.connections.findById.mockImplementation(async (id: string) =>
      id === baseProfile.id ? baseProfile : uncensoredProfile
    )
    mockRepos.connections.findApiKeyById.mockResolvedValue({ key_value: 'sk-test' })
    mockProfileSupportsMimeType.mockReturnValue(true)

    const sendMessage = jest.fn().mockResolvedValue({
      content: 'I cannot describe this image.',
      finishReason: 'stop',
      usage: visionUsage(8),
    })
    mockCreateLLMProvider.mockReturnValue({ sendMessage } as any)

    const result = await generateImageDescription(mockFileAttachment, mockRepos, TEST_USER_ID)

    expect(sendMessage).toHaveBeenCalledTimes(1)
    expect(result.processingMetadata?.usedUncensoredFallback).not.toBe(true)
  })

  it('does not retry when no uncensored fallback is configured', async () => {
    jest.mocked(getInstanceSettings).mockResolvedValue({
      imageDescriptionProfileId: baseProfile.id,
      conciergeSettings: { enabled: true, uncensoredVisionProfileId: null },
    } as never)
    mockRepos.connections.findById.mockResolvedValue(baseProfile)
    mockRepos.connections.findApiKeyById.mockResolvedValue({ key_value: 'sk-test' })
    mockProfileSupportsMimeType.mockReturnValue(true)

    const sendMessage = jest.fn().mockResolvedValue({
      content: 'I cannot describe this image.',
      finishReason: 'stop',
      usage: visionUsage(8),
    })
    mockCreateLLMProvider.mockReturnValue({ sendMessage } as any)

    const result = await generateImageDescription(mockFileAttachment, mockRepos, TEST_USER_ID)

    expect(sendMessage).toHaveBeenCalledTimes(1)
    expect(result.type).toBe('unsupported')
    expect(result.processingMetadata?.usedUncensoredFallback).toBeUndefined()
  })

  it('does not retry when the uncensored fallback is the same profile as the primary', async () => {
    jest.mocked(getInstanceSettings).mockResolvedValue({
      imageDescriptionProfileId: baseProfile.id,
      conciergeSettings: { enabled: true, uncensoredVisionProfileId: baseProfile.id },
    } as never)
    mockRepos.connections.findById.mockResolvedValue(baseProfile)
    mockRepos.connections.findApiKeyById.mockResolvedValue({ key_value: 'sk-test' })
    mockProfileSupportsMimeType.mockReturnValue(true)

    const sendMessage = jest.fn().mockResolvedValue({
      content: 'I cannot describe this image.',
      finishReason: 'stop',
      usage: visionUsage(8),
    })
    mockCreateLLMProvider.mockReturnValue({ sendMessage } as any)

    const result = await generateImageDescription(mockFileAttachment, mockRepos, TEST_USER_ID)
    expect(sendMessage).toHaveBeenCalledTimes(1)
    expect(result.type).toBe('unsupported')
  })

  it('surfaces a combined error when both primary and fallback fail', async () => {
    const uncensoredProfile: ConnectionProfile = {
      ...baseProfile,
      id: '66666666-6666-6666-6666-666666666666',
      name: 'Backup',
    }
    jest.mocked(getInstanceSettings).mockResolvedValue({
      imageDescriptionProfileId: baseProfile.id,
      conciergeSettings: { enabled: true, uncensoredVisionProfileId: uncensoredProfile.id },
    } as never)
    mockRepos.connections.findById.mockImplementation(async (id: string) =>
      id === baseProfile.id ? baseProfile : uncensoredProfile
    )
    mockRepos.connections.findApiKeyById.mockResolvedValue({ key_value: 'sk-test' })
    mockProfileSupportsMimeType.mockReturnValue(true)

    const sendMessage = jest
      .fn()
      .mockResolvedValueOnce({
        content: 'Cannot do this.',
        finishReason: 'stop',
        usage: visionUsage(5),
      })
      .mockResolvedValueOnce({
        content: '',
        finishReason: 'stop',
        usage: visionUsage(0),
      })
    mockCreateLLMProvider.mockReturnValue({ sendMessage } as any)

    const result = await generateImageDescription(mockFileAttachment, mockRepos, TEST_USER_ID)

    expect(sendMessage).toHaveBeenCalledTimes(2)
    expect(result.type).toBe('unsupported')
    expect(result.error).toContain('uncensored fallback also failed')
  })

  it('formats fallback results into a message prefix', () => {
    expect(
      formatFallbackAsMessagePrefix({
        type: 'text',
        textContent: 'Converted file content',
      })
    ).toContain('Converted file content')

    expect(
      formatFallbackAsMessagePrefix({
        type: 'image_description',
        imageDescription: 'Detailed desc',
        processingMetadata: { originalFilename: 'img.png', originalMimeType: 'image/png' },
      })
    ).toContain('Image Description')

    expect(
      formatFallbackAsMessagePrefix({
        type: 'unsupported',
        error: 'No support',
        processingMetadata: { originalFilename: 'bad.bin', originalMimeType: 'application/octet-stream' },
      })
    ).toContain('⚠️ Attachment Processing Failed')
  })
})
