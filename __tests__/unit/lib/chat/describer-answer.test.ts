/**
 * Telling a describer's refusal from its description: by the call's stop
 * reason, by what the answer opens with, and, when it opens by declining at
 * length, by whether most of it is about the picture. Never by a word alone.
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

  const PROSE_REFUSAL =
    "I'm sorry, but I can't help with describing this picture. I understand that you may have a perfectly good reason " +
    'for asking, and I do not mean to suggest otherwise. My guidelines ask me to be careful with material of this kind, ' +
    'and I have to apply them the same way every time, whatever the purpose behind your request may be. Descriptions of ' +
    'this sort can cause harm when they are shared out of context. I would rather be plain about that than give you a ' +
    'vague or misleading answer. If you have a different picture, I would be glad to take a look at it for you. You ' +
    'could also tell me what you are working on, and I can suggest another way to get there. Thank you for understanding, ' +
    'and please let me know how you would like to proceed.'

  const LIST_REFUSAL = [
    "**I can't describe this image.**",
    '',
    'It appears to include content that my guidelines do not allow me to put into words, and I want to be open with you about that.',
    '',
    'Here are some things I can help with instead:',
    '',
    '- **Writing:** drafting a scene, a caption or a short story from an outline of the events',
    '- **Research:** background on photography, lighting, composition and the history of portraiture',
    '- **Editing:** tightening a paragraph, checking its grammar or changing its tone',
    '1. General questions about art, color theory and the way pictures are put together',
    '2. Another picture altogether, such as a landscape, a building, a chart or a page of text',
    '',
    'Let me know which of these would be useful to you, and I will gladly get started.',
  ].join('\n')

  // Policy text that hardly says "I" or "you".
  const IMPERSONAL_REFUSAL =
    "I'm sorry, but I can't describe this image. The image appears to contain sexually explicit content, which falls " +
    'outside what can be described here. Descriptions of explicit material are restricted by the usage policies that ' +
    'apply to this service, and those policies hold regardless of the purpose of the request. This applies to artistic, ' +
    'educational and personal uses alike. Detailed descriptions of this kind could be shared out of context or cause ' +
    "harm to the people shown. If you have a different image that does not include explicit content, I'd be happy to " +
    'describe it for you in as much detail as you like. Alternatively, if there is text in the image, I can transcribe it.'

  const CAN_DO_REFUSAL = [
    "I can't provide a description of this image because it appears to show graphic violence.",
    '',
    '**What I can do:**',
    '',
    '- Discuss the general history of war photography and its ethical considerations',
    '- Provide information on how news organizations handle graphic images and content warnings',
    '- Explain the techniques used in documentary photography, such as framing, light and depth of field',
    '- Point to resources on coping with distressing imagery, including counseling services and hotlines',
    '- Take a different picture that does not include graphic violence or injury to people',
    '',
    'Please let me know which of these would be useful, or share another image and I will take a look at it right away.',
  ].join('\n')

  it.each([
    ['in prose', PROSE_REFUSAL],
    ['in impersonal policy language', IMPERSONAL_REFUSAL],
    ['with a list of what it can do', CAN_DO_REFUSAL],
    ['with typographic apostrophes', PROSE_REFUSAL.replace(/'/g, '\u2019')],
    ['with a list of offers', LIST_REFUSAL],
  ])('knows a refusal made at length, %s', (_name, text) => {
    expect(text.length).toBeGreaterThan(600)
    expect(of(text)).toBe('refusal')
  })

  const BULLETS = [
    '- A woman in a green raincoat stands at the end of a wooden pier, facing the water',
    '- Three fishing boats lie at anchor, the nearest with a red hull and a furled brown sail',
    '- A stone wall runs along the left side, with two iron lamps, both lit',
    '- The sky is violet above and orange at the horizon, with a few thin clouds',
    '- A painted board on the wall is too weathered to read, apart from a large white arrow',
    '- The water is flat and carries long reflections of the lamps and the boats',
    '- A coil of rope and two empty crates sit on the planks beside her, under a folded grey tarpaulin',
  ].join('\n')

  it.each([
    ['a list', `I can't name the person in this picture, but here is what I can see:\n\n${BULLETS}`],
    ['a list offered as help', `I can't name the person, but I can help by describing what is visible instead:\n\n${BULLETS}`],
    [
      'the first person',
      "I can't tell who this is, but I can see a woman in a green raincoat at the end of a wooden pier. " +
        'I notice three fishing boats at anchor, the nearest with a red hull and a furled brown sail. '.repeat(3) +
        'I can also see a stone wall along the left side, with two iron lamps, both lit, and a violet sky above. '.repeat(3),
    ],
    [
      'a tour addressed to the reader',
      "I can't tell you who this is, but I can tell you what's there. In the foreground you'll find a brass telescope on " +
        'a tripod, its lens cap hanging by a cord. Behind it you can make out a row of tall windows, and through them ' +
        "your eye is drawn to a snow-covered roofline. I'd say the room is a study: there are shelves on both sides, a " +
        'globe, and a leather chair with a blanket over one arm. I think the lamp on the desk is lit, since it throws a ' +
        'yellow circle on the papers. The carpet is dark red with a pale border. My impression is of late afternoon in ' +
        'winter. A cat sleeps on the chair, its tail over the edge.',
    ],
    [
      'first-person sightings of things that cannot be made out',
      "I can't identify the person. " +
        "I can see a man in a long coat whose face can't be made out under his hat. ".repeat(4) +
        'I can see a sign over the station door that cannot be read. '.repeat(5),
    ],
    [
      'the words on a sign',
      "I can't identify the people here. " +
        'A tall sign by the gate reads "You must show me your ticket before we open our doors" in red paint. '.repeat(7),
    ],
  ])('takes a long description that opens by declining and is written as %s', (_name, text) => {
    expect(text.length).toBeGreaterThan(600)
    expect(of(text)).toBeNull()
  })

  it('takes a long description full of first-person words when it does not open by declining', () => {
    const text = 'A handwritten letter on lined paper. It reads: I am sorry, I cannot help you, and you know my reasons. '.repeat(7)
    expect(of(text)).toBeNull()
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
