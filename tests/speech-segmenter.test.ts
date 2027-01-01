import { describe, it, expect } from 'vitest'
import { SpeechSegmenter } from '../src/services/speech-segmenter'
import { detectSpokenQuestion } from '../src/services/context-builder'

const SPEECH = 0.08
const ROOM = 0.001

/** Play [level, milliseconds] pairs in 100ms steps and list events with their time. */
function play(...parts: Array<[number, number]>): string[] {
  const segmenter = new SpeechSegmenter()
  const events: string[] = []
  let now = 0
  for (const [level, ms] of parts) {
    for (let t = 0; t < ms; t += 100) {
      now += 100
      const event = segmenter.push(level, now)
      if (event) events.push(`${event}@${now}`)
    }
  }
  return events
}

describe('SpeechSegmenter', () => {
  it('cuts shortly after a question ends instead of at a fixed time', () => {
    expect(play([ROOM, 1000], [SPEECH, 2000], [ROOM, 1000])).toEqual(['cut@3700'])
  })

  it('does not cut during a normal short pause between words', () => {
    expect(play([SPEECH, 1500], [ROOM, 400], [SPEECH, 1500], [ROOM, 800])).toEqual(['cut@4100'])
  })

  it('reports quiet once after the speaker has really stopped', () => {
    expect(play([SPEECH, 2000], [ROOM, 4000])).toEqual(['cut@2700', 'quiet@4000'])
  })

  it('never sends silence or a single click for transcription', () => {
    expect(play([0, 5100]).map((e) => e.split('@')[0])).toEqual(['discard'])
    expect(play([ROOM, 1000], [SPEECH, 100], [ROOM, 3000])).toEqual([])
  })

  it('cuts very long speech so it does not fall behind', () => {
    expect(play([SPEECH, 16000])[0]).toMatch(/^cut@15\d00$/)
  })

  it('hears quiet speech, and still finds pauses over steady background noise', () => {
    expect(play([0.0005, 1000], [0.006, 2000], [0.0005, 1000])).toEqual(['cut@3700'])
    expect(play([0.01, 20000], [SPEECH, 2000], [0.01, 1000]).at(-1)).toBe('cut@22700')
  })
})

describe('a pause in the middle of a question', () => {
  it('is held even when the transcriber adds a full stop', () => {
    const first = detectSpokenQuestion('', 'Tell me about a time when you.')
    expect(first.question).toBeNull()
    expect(detectSpokenQuestion(first.carry, 'had to meet a tight deadline.').question)
      .toBe('Tell me about a time when you had to meet a tight deadline.')
  })

  it('does not delay a finished question', () => {
    expect(detectSpokenQuestion('', 'What are you good at?').question).toBe('What are you good at?')
    expect(detectSpokenQuestion('', 'Tell me about your last project.').question).toBe('Tell me about your last project.')
  })
})
