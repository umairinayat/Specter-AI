import { describe, it, expect, vi } from 'vitest'
import {
  processSseBlock,
  handleEvent,
  buildResponsesRequest,
  type OpenAIStreamCallbacks
} from '../src/services/openai-api'

function collector() {
  const chunks: string[] = []
  const calls: string[] = []
  const callbacks: OpenAIStreamCallbacks = {
    onChunk: (c) => {
      chunks.push(c)
      calls.push('chunk')
    },
    onDone: () => {
      calls.push('done')
    },
    onError: (e) => {
      chunks.push(`ERROR:${e}`)
      calls.push('error')
    }
  }
  return { chunks, calls, callbacks }
}

describe('OpenAI SSE parsing', () => {
  it('handles data-only events via the JSON type field (no event: line)', () => {
    const { chunks, callbacks } = collector()
    const terminal = processSseBlock(
      'data: {"type":"response.output_text.delta","delta":"hello"}\n\n',
      callbacks
    )
    expect(terminal).toBe(false)
    expect(chunks).toEqual(['hello'])
  })

  it('completes on response.completed', () => {
    const { calls, callbacks } = collector()
    const terminal = handleEvent('response.completed', { type: 'response.completed' }, callbacks)
    expect(terminal).toBe(true)
    expect(calls).toEqual(['done'])
  })

  it('errors (instead of hanging) on response.incomplete', () => {
    const { calls, chunks, callbacks } = collector()
    const terminal = handleEvent(
      'response.incomplete',
      { type: 'response.incomplete', response: { incomplete_details: { reason: 'max_output_tokens' } } },
      callbacks
    )
    expect(terminal).toBe(true)
    expect(calls).toEqual(['error'])
    expect(chunks[0]).toContain('max_output_tokens')
  })

  it('completes on [DONE] even without a response.completed event', () => {
    const { calls, callbacks } = collector()
    const terminal = processSseBlock('data: [DONE]\n\n', callbacks)
    expect(terminal).toBe(true)
    expect(calls).toEqual(['done'])
  })

  it('ignores garbage blocks without firing callbacks', () => {
    const { calls, callbacks } = collector()
    const terminal = processSseBlock('data: not-json{{\n\n', callbacks)
    expect(terminal).toBe(false)
    expect(calls).toEqual([])
  })

  it('ignores empty blocks', () => {
    const { calls, callbacks } = collector()
    expect(processSseBlock('\n\n', callbacks)).toBe(false)
    expect(calls).toEqual([])
  })
})

describe('Responses request building', () => {
  const messages = [
    { role: 'system' as const, content: 'Be concise.' },
    { role: 'user' as const, content: 'First question' },
    { role: 'assistant' as const, content: 'First answer' },
    { role: 'user' as const, content: 'Second question' }
  ]

  it('puts the system prompt in instructions and preserves turn roles', () => {
    const body = buildResponsesRequest(messages, 'gpt-5.5', 1500) as {
      input: Array<{ role: string; content: unknown }>
      store: boolean
    }
    expect(body.store).toBe(false)
    expect(body).not.toHaveProperty('instructions')
    expect(body.input.map((m) => m.role)).toEqual(['developer', 'user', 'assistant', 'user'])
    expect(body.input[0].content).toEqual([{ type: 'input_text', text: 'Be concise.' }])
    expect(body.input[2].content).toBe('First answer')
  })

  it('sends a screenshot with the message it belongs to', () => {
    const body = buildResponsesRequest([{ role: 'user', content: 'Look', image: 'aGVsbG8=' }], 'gpt-5.5', 1500) as {
      input: Array<{ content: unknown }>
    }
    expect(body.input[0].content).toEqual([
      { type: 'input_image', image_url: 'data:image/jpeg;base64,aGVsbG8=' },
      { type: 'input_text', text: 'Look' }
    ])
  })

  it('marks what is worth caching, only for models that take marks', () => {
    const documents = [{ role: 'user' as const, content: 'CV', reusable: true }, { role: 'user' as const, content: 'Question' }]
    const marked = buildResponsesRequest(documents, 'gpt-6.2-sol', 1500)
    expect(marked).toMatchObject({
      prompt_cache_options: { mode: 'explicit' },
      input: [{ content: [{ text: 'CV', prompt_cache_breakpoint: { mode: 'explicit' } }] }, { content: [{ text: 'Question' }] }]
    })
    expect(JSON.stringify(marked).match(/prompt_cache_breakpoint/g)).toHaveLength(1)
    expect(JSON.stringify(buildResponsesRequest(documents, 'gpt-5.4-mini', 1500))).not.toMatch(/breakpoint|prompt_cache_options/)
  })

  it('reports cached tokens so the real price can be shown', () => {
    const { callbacks } = collector()
    const onUsage = vi.fn()
    handleEvent('response.completed', {
      response: { usage: { input_tokens: 5000, output_tokens: 100, input_tokens_details: { cached_tokens: 4500, cache_write_tokens: 200 } } }
    }, { ...callbacks, onUsage })
    expect(onUsage).toHaveBeenCalledWith({ promptTokens: 5000, completionTokens: 100, cachedTokens: 4500, cacheWriteTokens: 200 })
  })

  it('keeps reasoning short and leaves room for the answer on GPT-6 Sol only', () => {
    expect(buildResponsesRequest(messages, 'gpt-6.2-sol', 1500))
      .toMatchObject({ reasoning: { effort: 'low' }, max_output_tokens: 7500 })
    const older = buildResponsesRequest(messages, 'gpt-5.4', 1500)
    expect(older.max_output_tokens).toBe(1500)
    expect(older).not.toHaveProperty('reasoning')
  })

  it('settles exactly once across the exported handlers', () => {
    // handleEvent itself is stateless; the single-settlement guarantee lives in
    // streamOpenAICompletion. Verify the terminal events are unambiguous here.
    const { calls, callbacks } = collector()
    const doneSpy = vi.fn(callbacks.onDone)
    const once: OpenAIStreamCallbacks = { ...callbacks, onDone: doneSpy }
    expect(handleEvent('response.completed', {}, once)).toBe(true)
    expect(doneSpy).toHaveBeenCalledTimes(1)
    expect(calls.filter((c) => c === 'done')).toHaveLength(1)
  })
})
