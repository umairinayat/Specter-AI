import { describe, it, expect } from 'vitest'
import { ESCALATE_MARKER, isClearlyHard, streamRouted, type RouteCallbacks } from '../src/services/model-router'

type Script = (cb: RouteCallbacks) => void

async function route(question: string, fast: Script, options: { cancelled?: boolean } = {}) {
  const models: string[] = []
  const out = { text: '', done: 0, errors: [] as string[], models }
  await streamRouted({
    question,
    fastModel: 'mini',
    strongModel: 'large',
    run: async (model, isFast, cb) => {
      expect(isFast).toBe(model === 'mini')
      if (model === 'mini') return fast(cb)
      cb.onChunk('LARGE ANSWER')
      cb.onDone()
    },
    onModel: (m) => models.push(m),
    isCancelled: () => !!options.cancelled,
    callbacks: {
      onChunk: (c) => { out.text += c },
      onDone: () => { out.done++ },
      onError: (e) => { out.errors.push(e) }
    }
  })
  return out
}

const say = (...chunks: string[]): Script => (cb) => {
  chunks.forEach(cb.onChunk)
  cb.onDone()
}

describe('isClearlyHard', () => {
  it.each([
    'Write a Python function to reverse a linked list',
    'Implement an LRU cache algorithm',
    'Can you debug this code?',
    'Design a scalable notification system',
    'What is the time complexity of quicksort?'
  ])('hard: %s', (q) => expect(isClearlyHard(q)).toBe(true))

  it.each([
    'What did you do at Texense?',
    'Tell me about a time you wrote a script to fix a bug',
    'Have you designed a system architecture before?',
    'What is RLHF?',
    'Look at my screen, find the main question or task on it, and answer it.'
  ])('not clearly hard: %s', (q) => expect(isClearlyHard(q)).toBe(false))
})

describe('streamRouted', () => {
  it('lets the fast model answer a normal question', async () => {
    expect(await route('What is RLHF?', say('RLHF ', 'means…')))
      .toEqual({ text: 'RLHF means…', done: 1, errors: [], models: ['mini'] })
  })

  it('sends a clearly hard question straight to the large model', async () => {
    const out = await route('Write a function to sort a list', () => { throw new Error('fast model must not run') })
    expect(out).toEqual({ text: 'LARGE ANSWER', done: 1, errors: [], models: ['large'] })
  })

  it('hands over when the fast model escalates, without showing the marker', async () => {
    const out = await route('Which response is better?', say('[[', 'ESCA', 'LATE]]', '\n'))
    expect(out).toEqual({ text: 'LARGE ANSWER', done: 1, errors: [], models: ['mini', 'large'] })
  })

  it('does not swallow an answer that merely starts like the marker', async () => {
    expect((await route('q', say('[[', '1, 2], [3, 4]]'))).text).toBe('[[1, 2], [3, 4]]')
  })

  it('falls back to the large model when the fast one fails before answering', async () => {
    const out = await route('What is RLHF?', (cb) => cb.onError('404 model not found'))
    expect(out).toEqual({ text: 'LARGE ANSWER', done: 1, errors: [], models: ['mini', 'large'] })
  })

  it('reports an error that happens part-way through an answer', async () => {
    const out = await route('q', (cb) => { cb.onChunk('Half an ans'); cb.onError('network') })
    expect(out).toEqual({ text: 'Half an ans', done: 0, errors: ['network'], models: ['mini'] })
  })

  it('does not start the large model after the user cancels', async () => {
    const out = await route('q', say(ESCALATE_MARKER), { cancelled: true })
    expect(out).toEqual({ text: '', done: 1, errors: [], models: ['mini'] })
  })
})
