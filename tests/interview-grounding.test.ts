import { describe, it, expect } from 'vitest'
import { buildDocuments, buildSystemPrompt, isQuestionLike, extractLastQuestion } from '../src/services/context-builder'

describe('interview grounding', () => {
  it('detects questions', () => {
    expect(isQuestionLike('Tell me about yourself?')).toBe(true)
    expect(isQuestionLike('Walk me through your experience at Stripe')).toBe(true)
    expect(isQuestionLike('yeah so yesterday we went')).toBe(false)
    expect(isQuestionLike('hi')).toBe(false)
  })
  it('extracts last question', () => {
    expect(extractLastQuestion('yeah okay. Tell me about a time you led a team?')).toContain('led a team')
    expect(extractLastQuestion('just noise um yeah')).toBeNull()
  })
  it('grounds system prompt in JD/CV', () => {
    const sys = buildSystemPrompt('base', { company: 'Stripe', role: 'Backend', jobDescription: 'Postgres', resumeText: 'Built payments', interviewMode: true })
    expect(sys).toContain('MY RESUME')
    expect(sys).toContain('JOB DESCRIPTION')
    expect(sys).toContain('Stripe')
  })
  it('sends the documents and playbooks, but no profile when interview mode is off', () => {
    const profile = { company: 'Stripe', role: 'BE', jobDescription: 'JD', resumeText: 'CV' }
    const playbooks = [{ id: 'p', name: 'Pricing', content: 'Plan A', isActive: true, createdAt: 0 }]
    expect(buildDocuments({ ...profile, interviewMode: true }, playbooks))
      .toBe('[TARGET ROLE]\nBE at Stripe\n\n[JOB DESCRIPTION]\nJD\n\n[MY RESUME]\nCV\n\n[PLAYBOOK: Pricing]\nPlan A')
    expect(buildDocuments({ ...profile, interviewMode: false }, playbooks)).toBe('[PLAYBOOK: Pricing]\nPlan A')
    expect(buildDocuments({ interviewMode: false })).toBe('')
  })
})
