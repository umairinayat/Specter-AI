// Puts one AI request together: rules, documents, the chat so far, and the new question.
//
// The order also decides the price. Providers charge far less for a beginning they have seen
// before (up to 95% less), so everything that stays the same comes first and the new question,
// with its screen and transcript, comes last.

export interface PromptMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
  /** Base64 JPEG shown with this message. */
  image?: string
  /** The next request starts with the same text up to here, so it is worth caching. */
  reusable?: boolean
}

export interface HistoryMessage {
  /** The id of the request a question was sent with. */
  id?: string
  role: string
  content: string
}

export const MAX_HISTORY_MESSAGES = 40
const HISTORY_STEP = 10
const MAX_HISTORY_CHARS = 6000
/** A screenshot stays part of the chat for this many messages, so follow-ups can refer to it. */
const SCREEN_MEMORY_MESSAGES = 6

/**
 * The part of a chat that is sent along. Old messages are dropped ten at a time: dropping one
 * per question would change the beginning of every request and make each one full price.
 */
export function recentHistory<T extends HistoryMessage>(messages: T[]): HistoryMessage[] {
  const excess = Math.max(0, messages.length - MAX_HISTORY_MESSAGES)
  return messages
    .slice(Math.ceil(excess / HISTORY_STEP) * HISTORY_STEP)
    .map(({ id, role, content }) => ({ id, role, content: content.slice(0, MAX_HISTORY_CHARS) }))
}

interface PromptParts {
  system: string
  /** CV, job description and playbooks. */
  documents: string
  history: HistoryMessage[]
  question: string
  image?: string
  /** The last screenshot of the chat and the request it was sent with. */
  lastScreen?: { id: string; image: string } | null
}

export function buildMessages({ system, documents, history, question, image, lastScreen }: PromptParts): PromptMessage[] {
  const messages: PromptMessage[] = [{ role: 'system', content: system }]
  if (documents) {
    messages.push(
      { role: 'user', content: documents, reusable: true },
      { role: 'assistant', content: 'I have read these documents and will use them for every question.' }
    )
  }

  const past: PromptMessage[] = []
  history.forEach(({ id, role, content }, index) => {
    if (role !== 'user' && role !== 'assistant') return
    const showsScreen = !image && !!lastScreen && lastScreen.id === id && history.length - index <= SCREEN_MEMORY_MESSAGES
    past.push({ role, content, ...(showsScreen ? { image: lastScreen.image } : {}) })
  })
  // The last question ends what the next request repeats; the one before it is what this
  // request can read back from the previous one.
  for (const message of past.filter((m) => m.role === 'user').slice(-2)) message.reusable = true

  return [...messages, ...past, { role: 'user', content: question, ...(image ? { image } : {}) }]
}

/** Tokens a provider reports for one request. */
export interface Usage {
  promptTokens: number
  completionTokens: number
  /** Prompt tokens read from the cache, and written to it. */
  cachedTokens: number
  cacheWriteTokens: number
  /** Exact price in dollars, when the provider reports it. */
  cost?: number
}

/** Prices in dollars per token. */
export interface ModelPrice {
  prompt: string
  completion: string
  cached?: string
  cacheWrite?: string
}

export function usageCost(usage: Usage, price: ModelPrice | undefined): number {
  if (usage.cost !== undefined) return usage.cost
  if (!price) return 0
  const plain = Math.max(0, usage.promptTokens - usage.cachedTokens - usage.cacheWriteTokens)
  return plain * Number(price.prompt) +
    usage.cachedTokens * Number(price.cached ?? price.prompt) +
    usage.cacheWriteTokens * Number(price.cacheWrite ?? price.prompt) +
    usage.completionTokens * Number(price.completion)
}

/** OpenAI models from GPT-5.6 on cache only up to marked places; older ones do it on their own. */
export function marksCache(openAiModel: string): boolean {
  return /^gpt-(?:5\.[6-9]|[6-9])/.test(openAiModel)
}
