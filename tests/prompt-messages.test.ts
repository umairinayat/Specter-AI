import { describe, expect, it } from 'vitest'
import { buildMessages, MAX_HISTORY_MESSAGES, recentHistory, usageCost, type HistoryMessage } from '../src/services/prompt-messages'
import { toChatRequest } from '../src/services/openrouter'

const chat = (count: number): HistoryMessage[] =>
  Array.from({ length: count }, (_, i) => ({ id: `r${i}`, role: i % 2 ? 'assistant' : 'user', content: `m${i}` }))
const build = (history: HistoryMessage[], extra = {}) =>
  buildMessages({ system: 'RULES', documents: 'CV + JD', history, question: 'NEW', ...extra })

describe('buildMessages', () => {
  it('sends rules, documents, the chat so far and the question, in that order', () => {
    expect(build(chat(2)).map((m) => m.content)).toEqual([
      'RULES', 'CV + JD', expect.stringContaining('have read these documents'), 'm0', 'm1', 'NEW'
    ])
  })

  it('starts every request of a chat with exactly what the last one started with', () => {
    // Everything up to the last marked message must repeat, or it is charged at full price.
    for (let turns = 2; turns <= 10; turns += 2) {
      const before = build(chat(turns))
      const after = build(chat(turns + 2))
      const lastMark = before.map((m) => !!m.reusable).lastIndexOf(true)
      const text = (list: typeof before) => list.slice(0, lastMark + 1).map((m) => [m.role, m.content])
      expect(text(after)).toEqual(text(before))
      expect(after[lastMark].reusable).toBe(true)
    }
  })

  it('never marks the new question, and stays within four marks', () => {
    const messages = build(chat(20))
    expect(messages[messages.length - 1].reusable).toBeUndefined()
    expect(messages.filter((m) => m.reusable)).toHaveLength(3)
  })

  it('keeps the last screenshot with its question for follow-ups', () => {
    const lastScreen = { id: 'r2', image: 'IMG' }
    expect(build(chat(4), { lastScreen }).find((m) => m.image)).toMatchObject({ content: 'm2', image: 'IMG' })
    // A new screenshot replaces it, another chat does not have it, and it is dropped after a while.
    expect(build(chat(4), { lastScreen, image: 'NEW IMG' }).filter((m) => m.image).map((m) => m.image)).toEqual(['NEW IMG'])
    expect(build([], { lastScreen }).some((m) => m.image)).toBe(false)
    expect(build(chat(12), { lastScreen }).some((m) => m.image)).toBe(false)
  })
})

describe('recentHistory', () => {
  it('sends a whole normal chat', () => {
    expect(recentHistory(chat(MAX_HISTORY_MESSAGES))).toHaveLength(MAX_HISTORY_MESSAGES)
  })

  it('drops old messages in steps, so the beginning rarely changes', () => {
    const firsts = [42, 44, 46, 48, 50, 52].map((n) => recentHistory(chat(n))[0].id)
    expect(firsts).toEqual(['r10', 'r10', 'r10', 'r10', 'r10', 'r20'])
  })

  it('shortens a very long message', () => {
    expect(recentHistory([{ role: 'user', content: 'x'.repeat(60_000) }])[0].content.length).toBeLessThan(10_000)
  })
})

describe('OpenRouter requests', () => {
  it('marks the documents for Claude and newer OpenAI models only', () => {
    const request = (model: string) => JSON.stringify(toChatRequest(build(chat(2)), model))
    expect(request('anthropic/claude-sonnet-4')).toContain('"text":"CV + JD","cache_control":{"type":"ephemeral"}')
    expect(request('openai/gpt-6.2-sol')).toContain('"prompt_cache_breakpoint":{"mode":"explicit"}')
    expect(request('google/gemini-3-flash-preview')).not.toMatch(/cache/)
  })
})

describe('usageCost', () => {
  const price = { prompt: '0.000002', completion: '0.00001', cached: '0.0000001', cacheWrite: '0.0000025' }

  it('charges each kind of token at its own price', () => {
    const usage = { promptTokens: 6000, completionTokens: 200, cachedTokens: 5000, cacheWriteTokens: 400 }
    expect(usageCost(usage, price)).toBeCloseTo(600 * 2e-6 + 5000 * 1e-7 + 400 * 2.5e-6 + 200 * 1e-5, 10)
  })

  it('uses the exact price when the provider reports it', () => {
    expect(usageCost({ promptTokens: 1, completionTokens: 1, cachedTokens: 0, cacheWriteTokens: 0, cost: 0.5 }, price)).toBe(0.5)
  })
})
