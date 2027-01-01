// OpenAI API client — uses OpenAI Platform API credits.
import { OPENAI_API_BASE_URL } from '../shared/constants'
import { marksCache, type PromptMessage, type Usage } from './prompt-messages'

let currentAbortController: AbortController | null = null

export interface OpenAIStreamCallbacks {
  onChunk: (content: string) => void
  onDone: () => void
  onError: (error: string) => void
  onUsage?: (usage: Usage) => void
}

interface ResponseUsage {
  input_tokens?: number
  output_tokens?: number
  input_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number } | null
}

// GPT-6 Sol models always reason (the API rejects effort 'none'), and reasoning
// counts toward the output limit. Keep it short for live use, and leave room so
// the visible answer is not cut off.
const ALWAYS_REASONS = /^gpt-6(?:\.\d+)?-sol\b/
const REASONING_HEADROOM_TOKENS = 6000

/**
 * Build a Responses-API request body.
 * The rules go in a developer message at the start and not in `instructions`: from GPT-6.2 on,
 * `instructions` are billed at the full price every time, while a repeated start is cached.
 * https://developers.openai.com/api/docs/guides/prompt-caching
 */
export function buildResponsesRequest(
  messages: PromptMessage[],
  model: string,
  maxOutputTokens: number
): Record<string, unknown> {
  const marks = marksCache(model)
  const input = messages.map(({ role, content, image, reusable }) => {
    if (role === 'assistant') return { role, content }
    return {
      role: role === 'system' ? 'developer' : 'user',
      content: [
        ...(image ? [{ type: 'input_image', image_url: `data:image/jpeg;base64,${image}` }] : []),
        {
          type: 'input_text',
          text: content,
          ...(marks && reusable ? { prompt_cache_breakpoint: { mode: 'explicit' } } : {})
        }
      ]
    }
  })

  return {
    model,
    input,
    // Marked places only, so the changing question is never charged as a cache write.
    ...(marks ? { prompt_cache_options: { mode: 'explicit' } } : { prompt_cache_key: 'specter' }),
    ...(ALWAYS_REASONS.test(model)
      ? { reasoning: { effort: 'low' }, max_output_tokens: maxOutputTokens + REASONING_HEADROOM_TOKENS }
      : { max_output_tokens: maxOutputTokens }),
    stream: true,
    // Do not persist prompts/completions on OpenAI's side.
    store: false
  }
}

function extractError(data: unknown): string {
  if (typeof data === 'object' && data !== null) {
    const record = data as Record<string, unknown>
    const error = record.error as Record<string, unknown> | undefined
    if (typeof error?.message === 'string') return error.message
    if (typeof record.message === 'string') return record.message
  }
  return 'OpenAI API request failed.'
}

/**
 * Handle one parsed SSE event. Returns true when the event is terminal
 * (the stream must not produce further callbacks after it).
 * Exported for unit tests.
 */
export function handleEvent(eventType: string, data: unknown, callbacks: OpenAIStreamCallbacks): boolean {
  if (typeof data !== 'object' || data === null) return false
  const record = data as Record<string, unknown>

  if (eventType === 'response.output_text.delta' && typeof record.delta === 'string') {
    callbacks.onChunk(record.delta)
  }

  if (eventType === 'response.completed') {
    const usage = (record.response as { usage?: ResponseUsage } | undefined)?.usage
    if (usage) {
      callbacks.onUsage?.({
        promptTokens: usage.input_tokens || 0,
        completionTokens: usage.output_tokens || 0,
        cachedTokens: usage.input_tokens_details?.cached_tokens || 0,
        cacheWriteTokens: usage.input_tokens_details?.cache_write_tokens || 0
      })
    }
    callbacks.onDone()
    return true
  }

  if (eventType === 'response.incomplete') {
    const reason =
      (record.response as Record<string, unknown> | undefined)?.incomplete_details ??
      record.incomplete_details
    const detail = typeof reason === 'object' && reason !== null
      ? (reason as Record<string, unknown>).reason
      : undefined
    callbacks.onError(
      typeof detail === 'string' && detail
        ? `OpenAI response incomplete (${detail}). Try a larger output limit or a shorter prompt.`
        : 'OpenAI response was cut off before completing. Try again with a shorter prompt.'
    )
    return true
  }

  if (eventType === 'response.failed' || eventType === 'error') {
    callbacks.onError(extractError(record))
    return true
  }

  return false
}

