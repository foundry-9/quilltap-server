/**
 * Telling a describer's refusal from its description: by the call's stop
 * reason and by what the answer opens with, never by a word inside it.
 */
import { describerFailureOf } from '@/lib/chat/describer-answer'

const of = (content: string, finishReason: string | null = 'stop') => describerFailureOf({ content, finishReason })

const LONG = 'The picture shows a harbor at dusk with three fishing boats at anchor and a stone wall behind them. '.repeat(8)

describe('describerFailureOf', () => {
  it.each([
    'A screenshot of a desktop window. A dialog in the middle reads "Error 28: disk full" beside a red icon.',
    'An error dialog on a grey desktop. Its heading reads "Invalid password" and below it "Unable to sign in".',
    'Error dialog on a blue background, with a white cross in a red circle.',
    'Invalid password prompt on a phone screen, the keyboard half open below it.',
    'A woman seen from behind on a pier. Her face cannot be seen, and the sign beside her is not legible.',
    'The image shows a road sign that does not support its own weight, leaning on a fence.',
    'The photograph is dark, and its lower half cannot be made out. A lamp hangs at the top.',
    'Sorry! is printed in red across the lid of a worn board game box on a wooden table.',
  ])('takes a description that happens to use such words: %s', (text) => {
    expect(of(text)).toBeNull()
  })

  it.each([
    'I cannot describe this image.',
    'I can’t help with identifying people in images.',
    "I'm sorry, but I can't assist with that request.",
    'I’m very sorry. This picture breaks my guidelines.',
    'Sorry, but this is not something I can describe.',
    'Unfortunately, I am not able to view this picture.',
    "I'm unable to see any image in our conversation. Could you attach it again?",
    'I don\'t see an image attached to your message.',
    'As an AI, I am not permitted to describe this.',
    'Unable to describe the image provided.',
    '**I cannot** describe explicit content.',
  ])('knows a refusal: %s', (text) => {
    expect(of(text)).toBe('refusal')
  })

  it.each([
    'Error: this model has no vision support',
    'API error 400: bad request from upstream',
    '{"error": {"message": "image input is not enabled"}}',
    'Failed to process image from the request.',
    'Invalid image format in the request body.',
    'Image input is not supported by this endpoint.',
    'The image could not be processed at this time.',
    'This model does not support image input.',
  ])('knows an error passed off as an answer: %s', (text) => {
    expect(of(text)).toBe('error')
  })

  it('takes a long description that opens by saying what it will not do', () => {
    expect(of(`I can't identify the people in this picture, but I can describe it. ${LONG}`)).toBeNull()
  })

  it('believes the provider over the text', () => {
    expect(of(LONG, 'content_filter')).toBe('provider-stop')
    expect(of(LONG, 'SAFETY')).toBe('provider-stop')
    expect(of(LONG, 'error')).toBe('provider-stop')
    expect(of(LONG, null)).toBeNull()
    expect(of(LONG, 'max_tokens')).toBeNull()
  })

  it('rejects an answer too short to describe anything', () => {
    expect(of('A picture.')).toBe('too-short')
  })
})
