import { describe, it, expect } from 'vitest'
import { buildDocuments, buildSystemPrompt, buildUserMessage, detectSpokenQuestion, isQuestionLike } from '../src/services/context-builder'
import { DEFAULT_SYSTEM_PROMPT } from '../src/shared/constants'
import { textItemsToText } from '../src/renderer/dashboard/lib/pdf-text'

const profile = { resumeText: 'Built payments at Acme', jobDescription: 'Go, Kafka', interviewMode: true }

describe('resume reaches the model', () => {
  it('sends the whole resume and job description, however long', () => {
    const jobs = Array.from({ length: 36 }, (_, i) => `Job ${i} at Company${i}\n${'Delivered projects. '.repeat(48)}`)
    const resume = jobs.join('\n\n')
    expect(resume.length).toBeGreaterThan(30000)
    const msg = buildDocuments({ resumeText: resume, interviewMode: true })
    for (let i = 0; i < 36; i++) expect(msg).toContain(`Company${i}\n`)
    const jobDescription = `${'Requirement. '.repeat(1500)}Last line: Rust.`
    expect(buildDocuments({ jobDescription, interviewMode: true })).toContain('Last line: Rust.')
  })

  it('keeps line breaks and unbroken words from PDF text', () => {
    const text = textItemsToText([
      { str: 'Kuber', hasEOL: false }, { str: 'netes', hasEOL: true },
      { str: 'Acme', hasEOL: false }, { str: ' ', hasEOL: false }, { str: '2021', hasEOL: true },
      { type: 'beginMarkedContent' }
    ])
    expect(text).toBe('Kubernetes\nAcme 2021')
  })
})

describe('instructions', () => {
  it('puts the candidate instructions in the system prompt', () => {
    const sys = buildSystemPrompt('', { ...profile, instructions: 'Use simple English.' })
    expect(sys).toContain('[MY INSTRUCTIONS]')
    expect(sys).toContain('Use simple English.')
  })

  it('keeps a custom system prompt but drops the conflicting factory one', () => {
    expect(buildSystemPrompt('Be cheerful.', profile)).toContain('Be cheerful.')
    const sys = buildSystemPrompt(DEFAULT_SYSTEM_PROMPT, profile)
    expect(sys).not.toContain('give a polished 2-3 sentence response')
    expect(sys).not.toContain('[MY INSTRUCTIONS] —')
  })

  it('keeps only the added line when the factory prompt was edited', () => {
    const edited = DEFAULT_SYSTEM_PROMPT.replace('\nCore rules:', '\nSound human.\nCore rules:')
    const sys = buildSystemPrompt(edited, profile)
    expect(sys).toContain('Sound human.')
    expect(sys).not.toContain('give a polished 2-3 sentence response')
  })

  it('applies instructions without a resume, and ignores them when the mode is off', () => {
    expect(buildSystemPrompt('', { instructions: 'Short.', interviewMode: true })).toContain('Short.')
    expect(buildSystemPrompt('', { instructions: 'Short.', interviewMode: false })).not.toContain('Short.')
  })
})

describe('the asked question', () => {
  it('sends a spoken question verbatim, separate from the surrounding speech', () => {
    const msg = buildUserMessage({
      screenText: '', transcript: 't', userQuery: 'How would you scale it?', questionSource: 'voice',
      heardSegment: 'We run Kafka. How would you scale it?', interviewMode: true, hasResume: true
    })
    expect(msg).toContain('[MY QUESTION]\nHow would you scale it?\n')
    expect(msg.indexOf('[HEARD SEGMENT]')).toBeLessThan(msg.indexOf('[MY QUESTION]'))
    expect(msg).toContain('using specific facts from [MY RESUME]')
  })

  it('joins a question split across two audio chunks', () => {
    const first = detectSpokenQuestion('', 'Thanks for joining. Tell me about a time you')
    expect(first.question).toBeNull()
    const second = detectSpokenQuestion(first.carry, 'had a conflict with a teammate?')
    expect(second).toEqual({ question: 'Tell me about a time you had a conflict with a teammate?', carry: '' })
  })

  it('answers a complete question at once and holds only the unfinished tail', () => {
    expect(detectSpokenQuestion('', 'What is your Kafka experience? And also'))
      .toEqual({ question: 'What is your Kafka experience?', carry: 'And also' })
    expect(detectSpokenQuestion('', 'Tell me about yourself.').question).toBe('Tell me about yourself.')
  })

  it('finalises held speech when nothing more is said', () => {
    const { carry } = detectSpokenQuestion('', 'Walk me through your last project...')
    expect(detectSpokenQuestion(carry, '').question).toBe('Walk me through your last project')
  })

  it('recognises questions behind filler but not the candidate talking', () => {
    expect(isQuestionLike('Okay, so, tell me about your last role.')).toBe(true)
    expect(isQuestionLike('When I joined Stripe the team was small.')).toBe(false)
    expect(isQuestionLike('What we did was split the service.')).toBe(false)
  })
})
