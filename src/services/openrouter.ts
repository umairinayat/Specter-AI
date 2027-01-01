// OpenRouter API client — OpenAI-compatible with streaming support
import OpenAI from 'openai'
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions'
import { OPENROUTER_BASE_URL, OPENROUTER_REFERER, OPENROUTER_TITLE } from '../shared/constants'
import type { OpenRouterModel } from '../shared/types'
import { marksCache, type PromptMessage, type Usage } from './prompt-messages'

/**
 * Messages in chat-completions form. Claude and newer OpenAI models cache only up to marked
 * places; other models cache a repeated start on their own.
 * https://openrouter.ai/docs/guides/best-practices/prompt-caching
 */
export function toChatRequest(messages: PromptMessage[], model: string): Record<string, unknown> {
  const marks = model.startsWith('openai/') && marksCache(model.slice('openai/'.length))
  const mark = marks ? { prompt_cache_breakpoint: { mode: 'explicit' } }
    : model.startsWith('anthropic/') ? { cache_control: { type: 'ephemeral' } }
      : null

  return {
    ...(marks ? { prompt_cache_options: { mode: 'explicit' } } : {}),
    messages: messages.map(({ role, content, image, reusable }) => {
      const cacheMark = reusable ? mark : null
      if (!image && !cacheMark) return { role, content }
      return {
        role,
        content: [
          ...(image ? [{ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${image}` } }] : []),
          { type: 'text', text: content, ...cacheMark }
        ]
      }
    })
  }
}

interface ChatUsage {
  prompt_tokens?: number
  completion_tokens?: number
  prompt_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number } | null
  /** Dollars, added by OpenRouter. */
  cost?: number
}

let client: OpenAI | null = null
let currentAbortController: AbortController | null = null

export function initClient(apiKey: string): OpenAI {
  client = new OpenAI({
    apiKey,
    baseURL: OPENROUTER_BASE_URL,
    defaultHeaders: {
      'HTTP-Referer': OPENROUTER_REFERER,
      'X-Title': OPENROUTER_TITLE
    }
  })
  return client
}

export function getClient(): OpenAI | null {
  return client
}

export interface StreamCallbacks {
  onChunk: (content: string) => void
  onDone: () => void
  onError: (error: string) => void
  onUsage?: (usage: Usage) => void
}

export async function streamCompletion(
  messages: PromptMessage[],
  model: string,
  apiKey: string,
  callbacks: StreamCallbacks,
  maxTokens = 1500
): Promise<void> {
  const ai = initClient(apiKey)
  currentAbortController = new AbortController()

  try {
    const { messages: chatMessages, ...cacheOptions } = toChatRequest(messages, model)
    const stream = await ai.chat.completions.create(
      {
        ...cacheOptions,
        model,
        messages: chatMessages as ChatCompletionMessageParam[],
        max_tokens: maxTokens,
        stream: true
      },
      { signal: currentAbortController.signal }
    )

    for await (const chunk of stream) {
      const content = chunk.choices?.[0]?.delta?.content
      if (content) {
        callbacks.onChunk(content)
      }
      const usage = chunk.usage as ChatUsage | null | undefined
      if (usage) {
        callbacks.onUsage?.({
          promptTokens: usage.prompt_tokens || 0,
          completionTokens: usage.completion_tokens || 0,
          cachedTokens: usage.prompt_tokens_details?.cached_tokens || 0,
          cacheWriteTokens: usage.prompt_tokens_details?.cache_write_tokens || 0,
          cost: usage.cost
        })
      }
    }
    callbacks.onDone()
  } catch (err: unknown) {
    if (err instanceof Error && err.name === 'AbortError') {
      callbacks.onDone()
      return
    }
    const message = err instanceof Error ? err.message : 'Unknown error occurred'
    callbacks.onError(message)
  } finally {
    currentAbortController = null
  }
}

export function cancelStream(): void {
  if (currentAbortController) {
    currentAbortController.abort()
    currentAbortController = null
  }
}

// Cache of fetched models for pricing lookups
let cachedModels: OpenRouterModel[] = []

export function getCachedModels(): OpenRouterModel[] {
  return cachedModels
}

export async function fetchAvailableModels(apiKey: string): Promise<OpenRouterModel[]> {
  try {
    const response = await fetch(`${OPENROUTER_BASE_URL}/models`, {
      headers: { Authorization: `Bearer ${apiKey}` }
    })

    if (!response.ok) {
      throw new Error(`Failed to fetch models: ${response.status} ${response.statusText}`)
    }

    const data = await response.json()
    const models = (data.data || []).map((m: Record<string, unknown>) => ({
      id: m.id as string,
      name: (m.name as string) || (m.id as string),
      pricing: m.pricing as { prompt: string; completion: string },
      context_length: (m.context_length as number) || 4096,
      description: (m.description as string) || ''
    }))
    cachedModels = models
    return models
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to fetch models'
    throw new Error(message)
  }
}

export async function validateApiKey(apiKey: string): Promise<boolean> {
  try {
    const models = await fetchAvailableModels(apiKey)
    return models.length > 0
  } catch {
    return false
  }
}

// Estimate cost based on token counts and model pricing
export function estimateCost(
  promptTokens: number,
  completionTokens: number,
  promptPrice: string,
  completionPrice: string
): number {
  const promptCost = promptTokens * parseFloat(promptPrice)
  const completionCost = completionTokens * parseFloat(completionPrice)
  return promptCost + completionCost
}