/**
 * Parse one SSE block. Returns true when the block was terminal.
 * Falls back to the JSON `type` field when the SSE `event:` field is absent
 * (some proxies strip event names). Exported for unit tests.
 */
export function processSseBlock(block: string, callbacks: OpenAIStreamCallbacks): boolean {
  let eventType = ''
  const dataLines: string[] = []

  for (const line of block.split(/\r?\n/)) {
    if (line.startsWith('event:')) {
      eventType = line.slice(6).trim()
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trimStart())
    }
  }

  const rawData = dataLines.join('\n')
  if (!rawData) return false
  if (rawData === '[DONE]') {
    callbacks.onDone()
    return true
  }

  try {
    const parsed = JSON.parse(rawData) as Record<string, unknown>
    const resolvedType = eventType || (typeof parsed.type === 'string' ? parsed.type : '')
    return handleEvent(resolvedType, parsed, callbacks)
  } catch {
    return false
  }
}

export async function streamOpenAICompletion(
  messages: PromptMessage[],
  model: string,
  apiKey: string,
  callbacks: OpenAIStreamCallbacks,
  maxOutputTokens = 1500
): Promise<void> {
  currentAbortController = new AbortController()

  // Exactly one terminal callback per request — no hangs, no double-fires.
  let settled = false
  const finishOk = () => {
    if (!settled) {
      settled = true
      callbacks.onDone()
    }
  }
  const finishErr = (message: string) => {
    if (!settled) {
      settled = true
      callbacks.onError(message)
    }
  }
  const guarded: OpenAIStreamCallbacks = {
    onChunk: (content) => {
      if (!settled) callbacks.onChunk(content)
    },
    onDone: finishOk,
    onError: finishErr,
    onUsage: callbacks.onUsage
  }

  try {
    const body = buildResponsesRequest(messages, model, maxOutputTokens)
    if ((body.input as unknown[]).length === 0) {
      finishErr('Nothing to send to OpenAI.')
      return
    }

    const response = await fetch(`${OPENAI_API_BASE_URL}/responses`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body),
      signal: currentAbortController.signal
    })

    if (!response.ok) {
      let message = `${response.status} ${response.statusText}`
      try {
        const data = await response.json()
        message = extractError(data)
      } catch {
        // Keep HTTP status as the error message.
      }
      finishErr(message)
      return
    }

    if (!response.body) {
      finishErr('OpenAI API returned an empty response.')
      return
    }

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''

    while (true) {
      const { value, done } = await reader.read()
      if (done) break

      buffer += decoder.decode(value, { stream: true })
      const blocks = buffer.split(/\r?\n\r?\n/)
      buffer = blocks.pop() || ''

      for (const block of blocks) {
        processSseBlock(block, guarded)
      }
    }

    if (buffer.trim()) {
      processSseBlock(buffer, guarded)
    }

    // Stream ended without a terminal event — treat buffered output as complete.
    finishOk()
  } catch (err: unknown) {
    if (err instanceof Error && err.name === 'AbortError') {
      // User cancelled — close the stream as done (renderer already reset its state).
      finishOk()
      return
    }
    const message = err instanceof Error ? err.message : 'Unknown OpenAI API error'
    finishErr(message)
  } finally {
    currentAbortController = null
  }
}

export function cancelOpenAIStream(): void {
  if (currentAbortController) {
    currentAbortController.abort()
    currentAbortController = null
  }
}
