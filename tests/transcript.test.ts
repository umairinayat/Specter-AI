import { describe, it, expect } from 'vitest'
import { addToTranscript } from '../src/services/transcript'
import { buildUserMessage } from '../src/services/context-builder'

describe('addToTranscript', () => {
  it('labels speakers and joins consecutive speech from the same one', () => {
    let t = addToTranscript('', 'Tell me about', 'interviewer', 500)
    t = addToTranscript(t, 'your last job.', 'interviewer', 500)
    t = addToTranscript(t, 'I worked at Acme.', 'me', 500)
    t = addToTranscript(t, 'Why did you leave?', 'interviewer', 500)
    expect(t).toBe('Interviewer: Tell me about your last job.\nMe: I worked at Acme.\nInterviewer: Why did you leave?')
  })

  it('leaves speech unlabelled when the speaker is unknown', () => {
    expect(addToTranscript(addToTranscript('', 'one', undefined, 500), 'two', undefined, 500)).toBe('one two')
  })

  it('keeps the most recent speech and ignores empty text', () => {
    expect(addToTranscript('aaaa', 'bbbb', undefined, 5)).toBe(' bbbb')
    expect(addToTranscript('aaaa', '  ', 'me', 5)).toBe('aaaa')
  })
})

describe('labelled transcript in the prompt', () => {
  it('explains the labels only when they are used', () => {
    const ctx = { screenText: '', userQuery: 'Why did you leave?' }
    expect(buildUserMessage({ ...ctx, transcript: 'Interviewer: Hi.\nMe: Hello.' })).toContain('"Me" is the user')
    expect(buildUserMessage({ ...ctx, transcript: 'Hi. Hello.' })).not.toContain('"Me" is the user')
  })
})
